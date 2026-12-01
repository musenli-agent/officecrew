// 昼夜循环（纯函数）：一天中的阶段、光照水平以及外部和内部区域按本地时间的乘法颜色，
// 有效小时（偏好、URL 的 ?hora=）和参数的读取。
// 绘制（灯光贴图、光晕）在 lighting.ts 中。
import type { DaylightMode } from '../api';

export type { DaylightMode };
export type DayPhase = 'madrugada' | 'amanhecer' | 'dia' | 'entardecer' | 'noite';

export type Rgb = readonly [number, number, number];

export interface Ambient {
  hour: number;
  phase: DayPhase;
  /** 0 = 大白天，1 = 夜深。 */
  night: number;
  /** 0..1：清晨/黄昏暖色调的强度。 */
  warm: number;
  /** 乘法叠加到外部区域（草坪、街道、花园）。 */
  outside: Rgb;
  /** 乘法叠加到亮灯的内部（有人房间、走廊、前台）。 */
  inside: Rgb;
  /** 乘法叠加到夜间无人的公共区域（看守灯）。 */
  dim: Rgb;
}

/** 循环固定在"始终白天"/"始终夜晚"时使用的小时。 */
export const FIXED_DAY_HOUR = 13.5;
export const FIXED_NIGHT_HOUR = 22.5;

export const WHITE: Rgb = [255, 255, 255];
/** 灯泡光（夜间室内，暖白、舒适）。 */
const LAMP: Rgb = [244, 220, 184];
/** 低垂的太阳从窗户射入（清晨/黄昏）。 */
const SUN: Rgb = [255, 222, 184];
/** 夜间无人的公共区域：泛蓝的半明半暗。 */
const VIGIL: Rgb = [138, 144, 180];

/**
 * 全天天空的关键帧：[小时, 夜晚, 暖色, 外部颜色]。线性插值，午夜处的
 * 回卷连续（0 时与 24 时相同）。凌晨比夜晚开始时更暗一些；
 * 清晨经过紫罗兰色和粉红色，黄昏经过金色和橙色，直到暮色的紫色。
 */
const KEYS: readonly (readonly [number, number, number, Rgb])[] = [
  [0, 1, 0, [70, 84, 140]],
  [4.5, 1, 0, [72, 86, 142]],
  [5.25, 0.86, 0.25, [104, 100, 156]],
  [5.9, 0.56, 0.8, [190, 146, 168]],
  [6.5, 0.2, 1, [255, 208, 174]],
  [7.25, 0, 0.35, [255, 238, 220]],
  [8, 0, 0, WHITE],
  [16.25, 0, 0, WHITE],
  [17.25, 0.04, 0.45, [255, 236, 206]],
  [18, 0.24, 1, [255, 202, 162]],
  [18.6, 0.55, 0.75, [194, 148, 164]],
  [19.25, 0.85, 0.3, [110, 108, 162]],
  [20, 1, 0, [80, 96, 150]],
  [24, 1, 0, [70, 84, 140]],
];

const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);

/** 归一化到 [0, 24) 的小时。 */
export function wrapHour(hour: number): number {
  if (!Number.isFinite(hour)) return 0;
  return ((hour % 24) + 24) % 24;
}

export function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const k = clamp(t, 0, 1);
  return [Math.round(a[0] + (b[0] - a[0]) * k), Math.round(a[1] + (b[1] - a[1]) * k), Math.round(a[2] + (b[2] - a[2]) * k)];
}

export function phaseOf(hour: number): DayPhase {
  const h = wrapHour(hour);
  if (h < 5) return 'madrugada';
  if (h < 7) return 'amanhecer';
  if (h < 17) return 'dia';
  if (h < 19) return 'entardecer';
  return 'noite';
}

/** 按小数小时（0–24）的光照水平和颜色。 */
export function ambientAt(hour: number): Ambient {
  const h = wrapHour(hour);
  let i = 0;
  while (i < KEYS.length - 2 && KEYS[i + 1][0] <= h) i++;
  const [h0, n0, w0, c0] = KEYS[i];
  const [h1, n1, w1, c1] = KEYS[i + 1];
  const u = (h - h0) / Math.max(1e-6, h1 - h0);
  const night = n0 + (n1 - n0) * u;
  const warm = w0 + (w1 - w0) * u;
  const outside = mixRgb(c0, c1, u);
  // 亮灯的内部：夜间为暖白灯光；白天，一缕低垂的阳光从窗户透入
  const inside = mixRgb(mixRgb(WHITE, LAMP, night), SUN, warm * (1 - night) * 0.55);
  const dim = mixRgb(WHITE, VIGIL, night);
  return { hour: h, phase: phaseOf(h), night, warm, outside, inside, dim };
}

/** 中性环境（大白天）：乘以它不会改变任何东西。 */
export function isNeutral(a: Ambient): boolean {
  return a.night < 0.005 && a.outside[0] >= 254 && a.outside[1] >= 254 && a.outside[2] >= 254 && a.inside[2] >= 254;
}

/** 让 `cur` 趋近 `target`（切换偏好或固定时间时平滑过渡）。 */
export function approachAmbient(cur: Ambient, target: Ambient, k: number): Ambient {
  const t = clamp(k, 0, 1);
  if (t >= 1) return target;
  const lerp = (a: number, b: number) => a + (b - a) * t;
  return {
    hour: target.hour,
    phase: target.phase,
    night: lerp(cur.night, target.night),
    warm: lerp(cur.warm, target.warm),
    outside: mixRgb(cur.outside, target.outside, t),
    inside: mixRgb(cur.inside, target.inside, t),
    dim: mixRgb(cur.dim, target.dim, t),
  };
}

/** 两个环境之间的距离（用于判断过渡是否结束）。 */
export function ambientDistance(a: Ambient, b: Ambient): number {
  let d = Math.abs(a.night - b.night) * 255 + Math.abs(a.warm - b.warm) * 255;
  for (let i = 0; i < 3; i++) d += Math.abs(a.outside[i] - b.outside[i]) + Math.abs(a.inside[i] - b.inside[i]) + Math.abs(a.dim[i] - b.dim[i]);
  return d;
}

/**
 * 北墙窗户的阳光带：地板上的长度（世界坐标 px）、每下降 1px 的
 * 水平倾斜（早晨为负：太阳从东边来，光线向西倒）和
 * 不透明度。阳光时段之外为 null。太阳越低光带越长，在清晨
 * 和傍晚时分最强。
 */
export function sunbeamAt(hour: number): { len: number; skew: number; alpha: number } | null {
  const h = wrapHour(hour);
  if (h <= 6.1 || h >= 18.4) return null;
  // 太阳的弧度：日出（6 时）和日落（18 时）为 0，正午为 1
  const p = clamp((h - 6) / 12, 0, 1);
  const elevation = Math.sin(p * Math.PI);
  const len = clamp(18 + (1 - elevation) * 70, 18, 88);
  const skew = clamp(-Math.cos(p * Math.PI) * 0.9, -0.9, 0.9);
  // 在日出/日落附近平缓出现和消失；清晨和傍晚达到峰值
  const edge = Math.min(clamp((h - 6.1) / 0.6, 0, 1), clamp((18.4 - h) / 0.6, 0, 1));
  const golden = Math.max(0, 1 - Math.abs(h - 7.2) / 1.6, 1 - Math.abs(h - 17.2) / 1.6);
  return { len: Math.round(len), skew, alpha: edge * (0.12 + 0.2 * golden) };
}

/**
 * 读取 URL 的小时参数（`?hora=21:30`、`21h30`、`21h`、`21`、`6:05`）。
 * 返回小数小时（0–24），缺失/无效时返回 null。
 */
export function parseHourParam(search: string | null | undefined): number | null {
  if (!search) return null;
  let raw: string | null;
  try {
    raw = new URLSearchParams(search).get('hora');
  } catch {
    return null;
  }
  if (raw === null) return null;
  const m = /^\s*(\d{1,2})(?:\s*[:h]\s*(\d{2})?)?\s*$/i.exec(raw);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = m[2] === undefined ? 0 : Number(m[2]);
  if (hh > 24 || mm > 59 || (hh === 24 && mm > 0)) return null;
  return wrapHour(hh + mm / 60);
}

/** 循环的有效小时：强制值（URL/调试）优先于偏好；否则用本地时间。 */
export function effectiveHour(mode: DaylightMode, override: number | null, date: Date): number {
  if (override !== null && Number.isFinite(override)) return wrapHour(override);
  if (mode === 'day') return FIXED_DAY_HOUR;
  if (mode === 'night') return FIXED_NIGHT_HOUR;
  return date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600;
}

/** 从世界选项中得到的循环模式（`dayNight` 是旧开关，仍然接受）。 */
export function daylightModeOf(o: { daylight?: DaylightMode; dayNight: boolean }): DaylightMode {
  if (o.daylight === 'auto' || o.daylight === 'day' || o.daylight === 'night') return o.daylight;
  return o.dayNight ? 'auto' : 'day';
}

export function rgbCss(c: Rgb): string {
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}
