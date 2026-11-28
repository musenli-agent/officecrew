// 消息输入框（ui/composer.ts），纯逻辑部分，测试在 ui/composer-model.test.ts：输入框何时出现（以及
// 为何不出现）、Enter 键做什么、每次发送的状态行以及查询投递的节奏。
// 在 Codex 中消息进入会话队列（`codex queue`），会话空闲时变成 prompt：「已送达」就是这个意思；
// 没有投递方时（在 Docker 中，主机上的辅助进程），提示指向 `npm run codex:bridge`。
import { MESSAGE_MAX } from '../../../shared/messages';
import type { AgentInfo, OutboxStatus, Provider } from '../../../shared/types';
import { tr } from '../../../shared/i18n';

/** 给已开启该功能、但 agent 会话未连接插件的用户的提示。 */
export const PLUGIN_HINT = tr('Para mandar mensagens daqui: npm run mod:install (plugin officecrew-mensagens)');
/** 同上，针对没有投递方的 Codex agent（Node 模式下服务器自己投递）。 */
export const CODEX_BRIDGE_HINT = tr('Para mandar mensagens ao Codex: com o OfficeCrew no Docker, deixe npm run codex:bridge rodando; no modo Node funciona sozinho');

/**
 * - ready：可以发送（主 agent 已连插件、功能已开启、页面为本地）；
 * - hint：功能已开启且主 agent 存在，但会话没有插件（`text` 说明如何安装）；
 * - off：不能发送（`text` 说明原因）。抽屉会隐藏输入框；终端则在原位显示原因。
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
  if (env.replaying) return { kind: 'off', text: tr('Sem mensagens no timelapse: o escritório mostrado é o de outro momento') };
  if (agent?.kind === 'sub') return { kind: 'off', text: tr('Subagentes não recebem mensagens: escreva para o agente principal') };
  if (!agent || agent.status === 'offline' || agent.status === 'done') return { kind: 'off', text: tr('Sessão encerrada') };
  const codex = agent.provider === 'codex';
  if (!env.enabled) return { kind: 'off', text: codex ? tr('Para responder, use o Codex') : tr('Para responder, use o terminal do Claude Code') };
  if (!env.local) return { kind: 'off', text: tr('Para mandar mensagens por aqui, abra o OfficeCrew por http://localhost (ou 127.0.0.1)') };
  if (!agent.canMessage) return { kind: 'hint', text: codex ? CODEX_BRIDGE_HINT : PLUGIN_HINT };
  return { kind: 'ready' };
}

/** 输入框下方的提示（抽屉）：消息如何进入会话。 */
export function composerTip(provider: Provider = 'claude'): string {
  return provider === 'codex'
    ? tr('Entra na fila da sessão e vira o próximo prompt quando o Codex terminar o que está fazendo. Enter manda; Shift+Enter quebra a linha.')
    : tr('Entra na sessão como se você tivesse digitado. Enter manda; Shift+Enter quebra a linha.');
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
      return tr('Enviando…');
    case 'queued':
      return codex ? tr('Na fila: entregando ao Codex…') : tr('Na fila: esperando a sessão buscar a mensagem…');
    case 'sent':
      return tr('Entregando à sessão…');
    case 'delivered':
      // 已送达 = 进入了会话或它的队列（agent 忙碌时要等它结束当前轮次才进入）。在
      // Codex 中始终是队列：会话的所有者每 ~10 s 查询一次，只在会话空闲时才使用。
      if (now - s.at >= DELIVERED_SHOW_MS) return '';
      return codex
        ? tr('Entregue ✓ na fila da sessão: entra quando o Codex terminar o que está fazendo (até ~10 s)')
        : tr('Entregue ✓ (se o agente estiver ocupado, entra quando ele terminar)');
    case 'rejected':
      return tr('Não foi possível mandar: {0}', [s.error ?? tr('erro desconhecido')]);
    case 'failed':
      return tr('Não foi entregue: {0}', [s.error ?? tr('erro desconhecido')]);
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

export const LOST_ERROR = tr('o OfficeCrew não conhece mais esta mensagem (ele reiniciou?)');
export const TIMEOUT_ERROR = tr('sem notícia da entrega: confira no terminal do Claude Code');
export const CODEX_TIMEOUT_ERROR = tr('sem notícia da entrega: confira no Codex');
export const OFFLINE_ERROR = tr('não foi possível falar com o OfficeCrew');

/** 查询期限已过仍无消息：去哪里确认。 */
export function timeoutError(provider: Provider = 'claude'): string {
  return provider === 'codex' ? CODEX_TIMEOUT_ERROR : TIMEOUT_ERROR;
}
