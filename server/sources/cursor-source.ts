import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { AccountsService } from '../accounts/service';
import { IDLE_LEAVE_MS, type Office } from '../model/office';
import type { Activity } from '../../shared/types';
import type { AgentSource } from './source';
import { createDesktopTerminalParser } from './desktop-terminal';
import type { TerminalParser } from './terminal';
import { cursorSessions, type CursorSession } from './cursor-sessions';
import { truncate } from '../../shared/activity';

const DESKTOP_ACTIVE_MS = 2 * 60_000;

const ACCOUNT = { id: '.cursor', name: 'Cursor', short: 'R', color: '#7c8cff' } as const;

function fnv(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16);
}

function titleActivity(session: CursorSession): Activity[] {
  if (!session.title) return [];
  return [
    {
      id: `${session.id}#cursor:${fnv(session.title)}`,
      kind: 'prompt',
      icon: '📨',
      text: truncate(session.title, 46),
      detail: truncate(session.title, 300),
      at: session.updatedAt,
    },
  ];
}

export class CursorSource implements AgentSource {
  readonly provider = 'cursor' as const;
  private visible = new Map<string, true>();
  private transcripts = new Map<string, string>();
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private ok = true;
  private accountId = ACCOUNT.id;

  constructor(
    private root: string,
    private accounts: AccountsService,
    private office: Office,
    private home = homedir(),
  ) {}

  async start(): Promise<void> {
    this.stopped = false;
    const entries = this.accounts.setProviderAccounts('cursor', [{ dir: this.root, detected: { ...ACCOUNT, configDir: this.root } }]);
    this.accountId = entries[0]?.id ?? ACCOUNT.id;
    this.office.beginBoot();
    try {
      await this.poll();
    } finally {
      this.office.endBoot();
    }
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  sources() {
    return [{ provider: this.provider, path: this.root, label: this.accountId, sessions: this.visible.size, ok: this.ok }];
  }

  transcriptPathOf(agentId: string): string | undefined {
    const sessionId = this.sessionOf(agentId);
    return sessionId ? this.transcripts.get(sessionId) : undefined;
  }

  terminalParser(agentId: string): TerminalParser | undefined {
    return this.sessionOf(agentId) ? createDesktopTerminalParser('cursor') : undefined;
  }

  private sessionOf(agentId: string): string | undefined {
    const prefix = `${this.accountId}:`;
    return agentId.startsWith(prefix) ? agentId.slice(prefix.length) : undefined;
  }

  private async poll(): Promise<void> {
    try {
      const now = Date.now();
      const sessions = await cursorSessions(this.root, now - IDLE_LEAVE_MS, this.home);
      const next = new Map<string, true>();
      const nextFiles = new Map<string, string>();
      for (const session of sessions.values()) {
        const id = `${this.accountId}:${session.id}`;
        next.set(session.id, true);
        nextFiles.set(session.id, session.path);
        const status = now - session.updatedAt < DESKTOP_ACTIVE_MS ? 'working' : 'idle';
        if (this.visible.has(session.id)) this.office.setStatus(id, status);
        else {
          this.office.addMain({
            id,
            sessionId: session.id,
            cwd: session.cwd,
            provider: this.provider,
            account: this.accountId,
            role: session.title || ACCOUNT.name,
            startedAt: session.updatedAt,
            status,
          });
        }
        for (const activity of titleActivity(session)) this.office.addActivity(id, activity, false);
      }
      for (const sessionId of this.visible.keys()) {
        if (!next.has(sessionId)) this.office.closeMain(`${this.accountId}:${sessionId}`);
      }
      this.visible = next;
      this.transcripts = nextFiles;
      this.ok = true;
    } catch {
      this.ok = false;
    } finally {
      if (!this.stopped) this.timer = setTimeout(() => void this.poll(), 5000);
    }
  }
}

export function discoverCursorDir(env: NodeJS.ProcessEnv = process.env, home = env.HOME || env.USERPROFILE || homedir()): string | undefined {
  const raw = env.OFFICECREW_CURSOR_DIR?.trim();
  const root = raw || join(home, '.cursor');
  return existsSync(join(root, 'projects')) ? root : undefined;
}
