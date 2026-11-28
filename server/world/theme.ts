// World 中建筑的主题：把"设置 › 外观"中的选择（world.json）解析为放入数据包的内容。
// "自动"跟随办公室的日历（seasonalThemeFor，client/src/world/api.ts；有测试确保两者
// 不会分叉）：万圣节为 10 月 1 日至 31 日，圣诞节为 11 月 1 日至 12 月 26 日，其余时间不设置。
// 日期取服务器的本地时间（在 Docker 中为 UTC）。
import type { WorldThemeChoice } from '../../shared/world/api';
import type { WorldTheme } from '../../shared/world/protocol';

export function resolveWorldTheme(choice: WorldThemeChoice | undefined, date: Date): WorldTheme {
  if (choice && choice !== 'auto') return choice;
  const month = date.getMonth();
  if (month === 9) return 'halloween';
  if (month === 10 || (month === 11 && date.getDate() <= 26)) return 'christmas';
  return 'none';
}
