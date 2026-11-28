// Codex 的批准请求（mod/officecrew-codex/hook.mjs 的 PermissionRequest hook）：标题、摘要和参数由 Codex
// 在 hook 中发送的工具名决定（0.162）：
// - Bash：{command, description?}。网络访问也以 Bash 形式到达，description 为 "network-access <目标>"；
// - apply_patch：{command: <补丁>}（"*** Begin Patch"、"*** Update File: <路径>"、-/+ 行）：以 diff 形式展示；
// - request_permissions：{reason, permissions}；
// - mcp__<服务器>__<工具>：该 MCP 工具的参数；
// - write_stdin：{session_id, chars, ...}。这里的 `session_id` 是某个进程的 id（代理所输入的
//   终端），而不是会话 id；`chars` 可能是提示符中输入的口令：标题只说明长度，文字
//   （已遮盖）放在详情里，只能通过 GET /api/permissions/:id 获取。
// 全部经过遮盖（maskSecrets）并按终端中的方式截断。
import { basename, describeTool, maskSecrets, truncate } from '../../shared/activity';
import type { TerminalInputKind } from '../../shared/types';
import { TITLE_ARG_MAX, toolView } from '../sources/terminal';
import { tr } from '../../shared/i18n';
import { isAbsolutePath, relativePath } from '../path-key';

/** Codex 请求的摘要：填入 PermissionRequestInfo 的内容（title、text、icon、input、inputKind）。 */
export interface CodexToolView {
  title: string;
  text: string;
  icon: string;
  input?: string;
  inputKind?: TerminalInputKind;
}

type Rec = Record<string, unknown>;

/** 摘要长度（与动态流一致）。 */
const TEXT_MAX = 46;
/** 网络访问请求中 Bash description 的前缀。 */
const NETWORK = /^network-access\s+(\S[\s\S]*)$/;
const PATCH_FILE = /^\*\*\* (Add|Update|Delete) File: (.+)$/gm;

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

/** 一行经过遮盖和截断的文本。 */
function line(s: string, max: number): string {
  return truncate(maskSecrets(s.slice(0, max * 8)), max);
}

/** 按终端展示参数的方式遮盖并截断的文本（与 Bash 命令相同的处理）。 */
function shown(raw: string | undefined, inputKind: TerminalInputKind): Pick<CodexToolView, 'input' | 'inputKind'> {
  const input = raw?.trim() ? toolView('Bash', { command: raw }).input : undefined;
  return input ? { input, inputKind } : {};
}

function relPath(p: string, cwd: string | undefined): string {
  if (!cwd || !isAbsolutePath(p)) return p;
  return relativePath(p, cwd);
}

/** apply_patch 补丁涉及的文件，按顺序。 */
export function patchFiles(patch: string | undefined): Array<{ op: 'Add' | 'Update' | 'Delete'; path: string }> {
  if (!patch) return [];
  return [...patch.slice(0, 200_000).matchAll(PATCH_FILE)].map((m) => ({ op: m[1] as 'Add' | 'Update' | 'Delete', path: m[2].trim() }));
}

/** write_stdin 的文本，控制字符可见（"y\n"、"\\u0003"）。 */
function escaped(chars: string): string {
  return JSON.stringify(chars.slice(0, 2_000)).slice(1, -1);
}

/** Codex 请求的标题、摘要和参数。 */
export function codexToolView(tool: string, input: Rec, cwd?: string): CodexToolView {
  switch (tool) {
    case 'Bash': {
      const command = str(input.command);
      const target = NETWORK.exec(str(input.description)?.trim() ?? '')?.[1];
      if (target) return { title: tr('Rede({0})', [line(target, TITLE_ARG_MAX)]), text: line(tr('Acessar a rede: {0}', [target]), TEXT_MAX), icon: '🌐', ...shown(command, 'command') };
      const view = toolView('Bash', { command: command ?? '' }, cwd);
      const desc = describeTool('Bash', { command: command ?? '', description: str(input.description) });
      return { title: view.title, text: desc.text, icon: desc.icon, ...shown(command, 'command') };
    }
    case 'apply_patch': {
      const patch = str(input.command) ?? str(input.patch) ?? str(input.input);
      const files = patchFiles(patch);
      const first = files[0];
      const more = files.length > 1 ? ` +${files.length - 1}` : '';
      const title = first ? `apply_patch(${line(relPath(first.path, cwd), TITLE_ARG_MAX)}${more})` : 'apply_patch';
      const name = first ? line(basename(first.path), TEXT_MAX) : '';
      const [text, icon] =
        files.length > 1
          ? [tr('Editando {0} arquivos', [files.length]), '✏️']
          : first?.op === 'Add'
            ? [tr('Criando {0}', [name]), '📝']
            : first?.op === 'Delete'
              ? [tr('Apagando {0}', [name]), '🗑️']
              : [first ? tr('Editando {0}', [name]) : tr('Aplicando um patch'), '✏️'];
      return { title, text: truncate(text, TEXT_MAX), icon, ...shown(patch, 'diff') };
    }
    case 'request_permissions': {
      const view = toolView(tool, input, cwd);
      return { ...view, text: tr('Pedindo mais permissões'), icon: '🔐' };
    }
    case 'write_stdin': {
      const chars = typeof input.chars === 'string' ? input.chars : '';
      const title = chars ? `write_stdin(${chars.length} caractere${chars.length === 1 ? '' : 's'})` : 'write_stdin';
      return { title, text: tr('Digitando num processo do terminal'), icon: '⌨️', ...shown(chars ? escaped(chars) : undefined, 'text') };
    }
    default: {
      const view = toolView(tool, input, cwd);
      const desc = describeTool(tool, input);
      return { ...view, text: desc.text, icon: desc.icon };
    }
  }
}
