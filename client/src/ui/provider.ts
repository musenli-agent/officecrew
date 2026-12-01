// 每样东西来自哪个工具（Claude Code 或 Codex）以及随之变化的文案。纯逻辑（不碰 DOM）：测试在
// ui/provider.test.ts。协议中 `provider` 缺失表示 Claude Code（shared/types.ts）；这里一切都按此兜底。
//
// Codex 的视觉识别（不使用任何人的 logo）：账号 chip 呈「镂空」样式（深色底、边框和文字用
// 账号颜色、阶梯状圆角），在有空间的地方，名字旁还有一个文字徽标「Codex」。
import type { AccountInfo, OfficeSnapshot, Provider } from '../../../shared/types';
import { shortcutHint } from './model';
import { tr } from '../../../shared/i18n';

/** 各工具在文案中显示的名称。 */
export const PROVIDER_NAME: Record<Provider, string> = { claude: 'Claude Code', codex: 'Codex', workbuddy: 'WorkBuddy', trae: 'TRAE CN', doubao: '豆包工作', deepseek: 'DeepSeek', cursor: 'Cursor' };

/** agent、账号、会话或请求所属的工具（缺失 = Claude Code）。 */
export function providerOf(x: { provider?: Provider } | null | undefined): Provider {
  return x?.provider ?? 'claude';
}

/** WorkBuddy / TRAE / 豆包 / DeepSeek：办公室可查看对话，不能从这里发消息或批准。 */
export function isOfficeWatchOnly(provider: Provider | undefined): boolean {
  const p = provider ?? 'claude';
  return p === 'workbuddy' || p === 'trae' || p === 'doubao' || p === 'deepseek' || p === 'cursor';
}

/** 看得到、指挥不了：请到对应工具里继续。 */
export function watchOnlyHint(provider: Provider): string {
  const name = PROVIDER_NAME[provider];
  return tr('办公室只能查看 {0}，不能从这里发消息。请到 {0} 里继续对话。', [name]);
}

export function isCodex(x: { provider?: Provider } | null | undefined): boolean {
  return x?.provider === 'codex';
}

/**
 * 账号 id 看起来像 Codex 的文件夹（".codex"、".codex-trabalho"、".codex~2"、"demo:.codex"）？只在
 * 账号已不在 snapshot 中时使用（例如历史记录、「我的一天」）：手上有账号时以它的 `provider` 为准。
 */
export function looksLikeCodexId(id: string): boolean {
  return /(?:^|[:/\\])\.?codex(?:[-_.~]|$)/i.test(id);
}

/** 账号所属工具：以 snapshot 为准；没有时用调用方给的建议或 id 的形态。 */
export function accountProvider(account: Pick<AccountInfo, 'provider'> | undefined, fallbackId = '', hint?: Provider): Provider {
  if (account) return providerOf(account);
  return hint ?? (looksLikeCodexId(fallbackId) ? 'codex' : 'claude');
}

/**
 * 不在 snapshot 中的账号的 chip 字母：文件夹前缀之后的第一个字母
 *（".claude-conta2" -> "C"，".codex-trabalho" -> "T"）。Codex 的默认文件夹（".codex"）变成 "X"；Claude Code 的变成
 * "?"（与之前一样）。永不返回 "." 或空。
 */
export function fallbackShort(id: string, provider: Provider = accountProvider(undefined, id)): string {
  const rest = id
    .replace(/^.*:/, '')
    .replace(/~\d+$/, '')
    .replace(/^\.?(?:claude|codex)(?=[-_.]|$)[-_.]?/i, '');
  const letter = /[\p{L}\p{N}]/u.exec(rest)?.[0];
  if (letter) return letter.toUpperCase();
  return provider === 'codex' ? 'X' : '?';
}

/** 账号名旁的「Codex」徽标（名字里已经写了「Codex」时不重复）。 */
export function showsProviderTag(provider: Provider, accountName = ''): boolean {
  return provider === 'codex' && !/codex/i.test(accountName);
}

/** 账号 chip 的标签（提示与屏幕阅读器）："Claude Code (dev@x.com)"、"Codex · plano Team"。 */
export function accountChipLabel(account: Pick<AccountInfo, 'name' | 'email' | 'plan' | 'provider'> | undefined, fallbackId: string, provider: Provider): string {
  if (!account) return fallbackId ? `${fallbackId}${provider === 'codex' ? ' · Codex' : ''}` : tr('未知账号');
  if (provider !== 'codex') return `${account.name}${account.email ? ` (${account.email})` : ''}`;
  const tag = showsProviderTag(provider, account.name) ? ' · Codex' : '';
  return `${account.name}${tag}${account.plan ? tr('· {0} 套餐', [account.plan]) : ''}`;
}

/**
 * 空办公区的文案。快捷键只属于 Claude Code 账号（来自 shell alias）。
 * 没扫到任何账号时提示全部已支持的工具；有账号时只提已经出现的那些。
 */
export function emptyOfficeHint(accounts: readonly Pick<AccountInfo, 'short' | 'provider'>[]): string {
  const keys = shortcutHint(accounts.filter((a) => providerOf(a) === 'claude'));
  if (!accounts.length) {
    return tr('在任意项目中打开 Claude Code、Codex、WorkBuddy、TRAE CN、豆包工作、DeepSeek 或 Cursor，即可看到智能体到来。');
  }
  const extra = accounts.some((a) => {
    const p = providerOf(a);
    return p !== 'claude' && p !== 'codex';
  });
  if (!extra) {
    if (!accounts.some(isCodex)) return tr('在任意项目{0}中打开 Claude Code，即可看到智能体到来。', [keys ? ` (${keys})` : '']);
    return tr('在任意项目中打开 Claude Code{0} 或 Codex，即可看到智能体到来。', [keys ? ` (${keys})` : '']);
  }
  const names = [...new Set(accounts.map((a) => PROVIDER_NAME[providerOf(a)]))].join(tr('、｜, '));
  return tr('在任意项目{1}中打开 {0}，即可看到智能体到来。', [names, keys ? ` (${keys})` : '']);
}

/** 有待处理的 Codex 权限请求：时限很短，卡片会倒数秒数（1 秒时钟）。 */
export function hasCodexPermission(snap: Pick<OfficeSnapshot, 'agents'> | null): boolean {
  return !!snap?.agents.some((a) => a.permission && isCodex(a.permission) && a.status !== 'offline' && a.status !== 'done');
}

/** 如何在办公区实时查看 Codex 并批准（Codex agent 的抽屉与帮助）。 */
export const CODEX_LIVE_HINT = tr('要实时查看 Codex 并在办公室审批，请运行 `npm run codex:install`，然后在 Codex 的 `/hooks` 中批准 hooks。');

/** Codex 的批准策略（`approval_policy`），当服务器用它代替权限模式下发时。 */
const CODEX_APPROVALS: Record<string, string> = {
  untrusted: tr('几乎所有操作前都询问'),
  'on-request': tr('需要时询问'),
  'on-failure': tr('命令失败时询问'),
  never: tr('从不询问'),
};

/** Codex agent 的批准状态（葡萄牙语；未知值原样返回）。 */
export function codexApprovalLabel(policy: string | undefined): string {
  if (!policy) return '—';
  return CODEX_APPROVALS[policy] ?? policy;
}
