// 对 append-only 文件（JSONL）的增量读取：只返回新的完整行，
// 把不完整的行留到下一个周期（上限 MAX_LINE_BYTES），并检测截断/轮转。
import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { log } from '../log';
import { tr } from '../../shared/i18n';

export interface TailRead {
  lines: string[];
  /** 文件被截断或替换：读取已从头重新开始。 */
  reset: boolean;
  /** 文件不存在（还不存在或已不存在）。 */
  missing: boolean;
  /** 仍有未读取的字节（达到了每次读取的上限）。 */
  more: boolean;
}

const NL = 0x0a;
/** 文件开头要保存多少内容，用于确认仅由 birthtime 指示的替换（见 `replaced`）。 */
const HEAD_BYTES = 256;
/**
 * 一行 JSONL 的上限。在 Claude Code 和 Codex 的真实对话中，最长的一行达到
 * 5.8 MiB（很大的 tool_result，必须整行读取才能变成活动）。8 MiB 足以覆盖；
 * 超过则丢弃该行直到 `\n`。
 */
export const MAX_LINE_BYTES = 8 * 1024 * 1024;

/** 每个文件只警告一次某行超过上限并被忽略。不含该行的内容。 */
export function warnOversizedLine(path: string): void {
  const mb = MAX_LINE_BYTES / (1024 * 1024);
  log.warnOnce(`oversize-line:${path}`, tr('Linha com mais de {0} MiB em {1} foi ignorada até a próxima quebra.', [mb, path]));
}

/**
 * 分块接收不完整的行：只有在找到 `\n` 时才拼起来。每次读取只复制新的片段；
 * 超过 `max` 时丢弃已累积的内容直到下一个换行。
 */
export class LineBuffer {
  private pieces: Buffer[] = [];
  private bytes = 0;
  private skipping = false;

  constructor(private readonly max = MAX_LINE_BYTES) {}

  reset(): void {
    this.pieces = [];
    this.bytes = 0;
    this.skipping = false;
  }

  /** 消费 `chunk` 并返回收尾的行，不含 `\n`。 */
  push(chunk: Buffer): { lines: Buffer[]; discarded: number } {
    const lines: Buffer[] = [];
    let discarded = 0;
    let i = 0;
    while (i < chunk.length) {
      if (this.skipping) {
        const nl = chunk.indexOf(NL, i);
        if (nl === -1) return { lines, discarded };
        this.skipping = false;
        i = nl + 1;
        continue;
      }
      const nl = chunk.indexOf(NL, i);
      if (nl === -1) {
        const rest = chunk.length - i;
        if (rest > 0 && this.bytes + rest > this.max) {
          this.pieces = [];
          this.bytes = 0;
          this.skipping = true;
          discarded++;
        } else if (rest > 0) {
          this.pieces.push(Buffer.from(chunk.subarray(i)));
          this.bytes += rest;
        }
        return { lines, discarded };
      }
      const total = this.bytes + (nl - i);
      if (total > this.max) discarded++;
      else if (total > 0) lines.push(this.take(chunk.subarray(i, nl)));
      this.pieces = [];
      this.bytes = 0;
      i = nl + 1;
    }
    return { lines, discarded };
  }

  /** 文件末尾没有 `\n` 的残留；为空或该行超过上限时为 null。 */
  flush(): Buffer | null {
    if (this.skipping || this.bytes === 0) return null;
    const out = this.pieces.length === 1 ? this.pieces[0] : Buffer.concat(this.pieces);
    this.pieces = [];
    this.bytes = 0;
    return out;
  }

  private take(tail: Buffer): Buffer {
    if (this.pieces.length === 0) return tail;
    if (tail.length === 0) return this.pieces.length === 1 ? this.pieces[0] : Buffer.concat(this.pieces);
    return Buffer.concat([...this.pieces, tail]);
  }
}

/** 文件的前 `max` 个字节，用定位读取（不影响增量读取的 offset）。 */
function readHead(fd: number, max: number): Buffer {
  const buf = Buffer.alloc(max);
  return max > 0 ? buf.subarray(0, readSync(fd, buf, 0, max, 0)) : buf;
}

export class FileTail {
  /** 下一个要读取的字节。 */
  offset = 0;
  size = 0;
  mtimeMs = 0;
  /** 还没有 `\n` 的行。超过 MAX_LINE_BYTES 时，剩余内容丢弃到换行为止。 */
  private pending = new LineBuffer();
  private ino: number | undefined;
  /** 文件的创建时间（文件系统不提供时为 0）。 */
  private birthtimeMs = 0;
  /** 文件开头（最多 HEAD_BYTES）；null = 尚未读取。 */
  private head: Buffer | null = null;
  private readonly maxChunk: number;

  constructor(
    readonly path: string,
    opts: { maxChunk?: number } = {},
  ) {
    this.maxChunk = opts.maxChunk ?? 8 * 1024 * 1024;
  }

  /**
   * 把读取位置放到文件的最后 `maxBytes`，并对齐到下一行的开头
   * （被截断的那行会被丢弃）。返回选定的 offset（0 = 整个文件）。
   */
  seekTail(maxBytes: number): number {
    this.pending.reset();
    let fd: number;
    try {
      fd = openSync(this.path, 'r');
    } catch {
      this.offset = 0;
      return 0;
    }
    try {
      const st = fstatSync(fd);
      this.ino = st.ino;
      this.birthtimeMs = st.birthtimeMs;
      this.size = st.size;
      this.mtimeMs = st.mtimeMs;
      this.head = readHead(fd, Math.min(st.size, HEAD_BYTES));
      if (st.size <= maxBytes) {
        this.offset = 0;
        return 0;
      }
      // 从（窗口起点 - 1）开始找第一个换行。
      let pos = st.size - maxBytes - 1;
      const buf = Buffer.allocUnsafe(64 * 1024);
      while (pos < st.size) {
        const n = readSync(fd, buf, 0, buf.length, pos);
        if (n <= 0) break;
        const i = buf.subarray(0, n).indexOf(NL);
        if (i !== -1) {
          this.offset = pos + i + 1;
          return this.offset;
        }
        pos += n;
      }
      this.offset = st.size;
      return this.offset;
    } finally {
      closeSync(fd);
    }
  }

  /** 定位到文件末尾（之后只会读取从这里往后写入的内容）。 */
  seekEnd(): void {
    this.pending.reset();
    this.head = null;
    try {
      const st = statSync(this.path);
      this.ino = st.ino;
      this.birthtimeMs = st.birthtimeMs;
      this.size = st.size;
      this.mtimeMs = st.mtimeMs;
      this.offset = st.size;
    } catch {
      this.offset = 0;
    }
  }

  /**
   * 文件被换成了另一个吗？inode 不同就够了，但文件系统可能复用已删除文件的编号
   * （ext4）：因此当双方都提供创建时间时，它也算数。只是在没有 statx 的 Linux（WSL1、
   * 旧 seccomp）上 Node 会用 ctime 代替它，而 ctime 每次写入都会变：birthtime 的变化
   * 只有在文件开头也变了时才算数。一个新文件若以相同的字节开头，会被当作同一个文件，
   * 与 birthtime 计入之前一样。
   * mtime 同理：在同一个 inode 上重写文件（对它调用 `writeFileSync`）既不改 inode 也不改
   * birthtime，而在大小相同（或更大）时 `size < offset` 也发现不了。追加行会改变 mtime
   * 却不碰开头，所以只有开头的改变才算替换。
   */
  private replaced(fd: number, st: { ino: number; birthtimeMs: number; mtimeMs: number }): boolean {
    if (this.ino === undefined) return false;
    if (st.ino !== this.ino) return true;
    const born = this.birthtimeMs > 0 && st.birthtimeMs > 0 && st.birthtimeMs !== this.birthtimeMs;
    const written = st.mtimeMs !== this.mtimeMs;
    if (!born && !written) return false;
    return !!this.head && !readHead(fd, this.head.length).equals(this.head);
  }

  read(): TailRead {
    let fd: number;
    try {
      fd = openSync(this.path, 'r');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { lines: [], reset: false, missing: true, more: false };
      throw err;
    }
    try {
      const st = fstatSync(fd);
      let reset = false;
      if (this.replaced(fd, st) || st.size < this.offset) {
        this.offset = 0;
        this.pending.reset();
        this.head = null;
        reset = true;
      }
      this.ino = st.ino;
      this.birthtimeMs = st.birthtimeMs;
      this.size = st.size;
      this.mtimeMs = st.mtimeMs;
      // 只有文件还没达到 HEAD_BYTES 时才重新读取开头。
      const headLen = Math.min(st.size, HEAD_BYTES);
      if (!this.head || this.head.length < headLen) this.head = readHead(fd, headLen);
      const avail = st.size - this.offset;
      if (avail <= 0) return { lines: [], reset, missing: false, more: false };
      const len = Math.min(avail, this.maxChunk);
      const chunk = Buffer.allocUnsafe(len);
      const n = readSync(fd, chunk, 0, len, this.offset);
      this.offset += n;
      const fed = this.pending.push(chunk.subarray(0, n));
      if (fed.discarded) warnOversizedLine(this.path);
      const lines: string[] = [];
      for (const buf of fed.lines) {
        const line = buf.toString('utf8').replace(/\r$/, '');
        if (line.trim()) lines.push(line);
      }
      return { lines, reset, missing: false, more: avail > len };
    } finally {
      closeSync(fd);
    }
  }
}
