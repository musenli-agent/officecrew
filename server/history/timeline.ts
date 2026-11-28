// 办公室时间线（timelapse）的录制器。写入 <dataDir>/timeline/AAAA-MM-DD.jsonl
// （本地日期；格式见 shared/timeline.ts）：约每 5 分钟以及跨天时写一个 keyframe，并且在每次
// 播放器会绘制的内容发生变化的新 snapshot 时写一个 delta（每秒最多一个）。
// 只保存 /api/snapshot 已经暴露的摘要（遮掩后的活动）：不涉及 transcript。
//
// 限制：当天超过约 20 MB 后降低频率（每 15 秒一个 delta，每 15 分钟一个 keyframe）；超过
// 约 30 MB 后停止，直到跨天。保留：最近 7 天（更早的会被删除）。
// 磁盘故障绝不会让服务器倒下：录制器在日志中警告一次，等 1 分钟后重试
// （并写一个 keyframe，因为这段时间的 delta 已经丢失）。
import { appendFileSync, closeSync, mkdirSync, openSync, readdirSync, readSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { OfficeSnapshot } from '../../shared/types';
import { compactSnapshot, dayKey, diffFrames, isDayKey, isDemoId, keyframeOf, shiftDay, type TimelineFrame, type TimelineRecord } from '../../shared/timeline';
import { errMsg, log } from '../log';
import { tr } from '../../shared/i18n';

/** OFFICECREW_DATA_DIR 中的目录。 */
export const TIMELINE_DIR = 'timeline';
export const KEYFRAME_MS = 5 * 60_000;
export const THROTTLE_MS = 1_000;
/** 超过此值（当天的字节数）后降低写入频率。 */
export const SOFT_LIMIT_BYTES = 20 * 1024 * 1024;
/** 超过此值后停止写入，直到跨天。 */
export const HARD_LIMIT_BYTES = 30 * 1024 * 1024;
export const SLOW_THROTTLE_MS = 15_000;
export const SLOW_KEYFRAME_MS = 15 * 60_000;
export const RETENTION_DAYS = 7;
export const RETRY_MS = 60_000;
const TICK_MS = 500;

const FILE_RE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

export interface TimelineRecorderOptions {
  /** 文件的目录（<dataDir>/timeline）。 */
  dir: string;
  now?: () => number;
  /** 哪些属于演示模式（以 `demo: true` 记录）。默认：id 以 "demo:" 开头。 */
  isDemo?: (id: string) => boolean;
  keyframeMs?: number;
  throttleMs?: number;
  softBytes?: number;
  hardBytes?: number;
  slowThrottleMs?: number;
  slowKeyframeMs?: number;
  /** 保留的天数（含今天）；0 或 Infinity = 永不删除。 */
  retentionDays?: number;
  retryMs?: number;
}

/** 当天文件的路径，只接受合法的 AAAA-MM-DD 键（绝不用自由文本拼接路径）。 */
export function timelineFile(dir: string, day: string): string | null {
  return isDayKey(day) ? join(dir, `${day}.jsonl`) : null;
}

export class TimelineRecorder {
  private readonly dir: string;
  private readonly now: () => number;
  private readonly isDemo: (id: string) => boolean;
  private readonly keyframeMs: number;
  private readonly throttleMs: number;
  private readonly softBytes: number;
  private readonly hardBytes: number;
  private readonly slowThrottleMs: number;
  private readonly slowKeyframeMs: number;
  private readonly retentionDays: number;
  private readonly retryMs: number;

  /** 最后收到的状态。 */
  private latest: TimelineFrame | null = null;
  /** 文件根据最后一行已写内容重建出的状态。 */
  private written: TimelineFrame | null = null;
  private day: string | null = null;
  private file = '';
  private bytes = 0;
  private lastKeyAt = 0;
  private lastDeltaAt = 0;
  private pending = false;
  private needKeyframe = true;
  private booted = false;
  /** 当天已达到上限：跨天之前不再写入。 */
  private limited = false;
  private failedAt: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: TimelineRecorderOptions) {
    this.dir = opts.dir;
    this.now = opts.now ?? Date.now;
    this.isDemo = opts.isDemo ?? isDemoId;
    this.keyframeMs = opts.keyframeMs ?? KEYFRAME_MS;
    this.throttleMs = opts.throttleMs ?? THROTTLE_MS;
    this.softBytes = opts.softBytes ?? SOFT_LIMIT_BYTES;
    this.hardBytes = opts.hardBytes ?? HARD_LIMIT_BYTES;
    this.slowThrottleMs = opts.slowThrottleMs ?? SLOW_THROTTLE_MS;
    this.slowKeyframeMs = opts.slowKeyframeMs ?? SLOW_KEYFRAME_MS;
    this.retentionDays = opts.retentionDays ?? RETENTION_DAYS;
    this.retryMs = opts.retryMs ?? RETRY_MS;
  }

  /** 内部时钟：待发的 delta（节流）、周期性 keyframe 和跨天。 */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  /** 停止时钟并在文件中标记结束（之后播放器会显示“没有数据”）。 */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const now = this.now();
    if (!this.written || this.limited || this.day !== dayKey(now) || this.failedAt !== null) return;
    if (this.pending) this.writeDelta(now);
    this.append({ t: 'end', at: now }, now);
  }

  /** 新的 Office snapshot（hub 在每次有变化的提交后调用）。 */
  ingest(snap: OfficeSnapshot): void {
    try {
      this.latest = compactSnapshot(snap, this.isDemo);
      this.pending = true;
    } catch (err) {
      log.warnOnce(`timeline-ingest:${errMsg(err)}`, tr('Snapshot ignorado pela linha do tempo: {0}', [errMsg(err)]));
      return;
    }
    this.tick();
  }

  tick(): void {
    try {
      this.pump();
    } catch (err) {
      log.warnOnce(`timeline-tick:${errMsg(err)}`, tr('Falha no gravador da linha do tempo: {0}', [errMsg(err)]));
    }
  }

  /** 供测试和 /api/health 使用。 */
  get state(): { day: string | null; bytes: number; limited: boolean; failing: boolean; slow: boolean } {
    return { day: this.day, bytes: this.bytes, limited: this.limited, failing: this.failedAt !== null, slow: this.bytes >= this.softBytes };
  }

  // ---------------------------------------------------------------- 内部

  private pump(): void {
    if (!this.latest) return;
    const now = this.now();
    if (this.failedAt !== null && now - this.failedAt < this.retryMs) return;
    const day = dayKey(now);
    if (day !== this.day) this.openDay(day);
    if (this.limited) return;
    if (this.bytes >= this.hardBytes) return this.hitLimit(now);
    const slow = this.bytes >= this.softBytes;
    const every = slow ? this.slowKeyframeMs : this.keyframeMs;
    if (this.needKeyframe || !this.written || now - this.lastKeyAt >= every) {
      this.writeKeyframe(now, every);
      return;
    }
    if (this.pending && now - this.lastDeltaAt >= (slow ? this.slowThrottleMs : this.throttleMs)) this.writeDelta(now);
  }

  private openDay(day: string): void {
    this.day = day;
    this.file = join(this.dir, `${day}.jsonl`);
    this.written = null;
    this.needKeyframe = true;
    this.bytes = 0;
    try {
      this.bytes = statSync(this.file).size;
    } catch {
      // 新文件
    }
    // 服务器在达到上限后重启：继续停着直到跨天（'end' 已经在文件里）。
    this.limited = this.bytes >= this.hardBytes;
    this.prune(day);
  }

  private writeKeyframe(now: number, every: number): void {
    const latest = this.latest!;
    if (!this.append(keyframeOf(latest, now, every, !this.booted), now)) return;
    this.booted = true;
    this.written = latest;
    this.lastKeyAt = now;
    this.lastDeltaAt = now;
    this.pending = false;
    this.needKeyframe = false;
  }

  private writeDelta(now: number): void {
    const latest = this.latest!;
    this.pending = false;
    const changes = this.written ? diffFrames(this.written, latest) : null;
    if (!changes) return;
    if (!this.append({ t: 'd', at: now, ...changes }, now)) return;
    this.written = latest;
    this.lastDeltaAt = now;
  }

  private hitLimit(now: number): void {
    this.limited = true;
    this.append({ t: 'end', at: now, reason: 'limit' }, now);
    log.warn(tr('Linha do tempo de {0} chegou a {1} MB: a gravação para até a virada do dia.', [this.day, Math.round(this.bytes / 1024 / 1024)]));
  }

  private append(rec: TimelineRecord, now: number): boolean {
    const line = `${JSON.stringify(rec)}\n`;
    try {
      mkdirSync(this.dir, { recursive: true });
      appendFileSync(this.file, line);
    } catch (err) {
      this.failedAt = now;
      this.needKeyframe = true;
      log.warnOnce('timeline-write', tr('Não foi possível gravar a linha do tempo em {0} ({1}); tento de novo em {2} s.', [this.file, errMsg(err), Math.round(this.retryMs / 1000)]));
      return false;
    }
    this.bytes += Buffer.byteLength(line);
    if (this.failedAt !== null) {
      this.failedAt = null;
      log.clearOnce('timeline-write');
      log.info(tr('Linha do tempo: voltou a gravar.'));
    }
    return true;
  }

  /** 删除保留期之外的日期（只删 AAAA-MM-DD.jsonl 文件；目录中的其他东西不碰）。 */
  private prune(today: string): void {
    if (!(this.retentionDays > 0) || !Number.isFinite(this.retentionDays)) return;
    const oldest = shiftDay(today, -(this.retentionDays - 1));
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return;
    }
    for (const name of names) {
      const day = FILE_RE.exec(name)?.[1];
      if (!day || !isDayKey(day) || day >= oldest) continue;
      try {
        unlinkSync(join(this.dir, name));
      } catch (err) {
        log.warnOnce(`timeline-prune:${name}`, tr('Não foi possível apagar {0} da linha do tempo ({1}).', [name, errMsg(err)]));
      }
    }
  }
}

// ------------------------------------------------------------------ 可用的日期

export interface TimelineDayInfo {
  /** AAAA-MM-DD. */
  day: string;
  bytes: number;
  /** 首条和最后一条记录的时间（epoch 毫秒）。 */
  from: number;
  to: number;
}

const HEAD_BYTES = 512;
const TAIL_BYTES = 64 * 1024;
const cache = new Map<string, { size: number; mtimeMs: number; info: TimelineDayInfo | null }>();

/** 记录的 `at`（它始终是行中的第一个 "at"：见 shared/timeline.ts）。 */
function atOf(line: string): number | null {
  const m = /"at":(\d+)/.exec(line);
  return m ? Number(m[1]) : null;
}

function readSlice(file: string, start: number, length: number): string {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    const n = readSync(fd, buf, 0, length, start);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** 当天文件的首末时间，只读开头和结尾。 */
function summarize(file: string, day: string, size: number): TimelineDayInfo | null {
  if (size <= 0) return null;
  const from = atOf(readSlice(file, 0, Math.min(size, HEAD_BYTES)).split('\n')[0]);
  if (from === null) return null;
  const tailStart = Math.max(0, size - TAIL_BYTES);
  const lines = readSlice(file, tailStart, size - tailStart).split('\n');
  // 末尾片段的第一行可能被截断；最后一行也可能不完整（正在写入）。
  if (tailStart > 0) lines.shift();
  let to = from;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.endsWith('}')) continue;
    const at = atOf(line);
    if (at !== null) {
      to = Math.max(from, at);
      break;
    }
  }
  return { day, bytes: size, from, to };
}

/** 已录制的日期，从最新到最旧。绝不抛错（目录不存在 = 没有日期）。 */
export function listTimelineDays(dir: string): TimelineDayInfo[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: TimelineDayInfo[] = [];
  for (const name of names) {
    const day = FILE_RE.exec(name)?.[1];
    if (!day || !isDayKey(day)) continue;
    const file = join(dir, name);
    try {
      const st = statSync(file);
      if (!st.isFile()) continue;
      const hit = cache.get(file);
      let info = hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs ? hit.info : undefined;
      if (info === undefined) {
        info = summarize(file, day, st.size);
        cache.set(file, { size: st.size, mtimeMs: st.mtimeMs, info });
      }
      if (info) out.push(info);
    } catch {
      // 文件消失或无法读取：跳过
    }
  }
  return out.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
}
