// 用量来源 'statusline'：<usageDir>/<账号>.json 文件，由 scripts/statusline-tap.mjs 根据
// Claude Code 自己发送给 statusline 命令的 JSON（字段 rate_limits）写入，或由
// Claude Code 的 mod（mod/officecrew，来自 `$.session.usage()`）以相同格式写入。
// 不读取凭据，也不调用任何 API：只是小文件，每约 5 秒重读一次。
//
// 格式（tap 只写入这些；mod 会额外加上 "source": "mod"，它成为 AccountUsage.via）：
//   {"accountId": ".claude-conta2", "configDir": "/Users/x/.claude-conta2", "fetchedAt": 1790000000000,
//    "five_hour": {"utilization": 42, "resets_at": 1790003600}, "seven_day": {"utilization": 15, "resets_at": 1790500000}}
// `resets_at` 以秒为单位（与 Claude Code 发送的一致）；`fetchedAt` 为毫秒。
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { AccountUsage } from '../../shared/types';
import { toEpochMs, usageFromWindows } from './usage';

/** 大于此大小的文件不属于 tap（tap 只写约 250 字节）：忽略。 */
const MAX_FILE_BYTES = 64 * 1024;

export interface StatuslineUsage {
  /** 来源文件（用于诊断）。 */
  file: string;
  accountId?: string;
  configDir?: string;
  usage: AccountUsage;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/**
 * 解析 tap 文件的内容。缺少 `fetchedAt` 时使用 `mtimeMs`；
 * 未来时间（时钟不同）会被限制为 `now`。
 */
export function parseStatuslineFile(raw: string, file: string, now: number, mtimeMs?: number): StatuslineUsage | undefined {
  let j: unknown;
  try {
    j = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return undefined;
  const r = j as Record<string, unknown>;
  const fetched = toEpochMs(r.fetchedAt) ?? (mtimeMs !== undefined ? Math.round(mtimeMs) : undefined);
  if (fetched === undefined) return undefined;
  const usage = usageFromWindows({ five_hour: r.five_hour, seven_day: r.seven_day }, 'statusline', Math.min(now, fetched));
  if (!usage) return undefined;
  usage.via = r.source === 'mod' ? 'mod' : 'tap';
  const out: StatuslineUsage = { file, usage };
  const accountId = str(r.accountId);
  const configDir = str(r.configDir);
  if (accountId) out.accountId = accountId;
  if (configDir) out.configDir = configDir;
  return out;
}

/** 读取 <dir> 下的 *.json，按文件缓存（只重新解析大小或时间变化的文件）。 */
export class StatuslineUsageReader {
  private cache = new Map<string, { size: number; mtimeMs: number; parsed?: StatuslineUsage }>();

  constructor(readonly dir: string) {}

  read(now: number): StatuslineUsage[] {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      // 目录尚不存在（未安装 tap，或安装后还没有任何会话）。
      this.cache.clear();
      return [];
    }
    const seen = new Set<string>();
    const out: StatuslineUsage[] = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const path = join(this.dir, name);
      let size: number;
      let mtimeMs: number;
      try {
        const st = statSync(path);
        if (!st.isFile()) continue;
        size = st.size;
        mtimeMs = st.mtimeMs;
      } catch {
        continue;
      }
      seen.add(path);
      const cached = this.cache.get(path);
      if (cached && cached.size === size && cached.mtimeMs === mtimeMs) {
        if (cached.parsed) out.push(cached.parsed);
        continue;
      }
      if (size > MAX_FILE_BYTES) {
        this.cache.set(path, { size, mtimeMs }); // 太大：既不属于 tap 也不属于 mod
        continue;
      }
      let parsed: StatuslineUsage | undefined;
      try {
        parsed = parseStatuslineFile(readFileSync(path, 'utf8'), path, now, mtimeMs);
      } catch {
        parsed = undefined; // 在 stat 与读取之间消失了
      }
      if (parsed) {
        this.cache.set(path, { size, mtimeMs, parsed });
        out.push(parsed);
        continue;
      }
      // 空文件、半个 JSON 或不可读：mod 用 $.fs.write 写入，它并非原子操作（tap 采用 tmp +
      // rename），因此可能读到写到一半的文件。此时沿用该文件最后一条有效记录，
      // 新签名不进入缓存：下一轮会重新读取该文件（只有几十字节）。
      if (cached?.parsed) out.push(cached.parsed);
    }
    for (const path of [...this.cache.keys()]) if (!seen.has(path)) this.cache.delete(path);
    return out;
  }
}
