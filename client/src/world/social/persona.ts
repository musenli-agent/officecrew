// 人物的性格——纯函数且确定性的（相同种子 = 任何浏览器中都是同一个人）。
// 每个智能体有 2 或 3 个特质，决定它闲着时喜欢做什么、
// 和谁一起走、说什么；成对的智能体之间可能有友谊或竞争。
import { mulberry32 } from '../../../../shared/hash';
import { IDLE_WEIGHTS, type IdleActivity } from '../sim/behavior';
import { tr } from '../../../../shared/i18n';
import { TRAIT_IDS, traitsClash, type TraitId } from '../../../../shared/world/traits';

// id、标签和不匹配的组合在 shared/world/traits.ts（与 OfficeCrew World 玩家用的一致）；
// 这里重新导出，供原本从此模块导入的代码使用。
export { TRAIT_IDS, TRAITS, type Trait, type TraitId } from '../../../../shared/world/traits';

/** 口头禅：每人一句（偶尔出现在台词里）。 */
export const CATCHPHRASES = [
  tr('Bora!'),
  tr('Partiu!'),
  tr('Tá pago!'),
  tr('É hoje!'),
  tr('Simbora!'),
  tr('Bora codar!'),
  tr('Deu bom!'),
  tr('Que isso!'),
  tr('Show de bola!'),
  tr('Tamo junto!'),
  tr('Sem estresse.'),
  tr('Vai dar certo!'),
] as const;

export interface Persona {
  traits: TraitId[];
  /** 0..1：参加圈子的意愿（害羞拉低；八卦和玩笑拉高）。 */
  sociability: number;
  /** 0..1：游戏中的运气/技巧（电子游戏和体育拉高）。 */
  skill: number;
  catchphrase: string;
}

/** 32 位混合（相近的种子会得到差异很大的序列）。 */
function mix(seed: number): number {
  let h = (seed ^ 0x5bd1e995) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return (h ^ (h >>> 15)) >>> 0;
}

const cache = new Map<number, Persona>();

/** 该种子对应的智能体性格（2 或 3 个互不冲突的特质）。 */
export function personaFor(seed: number): Persona {
  const hit = cache.get(seed);
  if (hit) return hit;
  const rng = mulberry32(mix(seed));
  const n = rng() < 0.55 ? 2 : 3;
  const traits: TraitId[] = [];
  for (let guard = 0; traits.length < n && guard < 40; guard++) {
    const t = TRAIT_IDS[Math.floor(rng() * TRAIT_IDS.length) % TRAIT_IDS.length];
    if (traits.includes(t) || traits.some((o) => traitsClash(o, t))) continue;
    traits.push(t);
  }
  let sociability = 0.45 + rng() * 0.3;
  if (traits.includes('timidez')) sociability -= 0.3;
  if (traits.includes('fofoca')) sociability += 0.2;
  if (traits.includes('piadas')) sociability += 0.12;
  let skill = 0.3 + rng() * 0.4;
  if (traits.includes('games')) skill += 0.2;
  if (traits.includes('esporte')) skill += 0.15;
  if (traits.includes('sonecas')) skill -= 0.1;
  const catchphrase = CATCHPHRASES[Math.floor(rng() * CATCHPHRASES.length) % CATCHPHRASES.length];
  const p: Persona = { traits, sociability: clamp01(sociability), skill: clamp01(skill), catchphrase };
  if (cache.size > 500) cache.clear();
  cache.set(seed, p);
  return p;
}

function clamp01(v: number): number {
  return Math.max(0.05, Math.min(0.95, v));
}

export function hasTrait(p: Persona, t: TraitId): boolean {
  return p.traits.includes(t);
}

export type Bond = 'amizade' | 'rivalidade';

/**
 * 两个智能体之间的关系（对称）：约 22% 友谊、12% 竞争，其余只是同事。
 * 双方都"好胜"倾向竞争；八卦/玩笑倾向友谊。
 */
export function bondBetween(seedA: number, seedB: number): Bond | null {
  if (seedA === seedB) return null;
  const lo = Math.min(seedA >>> 0, seedB >>> 0);
  const hi = Math.max(seedA >>> 0, seedB >>> 0);
  const r = mulberry32(mix(lo ^ Math.imul(hi, 0x9e3779b1)))();
  const a = personaFor(seedA);
  const b = personaFor(seedB);
  const rivalry = 0.12 + (hasTrait(a, 'competicao') && hasTrait(b, 'competicao') ? 0.18 : 0);
  const friendship = 0.22 + ([a, b].some((p) => hasTrait(p, 'fofoca') || hasTrait(p, 'piadas')) ? 0.08 : 0);
  if (r < rivalry) return 'rivalidade';
  if (r < rivalry + friendship) return 'amizade';
  return null;
}

/** 每个特质使每种独处闲逛的意愿乘以多少。 */
const SOLO_K: Partial<Record<TraitId, Partial<Record<IdleActivity, number>>>> = {
  cafeina: { coffee: 3 },
  vaidade: { mirror: 5, bathroom: 1.3 },
  leitura: { shelf: 3, phone: 1.6, window: 1.2 },
  sonecas: { lounge: 2.5 },
  esporte: { stretch: 2.5, water: 1.5 },
  calma: { window: 2.5, stretch: 1.5 },
  games: { arcade: 3, phone: 1.4 },
  timidez: { window: 1.5, shelf: 1.5, phone: 1.5 },
  fofoca: { coffee: 1.4, phone: 1.4 },
  series: { phone: 1.5, lounge: 1.3 },
  economia: { snack: 0.4, water: 1.6 },
};

/** 该性格下各种独处闲逛的权重。 */
export function soloWeights(p: Persona): Record<IdleActivity, number> {
  const out = { ...IDLE_WEIGHTS };
  for (const t of p.traits) for (const [k, v] of Object.entries(SOLO_K[t] ?? {})) out[k as IdleActivity] *= v as number;
  return out;
}
