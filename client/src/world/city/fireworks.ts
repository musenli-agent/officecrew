// 城市广场（阶段 5）：本周集体目标的温度计（“agent 累计工作一万小时”）、市政厅的
// 牌子（“本周城市消耗 ≈ X”以及点亮的楼宇）、达成目标时的烟花（20 秒）以及
// 之后给所有人的本周装饰（灯杆之间的彩旗，从第二个目标起还有
// 季节装饰：十月的南瓜，年末的圣诞树和礼物）。全部只是视觉效果并在浏览器中完成，数据来自 `city` 和
// `city.fireworks`（服务器只做累加，且只在至少 10 栋楼宇点亮时）。
// 纯模型（有测试）；绘制使用世界 px（牌子和装饰带深度，烟花绘制在
// 夜色之上），牌子上的文字使用屏幕空间（清晰，与楼宇的招牌一样）。
import { autoThemeIdFor } from '../../../../shared/festival-theme';
import { tr } from '../../../../shared/i18n';
import { blockOrigin, FOUNTAIN, PLAZA } from '../../../../shared/world/city';
import { CITY_GOAL_IDS, type CityGoal } from '../../../../shared/world/protocol';
import type { WorldSceneCity } from '../../../../shared/world/api';
import { cityGoalLabel, compactNumber, tokenBandText } from '../../../../shared/world/social-labels';
import { renderSeasonalProp, type SeasonalProp } from '../../art/seasonal';
import { TILE } from '../../art/api';
import { CONFETTI_COLORS, Particles } from '../render/particles';

/** 广场上烟花的持续时间。 */
export const FIREWORKS_MS = 20_000;

// ------------------------------------------------------------------ 模型

export interface GoalView {
  /** 本周目标的 0..1。 */
  pct: number;
  /** "80%". */
  pctText: string;
  /** “一万小时 agent 工作时间”。 */
  label: string;
  /** “8 千 / 1 万 h”。 */
  progressText: string;
  /** 本周已达成的目标数（0 到 3）：广场的装饰。 */
  reached: number;
}

/** 本周已达成多少个目标（`goal` 那个是第一个未达成的，或者最后一个已达成的）。 */
export function goalsReached(goal: CityGoal | undefined): number {
  if (!goal) return 0;
  const i = CITY_GOAL_IDS.indexOf(goal.label);
  if (i < 0) return 0;
  return i + (goal.progress >= goal.target ? 1 : 0);
}

/** 温度计：没有目标时为 null（点亮的楼宇少于 10 栋时服务器不发送）。 */
export function goalView(city: WorldSceneCity | undefined | null): GoalView | null {
  const g = city?.goal;
  if (!g || !(g.target > 0)) return null;
  const pct = Math.max(0, Math.min(1, g.progress / g.target));
  return {
    pct,
    pctText: `${Math.floor(pct * 100)}%`,
    label: cityGoalLabel(g.label, g.target),
    progressText: tr('{0}/{1} 小时', [compactNumber(Math.floor(g.progress)), compactNumber(g.target)]),
    reached: goalsReached(g),
  };
}

/** 刚刚达成的目标（`goalId` = `city.fireworks` 的 "<星期>:<CityGoalId>"），已满，在烟花期间有效。 */
export function reachedGoalView(goalId: string): GoalView | null {
  const label = goalId.slice(goalId.lastIndexOf(':') + 1) as CityGoal['label'];
  const i = CITY_GOAL_IDS.indexOf(label);
  if (i < 0) return null;
  return { pct: 1, pctText: '100%', label: cityGoalLabel(label), progressText: tr('目标达成！'), reached: i + 1 };
}

/** 市政厅的牌子：本周城市的 tokens（带状显示）以及点亮的楼宇数。 */
export function cityHallView(city: WorldSceneCity | undefined | null): { tokens: string; lit: string } | null {
  if (!city) return null;
  return {
    tokens: city.tokensBand === undefined ? tr('至少有 10 栋建筑时显示总量。') : tr('本周城市使用了约 {0}', [tokenBandText(city.tokensBand)]),
    lit: city.lit === 1 ? tr('当前 1 栋建筑亮灯') : tr('当前 {0} 栋建筑亮灯', [compactNumber(city.lit)]),
  };
}

/** 季节性装饰（按观看者的日期）：春节、国庆、中秋、万圣、圣诞，其余时间派对。 */
export type Ornament = 'halloween' | 'christmas' | 'mid_autumn' | 'national_day' | 'spring_festival' | 'party';

export function ornamentFor(date: Date): Ornament {
  const t = autoThemeIdFor(date);
  if (t === 'spring_festival') return 'spring_festival';
  if (t === 'national_day') return 'national_day';
  if (t === 'mid_autumn') return 'mid_autumn';
  if (t === 'halloween') return 'halloween';
  if (t === 'christmas') return 'christmas';
  return 'party';
}

// ------------------------------------------------------------------ 广场上各物件的位置（世界 px）

const O = blockOrigin(PLAZA);
const PX = (t: number) => (O.x + t) * TILE;
const PY = (t: number) => (O.y + t) * TILE;

/** 两块牌子（中心与底部，世界 px）：温度计在北侧道路左边，市政厅在右边。 */
export const BOARDS = {
  goal: { x: PX(15.5), y: PY(7.6) },
  hall: { x: PX(26.5), y: PY(7.6) },
  w: 84,
  h: 52,
  posts: 12,
} as const;

/** 喷泉中心（世界 px）：烟花从这里升起。 */
export const FOUNTAIN_PX = { x: PX(FOUNTAIN.x + FOUNTAIN.w / 2), y: PY(FOUNTAIN.y + FOUNTAIN.h / 2) };

/** 广场上挂彩旗的灯杆（世界 px，灯的位置）。 */
export const BUNTING: ReadonlyArray<readonly [number, number, number, number]> = [
  [PX(12) + 8, PY(4) - 30, PX(30) + 8, PY(4) - 30],
  [PX(12) + 8, PY(19) - 30, PX(30) + 8, PY(19) - 30],
];

// ------------------------------------------------------------------ 烟花

const SPARK_COLORS: readonly string[] = ['#ff5d73', '#ffd166', '#7cf3ff', '#b28dff', '#6dff9e', '#ff9f43', '#ffffff', '#ff7ad9'];
/** 白色的索引（火箭的尾迹）。 */
const WHITE = 6;

interface Rocket {
  x: number;
  y: number;
  vx: number;
  vy: number;
  burstY: number;
  color: number;
}

/**
 * 烟花：从广场升起的火箭，炸开成带闪光的火花球（用类型化数组实现的固定池，
 * 每帧不分配内存），另有开始时落在广场上的办公室彩纸（render/particles.ts）。
 */
export class Fireworks {
  private readonly cap = 2400;
  private n = 0;
  private readonly x = new Float32Array(this.cap);
  private readonly y = new Float32Array(this.cap);
  private readonly vx = new Float32Array(this.cap);
  private readonly vy = new Float32Array(this.cap);
  private readonly age = new Float32Array(this.cap);
  private readonly life = new Float32Array(this.cap);
  private readonly color = new Uint8Array(this.cap);
  private readonly rockets: Rocket[] = [];
  /** 爆炸的闪光：x、y、颜色和时间。 */
  private readonly flashes: Array<{ x: number; y: number; color: number; at: number }> = [];
  readonly confetti = new Particles(500);
  private until = 0;
  private nextLaunch = 0;
  private started = 0;
  private clock = 0;

  constructor(private readonly random: () => number = Math.random) {}

  get active(): boolean {
    return this.n > 0 || this.rockets.length > 0 || this.confetti.count > 0 || this.flashes.length > 0;
  }

  /** 烟花在空中（直到 20 秒结束）。 */
  showing(now: number): boolean {
    return now < this.until;
  }

  /** 开始庆祝：`ms` 时长的火箭，第一轮同时四发，以及彩纸。 */
  start(now: number, ms = FIREWORKS_MS): void {
    this.started = now;
    this.until = now + ms;
    this.nextLaunch = now + 700;
    for (let i = 0; i < 4; i++) this.launch((i + 0.5) / 4);
    for (let i = 0; i < 40; i++) this.confetti.confettiFall(FOUNTAIN_PX.x + (this.random() - 0.5) * 560, FOUNTAIN_PX.y - 200 - this.random() * 80, 260 + this.random() * 80);
  }

  stop(): void {
    this.until = 0;
    this.n = 0;
    this.rockets.length = 0;
    this.flashes.length = 0;
    this.confetti.clear();
  }

  private launch(spread = this.random()): void {
    const x = FOUNTAIN_PX.x + (spread - 0.5) * 520;
    const burstY = FOUNTAIN_PX.y - 170 - this.random() * 120;
    // 约 1 秒内升到爆炸点，带轻微侧向偏移
    this.rockets.push({ x, y: FOUNTAIN_PX.y - 6, vx: (this.random() - 0.5) * 30, vy: -(250 + this.random() * 60), burstY, color: Math.floor(this.random() * SPARK_COLORS.length) });
  }

  private spark(x: number, y: number, vx: number, vy: number, life: number, color: number): void {
    if (this.n >= this.cap) return;
    const i = this.n++;
    this.x[i] = x;
    this.y[i] = y;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.age[i] = 0;
    this.life[i] = life;
    this.color[i] = color;
  }

  private burst(r: Rocket): void {
    const kind = this.random();
    const count = 70 + Math.floor(this.random() * 40);
    const speed = 120 + this.random() * 60;
    const second = (r.color + 1 + Math.floor(this.random() * (SPARK_COLORS.length - 1))) % SPARK_COLORS.length;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + this.random() * 0.15;
      // 环形（外壳）、实心球或心形（城市的标志动作）
      let s = kind < 0.3 ? speed : speed * Math.sqrt(0.15 + this.random() * 0.85);
      let dx = Math.cos(a);
      let dy = Math.sin(a);
      if (kind > 0.85) {
        const t = a;
        dx = (16 * Math.sin(t) ** 3) / 17;
        dy = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 17;
        s = speed * 0.9;
      }
      this.spark(r.x, r.y, dx * s, dy * s, 1.3 + this.random() * 0.8, kind > 0.85 ? 0 : i % 4 === 0 ? second : r.color);
    }
    this.flashes.push({ x: r.x, y: r.y, color: r.color, at: this.clock });
  }

  update(now: number, dt: number): void {
    const d = Math.min(0.1, Math.max(0, dt));
    this.clock = now;
    if (now < this.until && now >= this.nextLaunch) {
      this.launch();
      if (this.random() < 0.45) this.launch();
      // “大结局”：最后 15% 时，一轮接一轮
      const t = (now - this.started) / Math.max(1, this.until - this.started);
      this.nextLaunch = now + (t > 0.85 ? 120 : 300 + this.random() * 380);
    }
    for (let i = this.rockets.length - 1; i >= 0; i--) {
      const r = this.rockets[i]!;
      r.x += r.vx * d;
      r.y += r.vy * d;
      r.vy += 70 * d;
      // 火箭的火花尾迹
      this.spark(r.x + (this.random() - 0.5) * 2, r.y + 3, (this.random() - 0.5) * 10, 14 + this.random() * 12, 0.45, WHITE);
      if (r.y <= r.burstY || r.vy >= -30) {
        this.burst(r);
        this.rockets.splice(i, 1);
      }
    }
    for (let i = this.flashes.length - 1; i >= 0; i--) if (now - this.flashes[i]!.at > 320) this.flashes.splice(i, 1);
    let i = 0;
    while (i < this.n) {
      this.age[i] += d;
      if (this.age[i] >= this.life[i]) {
        const j = --this.n;
        this.x[i] = this.x[j];
        this.y[i] = this.y[j];
        this.vx[i] = this.vx[j];
        this.vy[i] = this.vy[j];
        this.age[i] = this.age[j];
        this.life[i] = this.life[j];
        this.color[i] = this.color[j];
        continue;
      }
      this.vx[i] *= Math.max(0, 1 - 1.15 * d);
      this.vy[i] = this.vy[i] * Math.max(0, 1 - 1.15 * d) + 52 * d;
      this.x[i] += this.vx[i] * d;
      this.y[i] += this.vy[i] * d;
      i++;
    }
    this.confetti.update(d);
  }

  /** 位于一切之上（世界 px）：闪光、火箭、带辉光的火花以及彩纸。 */
  draw(ctx: CanvasRenderingContext2D, now: number, view: { x0: number; y0: number; x1: number; y1: number }, night: number): void {
    if (!this.active) return;
    ctx.save();
    const glow = 0.35 + night * 0.65;
    // 爆炸的闪光（加法混合：夜里照亮周围的天空）
    ctx.globalCompositeOperation = 'lighter';
    for (const f of this.flashes) {
      const t = (now - f.at) / 320;
      if (t < 0 || t > 1) continue;
      const rad = 18 + t * 40;
      const g = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, rad);
      g.addColorStop(0, `rgba(255,255,255,${(0.55 * (1 - t) * glow).toFixed(3)})`);
      g.addColorStop(0.4, `${SPARK_COLORS[f.color]}${Math.round(90 * (1 - t) * glow).toString(16).padStart(2, '0')}`);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(f.x - rad, f.y - rad, rad * 2, rad * 2);
    }
    // 每颗火花周围的辉光
    for (let i = 0; i < this.n; i += 2) {
      const left = 1 - this.age[i] / this.life[i];
      ctx.globalAlpha = left * 0.22 * glow;
      ctx.fillStyle = SPARK_COLORS[this.color[i] % SPARK_COLORS.length]!;
      ctx.fillRect(Math.round(this.x[i]) - 1, Math.round(this.y[i]) - 1, 4, 4);
    }
    ctx.globalCompositeOperation = 'source-over';
    for (const r of this.rockets) {
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#fff4c8';
      ctx.fillRect(Math.round(r.x), Math.round(r.y), 2, 3);
    }
    for (let i = 0; i < this.n; i++) {
      const x = Math.round(this.x[i]);
      const y = Math.round(this.y[i]);
      if (x < view.x0 - 4 || x > view.x1 + 4 || y < view.y0 - 4 || y > view.y1 + 4) continue;
      const left = 1 - this.age[i] / this.life[i];
      // 生命末期闪烁（“噼啪”效果）
      if (left < 0.35 && Math.sin(now / 35 + i * 1.7) < 0) continue;
      ctx.globalAlpha = Math.min(1, left * 1.8);
      ctx.fillStyle = left > 0.75 ? '#fffbe8' : SPARK_COLORS[this.color[i] % SPARK_COLORS.length]!;
      const size = left > 0.45 ? 2 : 1;
      ctx.fillRect(x, y, size, size);
    }
    ctx.globalAlpha = 1;
    this.confetti.draw(ctx, view.x0, view.y0, view.x1, view.y1, now);
    ctx.restore();
  }
}

// ------------------------------------------------------------------ 广场的牌子（世界 px）

/** 立在两根柱子上的木牌（中心在 `cx`，底部在 `by`），带深色面板。 */
function drawBoardFrame(ctx: CanvasRenderingContext2D, cx: number, by: number, accent: string): { x: number; y: number; w: number; h: number } {
  const w = BOARDS.w;
  const h = BOARDS.h;
  const x = Math.round(cx - w / 2);
  const y = Math.round(by - BOARDS.posts - h);
  // 地面阴影
  ctx.fillStyle = 'rgba(30,36,48,0.22)';
  ctx.fillRect(x + 4, by - 2, w - 4, 3);
  // 柱子
  for (const px of [x + 8, x + w - 11]) {
    ctx.fillStyle = '#3b2a1f';
    ctx.fillRect(px, y + h - 2, 3, BOARDS.posts + 2);
    ctx.fillStyle = '#6b4a33';
    ctx.fillRect(px, y + h - 2, 1, BOARDS.posts + 2);
  }
  // 边框和面板
  ctx.fillStyle = '#2a1d16';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#8a5f3f';
  ctx.fillRect(x + 1, y + 1, w - 2, h - 2);
  ctx.fillStyle = '#a8784f';
  ctx.fillRect(x + 1, y + 1, w - 2, 1);
  ctx.fillStyle = '#1b2233';
  ctx.fillRect(x + 3, y + 3, w - 6, h - 6);
  // 标题的色带
  ctx.fillStyle = accent;
  ctx.fillRect(x + 3, y + 3, w - 6, 8);
  ctx.fillStyle = 'rgba(255,255,255,0.25)';
  ctx.fillRect(x + 3, y + 3, w - 6, 1);
  return { x: x + 3, y: y + 3, w: w - 6, h: h - 6 };
}

/** 温度计（左侧面板）：带目标柱的玻璃管、球泡和 25% 刻度。 */
export function drawGoalBoard(ctx: CanvasRenderingContext2D, goal: GoalView | null, now: number): void {
  const p = drawBoardFrame(ctx, BOARDS.goal.x, BOARDS.goal.y, '#c8443c');
  const tx = p.x + 6;
  const top = p.y + 13;
  const bottom = p.y + p.h - 7;
  // 玻璃管
  ctx.fillStyle = '#0d1018';
  ctx.fillRect(tx - 1, top - 1, 6, bottom - top + 2);
  ctx.fillStyle = '#d8e4f0';
  ctx.fillRect(tx, top, 4, bottom - top);
  // 球泡
  ctx.fillStyle = '#0d1018';
  ctx.fillRect(tx - 2, bottom - 1, 8, 6);
  ctx.fillStyle = '#e8473f';
  ctx.fillRect(tx - 1, bottom, 6, 4);
  // 柱子（缓慢升到数值，并在顶部脉动）
  const pct = goal?.pct ?? 0;
  const hgt = Math.round((bottom - top) * pct);
  if (hgt > 0) {
    ctx.fillStyle = '#e8473f';
    ctx.fillRect(tx + 1, bottom - hgt, 2, hgt);
    ctx.fillStyle = '#ff9c74';
    ctx.fillRect(tx + 1, bottom - hgt, 1, hgt);
    if (Math.sin(now / 300) > 0) {
      ctx.fillStyle = '#ffd7a0';
      ctx.fillRect(tx + 1, bottom - hgt, 2, 1);
    }
  }
  // 25% 刻度
  ctx.fillStyle = '#7d8aa3';
  for (let k = 1; k < 4; k++) ctx.fillRect(tx + 5, Math.round(bottom - ((bottom - top) * k) / 4), 2, 1);
  // 顶部的目标旗
  ctx.fillStyle = '#ffd166';
  ctx.fillRect(tx + 6, top - 1, 4, 3);
  ctx.fillStyle = '#c9a24a';
  ctx.fillRect(tx + 5, top - 1, 1, 6);
}

/** 市政厅的牌子（右侧面板）：角落里一座亮着的小楼。 */
export function drawHallBoard(ctx: CanvasRenderingContext2D, lit: boolean): void {
  const p = drawBoardFrame(ctx, BOARDS.hall.x, BOARDS.hall.y, '#2f6fa8');
  // 微缩的市政厅：山花、立柱和亮灯的窗户
  const x = p.x + 4;
  const y = p.y + 15;
  ctx.fillStyle = '#c9c2b2';
  ctx.fillRect(x, y + 5, 14, 11);
  ctx.fillStyle = '#e8e2d4';
  ctx.fillRect(x - 1, y + 3, 16, 2);
  ctx.fillRect(x + 2, y + 1, 10, 2);
  ctx.fillRect(x + 5, y, 4, 1);
  ctx.fillStyle = lit ? '#ffd27a' : '#4a5468';
  for (const cx of [x + 2, x + 6, x + 10]) ctx.fillRect(cx, y + 7, 2, 4);
  ctx.fillStyle = '#8f8676';
  ctx.fillRect(x - 1, y + 16, 16, 1);
}

/** 两块牌子的文字，使用屏幕空间（CSS px），基于面板的矩形。 */
export function boardTextRects(): { goal: { x: number; y: number; w: number }; hall: { x: number; y: number; w: number } } {
  const top = (by: number) => by - BOARDS.posts - BOARDS.h + 3;
  return {
    goal: { x: BOARDS.goal.x - BOARDS.w / 2 + 3, y: top(BOARDS.goal.y), w: BOARDS.w - 6 },
    hall: { x: BOARDS.hall.x - BOARDS.w / 2 + 3, y: top(BOARDS.hall.y), w: BOARDS.w - 6 },
  };
}

// ------------------------------------------------------------------ 装饰（达成目标之后）

/** 彩旗的绳子在 `t`（0..1）处的位置，从一根灯杆到另一根（世界 px）。 */
function rope(x0: number, y0: number, x1: number, y1: number, t: number): { x: number; y: number } {
  return { x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t + Math.sin(t * Math.PI) * 14 };
}

/** 从一根灯杆到另一根的彩旗（世界 px），随风摆动。 */
export function drawBunting(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, now: number): void {
  const n = 24;
  ctx.fillStyle = '#4a3b2e';
  for (let i = 0; i <= 120; i++) {
    const p = rope(x0, y0, x1, y1, i / 120);
    ctx.fillRect(Math.round(p.x), Math.round(p.y), 1, 1);
  }
  for (let i = 1; i < n; i++) {
    const p = rope(x0, y0, x1, y1, i / n);
    const x = Math.round(p.x);
    const y = Math.round(p.y);
    const sway = Math.sin(now / 380 + i * 0.9) > 0.4 ? 1 : 0;
    const c = CONFETTI_COLORS[i % CONFETTI_COLORS.length]!;
    // 朝下的 7 × 7 小旗，上方有一条浅色带
    ctx.fillStyle = 'rgba(20,24,33,0.35)';
    ctx.fillRect(x - 2, y + 2, 7, 1);
    ctx.fillStyle = c;
    for (let r = 0; r < 6; r++) ctx.fillRect(x - 3 + Math.floor(r / 2) + (r > 2 ? sway : 0), y + 1 + r, 7 - Math.floor(r / 2) * 2, 1);
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.fillRect(x - 3, y + 1, 7, 1);
  }
}

/** 彩旗之间的小灯，位于夜色之上（缓慢闪烁）。 */
export function drawBuntingLights(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, now: number, night: number): void {
  if (night < 0.15) return;
  const n = 24;
  for (let i = 0; i < n; i++) {
    const p = rope(x0, y0, x1, y1, (i + 0.5) / n);
    const on = 0.55 + 0.45 * Math.sin(now / 520 + i * 1.3);
    ctx.globalAlpha = night * on;
    ctx.fillStyle = i % 3 === 0 ? '#ffd27a' : i % 3 === 1 ? '#ff9db0' : '#9ae7ff';
    ctx.fillRect(Math.round(p.x), Math.round(p.y), 2, 2);
    ctx.globalAlpha = night * on * 0.25;
    ctx.fillRect(Math.round(p.x) - 2, Math.round(p.y) - 2, 6, 6);
  }
  ctx.globalAlpha = 1;
}

const seasonalCache = new Map<SeasonalProp, HTMLCanvasElement>();

/** 一个季节装饰（办公室 sprite，40×64），底部位于世界 px 的 (x, y)。 */
export function drawSeasonal(ctx: CanvasRenderingContext2D, kind: SeasonalProp, x: number, y: number): void {
  let c = seasonalCache.get(kind);
  if (!c) {
    const { buf } = renderSeasonalProp(kind);
    c = document.createElement('canvas');
    c.width = buf.w;
    c.height = buf.h;
    c.getContext('2d')!.putImageData(new ImageData(buf.data, buf.w, buf.h), 0, 0);
    seasonalCache.set(kind, c);
  }
  ctx.drawImage(c, Math.round(x - 20), Math.round(y - 60));
}

/** 喷泉周围季节装饰的位置（底部为世界 px）以及具体是哪一个。 */
export function seasonalSpots(o: Ornament): Array<{ kind: SeasonalProp; x: number; y: number }> {
  const f = FOUNTAIN;
  const spots: Array<[number, number]> = [
    [f.x - 2.5, f.y + 1.2],
    [f.x + f.w + 2.5, f.y + 1.2],
    [f.x - 1.2, f.y + f.h + 1.1],
    [f.x + f.w + 1.2, f.y + f.h + 1.1],
  ];
  const kinds: SeasonalProp[] = o === 'halloween' ? ['pumpkin', 'pumpkin', 'ghost', 'pumpkin']
    : o === 'christmas' ? ['tree', 'tree', 'gift', 'gift']
    : o === 'mid_autumn' ? ['lantern', 'mooncake', 'mooncake', 'lantern']
    : o === 'national_day' ? ['flag', 'lantern', 'lantern', 'flag']
    : o === 'spring_festival' ? ['couplet', 'firecracker', 'firecracker', 'couplet']
    : ['gift', 'gift', 'gift', 'gift'];
  return spots.map(([tx, ty], i) => ({ kind: kinds[i]!, x: PX(tx), y: PY(ty) }));
}
