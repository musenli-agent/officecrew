// 通过办公室新建 agent。最理想的方式是自行运行：一个 Claude Code 后台会话
// （`claude --bg -n <nome> -- <pedido>`，在选定目录中），立刻开始，像任何会话一样出现在办公室中，
// 并通过 OfficeCrew 接收消息和权限请求（`claude attach <id>` 会在 Mac 的终端中打开）。
// Claude Code 只会在对它来说已经受信任的目录中这样做（信任提示已在终端中接受）；如果目录不
// 受信任，或者这里没有 `claude`，就退回链接 `claude://code/new?folder=<pasta>&q=<pedido>`
// （Finder 中“New Claude Code Session Here”用的那个），它会打开填好的新建会话界面：在那里按下
// Enter 后会话才开始。执行者必须位于应用所在的电脑上：
// - Node 模式：服务器本身；
// - Docker：主机辅助程序（scripts/codex-bridge.ts，npm run codex:bridge）在
//   POST /api/host/spawn/poll 取请求，核对目录，运行并在 POST /api/host/spawn/ack 确认。
// 附件（spawn/attachments.ts）：执行者把文件写入 ~/.officecrew/attachments/，并把路径放到请求末尾。
// 不用 shell（execFile），有超时，且请求放在 `--` 之后（绝不会变成选项或子命令）。
// 纯 Node 且无依赖：主机辅助程序也会导入它（通过 tsx）。
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { tr } from '../../shared/i18n';
import { attachmentsRoot, promptWithAttachments, writeAttachments, type Attachment, type AttachmentStore } from './attachments';

/** 请求的最大长度（整个链接要通过 `open` 的命令行传递）。 */
export const PROMPT_MAX = 8_000;
export const FOLDER_MAX = 1_024;
/** `open` 的超时。 */
export const OPEN_TIMEOUT_MS = 10_000;
/** `claude --bg` 的超时（它第一次会启动后台服务然后返回）。 */
export const CLI_TIMEOUT_MS = 30_000;
const NAME_MAX = 48;
/** 距离上一轮不超过这个时间，辅助程序就算在场。 */
export const HOST_PRESENCE_MS = 10_000;
/**
 * 已取走但未确认的请求算失败；没人取走的请求也一样。执行者可能耗时 `claude --bg` 加上 `open`
 * （CLI_TIMEOUT_MS + OPEN_TIMEOUT_MS）：“已取走”的超时覆盖两者并留有余量，页面等待的时间比两个
 * 超时之和更长（client/src/ui/spawn.ts），这样绝不会对仍在打开的东西说“未确认”。
 */
export const SENT_TIMEOUT_MS = CLI_TIMEOUT_MS + OPEN_TIMEOUT_MS + 10_000;
export const QUEUED_TIMEOUT_MS = 30_000;
/** 已完成的请求会为 GET 保留这么久。 */
export const KEEP_MS = 10 * 60_000;
const MAX_OPEN = 5;
const ERROR_MAX = 300;

export interface SpawnRequest {
  folder: string;
  prompt: string;
}

export type SpawnStatus = 'queued' | 'sent' | 'opened' | 'failed';

/** 打开方式：`cli` = 已经在后台运行；`app` = 应用界面已填好，等待在 Mac 上按 Enter。 */
export type SpawnHow = 'cli' | 'app';

export interface SpawnInfo {
  id: string;
  folder: string;
  status: SpawnStatus;
  error?: string;
  how?: SpawnHow;
  /** 尝试 `claude --bg` 之后 how 为 `app`：为什么没能自行运行。 */
  note?: string;
}

export type OpenResult = { ok: true } | { ok: false; error: string };
export type Opener = (url: string) => Promise<OpenResult>;
export type CliResult = { ok: true; id: string } | { ok: false; error: string };
/** 把请求作为 Claude Code 后台会话运行。 */
export type CliRunner = (req: SpawnRequest) => Promise<CliResult>;
export type LaunchResult = { ok: true; how: SpawnHow; note?: string } | { ok: false; error: string };

/** 校验 POST /api/spawn 的请求体；返回请求或拒绝的原因。 */
export function parseSpawn(raw: unknown): SpawnRequest | { error: string } {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const folder = typeof r.folder === 'string' ? r.folder.trim() : '';
  const prompt = typeof r.prompt === 'string' ? r.prompt.replace(/\s+$/, '') : '';
  if (!folder || folder.length > FOLDER_MAX || folder.includes('\0') || !(isAbsolute(folder) || /^[A-Za-z]:[\\/]/.test(folder))) {
    return { error: tr('escolha uma pasta (caminho absoluto, ex.: /Users/voce/projeto)') };
  }
  if (prompt.length > PROMPT_MAX || prompt.includes('\0')) return { error: tr('o pedido passa de {0} caracteres', [PROMPT_MAX]) };
  return { folder, prompt };
}

/** Claude 应用能识别的链接（claude://code/new；`q` = 已经写好的请求）。 */
export function spawnUrl(req: SpawnRequest): string {
  const q = new URLSearchParams();
  q.set('folder', req.folder);
  if (req.prompt.trim()) q.set('q', req.prompt);
  q.set('source', 'officecrew');
  return `claude://code/new?${q.toString().replace(/\+/g, '%20')}`;
}

/** 后台会话的名称："OfficeCrew: " + 请求第 1 行的开头。 */
export function sessionName(prompt: string): string {
  const line = prompt.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  const cut = line.length > NAME_MAX ? `${line.slice(0, NAME_MAX - 1)}…` : line;
  return cut ? `OfficeCrew: ${cut}` : 'OfficeCrew';
}

/** `claude` 的参数：请求放在 `--` 之后（"doctor" 或 "-x" 这样的请求仍然是请求）。 */
export function cliArgs(req: SpawnRequest): string[] {
  const args = ['--bg', '-n', sessionName(req.prompt)];
  return req.prompt.trim() ? [...args, '--', req.prompt] : args;
}

/** 在请求所在的目录中运行 `claude --bg`；返回它打印的短 id（"backgrounded · 7eacc670 · nome"）。 */
export function createCliRunner(bin: string, timeoutMs = CLI_TIMEOUT_MS): CliRunner {
  return (req) =>
    new Promise((ok) => {
      const child = execFile(bin, cliArgs(req), { cwd: req.folder, timeout: timeoutMs, windowsHide: true, encoding: 'utf8' }, (err, out, stderr) => {
        const id = /backgrounded\s*·\s*([\w-]+)/.exec(out ?? '')?.[1];
        if (!err && id) return ok({ ok: true, id });
        const line = [stderr, out, err?.message].map((t) => (t ?? '').split('\n').map((l) => l.trim()).find(Boolean)).find(Boolean);
        ok({ ok: false, error: (line ?? tr('o claude não começou a sessão')).slice(0, ERROR_MAX) });
      });
      child.stdin?.end();
    });
}

/** `claude --bg` 没能运行时要显示给界面的说明。 */
export function cliNote(error: string): string {
  return /not trusted/i.test(error)
    ? tr('a pasta ainda não é confiável para o Claude Code: rode `claude` nela uma vez no computador e aceite o aviso')
    : error;
}

/** 在后台运行；不行就打开填好的应用界面（并说明原因）。 */
export async function launch(req: SpawnRequest, open: Opener, cli?: CliRunner): Promise<LaunchResult> {
  let note: string | undefined;
  if (cli) {
    const r = await cli(req).catch((err: unknown) => ({ ok: false as const, error: String((err as Error)?.message ?? err) }));
    if (r.ok) return { ok: true, how: 'cli' };
    note = cliNote(r.error);
  }
  const o = await open(spawnUrl(req)).catch(() => ({ ok: false as const, error: tr('falhou ao abrir o app') }));
  if (!o.ok) return note ? { ok: false, error: tr('{0}; e o app não abriu ({1})', [note, o.error]).slice(0, ERROR_MAX) } : o;
  return note ? { ok: true, how: 'app', note } : { ok: true, how: 'app' };
}

/** 该目录在这台电脑上存在（辅助程序在打开前会核对；Docker 看不到宿主机的目录）。 */
export function folderProblem(folder: string, stat: (p: string) => { isDirectory(): boolean } = statSync): string | undefined {
  try {
    return stat(folder).isDirectory() ? undefined : tr('não é uma pasta');
  } catch {
    return tr('pasta não encontrada neste computador');
  }
}

/** 不用 shell 的 `open`/`xdg-open`/`start`。 */
export function createOpener(platform: NodeJS.Platform = process.platform, timeoutMs = OPEN_TIMEOUT_MS): Opener {
  const [bin, pre] = platform === 'darwin' ? ['open', []] : platform === 'win32' ? ['cmd', ['/c', 'start', '""']] : ['xdg-open', []];
  return (url) =>
    new Promise((ok) => {
      execFile(bin, [...pre, url], { timeout: timeoutMs, windowsHide: true, encoding: 'utf8' }, (err, _out, stderr) => {
        if (!err) return ok({ ok: true });
        const line = (stderr || err.message || '').split('\n').find((l) => l.trim()) ?? tr('falhou');
        ok({ ok: false, error: `${bin}: ${line.trim()}`.slice(0, ERROR_MAX) });
      });
    });
}

interface Entry {
  info: SpawnInfo;
  req: SpawnRequest;
  files: Attachment[];
  at: number;
}

/** 给主机辅助程序的一个请求，附件为 base64。 */
export interface PolledSpawn extends SpawnRequest {
  id: string;
  files: Array<{ name: string; type: string; data: string }>;
}

export interface SpawnServiceOptions {
  /** Node 模式：就在这里打开。缺失（Docker）：留在队列中等主机辅助程序。 */
  opener?: Opener;
  /** Node 模式：在退回应用之前先在后台运行（缺失 = 只用应用）。 */
  cli?: CliRunner;
  /** 直接模式打开前核对目录（默认：statSync）。 */
  folderProblem?: (folder: string) => string | undefined;
  /** 在请求之前上传的附件（POST /api/spawn/attachments）；缺失 = 请求没有附件。 */
  attachments?: AttachmentStore;
  /** 直接模式：写入附件并返回路径（默认：~/.officecrew/attachments/）。 */
  writeFiles?: (spawnId: string, files: readonly Attachment[]) => string[];
  now?: () => number;
  newId?: () => string;
}

export type SpawnSubmit = { spawn: SpawnInfo } | { error: 'invalid' | 'unavailable' | 'too-many'; reason: string };

export class SpawnService {
  private readonly entries = new Map<string, Entry>();
  private hostSeenAt = -Infinity;
  private readonly now: () => number;

  constructor(private readonly opts: SpawnServiceOptions = {}) {
    this.now = opts.now ?? Date.now;
  }

  /** 现在能否打开：直接模式，或主机辅助程序刚刚运行过。 */
  available(): boolean {
    return !!this.opts.opener || this.now() - this.hostSeenAt <= HOST_PRESENCE_MS;
  }

  mode(): 'direct' | 'host' {
    return this.opts.opener ? 'direct' : 'host';
  }

  submit(raw: unknown): SpawnSubmit {
    this.prune();
    const req = parseSpawn(raw);
    if ('error' in req) return { error: 'invalid', reason: req.error };
    if (!this.available()) {
      return { error: 'unavailable', reason: tr('o auxiliar do computador não está rodando: deixe npm run codex:bridge no ar (o OfficeCrew está no Docker)') };
    }
    let open = 0;
    for (const e of this.entries.values()) if (e.info.status === 'queued' || e.info.status === 'sent') open++;
    if (open >= MAX_OPEN) return { error: 'too-many', reason: tr('já há {0} agentes novos esperando para abrir', [MAX_OPEN]) };
    const ids = raw && typeof raw === 'object' ? (raw as { attachments?: unknown }).attachments : undefined;
    let files: Attachment[] = [];
    if (ids !== undefined && !(Array.isArray(ids) && !ids.length)) {
      if (!this.opts.attachments) return { error: 'invalid', reason: tr('anexos desligados') };
      const taken = this.opts.attachments.take(ids);
      if ('error' in taken) return { error: 'invalid', reason: taken.error };
      files = taken;
    }
    const info: SpawnInfo = { id: this.opts.newId?.() ?? randomUUID(), folder: req.folder, status: 'queued' };
    const entry: Entry = { info, req, files, at: this.now() };
    this.entries.set(info.id, entry);
    if (this.opts.opener) void this.openDirect(entry, this.opts.opener);
    return { spawn: { ...info } };
  }

  get(id: string): SpawnInfo | undefined {
    this.prune();
    const e = this.entries.get(id);
    return e && { ...e.info };
  }

  /** 辅助程序的一轮：标记在场并交付队列中的请求（由它来拼链接：不打开外部来的链接）。 */
  poll(): PolledSpawn[] {
    this.hostSeenAt = this.now();
    this.prune();
    const out: PolledSpawn[] = [];
    for (const e of this.entries.values()) {
      if (e.info.status !== 'queued') continue;
      e.info.status = 'sent';
      e.at = this.now();
      const files = e.files.map((f) => ({ name: f.name, type: f.type, data: f.data.toString('base64') }));
      this.dropFiles(e);
      out.push({ id: e.info.id, folder: e.req.folder, prompt: e.req.prompt, files });
    }
    return out;
  }

  ack(raw: unknown): void {
    this.hostSeenAt = this.now();
    const list = raw && typeof raw === 'object' && Array.isArray((raw as { results?: unknown }).results) ? (raw as { results: unknown[] }).results : [];
    for (const r of list) {
      const x = r && typeof r === 'object' ? (r as Record<string, unknown>) : {};
      const e = typeof x.id === 'string' ? this.entries.get(x.id) : undefined;
      if (!e || e.info.status !== 'sent') continue;
      const how: SpawnHow = x.how === 'cli' ? 'cli' : 'app';
      const note = typeof x.note === 'string' && x.note ? x.note.slice(0, ERROR_MAX) : undefined;
      this.resolve(
        e,
        x.ok === true ? { ok: true, how, ...(note ? { note } : {}) } : { ok: false, error: typeof x.error === 'string' && x.error ? x.error.slice(0, ERROR_MAX) : tr('o auxiliar não abriu o app') },
      );
    }
  }

  private async openDirect(e: Entry, opener: Opener): Promise<void> {
    e.info.status = 'sent';
    const problem = (this.opts.folderProblem ?? folderProblem)(e.req.folder);
    if (problem) return this.resolve(e, { ok: false, error: problem });
    let paths: string[];
    try {
      paths = (this.opts.writeFiles ?? ((id, files) => writeAttachments(attachmentsRoot(), id, files)))(e.info.id, e.files);
    } catch (err) {
      return this.resolve(e, { ok: false, error: tr('não deu para gravar os anexos ({0})', [(err as Error).message]).slice(0, ERROR_MAX) });
    } finally {
      this.dropFiles(e);
    }
    const req = { folder: e.req.folder, prompt: promptWithAttachments(e.req.prompt, paths) };
    this.resolve(e, await launch(req, opener, this.opts.cli));
  }

  /** 该请求的附件从内存中移除（也释放 AttachmentStore 的名额）。 */
  private dropFiles(e: Entry): void {
    this.opts.attachments?.release(e.files.reduce((n, f) => n + f.data.length, 0));
    e.files = [];
  }

  private resolve(e: Entry, r: OpenResult | LaunchResult): void {
    this.dropFiles(e);
    e.info.status = r.ok ? 'opened' : 'failed';
    if (!r.ok) e.info.error = r.error;
    else if ('how' in r) {
      e.info.how = r.how;
      if (r.note) e.info.note = r.note;
    }
    e.at = this.now();
  }

  private prune(): void {
    const now = this.now();
    for (const [id, e] of this.entries) {
      const age = now - e.at;
      if (e.info.status === 'queued' && age > QUEUED_TIMEOUT_MS) this.resolve(e, { ok: false, error: tr('o auxiliar do computador não buscou o pedido') });
      else if (e.info.status === 'sent' && age > SENT_TIMEOUT_MS) this.resolve(e, { ok: false, error: tr('o auxiliar do computador não confirmou') });
      else if ((e.info.status === 'opened' || e.info.status === 'failed') && age > KEEP_MS) this.entries.delete(id);
    }
  }
}
