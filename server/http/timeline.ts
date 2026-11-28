// 延时回放路由（时间线由 history/timeline.ts 录制）：
//   GET /api/timeline/days    -> {recording, days: [{day, bytes, from, to}]}（从最新到最旧）
//   GET /api/timeline/:dia    -> 当天的文件（JSONL，格式见 shared/timeline.ts），客户端接受时用 gzip
// 与 /api/snapshot 的暴露程度相同（活动摘要）：任何 bind 都可用，没有终端的本地开关。
// 日期只接受合法日期的 AAAA-MM-DD 格式：文件路径中绝不拼接来自 URL 的文本（不允许 ".."、
// 斜杠或异常字节）。
import { createReadStream, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream';
import { createGzip } from 'node:zlib';
import { listTimelineDays, timelineFile } from '../history/timeline';
import { sendJson } from './app';
import { tr } from '../../shared/i18n';

const DAYS_PATH = '/api/timeline/days';
const DAY_ROUTE = /^\/api\/timeline\/([^/]+)$/;

export interface TimelineRoutesOptions {
  /** 文件的目录（<dataDir>/timeline）。 */
  dir: string;
  /** 服务器正在录制（OFFICECREW_TIMELINE 没有关闭它）。 */
  recording: boolean;
}

/** 返回一个处理 /api/timeline/* 的 handler，其余请求返回 false。 */
export function createTimelineHandler(opts: TimelineRoutesOptions): (req: IncomingMessage, res: ServerResponse, url: URL) => boolean {
  return (req, res, url) => {
    const path = url.pathname;
    if (path !== '/api/timeline' && !path.startsWith('/api/timeline/')) return false;
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('Allow', 'GET');
      sendJson(res, 405, { error: tr('método não permitido') });
      return true;
    }
    if (path === DAYS_PATH) {
      sendJson(res, 200, { recording: opts.recording, days: listTimelineDays(opts.dir) });
      return true;
    }
    const m = DAY_ROUTE.exec(path);
    let day = '';
    try {
      day = m ? decodeURIComponent(m[1]) : '';
    } catch {
      day = '';
    }
    const file = timelineFile(opts.dir, day);
    if (!file) {
      sendJson(res, 400, { error: tr('dia inválido: use AAAA-MM-DD') });
      return true;
    }
    let size: number;
    try {
      const st = statSync(file);
      if (!st.isFile()) throw new Error(tr('não é arquivo'));
      size = st.size;
    } catch {
      sendJson(res, 404, { error: tr('nada gravado neste dia') });
      return true;
    }
    sendDay(req, res, file, size, method === 'HEAD');
    return true;
  };
}

/** 传输文件直到此刻看到的大小（仍在写入的剩余部分留到下一次）。 */
function sendDay(req: IncomingMessage, res: ServerResponse, file: string, size: number, head: boolean): void {
  const gzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] ?? ''));
  const headers: Record<string, string | number> = {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    Vary: 'Accept-Encoding',
  };
  if (gzip) headers['Content-Encoding'] = 'gzip';
  else headers['Content-Length'] = size;
  res.writeHead(200, headers);
  if (head || size === 0) {
    if (gzip && !head) createGzip().end().pipe(res);
    else res.end();
    return;
  }
  const src = createReadStream(file, { start: 0, end: size - 1 });
  const done = (err: NodeJS.ErrnoException | null) => {
    if (err && !res.writableEnded) res.destroy();
  };
  if (gzip) pipeline(src, createGzip(), res, done);
  else pipeline(src, res, done);
}
