// 消息输入框（ui/composer.ts），纯逻辑部分，测试在 ui/composer-model.test.ts：输入框何时出现（以及
// 为何不出现）、Enter 键做什么、每次发送的状态行以及查询投递的节奏。
// 在 Codex 中消息进入会话队列（`codex queue`），会话空闲时变成 prompt：「已送达」就是这个意思；
// 没有投递方时（在 Docker 中，主机上的辅助进程），提示指向 `npm run codex:bridge`。
import { MESSAGE_MAX } from '../../../shared/messages';
import type { AgentInfo, OutboxStatus, Provider } from '../../../shared/types';
import { tr } from '../../../shared/i18n';
import { isOfficeWatchOnly, providerOf, watchOnlyHint } from './provider';

/** 给已开启该功能、但 agent 会话未连接插件的用户的提示。 */
export const PLUGIN_HINT = tr('要在此发送消息，请运行 npm run mod:install（officecrew-mensagens 插件）');
/** 同上，针对没有投递方的 Codex agent（Node 模式下服务器自己投递）。 */
export const CODEX_BRIDGE_HINT = tr('向 Codex 发送消息：Docker 模式下需持续运行 npm run codex:bridge；Node 模式可直接使用');

/**
 * - ready：可以发送（主 agent 已连插件、功能已开启、页面为本地）；
 * - hint：功能已开启且主 agent 存在，但会话没有插件（`text` 说明如何安装）；
 * - off：不能发送（`text` 说明原因）。抽屉和终端都显示原因。
 */
export type ComposerMode = { kind: 'ready' } | { kind: 'hint'; text: string } | { kind: 'off'; text: string };

export interface ComposerEnv {
  /** 服务器上已开启该功能（OfficeSnapshot.meta.messages；在 ?mock=1 中始终开启）。 */
  enabled: boolean;
  /** 页面由本机打开（服务器只接受这样的消息）。 */
  local: boolean;
  /** Timelapse：展示的办公区是回放时刻的那个。 */
  replaying: boolean;
}

export function composerMode(agent: AgentInfo | undefined, env: ComposerEnv): ComposerMode {
  if (env.replaying) return { kind: 'off', text: tr('回放期间无法发送消息：当前显示的是过去的办公室') };
  if (agent?.kind === 'sub') return { kind: 'off', text: tr('子智能体无法接收消息：请发送给主智能体') };
  if (!agent || agent.status === 'offline' || agent.status === 'done') return { kind: 'off', text: tr('会话已结束') };
  const provider = providerOf(agent);
  if (isOfficeWatchOnly(provider)) return { kind: 'off', text: watchOnlyHint(provider) };
  const codex = provider === 'codex';
  if (!env.enabled) return { kind: 'off', text: codex ? tr('请在 Codex 中回复') : tr('请在 Claude Code 终端中回复') };
  if (!env.local) return { kind: 'off', text: tr('要在此发送消息，请通过 http://localhost（或 127.0.0.1）打开 OfficeCrew') };
  if (!agent.canMessage) return { kind: 'hint', text: codex ? CODEX_BRIDGE_HINT : PLUGIN_HINT };
  return { kind: 'ready' };
}

/** 输入框下方的提示（抽屉）：消息如何进入会话。 */
export function composerTip(provider: Provider = 'claude'): string {
  return provider === 'codex'
    ? tr('消息会加入会话队列，待 Codex 完成当前工作后作为下一条提示。Enter 发送，Shift+Enter 换行。')
    : tr('消息将输入到会话中，如同你亲自在终端输入。Enter 发送，Shift+Enter 换行。');
}

/** 从输入框发出的内容：按输入的原样，去掉末尾的空格和空行。 */
export function messageText(raw: string): string {
  return raw.replace(/\s+$/, '');
}

export function canSend(raw: string): boolean {
  const text = messageText(raw);
  return text.trim().length > 0 && text.length <= MESSAGE_MAX;
}

/** Enter 发送；Shift+Enter（和 Alt+Enter）换行；输入重音（IME）时的 Enter 不算。 */
export function enterSends(e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'altKey' | 'isComposing'>): boolean {
  return e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.isComposing;
}

/**
 * 某个 agent 最近一次发送的状态：`sending`（POST 还没返回）、`rejected`（服务器拒绝：文本
 * 留在输入框）或消息在服务器上的状态（OutboxStatus）。
 */
export type SendPhase = 'sending' | 'rejected' | OutboxStatus;

export interface SendState {
  phase: SendPhase;
  /** 消息在服务器上的 id（201 之后）。 */
  id?: string;
  error?: string;
  /** 最近一次变化（epoch ms，页面时钟）。 */
  at: number;
}

export function isSettled(phase: SendPhase): boolean {
  return phase === 'delivered' || phase === 'failed' || phase === 'rejected';
}

/** 「已送达」在这段时间后自动消失；错误会保留到下一次发送。 */
export const DELIVERED_SHOW_MS = 12_000;

/** 状态行的文本（'' = 没有要显示的）。 */
export function sendStatusText(s: SendState | undefined, now: number, provider: Provider = 'claude'): string {
  if (!s) return '';
  const codex = provider === 'codex';
  switch (s.phase) {
    case 'sending':
      return tr('正在发送…');
    case 'queued':
      return codex ? tr('已排队：正在交给 Codex…') : tr('已排队：等待会话接收消息…');
    case 'sent':
      return tr('正在传递给会话…');
    case 'delivered':
      // 已送达 = 进入了会话或它的队列（agent 忙碌时要等它结束当前轮次才进入）。在
      // Codex 中始终是队列：会话的所有者每 ~10 s 查询一次，只在会话空闲时才使用。
      if (now - s.at >= DELIVERED_SHOW_MS) return '';
      return codex
        ? tr('已送达 ✓ 已加入会话队列，Codex 完成当前工作后处理（最多约 10 秒）')
        : tr('已送达 ✓（智能体忙碌时将在完成当前工作后处理）');
    case 'rejected':
      return tr('无法发送：{0}', [s.error ?? tr('未知错误')]);
    case 'failed':
      return tr('未送达：{0}', [s.error ?? tr('未知错误')]);
  }
}

/** 投递查询：服务器最多约 90 s 后放弃（队列中 60 s + 未确认 30 s）。 */
export const POLL_LIMIT_MS = 120_000;

/** 到下次查询的等待时间：开始较快（会话每 2 s 查询一次），之后间隔变长。 */
export function pollDelay(elapsed: number): number {
  if (elapsed < 10_000) return 700;
  if (elapsed < 40_000) return 1_500;
  return 3_000;
}

export const LOST_ERROR = tr('OfficeCrew 已找不到此消息（是否重启过？）');
export const TIMEOUT_ERROR = tr('未收到送达反馈：请查看 Claude Code 终端');
export const CODEX_TIMEOUT_ERROR = tr('未收到送达反馈：请查看 Codex');
export const OFFLINE_ERROR = tr('无法连接 OfficeCrew');

/** 查询期限已过仍无消息：去哪里确认。 */
export function timeoutError(provider: Provider = 'claude'): string {
  return provider === 'codex' ? CODEX_TIMEOUT_ERROR : TIMEOUT_ERROR;
}
