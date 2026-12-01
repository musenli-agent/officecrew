// OfficeCrew World 轻量社交的标签（第 5 阶段）：问候语、门厅印章、举报原因和城市
// 目标。协议只传 id；文本（和图标）在这里按查看者的语言生成，与 intro.ts 和 traits.ts 相同。
// 纯代码：无 Node 也无 DOM。
import { intlLocale, tr } from '../i18n';
import {
  CITY_GOAL_IDS,
  GREETING_IDS,
  REPORT_REASONS,
  STAMP_IDS,
  type CityGoalId,
  type GreetingId,
  type ReportReason,
  type StampId,
  type TokenBand,
} from './protocol';

export { CITY_GOAL_IDS, GREETING_IDS, REPORT_REASONS, STAMP_IDS };
export type { CityGoalId, GreetingId, ReportReason, StampId };

/** 一个 id，附带图标（emoji）和当前语言的文本。 */
export interface SocialLabel {
  icon: string;
  label: () => string;
}

/** 10 种问候语，按转盘顺序排列（Record 强制要求覆盖所有 id）。 */
export const GREETINGS: Readonly<Record<GreetingId, SocialLabel>> = {
  hello: { icon: '👋', label: () => tr('你好！') },
  nice_building: { icon: '👍', label: () => tr('建筑真漂亮！') },
  coffee: { icon: '☕', label: () => tr('喝咖啡？') },
  congrats: { icon: '🎉', label: () => tr('恭喜交付！') },
  nice_to_meet: { icon: '🤝', label: () => tr('很高兴认识你！') },
  bye: { icon: '✌️', label: () => tr('回头见！') },
  thanks: { icon: '🙏', label: () => tr('谢谢！') },
  good_luck: { icon: '🍀', label: () => tr('祝你好运！') },
  wave: { icon: '🙋', label: () => tr('嗨！') },
  clap: { icon: '👏', label: () => tr('干得漂亮！') },
};

/** 8 种门厅印章。 */
export const STAMPS: Readonly<Record<StampId, SocialLabel>> = {
  visited: { icon: '👣', label: () => tr('到此一游') },
  nice_building: { icon: '🏢', label: () => tr('好漂亮的建筑') },
  keep_going: { icon: '💪', label: () => tr('继续加油') },
  coffee: { icon: '☕', label: () => tr('来杯咖啡') },
  wave: { icon: '👋', label: () => tr('挥挥手') },
  star: { icon: '⭐', label: () => tr('满分') },
  heart: { icon: '💖', label: () => tr('送上爱心') },
  rocket: { icon: '🚀', label: () => tr('起飞啦！') },
};

/** 固定的举报原因。 */
export const REPORTS: Readonly<Record<ReportReason, SocialLabel>> = {
  offensive_name: { icon: '🤬', label: () => tr('冒犯性名称') },
  impersonation: { icon: '🎭', label: () => tr('冒充他人') },
  harassment: { icon: '🚫', label: () => tr('骚扰') },
  greeting_spam: { icon: '📢', label: () => tr('滥发问候') },
  fake_building: { icon: '🏚️', label: () => tr('虚假建筑') },
  other: { icon: '❔', label: () => tr('其他原因') },
};

/** 每个城市目标的 agent 小时数（服务器也会下发 `target`；这里只是标签）。 */
export const CITY_GOAL_HOURS: Readonly<Record<CityGoalId, number>> = {
  agent_hours_10k: 10_000,
  agent_hours_50k: 50_000,
  agent_hours_100k: 100_000,
};

const ofList = <K extends string>(list: Readonly<Record<K, SocialLabel>>, id: string): SocialLabel | undefined =>
  (Object.prototype.hasOwnProperty.call(list, id) ? list[id as K] : undefined);

/** 某条问候语的文本（此版本不认识的 id：返回 id 本身，不会出错）。 */
export function greetingLabel(id: GreetingId | string): string {
  return ofList(GREETINGS, id)?.label() ?? String(id);
}

export function greetingIcon(id: GreetingId | string): string {
  return ofList(GREETINGS, id)?.icon ?? '💬';
}

export function stampLabel(id: StampId | string): string {
  return ofList(STAMPS, id)?.label() ?? String(id);
}

export function stampIcon(id: StampId | string): string {
  return ofList(STAMPS, id)?.icon ?? '🏷️';
}

export function reportLabel(id: ReportReason | string): string {
  return ofList(REPORTS, id)?.label() ?? String(id);
}

/** 当前语言的短数字（"10 mil"、"1,2 mil"、"50 mil"）。 */
export function compactNumber(n: number): string {
  const v = Number.isFinite(n) ? Math.max(0, n) : 0;
  try {
    return new Intl.NumberFormat(intlLocale(), { notation: 'compact', maximumFractionDigits: v < 10_000 && v >= 1_000 ? 1 : 0 }).format(v);
  } catch {
    return String(Math.round(v));
  }
}

/** "10 mil horas de agentes trabalhando"（本周的目标）。 */
export function cityGoalLabel(id: CityGoalId | string, target?: number): string {
  const hours = target ?? (Object.prototype.hasOwnProperty.call(CITY_GOAL_HOURS, id) ? CITY_GOAL_HOURS[id as CityGoalId] : 0);
  return tr('智能体工作 {0} 小时', [compactNumber(hours)]);
}

/** 把 token 区间（TokenBand）显示为易读的上限："até 100 mil"、"até 1 milhão"... "mais de 100 milhões"。 */
export function tokenBandText(band: TokenBand | number | undefined): string {
  switch (band) {
    case 1:
      return tr('10 万 Token 以内');
    case 2:
      return tr('100 万 Token 以内');
    case 3:
      return tr('1000 万 Token 以内');
    case 4:
      return tr('1 亿 Token 以内');
    case 5:
      return tr('超过 1 亿 Token');
    default:
      return tr('几乎无 Token');
  }
}
