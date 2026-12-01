/**
 * Claude Code 顶栏/芯片上的展示名。
 * 与 Codex 相同：只有一个账号时用产品名；多个时带短标识（Claude Code C、Claude Code D）。
 * 产品名本身不翻译。
 */
export function defaultClaudeAccountName(short: string, accountCount: number): string {
  const letter = short.trim();
  return accountCount > 1 && letter ? `Claude Code ${letter}` : 'Claude Code';
}
