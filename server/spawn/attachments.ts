// “新建 agent”的附件（手机随请求发送的图片和文件）。Claude 应用的链接只传文本，
// 所以文件会被写入应用所在的电脑，位于 ~/.officecrew/attachments/<data>-<id>/，请求中再加上
// 路径列表供 agent 读取。写入者就是打开链接的那一方：Node 模式下的服务器，Docker 中的主机
// 辅助程序（scripts/codex-bridge.ts）。文件以 base64 JSON 到达（guard 要求所有 POST 都是 JSON：CSRF）。
// 纯 Node 且无依赖：主机辅助程序也会导入它（通过 tsx）。
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { tr } from '../../shared/i18n';

export const ATTACHMENT_MAX_BYTES = 15 * 1024 * 1024;
export const ATTACHMENTS_PER_SPAWN = 8;
/** POST /api/spawn/attachments 的请求体：base64（4/3）的文件，加上一点 JSON 余量。 */
export const ATTACHMENT_BODY_MAX = Math.ceil((ATTACHMENT_MAX_BYTES * 4) / 3) + 64 * 1024;
/** 已发送但尚未使用的附件会过期；内存中保存的总量有上限。 */
export const ATTACHMENT_TTL_MS = 30 * 60_000;
/** 附件内存上限：等待请求的，以及已被尚未打开的请求取走（`held`）的。 */
export const STORE_MAX_BYTES = 120 * 1024 * 1024;
const NAME_MAX = 120;

export interface Attachment {
  name: string;
  type: string;
  data: Buffer;
}

/** 保存用的安全名称：只保留最后一段，不含控制字符和分隔符，且不以点开头。 */
export function safeFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  let name = base
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+/, '');
  if (!name) name = 'arquivo';
  if (name.length > NAME_MAX) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && name.length - dot <= 12 ? name.slice(dot) : '';
    name = name.slice(0, NAME_MAX - ext.length) + ext;
  }
  return name;
}

/** 校验 POST /api/spawn/attachments 的请求体：{name, type?, data (base64)}。 */
export function parseAttachment(raw: unknown): Attachment | { error: string } {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const name = typeof r.name === 'string' ? safeFileName(r.name) : 'arquivo';
  const type = typeof r.type === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(r.type) ? r.type : 'application/octet-stream';
  if (typeof r.data !== 'string' || !r.data) return { error: tr('arquivo vazio') };
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(r.data)) return { error: tr('arquivo ilegível (base64)') };
  const data = Buffer.from(r.data, 'base64');
  if (!data.length) return { error: tr('arquivo vazio') };
  if (data.length > ATTACHMENT_MAX_BYTES) return { error: tr('o arquivo passa de {0} MB', [ATTACHMENT_MAX_BYTES / 1024 / 1024]) };
  return { name, type, data };
}

/** 已发送的附件，等待新 agent 的请求（存在内存中；id 返回给浏览器）。 */
export class AttachmentStore {
  private readonly items = new Map<string, Attachment & { at: number }>();
  /** 被 take() 取走且仍在内存中的字节数（请求在队列中）；取走方用 release() 归还。 */
  private held = 0;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly newId: () => string = randomUUID,
    private readonly maxBytes: number = STORE_MAX_BYTES,
  ) {}

  put(a: Attachment): { id: string } | { error: string } {
    this.prune();
    let total = a.data.length + this.held;
    for (const it of this.items.values()) total += it.data.length;
    if (total > this.maxBytes) return { error: tr('anexos demais esperando: envie o pedido ou tente de novo daqui a pouco') };
    const id = this.newId();
    this.items.set(id, { ...a, at: this.now() });
    return { id };
  }

  /** 从存储中取出附件（每个只服务一个请求）。未知或已过期的 id = 错误。 */
  take(ids: unknown): Attachment[] | { error: string } {
    this.prune();
    if (ids === undefined) return [];
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) return { error: tr('anexos inválidos') };
    if (ids.length > ATTACHMENTS_PER_SPAWN) return { error: tr('no máximo {0} anexos por pedido', [ATTACHMENTS_PER_SPAWN]) };
    const out: Attachment[] = [];
    for (const id of ids as string[]) {
      const it = this.items.get(id);
      if (!it) return { error: tr('um anexo expirou: anexe de novo') };
      out.push({ name: it.name, type: it.type, data: it.data });
    }
    for (const id of ids as string[]) this.items.delete(id);
    this.held += out.reduce((n, f) => n + f.data.length, 0);
    return out;
  }

  /** 被 take() 取走的附件已离开内存（已写入、已交给辅助程序或已丢弃）。 */
  release(bytes: number): void {
    this.held = Math.max(0, this.held - bytes);
  }

  private prune(): void {
    const now = this.now();
    for (const [id, it] of this.items) if (now - it.at > ATTACHMENT_TTL_MS) this.items.delete(id);
  }
}

export function attachmentsRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.OFFICECREW_ATTACHMENTS_DIR?.trim() || join(env.HOME || homedir(), '.officecrew', 'attachments');
}

function stamp(at: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
}

/** 把附件写入一个新文件夹（700；文件 600），名称唯一。按顺序返回路径。 */
export function writeAttachments(root: string, spawnId: string, files: readonly Attachment[], at = new Date()): string[] {
  if (!files.length) return [];
  const dir = join(root, `${stamp(at)}-${spawnId.replace(/[^\w-]/g, '').slice(0, 8) || 'pedido'}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const used = new Set<string>();
  return files.map((f) => {
    let name = safeFileName(f.name);
    if (used.has(name.toLowerCase())) {
      const dot = name.lastIndexOf('.');
      const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
      let n = 2;
      while (used.has(`${stem}-${n}${ext}`.toLowerCase())) n++;
      name = `${stem}-${n}${ext}`;
    }
    used.add(name.toLowerCase());
    const path = join(dir, name);
    writeFileSync(path, f.data, { mode: 0o600, flag: 'wx' });
    return path;
  });
}

/** 在请求末尾附上附件列表（agent 通过路径读取文件）。 */
export function promptWithAttachments(prompt: string, paths: readonly string[]): string {
  if (!paths.length) return prompt;
  const list = paths.map((p) => `- ${p}`).join('\n');
  const head = paths.length === 1 ? tr('Anexo enviado pelo OfficeCrew (leia antes de começar):') : tr('Anexos enviados pelo OfficeCrew (leia antes de começar):');
  return `${prompt.trim() ? `${prompt.trimEnd()}\n\n` : ''}${head}\n${list}`;
}
