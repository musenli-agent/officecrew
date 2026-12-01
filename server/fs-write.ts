// 原子写入：先写同目录的临时文件再 rename，避免进程中断留下半截 JSON。
//
// 某些受限环境（实测桌面版 Electron 的子进程）里 rename 会返回 EPERM，
// 即使同目录内可以创建临时文件、目标文件也可写。那种情况下回退为直接覆盖，
// 牺牲原子性换取可用性；回退过一次后本进程不再尝试 rename，避免每次写入都白试。
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** rename 被环境拒绝后置位，本进程后续直接覆盖写。 */
let renameBlocked = false;

/** 回退（直接覆盖）后最近一次写入是否成功；供测试观察。 */
export function renameIsBlocked(): boolean {
  return renameBlocked;
}

/** 仅供测试：重置回退状态。 */
export function resetRenameBlocked(): void {
  renameBlocked = false;
}

/** 可能表示「本进程不被允许 rename」的错误码。 */
function isRenameDenied(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code === 'EPERM' || code === 'EACCES' || code === 'EXDEV';
}

/**
 * 写入 `file`：先 mkdir -p，再临时文件 + rename；rename 被拒时回退为直接覆盖。
 * 失败时抛出，由调用方决定记日志还是忽略（现有调用方都只记警告、不让服务崩溃）。
 */
export function writeFileAtomicSync(file: string, data: string): void {
  mkdirSync(dirname(file), { recursive: true });
  if (!renameBlocked) {
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, data);
    } catch (err) {
      try { unlinkSync(tmp); } catch { /* 临时文件可能没建成 */ }
      throw err;
    }
    try {
      renameSync(tmp, file);
      return;
    } catch (err) {
      if (!isRenameDenied(err)) {
        try { unlinkSync(tmp); } catch { /* 忽略 */ }
        throw err;
      }
      renameBlocked = true;
      try { unlinkSync(tmp); } catch { /* 忽略 */ }
    }
  }
  writeFileSync(file, data);
}

/**
 * 清理 `file` 同目录下由本工具留下、超过 `maxAgeMs` 的陈旧临时文件
 * （写入中途崩溃或 rename 被拒的残留），避免目录里越积越多。
 * 只按文件名前缀匹配，任何错误都静默忽略。
 */
export function sweepStaleTmpSync(file: string, maxAgeMs = 3_600_000): void {
  try {
    const dir = dirname(file);
    const prefix = `${basename(file)}.`;
    const now = Date.now();
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(prefix) || !name.endsWith('.tmp')) continue;
      const path = join(dir, name);
      try {
        if (now - statSync(path).mtimeMs > maxAgeMs) unlinkSync(path);
      } catch { /* 并发删除等，忽略 */ }
    }
  } catch { /* 目录不可读，忽略 */ }
}

/** 读取 JSON 文件；不存在或损坏时返回 null（不抛）。 */
export function readJsonFileSync<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}
