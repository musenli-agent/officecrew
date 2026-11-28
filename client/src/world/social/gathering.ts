// 小圈子（闲置者的集体活动）：类型和纯规则——按性格选择活动、
// 赌注、猜拳和谁赢下一局。每个圈子的流程（谁说话、
// 庆祝、付钱）在 social.ts 里。
import type { Dir, HeldItem, Pose } from '../../art/api';
import { hasTrait, type Bond, type Persona, type TraitId } from './persona';
import { tr } from '../../../../shared/i18n';

export type GatherKind = 'tv' | 'videogame' | 'arcade' | 'pingpong' | 'kitchen' | 'talk' | 'rps' | 'mirror';
export type Role = 'player' | 'watcher' | 'talker';
export type Program = 'futebol' | 'novela' | 'desenho';
export type Gesture = 'rock' | 'paper' | 'scissors';

/** 电视节目 -> drawScreen('show') 的种子（美术契约：seed % 3）。 */
export const PROGRAM_SEED: Readonly<Record<Program, number>> = { futebol: 0, novela: 1, desenho: 2 };

export interface KindInfo {
  /** 葡语文案示例："Vendo TV"（在看电视）— 用于界面（"Vendo TV com Rafaela"，即"和 Rafaela 一起看电视"）。 */
  label: string;
  emoji: string;
  /** 圈子成立所需的最少参与人数。 */
  min: number;
  /** 最多人数（玩家 + 观众）。 */
  max: number;
  /** 一个人也可以（仅限闲置者；等待 shell 的人只参加集体活动）。 */
  solo?: boolean;
  /** 有胜负的游戏（可以带赌注）。 */
  match?: boolean;
}

export const KINDS: Readonly<Record<GatherKind, KindInfo>> = {
  tv: { label: tr('Vendo TV'), emoji: '📺', min: 2, max: 5 },
  videogame: { label: tr('Jogando videogame'), emoji: '🎮', min: 2, max: 5, match: true },
  arcade: { label: tr('Duelo no fliperama'), emoji: '👾', min: 2, max: 2, match: true },
  pingpong: { label: tr('Jogando pingue-pongue'), emoji: '🏓', min: 2, max: 4, match: true },
  kitchen: { label: tr('Papo na copa'), emoji: '☕', min: 2, max: 4 },
  talk: { label: tr('Conversando'), emoji: '💬', min: 2, max: 2 },
  rps: { label: tr('Jokenpô'), emoji: '✊', min: 2, max: 4, match: true },
  mirror: { label: tr('Se arrumando no espelho'), emoji: '💄', min: 1, max: 2, solo: true },
};

export interface Member {
  id: string;
  role: Role;
  /** 圈子预留的 spot（座位、使用点、观众点），或 null（站在 tile 上）。 */
  spot: string | null;
  /** 没有 spot 的站立位置（猜拳的观众）。 */
  tile?: { x: number; y: number; dir: Dir };
  arrived: boolean;
  left: boolean;
  /** 加入时圈子已组成（或正在组成）：没人等他才开始。 */
  late?: boolean;
  /** 参与期间的基础姿势。 */
  pose: Pose;
  held: HeldItem;
  /** 叠加在基础姿势上的短动作（庆祝、大笑、手势……）。 */
  actPose: Pose | null;
  actHeld: HeldItem;
  actUntil: number;
  /** 回到桌边时手里拿的东西（茶水间的咖啡）。 */
  carry: 'none' | 'coffee' | 'water';
}

export interface Gathering {
  id: number;
  kind: GatherKind;
  host: string;
  members: Member[];
  /** gather：正在走向座位；run：进行中；final：庆祝/告别；ended：已结束。 */
  phase: 'gather' | 'run' | 'final' | 'ended';
  createdAt: number;
  startAt: number;
  /** 预计结束时间（没有计分的活动）。 */
  until: number;
  /** 流程中的下一个节拍。 */
  nextAt: number;
  /** 节拍计数器（各流程自由使用）。 */
  step: number;
  seed: number;
  rng: () => number;
  program: Program | null;
  /** 赌上的小金币（0 = 只为荣誉）。 */
  bet: number;
  /** 比分 [玩家 0, 玩家 1]。 */
  score: [number, number];
  gestures: [Gesture, Gesture] | null;
  ties: number;
  rematches: number;
  winner: string | null;
  loser: string | null;
  /** 圈子预留的 spot（拥有者 `g:<id>`），结束时归还。 */
  pool: string[];
  lastLine: string | null;
  lastSpeaker: string | null;
  /** 已排定的台词（例如被邀请者稍后说的"bora!"）。 */
  pending: { id: string; at: number; text: string }[];
}

export function ownerTag(g: Pick<Gathering, 'id'>): string {
  return `g:${g.id}`;
}

export function players(g: Gathering): Member[] {
  return g.members.filter((m) => m.role === 'player' && !m.left);
}

export function active(g: Gathering): Member[] {
  return g.members.filter((m) => !m.left);
}

// ---------------------------------------------------------------- 活动选择

const BASE: Readonly<Record<GatherKind, number>> = {
  tv: 10,
  videogame: 9,
  arcade: 5,
  pingpong: 9,
  kitchen: 12,
  talk: 8,
  rps: 8,
  mirror: 2,
};

/** 每个特质使各圈子的意愿乘以多少。 */
const TRAIT_K: Partial<Record<TraitId, Partial<Record<GatherKind, number>>>> = {
  series: { tv: 3 },
  games: { videogame: 3, arcade: 2.5 },
  esporte: { pingpong: 3, tv: 1.3 },
  competicao: { pingpong: 1.8, videogame: 1.8, rps: 1.8, arcade: 1.5 },
  apostas: { rps: 3.5 },
  fofoca: { kitchen: 2.5, talk: 1.8 },
  cafeina: { kitchen: 2.2 },
  piadas: { kitchen: 1.5, talk: 1.5 },
  vaidade: { mirror: 5 },
  timidez: { talk: 0.6, kitchen: 0.7, rps: 0.6, pingpong: 0.7, videogame: 0.8 },
  sonecas: { tv: 1.5, pingpong: 0.6 },
  economia: { rps: 0.4 },
  calma: { talk: 1.3, kitchen: 1.2, rps: 0.5, pingpong: 0.7 },
  leitura: { tv: 0.8 },
};

export function kindWeight(kind: GatherKind, p: Persona): number {
  let w = BASE[kind];
  for (const t of p.traits) w *= TRAIT_K[t]?.[kind] ?? 1;
  return w;
}

/** 在当前可行的圈子之间加权抽取（`avail[k]` 为 true）。 */
export function pickKind(rng: () => number, p: Persona, avail: Partial<Record<GatherKind, boolean>>): GatherKind | null {
  const kinds = (Object.keys(BASE) as GatherKind[]).filter((k) => avail[k]);
  let total = 0;
  for (const k of kinds) total += kindWeight(k, p);
  if (total <= 0) return null;
  let r = rng() * total;
  for (const k of kinds) {
    r -= kindWeight(k, p);
    if (r < 0) return k;
  }
  return kinds[kinds.length - 1] ?? null;
}

/**
 * 某同事作为搭档的评分：与活动的契合度、关系（友谊把她拉向任何圈子，
 * 竞争只拉向游戏）以及一点随机。
 */
export function partnerScore(kind: GatherKind, p: Persona, bond: Bond | null, rng: () => number): number {
  let s = kindWeight(kind, p) / BASE[kind] + p.sociability;
  if (bond === 'amizade') s += 1.2;
  if (bond === 'rivalidade') s += KINDS[kind].match ? 1.6 : -0.8;
  return s + rng() * 1.2;
}

/** 电视节目，按开机者的喜好决定。 */
export function pickProgram(rng: () => number, p: Persona): Program {
  if (hasTrait(p, 'esporte') && rng() < 0.7) return 'futebol';
  if (hasTrait(p, 'series') && rng() < 0.6) return 'novela';
  const r = rng();
  return r < 0.4 ? 'futebol' : r < 0.75 ? 'novela' : 'desenho';
}

// ---------------------------------------------------------------- 赌注与对局

/** 单次赌注上限。 */
export const MAX_BET = 50;

/**
 * 赌注金额（0 = 只为荣誉）。两人都有小金币时猜拳总带点赌注；
 * 对局则只在对手之间、或圈子里有"赌徒"时才带。
 */
export function betFor(kind: GatherKind, a: Persona, b: Persona, coinsA: number, coinsB: number, bond: Bond | null, rng: () => number): number {
  const cap = Math.min(coinsA, coinsB, MAX_BET);
  if (cap < 1) return 0;
  let v: number;
  if (kind === 'rps') {
    v = 10;
    if (hasTrait(a, 'apostas') || hasTrait(b, 'apostas')) v = 20;
    if (hasTrait(a, 'competicao')) v += 5;
  } else if (KINDS[kind].match) {
    const keen = bond === 'rivalidade' || hasTrait(a, 'apostas') || hasTrait(b, 'apostas');
    if (!keen && !(hasTrait(a, 'competicao') && rng() < 0.35)) return 0;
    if (keen && rng() < 0.3) return 0;
    v = bond === 'rivalidade' ? 15 : 10;
  } else return 0;
  if (hasTrait(a, 'economia') || hasTrait(b, 'economia')) v = 5;
  return Math.max(1, Math.min(cap, v));
}

/** 猜拳结果：0 平局，1 先手胜，2 后手胜。 */
export function rpsResult(a: Gesture, b: Gesture): 0 | 1 | 2 {
  if (a === b) return 0;
  const beats: Record<Gesture, Gesture> = { rock: 'scissors', scissors: 'paper', paper: 'rock' };
  return beats[a] === b ? 1 : 2;
}

export const GESTURES: readonly Gesture[] = ['rock', 'paper', 'scissors'];

/** 选出的手势（"好胜"的人略偏爱石头）。 */
export function pickGesture(rng: () => number, p: Persona): Gesture {
  if (hasTrait(p, 'competicao') && rng() < 0.2) return 'rock';
  return GESTURES[Math.floor(rng() * 3) % 3];
}

/** 按实力计算 A 对 B 赢得一分/一局的概率（0.15–0.85）。 */
export function winChance(skillA: number, skillB: number): number {
  return Math.max(0.15, Math.min(0.85, 0.5 + (skillA - skillB) * 0.6));
}

/** 赢下每局所需的分数。 */
export const TARGET: Readonly<Partial<Record<GatherKind, number>>> = { pingpong: 5, videogame: 2, arcade: 1 };

/** 每个手势头顶显示的图标（美术契约）。 */
export const GESTURE_ICON = { rock: 'hand_rock', paper: 'hand_paper', scissors: 'hand_scissors' } as const;
export const GESTURE_EMOJI: Readonly<Record<Gesture, string>> = { rock: '✊', paper: '✋', scissors: '✌️' };
