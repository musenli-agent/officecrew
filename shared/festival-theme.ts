/**
 * 节日主题的日期规则（客户端绘制与服务端世界数据包共用，避免两份实现分叉）。
 *
 * 返回的 id 与主题枚举一致：'spring_festival' | 'national_day' | 'mid_autumn' | 'halloween' | 'christmas' | 'none'。
 * 日期一律用本地时间的 getMonth()/getDate()（客户端是浏览器时区，服务端是服务器时区，
 * Docker 里为 UTC）——与既有实现的行为保持一致。
 */

/** 春节（农历正月初一）的公历日期表，零依赖、准确。表外年份自动跳过春节。 */
export const SPRING_FESTIVAL_DATES: Readonly<Record<number, readonly [number, number]>> = {
  2026: [2, 17],
  2027: [2, 6],
  2028: [1, 26],
  2029: [2, 13],
  2030: [2, 3],
  2031: [1, 23],
  2032: [2, 11],
  2033: [1, 31],
  2034: [2, 19],
  2035: [2, 8],
};

/** 中秋（农历八月十五）的公历日期表，零依赖、准确。表外年份自动跳过中秋。 */
export const MID_AUTUMN_DATES: Readonly<Record<number, readonly [number, number]>> = {
  2026: [9, 25],
  2027: [9, 15],
  2028: [10, 3],
  2029: [9, 22],
  2030: [9, 12],
  2031: [10, 1],
  2032: [9, 19],
  2033: [9, 8],   // 2033 年有闰月争议，取主流历法结果
  2034: [9, 27],
  2035: [9, 16],
};

/**
 * 春节窗口：表中日期当天、前一天（除夕）及之后六天（正月初二至初六），共七天。
 * 表外年份返回 false。
 */
export function isSpringFestival(date: Date): boolean {
  const d = SPRING_FESTIVAL_DATES[date.getFullYear()];
  if (!d) return false;
  const [month, day] = d; // month 为 1-based
  if (date.getMonth() !== month - 1) return false;
  const delta = date.getDate() - day;
  return delta >= -1 && delta <= 6;
}

/** 国庆黄金周：10 月 1 日至 7 日（month 为 0-based，9 = 10 月）。 */
export function isNationalDay(date: Date): boolean {
  return date.getMonth() === 9 && date.getDate() <= 7;
}

/**
 * 中秋窗口：表中日期当天及前后各一天（覆盖跨时区的日期偏差）。
 * 表外年份返回 false。
 */
export function isMidAutumn(date: Date): boolean {
  const y = date.getFullYear();
  const d = MID_AUTUMN_DATES[y];
  if (!d) return false;
  const [month, day] = d; // month 为 1-based
  if (date.getMonth() !== month - 1) return false;
  return Math.abs(date.getDate() - day) <= 1;
}

/**
 * 把"自动"解析为当天的节日主题 id。固定值（非 auto）由调用方原样返回，不经过这里。
 *
 * 优先级（日期重叠时）：春节 > 国庆 > 中秋 > 万圣节 > 圣诞节。
 * 例：2031 年中秋恰在 10 月 1 日，此时显示国庆主题。
 */
export function autoThemeIdFor(date: Date):
  'spring_festival' | 'halloween' | 'christmas' | 'mid_autumn' | 'national_day' | 'none' {
  if (isSpringFestival(date)) return 'spring_festival';
  if (isNationalDay(date)) return 'national_day';
  if (isMidAutumn(date)) return 'mid_autumn';
  const month = date.getMonth();
  if (month === 9) return 'halloween';       // 10/8–10/31（1–7 日已被国庆占用）
  if (month === 10 || (month === 11 && date.getDate() <= 26)) return 'christmas';
  return 'none';
}
