// 简短日志，不含对话内容（绝不记录 prompt、回答或密钥）。

type Level = 'info' | 'warn' | 'error';

let quiet = false;

/** 静默日志输出（测试中使用）。 */
export function setQuiet(q: boolean): void {
  quiet = q;
}

function write(level: Level, msg: string): void {
  if (quiet) return;
  const line = `[officecrew] ${msg}`;
  if (level === 'info') console.log(line);
  else if (level === 'warn') console.warn(line);
  else console.error(line);
}

/** 简短的错误信息（不含调用栈），可安全写入日志。 */
export function errMsg(err: unknown): string {
  if (err && typeof err === 'object') {
    const e = err as { code?: unknown; message?: unknown };
    if (typeof e.code === 'string') return e.code;
    if (typeof e.message === 'string') return e.message.slice(0, 160);
  }
  return String(err).slice(0, 160);
}

const once = new Set<string>();

export const log = {
  info: (msg: string) => write('info', msg),
  warn: (msg: string) => write('warn', msg),
  error: (msg: string) => write('error', msg),
  /** 只记录 `key` 的首次出现（避免轮询时刷爆日志）。 */
  warnOnce: (key: string, msg: string) => {
    if (once.has(key)) return;
    once.add(key);
    write('warn', msg);
  },
  /** 允许 `key` 再次被记录（例如问题已经解决）。 */
  clearOnce: (key: string) => void once.delete(key),
};
