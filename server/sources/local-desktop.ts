import { recentTraeTurns } from './trae-turns';
import { recentTraeWorkdirs } from './trae-workdirs';
import { doubaoSessions, doubaoLastWrite, type DoubaoMessage } from './doubao-sessions';
import { deepseekSessions } from './deepseek-sessions';
import { createDesktopTerminalParser, deepseekTerminalEntries, traeTerminalEntries } from './desktop-terminal';
import type { TerminalEntry } from '../../shared/types';
import type { TerminalParser } from './terminal';
import { deletedWorkBuddySessions, workBuddySpaceRooms } from './workbuddy-sessions';
import { pathKey } from '../path-key';
import { truncate } from '../../shared/activity';
import { constants, existsSync } from 'node:fs';
import { open, readdir, readlink, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { AccountsService } from '../accounts/service';
import { IDLE_LEAVE_MS, type Office } from '../model/office';
import type { Activity } from '../../shared/types';
import type { AgentSource } from './source';

const SESSION_FILE = /^([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.jsonl$/i;
/** WorkBuddy / TRAE / 豆包 / DeepSeek：静默这么久没有新写入，员工离开；再聊或再跑任务会回来。 */
const RECENT_MS = IDLE_LEAVE_MS;
/** 最近 2 分钟有写入才算「工作中」，否则「休息中」。 */
const DESKTOP_ACTIVE_MS = 2 * 60_000;
const DOUBAO_SESSION = 'doubao-work';

/** 一条来源事件：哪个员工（会话）、在哪个目录、最近一次活动、状态，以及要补进历史的对话。 */
interface LocalEvent {
  cwd: string;
  updatedAt: number;
  status: 'working' | 'idle';
  /** 办公室里显示的职责；豆包用会话标题。 */
  role?: string;
  /** 这次轮询要补进历史的条目（重复的由 Office 按 id 去重）。 */
  recent?: Activity[];
}

/** 进程存活（EPERM 也算：存在，只是不属于我们）。 */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 会话里的消息 -> 办公室历史。没有逐条时间戳：按会话文件的写入时间往前一秒一条排。 */
function doubaoActivities(sessionId: string, messages: readonly DoubaoMessage[], updatedAt: number): Activity[] {
  return messages.map((m, i) => ({
    id: `${sessionId}#doubao:${fnv(m.role + m.text)}`,
    kind: m.role === 'user' ? 'prompt' : 'respond',
    icon: m.role === 'user' ? '📨' : '💬',
    text: truncate(m.text, 46),
    detail: truncate(m.text, 300),
    at: updatedAt - (messages.length - 1 - i) * 1000,
  }));
}

/** FNV-1a：同一条消息总是同一个 id，每 5 秒重读一次也不会重复进历史。 */
function fnv(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16);
}

/** WorkBuddy 并不总是稳定地注册桌面会话。这里展示最近的 transcript 活动，不猜测工具状态。 */
export const LOCAL_ACCOUNTS = {
  workbuddy: { id: '.workbuddy', name: 'WorkBuddy', short: 'W', color: '#5cc97b' },
  trae: { id: '.trae-cn', name: 'TRAE CN', short: 'T', color: '#a77bf3' },
  doubao: { id: 'doubao', name: '豆包工作', short: 'D', color: '#f06fa0' },
  deepseek: { id: '.dsh', name: 'DeepSeek', short: 'S', color: '#4d8cff' },
};

export type DesktopAccountMeta = (typeof LOCAL_ACCOUNTS)[keyof typeof LOCAL_ACCOUNTS];

export class LocalDesktopSource implements AgentSource {
  private account: string;
  private visible = new Set<string>();
  /** 会话 id -> 对话文件（WorkBuddy / TRAE / 豆包的 JSONL）。 */
  private transcripts = new Map<string, string>();
  private nextTranscripts = new Map<string, string>();
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private ok = true;

  constructor(
    readonly provider: keyof typeof LOCAL_ACCOUNTS,
    private root: string,
    private accounts: AccountsService,
    private office: Office,
    private workspaceStorage?: string,
    private traeEvents?: string,
    private extra?: { skipRegister?: boolean; account?: DesktopAccountMeta },
  ) {
    this.account = extra?.account?.id ?? LOCAL_ACCOUNTS[provider].id;
  }

  private accountMeta(): DesktopAccountMeta {
    return this.extra?.account ?? LOCAL_ACCOUNTS[this.provider];
  }

  async start(): Promise<void> {
    this.stopped = false;
    if (!this.extra?.skipRegister) {
      const [entry] = this.accounts.setProviderAccounts(this.provider, [{
        dir: this.root,
        detected: { ...this.accountMeta(), configDir: this.root },
      }]);
      this.account = entry.id;
    } else if (this.extra.account) {
      this.account = this.extra.account.id;
    }
    this.office.beginBoot();
    try { await this.poll(); } finally { this.office.endBoot(); }
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  sources() {
    return [{ provider: this.provider, path: this.root, label: this.account, sessions: this.visible.size, ok: this.ok }];
  }

  transcriptPathOf(agentId: string): string | undefined {
    const sessionId = this.sessionOf(agentId);
    return sessionId ? this.transcripts.get(sessionId) : undefined;
  }

  terminalParser(agentId: string): TerminalParser | undefined {
    if (this.provider === 'deepseek' || !this.sessionOf(agentId)) return undefined;
    return createDesktopTerminalParser(this.provider);
  }

  terminalEntries(agentId: string): TerminalEntry[] | undefined {
    const sessionId = this.sessionOf(agentId);
    if (!sessionId) return undefined;
    if (this.provider === 'deepseek') return deepseekTerminalEntries(this.root, sessionId);
    if (this.provider === 'trae') {
      const agentDir = this.workspaceStorage
        ? join(this.workspaceStorage, '..', '..', 'ModularData', 'ai-agent')
        : undefined;
      return traeTerminalEntries(this.root, sessionId, agentDir);
    }
    // 没有 JSONL 时仍打开空终端，避免整页报错。
    return [];
  }

  private sessionOf(agentId: string): string | undefined {
    const prefix = this.account + ':';
    if (!agentId.startsWith(prefix)) return undefined;
    return agentId.slice(prefix.length);
  }

  private async poll(): Promise<void> {
    try {
      this.nextTranscripts = new Map();
      const next = this.provider === 'doubao' || this.provider === 'deepseek' ? new Map<string, string>()
        : this.provider === 'trae' ? await this.traeSessions().catch(() => new Map<string, string>()) : await this.recentSessions();
      // WorkBuddy 会保留下已删除对话的 transcript：数据库仍然是事实来源。
      if (this.provider === 'workbuddy') {
        for (const sessionId of await deletedWorkBuddySessions(join(this.root, 'workbuddy.db'))) next.delete(sessionId);
        // 每个对话都在 ~/WorkBuddy/spaces/<data> 中运行：房间用空间名（或它的项目目录）。
        const rooms = await workBuddySpaceRooms(join(this.root, 'workbuddy.db'));
        if (rooms.size) for (const [sessionId, cwd] of next) {
          const room = rooms.get(pathKey(cwd));
          if (room) next.set(sessionId, room);
        }
      }
      // TRAE 把 agent 数据放在 workspaceStorage 旁边：`ModularData/ai-agent`。
      const traeAgent = this.provider === 'trae' && this.workspaceStorage
        ? join(this.workspaceStorage, '..', '..', 'ModularData', 'ai-agent')
        : undefined;
      const cutoff = Date.now() - RECENT_MS;
      const turns = traeAgent ? await recentTraeTurns(join(traeAgent, 'snapshot'), cutoff) : undefined;
      // 只出现在 snapshot 中的会话不说明它在哪个目录工作：它运行命令的目录就是房间。没有
      // 这一点就没有真正的房间，它会被排除（绝不用工具名造一个房间）。
      const unknown = [...(turns?.keys() ?? [])].filter((sessionId) => !next.has(sessionId));
      if (traeAgent && unknown.length) {
        const workdirs = await recentTraeWorkdirs(join(traeAgent, 'command-execution'), unknown, cutoff, traeAgent)
          .catch(() => new Map<string, string>());
        for (const [sessionId, cwd] of workdirs) next.set(sessionId, cwd);
      }
      const events = this.provider === 'doubao' ? await this.doubaoEvents()
        : this.provider === 'deepseek' ? await this.deepseekEvents()
        : await this.readTraeEvents();
      for (const [sessionId, event] of events) next.set(sessionId, event.cwd);
      if (this.stopped) return;
      for (const [sessionId, cwd] of next) {
        const id = this.account + ':' + sessionId;
        const event = events.get(sessionId);
        const turn = turns?.get(sessionId);
        const status = turn && (!event || turn.updatedAt > event.updatedAt) ? turn.status : event?.status ?? 'idle';
        if (this.visible.has(sessionId)) {
          this.office.setStatus(id, status);
        } else {
          this.office.addMain({ id, sessionId, cwd, provider: this.provider, account: this.account,
            role: event?.role || this.accountMeta().name, startedAt: turn?.updatedAt ?? Date.now(), status });
        }
        // 豆包工作的对话来自会话文件：逐条补进这个员工的历史（Office 按 id 去重，重复轮询不会重复）。
        for (const activity of event?.recent ?? []) this.office.addActivity(id, activity, false);
      }
      for (const sessionId of this.visible) {
        if (!next.has(sessionId)) this.office.closeMain(this.account + ':' + sessionId);
      }
      this.visible = new Set(next.keys());
      this.transcripts = this.nextTranscripts;
      this.ok = true;
    } catch {
      this.ok = false;
    } finally {
      if (!this.stopped) this.timer = setTimeout(() => void this.poll(), 5000);
    }
  }

  /**
   * 豆包工作把每次对话框写成一份明文会话目录（见 doubao-sessions.ts）：一个会话一个员工，名字用会话标题，
   * 最近几条消息进历史。会话目录还在、且 8 小时内有写入才算在场；最近 2 分钟有写入是"工作中"，
   * 否则"休息中"。静默超过 8 小时就离开，再聊或再跑任务会回来。没有会话目录时（还没走过工作台）退回 App 级：
   * Chromium 的 SingletonLock 带主进程 pid，app 开着就有一个员工，聊天库最近有写入算"工作中"。
   */
  private async doubaoEvents() {
    const result = new Map<string, LocalEvent>();
    const now = Date.now();
    const sessions = await doubaoSessions(this.root, now - RECENT_MS).catch(() => undefined);
    if (sessions?.size) {
      for (const session of sessions.values()) {
        result.set(session.id, {
          // 豆包的项目在本地没有文件夹：用 App 目录下的虚拟路径当房间，房间名就是项目名。
          cwd: session.project ? join(this.root, 'projects', session.project) : this.root,
          updatedAt: session.updatedAt,
          status: now - session.updatedAt < DESKTOP_ACTIVE_MS ? 'working' : 'idle',
          role: session.title,
          recent: doubaoActivities(session.id, session.messages, session.updatedAt),
        });
        this.nextTranscripts.set(session.id, session.path);
      }
      return result;
    }
    const lock = await readlink(join(this.root, 'SingletonLock')).catch(() => undefined);
    const pid = Number(/(\d+)$/.exec(lock ?? '')?.[1]);
    if (!pid || !alive(pid)) return result;
    const updatedAt = await doubaoLastWrite(this.root).catch(() => 0);
    result.set(DOUBAO_SESSION, {
      cwd: this.root,
      // 没有写入过时 updatedAt 是 0（会变成员工的 startedAt），那就用现在。
      updatedAt: updatedAt || now,
      status: now - updatedAt < DESKTOP_ACTIVE_MS ? 'working' : 'idle',
    });
    return result;
  }

  /**
   * DeepSeek Harness 的每个会话目录是一个员工（见 deepseek-sessions.ts）：房间用项目路径，
   * 名字用会话标题。8 小时内有写入才在场；最近 2 分钟有写入是「工作中」。不解压 zstd 对话。
   */
  private async deepseekEvents() {
    const result = new Map<string, LocalEvent>();
    const now = Date.now();
    const sessions = await deepseekSessions(this.root, now - RECENT_MS).catch(() => undefined);
    if (!sessions?.size) return result;
    for (const session of sessions.values()) {
      result.set(session.id, {
        cwd: session.cwd,
        updatedAt: session.updatedAt,
        status: now - session.updatedAt < DESKTOP_ACTIVE_MS ? 'working' : 'idle',
        role: session.title,
      });
    }
    return result;
  }

  private async readTraeEvents() {
    const result = new Map<string, LocalEvent>();
    if (!this.traeEvents) return result;
    const root = this.traeEvents;
    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
    for (const file of entries) {
      if (!file.isFile() || !/^[a-f0-9]{64}\.json$/.test(file.name)) continue;
      const handle = await open(join(root, file.name), constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => undefined);
      if (!handle) continue;
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > 8192 || stat.mtimeMs < Date.now() - RECENT_MS) continue;
        const row = JSON.parse(await handle.readFile('utf8'));
        if (typeof row.session !== 'string' || !/^[\w-]{1,128}$/.test(row.session)
          || typeof row.cwd !== 'string' || !isAbsolute(row.cwd)
          || (row.status !== 'working' && row.status !== 'idle')) continue;
        // 项目文件夹改名或删除后，旧事件仍指向老路径：不建一个已经不存在的房间。
        if (!existsSync(row.cwd)) continue;
        result.set(row.session, { cwd: row.cwd, updatedAt: stat.mtimeMs, status: row.status });
      } catch { /* 忽略无效的监控元数据。 */ }
      finally { await handle.close(); }
    }
    return result;
  }

  private async traeSessions() {
    const sessions = new Map<string, string>();
    if (!this.workspaceStorage) return sessions;
    const folders = new Map<string, string>();
    for (const entry of await readdir(this.workspaceStorage, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        const { folder } = JSON.parse(await readFile(join(this.workspaceStorage, entry.name, 'workspace.json'), 'utf8'));
        const cwd = fileURLToPath(folder);
        // 与 watcher.ts 的 encodeCwd 一致：所有非字母数字字符变成 "-"。
        folders.set(cwd.replace(/[^a-zA-Z0-9]/g, '-'), cwd);
      } catch { /* 只有带明确本地文件夹的工作区条目才算。 */ }
    }
    const projects = join(this.root, 'memory', 'projects');
    const cutoff = Date.now() - RECENT_MS;
    for (const project of await readdir(projects, { withFileTypes: true })) {
      if (!project.isDirectory()) continue;
      const match = /^(.*)--p2-[a-f0-9]+$/i.exec(project.name);
      const cwd = match && folders.get(match[1]);
      // workspace.json 里可能留着已改名/删除的旧目录：跳过，别在办公室里造一个不存在的项目。
      if (!cwd || !existsSync(cwd)) continue;
      const dir = join(projects, project.name);
      for (const day of await readdir(dir, { withFileTypes: true })) {
        if (!day.isDirectory() || !/^\d{8}$/.test(day.name)) continue;
        const dayDir = join(dir, day.name);
        for (const file of await readdir(dayDir, { withFileTypes: true })) {
          const id = /^session_memory_([a-f0-9]+)\.jsonl$/i.exec(file.name)?.[1];
          if (!id || !file.isFile()) continue;
          const handle = await open(join(dayDir, file.name), constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => undefined);
          if (!handle) continue;
          try {
            const info = await handle.stat();
            if (info.isFile() && info.size && info.mtimeMs >= cutoff) {
              sessions.set(id, cwd);
              this.nextTranscripts.set(id, join(dayDir, file.name));
            }
          } finally { await handle.close(); }
        }
      }
    }
    return sessions;
  }

  private async recentSessions() {
    const sessions = new Map<string, string>();
    const root = join(this.root, 'projects');
    const cutoff = Date.now() - RECENT_MS;
    for (const project of await readdir(root, { withFileTypes: true })) {
      if (!project.isDirectory()) continue;
      const dir = join(root, project.name);
      for (const file of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const sessionId = SESSION_FILE.exec(file.name)?.[1];
        if (!sessionId || !file.isFile()) continue;
        const handle = await open(join(dir, file.name), constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => undefined);
        if (!handle) continue;
        try {
          const info = await handle.stat();
          if (!info.isFile() || info.mtimeMs < cutoff) continue;
          const chunk = Buffer.alloc(64 * 1024);
          const { bytesRead } = await handle.read(chunk, 0, chunk.length, 0);
          for (const line of chunk.toString('utf8', 0, bytesRead).split('\n')) {
            try {
              const row = JSON.parse(line);
              if (row?.sessionId === sessionId && typeof row.cwd === 'string' && isAbsolute(row.cwd)) {
                sessions.set(sessionId, row.cwd);
                this.nextTranscripts.set(sessionId, join(dir, file.name));
                break;
              }
            } catch { /* 不完整的行 */ }
          }
        } finally { await handle.close(); }
      }
    }
    return sessions;
  }
}
