// 性格特征：办公室中的角色（client/src/world/social/persona.ts，按种子抽
// 2 或 3 个）和 OfficeCrew World 的玩家（自己选择 2 或 3 个）使用同一套。id 和不兼容的配对
// 来自协议；这里放的是标签（tr）和玩家选择的校验。纯代码：无 Node 也无 DOM。
//
// 标签都是名词（"Competição"、"Vaidade"）：不依赖任何人的性别。
import { tr } from '../i18n';
import { PLAYER_TRAITS, TRAIT_CLASHES, TRAIT_IDS, type TraitId } from './protocol';

export { TRAIT_CLASHES, TRAIT_IDS, type TraitId };

export interface Trait {
  id: TraitId;
  emoji: string;
  label: string;
  /** 一句话说明它在办公室中的效果（界面提示）。 */
  desc: string;
}

/** 按 TRAIT_IDS 的顺序（有测试校验：personaFor 的抽取依赖它）。 */
export const TRAITS: Readonly<Record<TraitId, Trait>> = {
  competicao: { id: 'competicao', emoji: '🏆', label: tr('好胜'), desc: tr('热爱竞争：喜欢挑战同事打乒乓球、玩电子游戏和石头剪刀布。') },
  apostas: { id: 'apostas', emoji: '🎲', label: tr('爱押注'), desc: tr('来者不拒，玩石头剪刀布总爱下大注。') },
  games: { id: 'games', emoji: '🎮', label: tr('游戏迷'), desc: tr('常驻休息室游戏机和街机，而且经常获胜。') },
  series: { id: 'series', emoji: '📺', label: tr('电视迷'), desc: tr('休息室的电视节目从不落下，最好再配上爆米花。') },
  fofoca: { id: 'fofoca', emoji: '🗣️', label: tr('八卦'), desc: tr('爱在厨房闲聊，各个房间的事都知道。') },
  vaidade: { id: 'vaidade', emoji: '💄', label: tr('爱美'), desc: tr('一有机会就去洗手间照镜子、整理仪容。') },
  cafeina: { id: 'cafeina', emoji: '☕', label: tr('咖啡控'), desc: tr('靠咖啡续命：厨房咖啡机就是第二个家。') },
  piadas: { id: 'piadas', emoji: '😂', label: tr('幽默'), desc: tr('每次聊天都讲笑话，逗得大家哈哈大笑。') },
  esporte: { id: 'esporte', emoji: '🏓', label: tr('运动迷'), desc: tr('爱打乒乓球、伸展身体，还会为电视里的球赛欢呼。') },
  timidez: { id: 'timidez', emoji: '🙈', label: tr('害羞'), desc: tr('喜欢独处：读书、看窗外，较少加入群体活动。') },
  economia: { id: 'economia', emoji: '💰', label: tr('节俭'), desc: tr('精打细算：押注少，有时还会躲开赌局。') },
  sonecas: { id: 'sonecas', emoji: '😴', label: tr('爱打盹'), desc: tr('任何沙发或懒人椅都能当床。') },
  calma: { id: 'calma', emoji: '🧘', label: tr('淡定'), desc: tr('佛系：伸展、看窗外，安静地聊天。') },
  leitura: { id: 'leitura', emoji: '📚', label: tr('爱阅读'), desc: tr('手里总拿着书架上的书，或者手机。') },
};

export function isTraitId(v: unknown): v is TraitId {
  return typeof v === 'string' && (TRAIT_IDS as readonly string[]).includes(v);
}

/** 这两个特征不能出现在同一个人身上（TRAIT_CLASHES，双向检查）。 */
export function traitsClash(a: TraitId, b: TraitId): boolean {
  return TRAIT_CLASHES.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

/**
 * 玩家选定的特征：2 或 3 个已知 id，不重复，也没有不兼容的配对。返回列表（按
 * 收到的顺序）或 null。
 */
export function parsePlayerTraits(raw: unknown): TraitId[] | null {
  if (!Array.isArray(raw) || raw.length < PLAYER_TRAITS.min || raw.length > PLAYER_TRAITS.max) return null;
  const out: TraitId[] = [];
  for (const t of raw) {
    if (!isTraitId(t) || out.includes(t) || out.some((o) => traitsClash(o, t))) return null;
    out.push(t);
  }
  return out;
}
