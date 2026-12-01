// 终端历史（/api/sessions/* 路由）：
//   GET /api/sessions/recent                       -> RecentSessionsResponse（最近 7 天的会话）
//   GET /api/sessions/:conta/:sessionId/terminal   -> SSE，协议与 agent 终端相同
// 与终端相同的开关（ServerConfig.terminal + 本地 Host），因为它们会暴露标题和对话。账号必须
// 是已知账号之一，id 必须是 UUID 格式，transcript 必须位于账号目录之内（每个工具各自校验：
// Claude Code 用 sources/history.ts）：绝不允许 path traversal。
// 负责列出和解析的是 HistorySet（sources/source.ts），它汇总所有工具的历史。
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RecentSessionsResponse } from '../../shared/types';
import { errMsg, log } from '../log';
import { HISTORY_LIMIT } from '../sources/history';
import { isoDate, parseHistoryRange } from '../sources/history-range';
import type { SessionLookup } from '../sources/source';
import { sendJson } from './app';
import { isLoopbackHost } from './guard';
import type { TerminalStreams } from './terminal';
import { tr } from '../../shared/i18n';

export interface SessionRoutesDeps {
  /** 缺失 = 功能关闭（没有本地 bind）。 */
  history?: SessionLookup;
  /** 缺失 = 终端已关闭。 */
  terminals?: TerminalStreams;
  /** 远程端口（http/remote.ts）：API 已经做出的决定；缺失 = 沿用本地 Host 开关。 */
  trusted?: boolean;
  /** `/api/sessions/recent` 的查询串（`?from=&to=` 或 `?days=`）。 */
  search?: string;
}

const RECENT_ROUTE = '/api/sessions/recent';
/** GET /api/sessions/:conta/:sessionId/terminal（各段不含 '/'；%2F 只有解码后才会出现）。 */
const TERMINAL_ROUTE = /^\/api\/sessions\/([^/]+)\/([^/]+)\/terminal$/;

/** 开关为什么拒绝请求（undefined = 放行）：与 agent 终端相同的文案。 */
export function sessionsLockError(enabled: boolean, host: string | undefined, trusted?: boolean): string | undefined {
  if (!enabled) return tr('终端已禁用：仅当 OfficeCrew 只能从本机访问时可用');
  if (trusted === false) return tr('不允许远程访问（详见 OFFICECREW_REMOTE_ALLOW）');
  if (trusted === undefined && !isLoopbackHost(host)) return tr('仅可从运行 OfficeCrew 的电脑打开终端（http://localhost 或 http://127.0.0.1）');
  return undefined;
}

function decode(segment: string): string | undefined {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

/** 处理 /api/sessions/*（该路由已在 http/app.ts 中按前缀识别）。 */
export function handleSessionsRoute(req: IncomingMessage, res: ServerResponse, path: string, deps: SessionRoutesDeps): void {
  const method = req.method ?? 'GET';
  const terminalMatch = TERMINAL_ROUTE.exec(path);
  const recent = path === RECENT_ROUTE;
  if (!recent && !terminalMatch) return sendJson(res, 404, { error: tr('未知路由') });
  if (method !== 'GET' && !(recent && method === 'HEAD')) {
    res.setHeader('Allow', recent ? 'GET, HEAD' : 'GET');
    return sendJson(res, 405, { error: tr('不允许此方法') });
  }
  const { history, terminals } = deps;
  const locked = sessionsLockError(!!history && !!terminals, req.headers.host, deps.trusted);
  if (locked || !history || !terminals) return sendJson(res, 403, { error: locked });

  if (recent) {
    const range = parseHistoryRange(deps.search, Date.now());
    history
      .list(range)
      .then((sessions) => {
        const body: RecentSessionsResponse = {
          sessions,
          days: range.days,
          limit: HISTORY_LIMIT,
          from: isoDate(range.since),
          to: isoDate(range.until),
        };
        sendJson(res, 200, body);
      })
      .catch((err) => {
        log.warnOnce(`history-list:${errMsg(err)}`, tr('会话历史：列出会话失败（{0}）。', [errMsg(err)]));
        if (!res.headersSent) sendJson(res, 500, { error: tr('无法列出会话') });
      });
    return;
  }

  const account = decode(terminalMatch![1]);
  const sessionId = decode(terminalMatch![2]);
  if (account === undefined || sessionId === undefined) return sendJson(res, 400, { error: tr('地址无效') });
  const found = history.resolve(account, sessionId);
  if ('error' in found) return sendJson(res, found.status, { error: found.error });
  terminals.attachSession(req, res, `session:${account}:${sessionId}`, found.path, found.createParser);
}
