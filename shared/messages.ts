// 通过办公室发送的消息（POST /api/messages）：服务器、demo 与页面共用的部分。
// 纯代码：不使用 Node 或 DOM 的 API。
import { maskSecrets, truncate, type ActivityDescription } from './activity';
import { tr } from './i18n';

/** 单条消息的最大长度（字符数）。 */
export const MESSAGE_MAX = 20_000;
/** 活动 "Mensagem pelo OfficeCrew" 的 `Activity.tool`（并非 agent 的工具：而是你输入的文字进来了）。 */
export const MESSAGE_TOOL = 'OfficeCrewMessage';
/** 活动详情：文本开头，已脱敏并截断（完整文本只发送给会话）。 */
const DETAIL_MAX = 300;

/**
 * 投递给会话的消息所对应的 "Mensagem pelo OfficeCrew" 活动（已进入会话或其队列：不表示
 * agent 已经读过）。
 */
export function describeMessage(text: string): ActivityDescription & { tool: string } {
  const detail = truncate(maskSecrets(text.slice(0, DETAIL_MAX * 4)), DETAIL_MAX);
  return { kind: 'communicate', icon: '✉️', text: tr('Mensagem pelo OfficeCrew'), tool: MESSAGE_TOOL, ...(detail ? { detail } : {}) };
}
