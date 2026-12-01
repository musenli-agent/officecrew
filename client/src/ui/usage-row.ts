// 用量卡片能否和顶栏其他元素（品牌、计数器、按钮）排在同一行？
// 纯逻辑（不碰 DOM）：由 ui/usage-row.test.ts 测试。测量 DOM 并应用结果的是 UsageCards（ui/usage.ts）：
// 放不下时，顶栏会多出一行专门放这些卡片。

export interface UsageRowInput {
  /** 顶栏可用宽度（不含 padding）。 */
  barWidth: number;
  /** 顶栏其他可见元素的宽度。 */
  others: number[];
  /** 顶栏元素之间的间距。 */
  gap: number;
  /** 卡片之间的间距。 */
  cardGap: number;
  /** 每个卡片的最小宽度（再小就会丢失内容）。 */
  cards: number[];
}

export function usageRowFits(i: UsageRowInput): boolean {
  if (i.cards.length === 0) return true;
  // 顶栏每个元素之间一个间距：其他元素加上卡片队列。
  const used = i.others.reduce((sum, w) => sum + w, 0) + i.gap * i.others.length;
  const need = i.cards.reduce((sum, w) => sum + w, 0) + i.cardGap * (i.cards.length - 1);
  return need <= i.barWidth - used;
}
