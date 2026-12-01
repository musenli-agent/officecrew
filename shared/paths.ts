// 轻量的路径字符串工具（纯代码，浏览器和 Node 都能用；不依赖 node:path）。
// 用于演示模式和活动解析：统一 Windows 反斜杠后再做分段/相对化。

/** 统一成正斜杠。 */
export function slashPath(p: string): string {
  return p.replace(/\\/g, '/');
}

/** 路径分段（去掉盘符和空段）。 */
export function pathSegments(p: string): string[] {
  return slashPath(p).split('/').filter(Boolean);
}

/** basename：最后一段（正反斜杠都识别）。 */
export function baseOf(p: string): string {
  const segs = pathSegments(p);
  return segs.length ? segs[segs.length - 1] : p;
}

/** 去掉末尾斜杠（两种都去）。 */
export function trimTrailingSlash(p: string): string {
  return p.replace(/[\\/]+$/, '');
}

/** 相对路径显示：p 在 root 下时去掉前缀，否则原样。 */
export function relativeTo(p: string, root: string): string {
  const base = trimTrailingSlash(slashPath(root));
  const path = slashPath(p);
  return base && path.startsWith(base + '/') ? path.slice(base.length + 1) : p;
}
