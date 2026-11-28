// Codex 的 hook 事件（mod/officecrew-codex/hook.mjs，由 npm run codex:install 添加到
// <CODEX_HOME>/hooks.json）：SessionStart、UserPromptSubmit、PreToolUse、PostToolUse、PermissionRequest、Stop、
// SubagentStart、SubagentStop 和 SessionEnd 带账号到达这里，并交给 Codex 来源（CodexLive），由它
// 立刻更新 agent，无需等待对话写入文件。这些事件只做观察（回答永不回到会话），但只有来自
// 本机的才有效：这项开关（本地 Host，以及在 Docker 之外还必须经 loopback 连接）在 http/app.ts
// 中校验（hook 在 Mac 上运行并与 127.0.0.1 通信；在 Docker 中则通过发布的端口）。guard
// （http/guard.ts）已经要求 JSON。
//
//   POST /api/codex/events   (hook)   {account?, codexHome?, event: <hook 的 stdin，文本已裁剪>}: 200 {ok}
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isAbsolute, resolve } from 'node:path';
import type { AccountEntry } from '../accounts/service';
import { HttpError, readJson, sendJson } from '../http/app';
import { errMsg, log } from '../log';
import type { CodexLive } from '../sources/codex/live';
import { tr } from '../../shared/i18n';

type Rec = Record<string, unknown>;

export interface CodexHookEvent {
  /** hook 计算出的账号（CODEX_HOME 的 basename）。 */
  account?: string;
  /** 该会话的 CODEX_HOME 目录，位于 hook 运行的那台电脑上。 */
  codexHome?: string;
  /** hook 的 stdin（hook_event_name、session_id……）。 */
  event: Rec;
}

function rec(v: unknown): Rec | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined;
}

function shortStr(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : undefined;
}

/** POST /api/codex/events 的请求体。没有 `event`（带 hook_event_name 的对象）：400。 */
export function parseCodexEvent(raw: unknown): CodexHookEvent {
  const r = rec(raw);
  const event = rec(r?.event);
  if (!r || !event || typeof event.hook_event_name !== 'string') throw new HttpError(400, 'esperado {account?, codexHome?, event: <JSON do hook do Codex>}');
  const out: CodexHookEvent = { event };
  const account = shortStr(r.account, 200);
  const codexHome = shortStr(r.codexHome, 4_096);
  if (account) out.account = account;
  if (codexHome) out.codexHome = codexHome;
  return out;
}

/**
 * hook 事件的 Codex 账号：它发送的 CODEX_HOME 目录对应的那个（按宿主路径 AccountInfo.configDir，
 * 或按本进程读取的路径）；否则用它计算出的那个（basename 不知道消歧后的 id，例如 ".codex~2"）。
 */
export function codexAccountOf(entries: readonly AccountEntry[], account: string | undefined, codexHome: string | undefined): string | undefined {
  if (codexHome && isAbsolute(codexHome)) {
    const abs = resolve(codexHome);
    const e = entries.find((x) => resolve(x.detected.configDir) === abs || resolve(x.dir) === abs);
    if (e) return e.id;
  }
  return account;
}

/** 处理 POST /api/codex/events（方法和 Host 已校验）。`ok` = Codex 来源接受了该事件。 */
export async function handleCodexEvent(
  req: IncomingMessage,
  res: ServerResponse,
  deps: { live?: CodexLive; entries: () => readonly AccountEntry[] },
): Promise<void> {
  const body = parseCodexEvent(await readJson(req));
  let ok = false;
  if (deps.live) {
    try {
      ok = deps.live.applyHookEvent(codexAccountOf(deps.entries(), body.account, body.codexHome), body.event) === true;
    } catch (err) {
      log.warnOnce(`codex-event:${errMsg(err)}`, tr('Eventos do Codex: falha ao aplicar um evento ({0}).', [errMsg(err)]));
    }
  }
  sendJson(res, 200, { ok });
}
