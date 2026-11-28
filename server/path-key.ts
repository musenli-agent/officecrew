// 跨平台的路径字符串工具：把 Windows 的反斜杠统一成正斜杠，供比较、正则和分段使用。
// 这些函数只处理路径字符串、不访问磁盘。在 Windows 上 Node 的 path 模块用反斜杠，
// 所以所有手写的正则/前缀判断都要先把路径转成这里的形式。
import { basename, isAbsolute } from 'node:path';

/** 统一成正斜杠：Windows `C:\Users\u\p` -> `C:/Users/u/p`，UNC `\\srv\share` -> `//srv/share`。 */
export function slash(p: string): string {
  return p.replace(/\\/g, '/');
}

/** 规范化用于比较/作为 key 的路径：统一分隔符、压缩重复斜杠、去末尾斜杠（盘符根 `C:/` 保留）。 */
export function pathKey(p: string): string {
  const raw = slash(p.trim());
  // UNC 开头的 //server/share 要保留双斜杠；其余重复斜杠压缩成一个。
  const s = raw.startsWith('//') ? '//' + raw.slice(2).replace(/\/{2,}/g, '/') : raw.replace(/\/{2,}/g, '/');
  if (s.length > 1) return s.replace(/\/+$/, '');
  return s;
}

/** 路径是否绝对：同时接受 POSIX、Windows 盘符和 UNC。 */
export function isAbsolutePath(p: string): boolean {
  if (isAbsolute(p)) return true;
  const s = slash(p);
  return /^[A-Za-z]:\//.test(s) || s.startsWith('//');
}

/** 是否包含 `..` 段（跨平台的目录穿越检测）。 */
export function hasTraversal(p: string): boolean {
  return /(^|\/)\.\.(\/|$)/.test(slash(p));
}

/** 路径的 basename，正反斜杠都能处理。 */
export function baseName(p: string): string {
  return basename(slash(p));
}

/** 路径分段（去掉盘符和空段）。 */
export function segments(p: string): string[] {
  return slash(p).split('/').filter(Boolean);
}

/** p 是否位于 root 目录内（含 root 本身）；两边都先规范化。 */
export function insideDir(p: string, root: string): boolean {
  const a = pathKey(p);
  const b = pathKey(root);
  if (!b) return false;
  return a === b || a.startsWith(b + '/');
}

/** 相对路径显示：p 在 cwd 下时返回相对部分，否则原样返回。 */
export function relativePath(p: string, cwd: string | undefined): string {
  if (!cwd) return p;
  const a = pathKey(p);
  const base = pathKey(cwd);
  if (!base) return p;
  if (a === base) return '.';
  return a.startsWith(base + '/') ? a.slice(base.length + 1) : p;
}
