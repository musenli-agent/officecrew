// Cursor 的终端历史：~/.cursor/projects/<slug>/agent-transcripts/<uuid>/<uuid>.jsonl
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import type { RecentSession } from '../../shared/types';
import { HISTORY_LIMIT } from './history';
import { defaultHistoryRange, inHistoryRange, type HistoryRange } from './history-range';
import type { HistoryProvider, HistoryResolveResult } from './source';
import { createDesktopTerminalParser } from './desktop-terminal';
import { cursorSessions, decodeCursorProjectSlug } from './cursor-sessions';
import { tr } from '../../shared/i18n';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export class CursorHistory implements HistoryProvider {
  readonly provider = 'cursor' as const;

  constructor(
    private readonly opts: {
      root: string;
      account: () => string;
      openAgentOf: (account: string, sessionId: string) => string | undefined;
      now?: () => number;
      home?: string;
      limit?: number;
    },
  ) {}

  hasAccount(account: string): boolean {
    return account === this.opts.account();
  }

  async list(range?: HistoryRange): Promise<RecentSession[]> {
    const now = this.opts.now?.() ?? Date.now();
    const window = range ?? defaultHistoryRange(now);
    const found = await cursorSessions(this.opts.root, window.since, this.opts.home ?? homedir());
    const out: RecentSession[] = [];
    for (const s of found.values()) {
      if (!inHistoryRange(s.updatedAt, window)) continue;
      const account = this.opts.account();
      const agentId = this.opts.openAgentOf(account, s.id);
      const row: RecentSession = {
        account,
        provider: 'cursor',
        sessionId: s.id,
        project: s.cwd,
        projectDir: s.cwd,
        lastAt: s.updatedAt,
        size: s.size,
        open: !!agentId,
      };
      if (s.title) row.title = s.title;
      if (agentId) row.agentId = agentId;
      out.push(row);
    }
    return out.sort((a, b) => b.lastAt - a.lastAt).slice(0, this.opts.limit ?? HISTORY_LIMIT);
  }

  resolve(account: string, sessionId: string): HistoryResolveResult {
    if (!UUID.test(sessionId)) return { status: 400, error: tr('会话 ID 无效') };
    if (!this.hasAccount(account)) return { status: 404, error: tr('未知账号｜conta desconhecida') };
    const projects = join(this.opts.root, 'projects');
    let root: string;
    try {
      root = realpathSync(projects);
    } catch {
      return { status: 404, error: tr('未找到会话') };
    }
    let slugs: string[];
    try {
      slugs = readdirSync(projects);
    } catch {
      return { status: 404, error: tr('未找到会话') };
    }
    for (const slug of slugs) {
      const candidate = join(projects, slug, 'agent-transcripts', sessionId, `${sessionId}.jsonl`);
      if (!existsSync(candidate)) continue;
      try {
        const real = realpathSync(candidate);
        if (!real.startsWith(root + sep) || !statSync(real).isFile()) continue;
        if (!decodeCursorProjectSlug(slug, this.opts.home ?? homedir())) continue;
        return { path: real, createParser: () => createDesktopTerminalParser('cursor') };
      } catch {
        /* desapareceu */
      }
    }
    return { status: 404, error: tr('未找到会话') };
  }
}
