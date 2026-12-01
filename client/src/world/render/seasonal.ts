import type { CharacterFrameRequest, FurnitureKind, Sprite, WallStyle } from '../../art/api';
import { mix } from '../../art/core/color';
import { hash32 } from '../../../../shared/hash';
import { renderSeasonalProp, type SeasonalProp } from '../../art/seasonal';
import type { SeasonalTheme } from '../api';
import type { AreaLayout, WallSegment } from '../layout/types';

/**
 * 各节日主题的视觉配置。所有绘制函数查这张表，避免散落的 `=== christmas ? A : B` 二元分支
 * 让新主题静默落入万圣节样式。新增主题时在这里补一行即可。
 */
type ThemeLook = {
  rug: string;          // 地毯底色
  rugPattern: string;   // 地毯图案色
  wallMix: string;      // 墙面混合色
  wallTrim: string;     // 墙面描边色
  lightLine: string;    // 墙上彩灯线色
  lightBulb: string;    // 彩灯灯泡色
  lightGlow: string;    // 光晕中心色
  propTall: SeasonalProp;  // 复用高植物的装饰
  propSmall: SeasonalProp; // 复用小植物的装饰
  elevator: SeasonalProp;  // 电梯门框装饰
};

const LOOKS: Record<Exclude<SeasonalTheme, 'none'>, ThemeLook> = {
  christmas: {
    rug: '#a93649', rugPattern: '#ddb66e', wallMix: '#ffe3b4', wallTrim: '#4e7756',
    lightLine: '#347653', lightBulb: '#f5d491', lightGlow: '#ffd58b',
    propTall: 'tree', propSmall: 'gift', elevator: 'wreath',
  },
  halloween: {
    rug: '#60416f', rugPattern: '#e5a457', wallMix: '#bc97d1', wallTrim: '#725486',
    lightLine: '#584068', lightBulb: '#eea24d', lightGlow: '#d8a5ed',
    propTall: 'ghost', propSmall: 'pumpkin', elevator: 'bat',
  },
  mid_autumn: {
    rug: '#8a5a3c', rugPattern: '#f0d78a', wallMix: '#ffe6b0', wallTrim: '#8a6a3a',
    lightLine: '#a8823a', lightBulb: '#f6d98a', lightGlow: '#ffdf9a',
    propTall: 'lantern', propSmall: 'mooncake', elevator: 'lantern',
  },
  national_day: {
    rug: '#9c3540', rugPattern: '#f2cf6a', wallMix: '#ffd9c0', wallTrim: '#a33c44',
    lightLine: '#c02e3a', lightBulb: '#f6d98a', lightGlow: '#ffc08a',
    propTall: 'flag', propSmall: 'lantern', elevator: 'flag',
  },
  spring_festival: {
    rug: '#8f2f35', rugPattern: '#f6d98a', wallMix: '#ffe2b8', wallTrim: '#9c2f2f',
    lightLine: '#b62f2f', lightBulb: '#ffe08a', lightGlow: '#ffbf7a',
    propTall: 'couplet', propSmall: 'firecracker', elevator: 'couplet',
  },
};

const sprites = new Map<SeasonalProp, Sprite>();
function prop(kind: SeasonalProp): Sprite {
  let sprite = sprites.get(kind);
  if (!sprite) {
    const { buf, ax, ay } = renderSeasonalProp(kind);
    const canvas = document.createElement('canvas');
    canvas.width = buf.w;
    canvas.height = buf.h;
    canvas.getContext('2d')!.putImageData(new ImageData(buf.data, buf.w, buf.h), 0, 0);
    sprites.set(kind, sprite = { canvas, ax, ay });
  }
  return sprite;
}

export function seasonalCostume(theme: SeasonalTheme, seed: number): CharacterFrameRequest['costume'] {
  if (theme === 'christmas') return 'santa';
  if (theme === 'halloween') return (['witch', 'pumpkin', 'vampire'] as const)[(seed >>> 0) % 3];
  // 春节/中秋/国庆沿用日常服装，靠环境装饰体现节日。
  return undefined;
}

/** 复用植物的占地：不产生新的碰撞或路径变化。 */
export function seasonalFurniture(theme: SeasonalTheme, kind: FurnitureKind, area: AreaLayout, seed: number): Sprite | null {
  if (theme === 'none' || area.kind === 'restroom') return null;
  const look = LOOKS[theme];
  if (kind === 'plant_tall') {
    const first = area.furniture.find((f) => f.kind === 'plant_tall');
    if (!first || hash32(first.id) !== seed) return null;
    // 万圣节按种子在幽灵/南瓜间变化，其余主题固定。
    const tall = theme === 'halloween' ? (seed % 3 === 0 ? 'ghost' : 'pumpkin') : look!.propTall;
    return prop(tall);
  }
  if (kind === 'plant_small') return prop(look!.propSmall);
  return null;
}

export function seasonalRugColor(theme: SeasonalTheme, original: string): string {
  return theme === 'none' ? original : LOOKS[theme].rug;
}

export function seasonalWallStyle(theme: SeasonalTheme, original: WallStyle): WallStyle {
  if (theme === 'none' || original.pattern === 'glass') return original;
  const look = LOOKS[theme];
  return { ...original, base: mix(original.base, look.wallMix, 0.18), trim: look.wallTrim };
}

/** 地毯图案（与地板一起缓存）。 */
export function decorateSeasonalRug(ctx: CanvasRenderingContext2D, theme: SeasonalTheme, rug: { x: number; y: number; w: number; h: number }): void {
  if (theme === 'none') return;
  const x = Math.round(rug.x), y = Math.round(rug.y), w = Math.floor(rug.w), h = Math.floor(rug.h);
  if (w < 25 || h < 16) return;
  const look = LOOKS[theme];
  ctx.save();
  ctx.fillStyle = look.rugPattern;
  ctx.fillRect(x + 4, y + 4, w - 8, 1);
  ctx.fillRect(x + 4, y + h - 5, w - 8, 1);
  for (let cx = x + 14; cx < x + w - 10; cx += 28) {
    const cy = Math.round(y + h / 2);
    if (theme === 'christmas') {
      // 雪花
      ctx.fillRect(cx - 4, cy, 9, 1);
      ctx.fillRect(cx, cy - 4, 1, 9);
      for (const d of [-2, 2]) {
        ctx.fillRect(cx + d, cy + d, 1, 1);
        ctx.fillRect(cx + d, cy - d, 1, 1);
      }
    } else if (theme === 'mid_autumn') {
      // 满月：金色圆环
      ctx.fillStyle = '#f6d98a';
      ctx.fillRect(cx - 3, cy - 3, 7, 7);
      ctx.fillStyle = look.rug;
      ctx.fillRect(cx - 1, cy - 2, 3, 5);
      ctx.fillStyle = look.rugPattern;
    } else if (theme === 'spring_festival') {
      // 福字斗方：金色菱形轮廓，中间留红底
      ctx.fillStyle = '#f6d98a';
      for (let row = 0; row < 5; row++) {
        const w = 1 + row;
        ctx.fillRect(cx - w, cy - 5 + row, w * 2 + 1, 1);
        ctx.fillRect(cx - w, cy + 5 - row, w * 2 + 1, 1);
      }
      ctx.fillStyle = look.rug;
      ctx.fillRect(cx - 1, cy - 2, 3, 5);
      ctx.fillStyle = look.rugPattern;
    } else if (theme === 'national_day') {
      // 五角星（简化为十字光芒）
      ctx.fillRect(cx - 3, cy, 7, 1);
      ctx.fillRect(cx, cy - 3, 1, 7);
      ctx.fillRect(cx - 2, cy - 2, 1, 1);
      ctx.fillRect(cx + 2, cy + 2, 1, 1);
    } else {
      // 万圣节南瓜脸
      ctx.fillRect(cx - 3, cy - 2, 7, 5);
      ctx.fillRect(cx, cy - 4, 1, 2);
      ctx.fillStyle = '#60416f';
      ctx.fillRect(cx - 2, cy - 1, 1, 1);
      ctx.fillRect(cx + 2, cy - 1, 1, 1);
      ctx.fillStyle = look.rugPattern;
    }
  }
  ctx.restore();
}

/** 墙壁高处的装饰，避开屏幕和名牌。门洞保持空着。 */
export function decorateSeasonalWall(ctx: CanvasRenderingContext2D, theme: SeasonalTheme, wall: WallSegment): void {
  if (theme === 'none' || wall.kind !== 'face') return;
  ctx.save();
  const look = LOOKS[theme];
  const x0 = Math.round(wall.x + 3), end = Math.floor(wall.x + wall.w - 3), y = Math.round(wall.y + 5);
  for (let x = x0; x < end; x++) {
    if (wall.doorways?.some((d) => x >= d.x - 1 && x < d.x + d.w + 1)) continue;
    const sag = Math.round(Math.sin(((x - x0) % 48) / 48 * Math.PI) * 3);
    ctx.fillStyle = look.lightLine;
    ctx.fillRect(x, y + sag, 1, theme === 'christmas' ? 3 : 1);
    if ((x - x0) % 12 === 6) {
      ctx.fillStyle = look.lightBulb;
      ctx.fillRect(x, y + sag + 3, 2, 3);
      ctx.fillStyle = '#fff0be';
      ctx.fillRect(x, y + sag + 3, 1, 1);
    }
  }
  if (theme === 'halloween') {
    // 角落的小蛛网；不遮挡设备。
    ctx.strokeStyle = '#d6bfdd';
    ctx.lineWidth = 1;
    for (const side of [1, -1]) {
      const x = side === 1 ? x0 : end;
      ctx.beginPath();
      for (const [dx, dy] of [[15, 0], [13, 7], [7, 13], [0, 15]]) {
        ctx.moveTo(x, y + 2);
        ctx.lineTo(x + side * dx, y + 2 + dy);
      }
      for (const r of [5, 10, 15]) {
        ctx.moveTo(x + side * r, y + 2);
        ctx.lineTo(x + side * Math.round(r * 0.7), y + 2 + Math.round(r * 0.7));
        ctx.lineTo(x, y + 2 + r);
      }
      ctx.stroke();
    }
    if (wall.w > 90) {
      const bat = prop('bat');
      ctx.drawImage(bat.canvas, Math.round(wall.x + wall.w / 2 - bat.ax), y + 18 - bat.ay);
    }
  }
  ctx.restore();
}

/** 电梯门框上的花环（不遮挡动画门）。 */
export function decorateElevator(ctx: CanvasRenderingContext2D, theme: SeasonalTheme, x: number, y: number): void {
  if (theme === 'none') return;
  const sprite = prop(LOOKS[theme].elevator);
  ctx.drawImage(sprite.canvas, Math.round(x - sprite.ax), Math.round(y - 19 - sprite.ay));
}

const glows = new Map<SeasonalTheme, HTMLCanvasElement>();
function glowSprite(theme: SeasonalTheme): HTMLCanvasElement {
  let canvas = glows.get(theme);
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.width = canvas.height = 34;
    const ctx = canvas.getContext('2d')!;
    const glow = ctx.createRadialGradient(17, 17, 1, 17, 17, 17);
    glow.addColorStop(0, theme === 'none' ? '#ffd58b' : LOOKS[theme].lightGlow);
    glow.addColorStop(1, 'rgba(255,220,180,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 34, 34);
    glows.set(theme, canvas);
  }
  return canvas;
}

/** 柔和的装饰灯光，限于墙面（face）。不影响熄灯的房间。 */
export function drawSeasonalLights(ctx: CanvasRenderingContext2D, theme: SeasonalTheme, layout: AreaLayout, light: number): void {
  if (theme === 'none' || light <= 0.01) return;
  ctx.save();
  for (const wall of layout.walls) {
    if (wall.kind !== 'face') continue;
    ctx.save();
    ctx.beginPath();
    ctx.rect(wall.x, wall.y + 4, wall.w, 27);
    ctx.clip();
    for (let x = wall.x + 14; x < wall.x + wall.w - 6; x += 24) {
      if (wall.doorways?.some((d) => x >= d.x - 10 && x <= d.x + d.w + 10)) continue;
      ctx.globalAlpha = light * 0.3;
      ctx.drawImage(glowSprite(theme), Math.round(x - 17), wall.y - 8);
      ctx.globalAlpha = light * 0.85;
      ctx.fillStyle = LOOKS[theme].lightBulb;
      ctx.fillRect(Math.round(x), wall.y + 9, 2, 2);
    }
    ctx.restore();
  }
  ctx.restore();
}

export function drawSeasonalWindow(ctx: CanvasRenderingContext2D, theme: SeasonalTheme, glass: { x: number; y: number; w: number; h: number }, now: number, seed: number): void {
  if (theme === 'none' || theme === 'halloween') return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(glass.x, glass.y, glass.w, glass.h);
  ctx.clip();
  if (theme === 'christmas') {
    // 窗玻璃上的雪点
    ctx.fillStyle = '#edf3f3';
    ctx.globalAlpha *= 0.7;
    ctx.fillRect(glass.x, glass.y + glass.h - 2, glass.w, 2);
    for (let i = 0; i < 12; i++) {
      const x = ((seed >>> 0) + i * 17) % Math.max(1, Math.floor(glass.w));
      const y = (Math.floor(now / 180) + i * 11) % Math.max(1, Math.floor(glass.h));
      ctx.fillRect(Math.floor(glass.x + x), Math.floor(glass.y + y), 1, 1);
    }
  } else if (theme === 'mid_autumn') {
    // 窗外的圆月
    const mx = Math.floor(glass.x + glass.w * 0.7);
    const my = Math.floor(glass.y + 5);
    ctx.fillStyle = '#f6e6ad';
    ctx.fillRect(mx - 3, my, 7, 7);
    ctx.fillStyle = '#ffe9a0';
    ctx.fillRect(mx - 2, my + 1, 5, 5);
  } else if (theme === 'spring_festival') {
    // 窗上的红色剪纸与金色纹样
    ctx.fillStyle = '#c9332f';
    ctx.fillRect(Math.floor(glass.x + glass.w - 12), Math.floor(glass.y + 4), 8, 10);
    ctx.fillStyle = '#f6d98a';
    ctx.fillRect(Math.floor(glass.x + glass.w - 10), Math.floor(glass.y + 6), 4, 1);
    ctx.fillRect(Math.floor(glass.x + glass.w - 8), Math.floor(glass.y + 8), 1, 4);
  } else {
    // 国庆：窗边的小红旗
    ctx.fillStyle = '#d63a3a';
    ctx.fillRect(Math.floor(glass.x + glass.w - 7), Math.floor(glass.y + 3), 5, 4);
    ctx.fillStyle = '#f6d98a';
    ctx.fillRect(Math.floor(glass.x + glass.w - 6), Math.floor(glass.y + 4), 1, 1);
    ctx.fillRect(Math.floor(glass.x + glass.w - 4), Math.floor(glass.y + 5), 1, 1);
  }
  ctx.restore();
}
