// 已在终端中应答的请求：Claude Code 在运行 hook 的同时也会显示权限对话框，当你在终端里应答时，
// 它并不会结束 hook（hook 会继续等到超时）。为了让请求从办公室消失，注册表在 transcript
// 末尾查找该请求的工具调用（hook 拿不到 tool_use 的 id，所以按名称 + 参数签名
// 的组合查找），并等待它的 tool_result：批准（工具已运行）或拒绝（错误
// 结果）。
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

/** 每次检查时从 transcript 末尾读取的字节数。 */
export const SCAN_TAIL_BYTES = 512 * 1024;
/** 早于此时间（请求之前）的调用不作为候选：它们属于更早的轮次。 */
export const MAX_CALL_AGE_MS = 10 * 60_000;
/** 签名中文本的截断长度（hook 在发送前也会截断长参数）。 */
const SIG_TEXT_MAX = 2_000;

type Rec = Record<string, unknown>;

function rec(v: unknown): Rec | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined;
}

function cut(v: unknown): unknown {
  if (typeof v === 'string') return v.length > SIG_TEXT_MAX ? v.slice(0, SIG_TEXT_MAX) : v;
  if (Array.isArray(v)) return v.map(cut);
  const r = rec(v);
  if (!r) return v;
  const out: Rec = {};
  for (const k of Object.keys(r).sort()) out[k] = cut(r[k]);
  return out;
}

/**
 * 工具调用的签名，对 hook 的 `tool_input` 与 transcript 中 tool_use 的 `input` 保持一致。
 * 已知的工具只用主要参数（Claude Code 在调用 hook 之前可能补全可选字段）；
 * 其余工具使用全部参数（键已排序，文本已截断），因此两种来源
 * 得到的签名相同。
 */
export function callSignature(tool: string, input: unknown): string {
  const r = rec(input) ?? {};
  const s = (k: string) => (typeof r[k] === 'string' ? (cut(r[k]) as string) : '');
  switch (tool) {
    case 'Bash':
      return `Bash|${s('command')}`;
    case 'Read':
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
    case 'LS':
      return `${tool}|${s('file_path') || s('notebook_path') || s('path')}`;
    case 'WebFetch':
      return `WebFetch|${s('url')}`;
    case 'WebSearch':
      return `WebSearch|${s('query')}`;
    case 'Glob':
    case 'Grep':
      return `${tool}|${s('pattern')}|${s('path')}`;
    default:
      return `${tool}|${JSON.stringify(cut(r))}`;
  }
}

/** 读取文件末尾的 `bytes` 个字节（第一行可能被截断，因此丢弃）。 */
function readTail(path: string, bytes: number): string[] {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const len = size - start;
    if (len <= 0) return [];
    const buf = Buffer.alloc(len);
    let read = 0;
    while (read < len) {
      const n = readSync(fd, buf, read, len - read, start + read);
      if (n <= 0) break;
      read += n;
    }
    const lines = buf.subarray(0, read).toString('utf8').split('\n');
    if (start > 0) lines.shift();
    return lines;
  } finally {
    closeSync(fd);
  }
}

export interface CallScan {
  /** 在 transcript 中找到的请求对应调用（匹配且尚无结果的最近一次）。 */
  toolUseId?: string;
  /** 该调用已有 tool_result：请求已被应答（在终端中，或会话未等它而继续了）。 */
  answered: boolean;
}

/**
 * 在 transcript 末尾查找该请求对应的调用。给了 `knownId`（此前已找到）时，只检查结果是否
 * 已到达。没有它时，选择名称与签名相同、尚无结果且不早于请求太多时间的
 * 最近一次调用。文件不可读：抛出异常（调用方会忽略）。
 */
export function scanToolCall(
  path: string,
  q: { tool: string; signature: string; knownId?: string; createdAt: number },
  tailBytes = SCAN_TAIL_BYTES,
): CallScan {
  const calls: Array<{ id: string; at: number }> = [];
  const results = new Set<string>();
  for (const line of readTail(path, tailBytes)) {
    // 在 JSON.parse 之前做廉价过滤：只关心含 tool_use 或 tool_result 的行。
    if (!line.includes('"tool_use"') && !line.includes('"tool_result"')) continue;
    let j: Rec | undefined;
    try {
      j = rec(JSON.parse(line));
    } catch {
      continue;
    }
    const content = rec(j?.message)?.content;
    if (!Array.isArray(content)) continue;
    const at = typeof j?.timestamp === 'string' ? Date.parse(j.timestamp) : Number.NaN;
    for (const raw of content) {
      const b = rec(raw);
      if (!b) continue;
      if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') results.add(b.tool_use_id);
      else if (b.type === 'tool_use' && typeof b.id === 'string' && !q.knownId && b.name === q.tool && callSignature(q.tool, b.input) === q.signature) {
        calls.push({ id: b.id, at });
      }
    }
  }
  if (q.knownId) return { toolUseId: q.knownId, answered: results.has(q.knownId) };
  for (let i = calls.length - 1; i >= 0; i--) {
    const c = calls[i];
    if (results.has(c.id)) continue;
    if (Number.isFinite(c.at) && c.at < q.createdAt - MAX_CALL_AGE_MS) break;
    return { toolUseId: c.id, answered: false };
  }
  return { answered: false };
}
