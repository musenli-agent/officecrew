// 房间搭建/拆除动画的曲线和参数（纯函数）。

export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

export function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

export function easeInBack(t: number): number {
  const c1 = 1.70158;
  return (c1 + 1) * t * t * t - c1 * t * t;
}

export function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

export interface BuildAnim {
  /** 0..1：可见地板的比例。 */
  floor: number;
  /** 0..1：墙壁。 */
  walls: number;
  /** 0..1：带名称的名牌。 */
  sign: number;
  /** 阶段（用于计算每个家具的缩放）。 */
  mode: 'none' | 'build' | 'dismantle';
  p: number;
}

export const NO_ANIM: BuildAnim = { floor: 1, walls: 1, sign: 1, mode: 'none', p: 1 };

export function buildAnim(phase: string, p: number): BuildAnim {
  if (phase === 'building') {
    return { floor: clamp01(p / 0.4), walls: easeOutCubic(clamp01((p - 0.22) / 0.3)), sign: easeOutCubic(clamp01((p - 0.84) / 0.16)), mode: 'build', p };
  }
  if (phase === 'dismantling') {
    return {
      floor: 1 - clamp01((p - 0.7) / 0.3),
      walls: 1 - clamp01((p - 0.47) / 0.25),
      sign: 1 - clamp01(p / 0.15),
      mode: 'dismantle',
      p,
    };
  }
  return NO_ANIM;
}

/** 动画期间家具的缩放（按顺序 0..1 错开的弹跳）。 */
export function furnitureScale(a: BuildAnim, order: number): number {
  if (a.mode === 'build') {
    const t = clamp01((a.p - (0.48 + order * 0.36)) / 0.13);
    return t <= 0 ? 0 : t >= 1 ? 1 : Math.max(0, easeOutBack(t));
  }
  if (a.mode === 'dismantle') {
    // 最后到达（高序号）的先离开
    const t = clamp01((a.p - (1 - order) * 0.33) / 0.12);
    return t <= 0 ? 1 : t >= 1 ? 0 : Math.max(0, 1 - easeInBack(t));
  }
  return 1;
}

/** 区域 w×h 中 tile (i, j) 地板扫描的相对延迟（0..1）。 */
export function sweepDelay(i: number, j: number, w: number, h: number): number {
  return (i + j * 0.8) / (w + h * 0.8);
}
