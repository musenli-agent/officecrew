// 交付物的文件：办公室中可以显示的那些。只有 agent 自己交付的文件（服务器只请求出现在
// 某个交付物中的路径），而且即便如此，也只限可查看的类型（图片、PDF、视频、页面、文本），绝不
// 涉及看起来像密钥的东西（.ssh、.env、密钥、凭据……）。读取者是服务器（Node 模式，或在 Docker
// 中挂载的目录）或主机辅助程序（scripts/codex-bridge.ts），它会在读取前再次核对一切。
// 纯 Node 且无依赖：主机辅助程序也会导入它（通过 tsx）。
import { existsSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DeliveryAttachmentKind } from '../../shared/types';
import { tr } from '../../shared/i18n';
import { baseName, hasTraversal, insideDir, isAbsolutePath, segments, slash } from '../path-key';

export const DELIVERY_FILE_MAX_BYTES = 25 * 1024 * 1024;

const TYPES: Readonly<Record<string, { kind: DeliveryAttachmentKind; type: string }>> = {
  png: { kind: 'image', type: 'image/png' },
  jpg: { kind: 'image', type: 'image/jpeg' },
  jpeg: { kind: 'image', type: 'image/jpeg' },
  gif: { kind: 'image', type: 'image/gif' },
  webp: { kind: 'image', type: 'image/webp' },
  svg: { kind: 'image', type: 'image/svg+xml' },
  pdf: { kind: 'pdf', type: 'application/pdf' },
  mp4: { kind: 'video', type: 'video/mp4' },
  mov: { kind: 'video', type: 'video/quicktime' },
  webm: { kind: 'video', type: 'video/webm' },
  html: { kind: 'page', type: 'text/html; charset=utf-8' },
  htm: { kind: 'page', type: 'text/html; charset=utf-8' },
  md: { kind: 'text', type: 'text/plain; charset=utf-8' },
  txt: { kind: 'text', type: 'text/plain; charset=utf-8' },
  csv: { kind: 'text', type: 'text/plain; charset=utf-8' },
  log: { kind: 'text', type: 'text/plain; charset=utf-8' },
  xlsx: { kind: 'file', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  docx: { kind: 'file', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  pptx: { kind: 'file', type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
  zip: { kind: 'file', type: 'application/zip' },
};

/** 永不外发的目录和文件名，即使 agent“交付”了它们（例如 transcript 中注入的文本）。 */
const SECRET_DIRS = /(^|\/)(\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.password-store|\.config\/gh|\.config\/gcloud|Keychains|\.officecrew\/remote-tls)(\/|$)/i;
const SECRET_NAMES = /(^|\/)(\.env[^/]*|id_[a-z0-9]+|[^/]*\.(pem|key|p12|pfx|keystore|jks|kdbx)|[^/]*(secret|credential|password|senha|token)[^/]*)$/i;

export function extensionOf(path: string): string {
  const base = baseName(path);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

/** 查看类型和 Content-Type；扩展名不可查看时为 undefined。 */
export function fileType(path: string): { kind: DeliveryAttachmentKind; type: string } | undefined {
  return TYPES[extensionOf(path)];
}

/** 不展示该路径的原因（只看文本判断），或 undefined。 */
export function pathProblem(path: string): string | undefined {
  if (!path || path.includes('\0') || !isAbsolutePath(path) || hasTraversal(path)) return tr('caminho inválido');
  const normalized = slash(path);
  if (!fileType(normalized)) return tr('tipo de arquivo que não se mostra aqui');
  if (SECRET_DIRS.test(normalized) || SECRET_NAMES.test(normalized)) return tr('arquivo protegido');
  return undefined;
}

/** 在磁盘上核对（解析链接、大小、普通文件）。返回真实路径或原因。 */
export function checkFile(
  path: string,
  fs: { realpath(p: string): string; stat(p: string): { isFile(): boolean; size: number } } = { realpath: realpathSync, stat: statSync },
): { path: string; size: number } | { error: string } {
  const bad = pathProblem(path);
  if (bad) return { error: bad };
  let real: string;
  let st: { isFile(): boolean; size: number };
  try {
    real = fs.realpath(path);
    st = fs.stat(real);
  } catch {
    return { error: tr('arquivo não encontrado') };
  }
  const realBad = pathProblem(real);
  if (realBad) return { error: realBad };
  if (!st.isFile()) return { error: tr('não é um arquivo') };
  if (st.size > DELIVERY_FILE_MAX_BYTES) return { error: tr('arquivo grande demais para ver aqui') };
  return { path: real, size: st.size };
}

/** agent 存放草稿和截图的临时目录（系统目录，以及 macOS 和 Linux 上常见的那些）。 */
export function tempRoots(): string[] {
  const out = new Set<string>(['/tmp', '/private/tmp', '/var/folders', '/private/var/folders']);
  try {
    out.add(realpathSync(tmpdir()));
  } catch {
    out.add(tmpdir());
  }
  return [...out];
}

/**
 * 该文件（真实路径）是否位于主机辅助程序可读取的目录中：某个 Claude Code 账号认识的
 * 项目目录（它本身或它的某个上层目录中有 <conta>/projects/<编码后的目录>），或某个 `roots`
 * （临时目录、OfficeCrew 的附件）。这样来自容器的请求就无法触及电脑上的其他内容。
 */
export function insideKnownFolder(
  path: string,
  opts: { accountDirs: readonly string[]; roots: readonly string[]; exists?: (p: string) => boolean },
): boolean {
  if (opts.roots.some((r) => r && insideDir(path, r))) return true;
  const exists = opts.exists ?? existsSync;
  // 用字符串逐级向上，不依赖平台的 dirname：在 macOS 上处理 Windows 路径时也能工作。
  let dir = slash(path).replace(/\/+$/, '');
  const cut = dir.lastIndexOf('/');
  if (cut >= 0) dir = dir.slice(0, cut);
  // 与 sources/watcher.ts（encodeCwd）相同的编码：所有非字母数字字符变成 "-"。
  for (; segments(dir).length >= 2; ) {
    const encoded = dir.replace(/[^a-zA-Z0-9]/g, '-');
    if (opts.accountDirs.some((acc) => exists(join(acc, 'projects', encoded)))) return true;
    const next = dir.lastIndexOf('/');
    if (next < 0) break;
    dir = dir.slice(0, next);
  }
  return false;
}
