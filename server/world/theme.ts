// World 中建筑的主题：把"设置 › 外观"中的选择（world.json）解析为放入数据包的内容。
// "自动"跟随办公室的日历，规则与客户端绘制共用同一份实现（shared/festival-theme.ts），
// 不会分叉：春节（预计算表日期，除夕至正月初六）、国庆 10/1–7、中秋（预计算表日期前后一天）、
// 万圣节 10/8–31、圣诞节 11/1–12/26。
// 日期取服务器的本地时间（在 Docker 中为 UTC）。
import { autoThemeIdFor } from '../../shared/festival-theme';
import type { WorldThemeChoice } from '../../shared/world/api';
import type { WorldTheme } from '../../shared/world/protocol';

export function resolveWorldTheme(choice: WorldThemeChoice | undefined, date: Date): WorldTheme {
  if (choice && choice !== 'auto') return choice;
  return autoThemeIdFor(date);
}
