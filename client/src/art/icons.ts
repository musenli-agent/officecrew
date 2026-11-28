// 头顶状态的像素图标（纯函数）。使用 ASCII 模板，带自动轮廓。
import type { IconName } from './api';
import { PixelBuf, type Palette } from './core/pixbuf';
import type { BufSprite } from './core/sprite';

interface IconDef {
  rows: readonly string[];
  pal: Palette;
  /**
      * 轮廓的不透明度（0–1）。默认 1。细线（蛛网）使用半透明轮廓，以免
      * 变成又粗又黑的线条——在浅色地面和椅子上都保持可读。
      */
  outlineAlpha?: number;
  /**
      * 图形“空洞”（被图形围住的透明区域，例如蛛网的格子）中轮廓的不透明度。
      * 否则光晕会填满每个格子，蛛网就变成一团灰色。默认 = outlineAlpha。
      */
  holeOutlineAlpha?: number;
}

// 沙漏：木质盖板、左侧带高光的蓝色玻璃和金色沙子。
const HOURGLASS_PAL: Palette = {
  t: '#e6b37a', // 木质（高光）
  c: '#c48a52', // 木质
  C: '#8f5d36', // 木质（阴影）
  g: '#e4f3fc', // 玻璃
  w: '#ffffff', // 反光
  G: '#a6c9e3', // 阴影中的玻璃（右侧）
  s: '#f5c451', // 沙子
  S: '#d6952a', // 阴影中的沙子
};

const ICONS: Readonly<Record<IconName, IconDef>> = {
  alert: {
    rows: [
      '....o....',
      '...oyo...',
      '...yky...',
      '..yykyy..',
      '..yykyy..',
      '.yyykyyy.',
      '.yyyyyyy.',
      'yyyykyyyy',
      'ddddddddd',
    ],
    pal: { o: '#fff2a8', y: '#f7c843', k: '#4a3510', d: '#d9a12a' },
  },
  question: {
    rows: [
      '..bbbbb..',
      '.bbwwwbb.',
      'bbwbbbwbb',
      'bbbbbbwbb',
      'bbbbbwbbb',
      'bbbbwbbbb',
      'bbbbbbbbb',
      '.bbbwbbb.',
      '..ddddd..',
    ],
    pal: { b: '#4f8fe6', w: '#ffffff', d: '#3466b8' },
  },
  zzz: {
    rows: [
      '.....zzzz',
      '.......z.',
      '......z..',
      'zzz..zzzz',
      '..z......',
      '.z.......',
      'zzz......',
    ],
    pal: { z: '#cfe3ff' },
  },
  check: {
    rows: [
      '..ggggg..',
      '.ggggggg.',
      'gggggggwg',
      'ggggggwwg',
      'gwggggwgg',
      'gwwggwwgg',
      'ggwwwwggg',
      '.ggwwggg.',
      '..ddddd..',
    ],
    pal: { g: '#45b866', w: '#ffffff', d: '#2f8a4a' },
  },
  heart: {
    rows: [
      '.rr...rr.',
      'rhrr.rrrr',
      'rhrrrrrrr',
      'rrrrrrrrr',
      '.rrrrrrd.',
      '..rrrrd..',
      '...rrd...',
      '....d....',
    ],
    pal: { r: '#ef5a6f', h: '#ffb3bf', d: '#c23a50' },
  },
  coffee: {
    rows: [
      '..s..s...',
      '.s..s....',
      '..s..s...',
      'wwwwwww..',
      'wccccchhh',
      'wrrrrrw.h',
      'wrrrrrwhh',
      'wwwwwww..',
      '.ddddd...',
    ],
    pal: { s: '#e6ecf5', w: '#f4f2ee', c: '#6b4226', r: '#e2604f', h: '#d6d2c8', d: '#b9b3a6' },
  },
  music: {
    rows: [
      '...nnnnnn',
      '...nhhhhn',
      '...n....n',
      '...n....n',
      '...n....n',
      '.nnn..nnn',
      'nnnn.nnnn',
      '.nn...nn.',
    ],
    pal: { n: '#8d66cf', h: '#b89aea' },
  },
  idea: {
    rows: [
      '..yyyyy..',
      '.yhhyyyy.',
      'yhhyyyyyy',
      'yhyyyyyyy',
      'yyyyyyyyd',
      '.yyyyyyd.',
      '..yyyyd..',
      '..ggggg..',
      '...ggg...',
    ],
    pal: { y: '#ffd84d', h: '#fff4b8', d: '#e0b12e', g: '#9aa2ae' },
  },
  sweat: {
    rows: [
      '...b...',
      '...b...',
      '..bbb..',
      '.bwbbb.',
      '.bwbbb.',
      'bbbbbbb',
      '.bbbbd.',
      '..ddd..',
    ],
    pal: { b: '#6fc3f2', w: '#e6f6ff', d: '#3f9ad6' },
  },
  star: {
    rows: [
      '....y....',
      '...yhy...',
      '...yhy...',
      'yyyyhyyyy',
      '.yyyyyyy.',
      '..yyyyy..',
      '..yyyyy..',
      '.yyd.dyy.',
      '.yd...dy.',
    ],
    pal: { y: '#ffcf3f', h: '#fff2a8', d: '#d99e1f' },
  },
  lightning: {
    rows: [
      '....yyy',
      '...yyy.',
      '..yyy..',
      '.yyyyyy',
      '...yyy.',
      '..yyy..',
      '.yyd...',
      '.yd....',
      'yd.....',
    ],
    pal: { y: '#ffd84d', d: '#e0a62e' },
  },
  chat: {
    rows: [
      '.wwwwwwww.',
      'wwwwwwwwww',
      'wwkwwkwwkw',
      'wwwwwwwwww',
      '.wwwwwwww.',
      '..ww......',
      '.w........',
    ],
    pal: { w: '#ffffff', k: '#5b6b85' },
  },
  box: {
    rows: [
      '.hhhtthhh.',
      'hhhhtthhhh',
      'ccccttcccc',
      'cccctttccd',
      'ccccccccdd',
      'cccllllccd',
      'ccccccccdd',
      '.ddddddddd',
    ],
    pal: { h: '#e2b47a', c: '#c99a5e', t: '#f1dfb6', l: '#8b6a43', d: '#a87b45' },
  },
  hourglass: {
    // 竖立：几乎所有沙子在上方，一条细流下落，底部一小堆。
    rows: [
      'tcccccccC',
      'CCCCCCCCC',
      '.wgggggG.',
      '.wsssssG.',
      '..wsssG..',
      '...gSG...',
      '..wgsgG..',
      '.wggsggG.',
      '.wgsssSG.',
      'tcccccccC',
      'CCCCCCCCC',
    ],
    pal: HOURGLASS_PAL,
  },
  hourglass_flip: {
    // 同一个沙漏横放（转了半圈）：沙子流向两个球泡的下侧。
    // 与 'hourglass' 交替（锚点同为底部中心）时看起来像在头顶旋转。
    rows: [
      'tc.......tc',
      'tcw.....Gtc',
      'tcwg...gGtc',
      'tcggg.ggGtc',
      'tcsssSggGtc',
      'tcsss.ggGtc',
      'tcSs...sStc',
      'tcS.....Stc',
      'tc.......tc',
    ],
    pal: { ...HOURGLASS_PAL, t: '#d9a46c', c: '#a8723f' },
  },
  cobweb: {
    // 角落的三角形蛛网（角落位于左上方；镜像可放到其它角落）：
    // 边缘的丝线、对角射线和两段四分之一圆弧；外缘有一只亮眼
    // 小蜘蛛。白色丝线只在轮廓处带半透明边（格子几乎
    // 保持干净），在浅色地面和深色软包上都可读。
    rows: [
      'wwwwwwwwwwww',
      'wf...w....w.',
      'w.f..w....w.',
      'w..fw.....w.',
      'w..wf....w..',
      'www..f...w..',
      'w.....f.w...',
      'w......w....',
      'w.....w.l.l.',
      'w...ww.lkKkl',
      'wwww....eke.',
      'w......l...l',
    ],
    pal: { w: '#ffffff', f: '#d3dbe5', k: '#3a3346', K: '#6f6287', e: '#fff7d6', l: '#55496a' },
    outlineAlpha: 0.6,
    holeOutlineAlpha: 0.14,
  },
  storm: {
    // 带雨和黄色闪电的乌云（某事出错了）。
    rows: [
      '...hHHh....',
      '.hhHHHHhhh.',
      'hhHhhhhhhcc',
      'cccccccccdd',
      '.dddddddddd',
      '......yo..b',
      '.b...yo...B',
      '.B..yyyyo..',
      '......yo...',
      '.b...yo....',
      '.B...o.....',
    ],
    pal: { h: '#8d97ab', H: '#b3bccc', c: '#6b7489', d: '#4f566a', y: '#ffd84d', o: '#e3a530', b: '#9fd2f6', B: '#5a9fd8' },
  },
  wave: {
    rows: [
      '..s.s.s..',
      '..s.s.s.s',
      '..s.s.s.s',
      's.sssssss',
      'sssssssss',
      '.sssssssd',
      '..ssssssd',
      '...ssssd.',
    ],
    pal: { s: '#ffd2a8', d: '#e0a87a' },
  },
  coin: {
    // 正面的金币：左上方亮边，右下方阴影，中间刻着一个 "C"
    // 并有闪光。
    rows: [
      '..yyyy..',
      '.yhwyyy.',
      'yhyKKyyd',
      'yhKyyyyd',
      'yhKyyyyd',
      'yyyKKyyd',
      '.yyyyydd',
      '..dddd..',
    ],
    pal: { y: '#ffcf3f', h: '#fff2a8', w: '#ffffff', K: '#d4931c', d: '#c98a1c' },
  },
  sparkle: {
    // 四角闪光：白色中心和细长的芒。
    rows: [
      '....y....',
      '....y....',
      '...yhy...',
      '..yhwhy..',
      'yyhwwwhyy',
      '..yhwhy..',
      '...yhy...',
      '....y....',
      '....y....',
    ],
    pal: { y: '#ffe07a', h: '#fff6c8', w: '#ffffff' },
  },
  trophy: {
    // 带把手和木质底座的黄金奖杯。
    rows: [
      'yhhhyyyyd',
      'yhwhyyydy',
      'y.hhyyd.y',
      '.yhhyyd.y',
      '..hyyyd..',
      '...yyd...',
      '....y....',
      '..bbbbb..',
      '.BBBBBBB.',
    ],
    pal: { y: '#ffcf3f', h: '#fff2a8', w: '#ffffff', d: '#d99e1f', b: '#a8723f', B: '#7a4f2a' },
  },
  hand_rock: {
    // 正面的拳头：上方三个指关节，指缝之间有线，拇指
    // 斜着横在下方（更暖的色调）。
    rows: [
      '.LL.LL.LL.',
      'LsskssksSS',
      'LsskssksSS',
      'LssssssssS',
      'LTTTTTsssS',
      '.TTTTTssS.',
      '..SSSSSS..',
    ],
    pal: { L: '#ffe0c4', s: '#f6c9a2', S: '#d99d72', k: '#c48660', T: '#ecb68b' },
  },
  hand_paper: {
    // 张开的手：四根手指伸直分开，拇指向侧面张开。
    rows: [
      '..L.L....',
      '.LsLsL...',
      '.LsLsLs..',
      '.LsLsLs..',
      'LLsssss..',
      'sLssssss.',
      '.sssssSS.',
      '..ssssS..',
      '..SSSS...',
    ],
    pal: { L: '#ffe0c4', s: '#f6c9a2', S: '#d99d72' },
  },
  hand_scissors: {
    // 食指和中指张成 V；其余手指屈起成拳。
    rows: [
      '.L...L...',
      '.Ls..Ls..',
      '..Ls.Ls..',
      '..LsLs...',
      '.LLsssk..',
      '.LsksksS.',
      '.sssssSS.',
      '..SSSSS..',
    ],
    pal: { L: '#ffe0c4', s: '#f6c9a2', S: '#d99d72', k: '#c48660' },
  },
};

export const ICON_NAMES = Object.keys(ICONS) as IconName[];

/** 图标带轮廓；锚点在底部中心。 */
export function renderIcon(name: IconName): BufSprite {
  const def = ICONS[name];
  const w = Math.max(...def.rows.map((r) => r.length));
  const h = def.rows.length;
  const b = new PixelBuf(w + 2, h + 2);
  b.stamp(def.rows, 1, 1, def.pal);
  const soft = def.outlineAlpha !== undefined || def.holeOutlineAlpha !== undefined;
  const before = soft ? b.data.slice() : null;
  b.outline();
  if (before) {
    // 只有轮廓生成的像素使用降低的不透明度（空洞中更低）。
    const outer = alpha255(def.outlineAlpha ?? 1);
    const hole = alpha255(def.holeOutlineAlpha ?? def.outlineAlpha ?? 1);
    const outside = reachableFromBorder(before, b.w, b.h);
    for (let p = 0; p < b.w * b.h; p++) {
      const i = p * 4 + 3;
      if (before[i] === 0 && b.data[i] > 0) b.data[i] = outside[p] ? outer : hole;
    }
  }
  return { buf: b, ax: Math.floor((w + 2) / 2), ay: h + 2 };
}

function alpha255(a: number): number {
  return Math.round(Math.max(0, Math.min(1, a)) * 255);
}

/**
  * 从边界出发、只经过透明像素可达的透明像素（4 邻域）。
  * 其余透明像素是被图形围住的“空洞”（对角线也会被封闭，
  * 因为 4 邻域无法穿过对角台阶）。
  */
function reachableFromBorder(data: Uint8ClampedArray, w: number, h: number): Uint8Array {
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  const push = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const p = y * w + x;
    if (seen[p] || data[p * 4 + 3] !== 0) return;
    seen[p] = 1;
    stack.push(p);
  };
  for (let x = 0; x < w; x++) {
    push(x, 0);
    push(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    push(0, y);
    push(w - 1, y);
  }
  while (stack.length) {
    const p = stack.pop() as number;
    const x = p % w;
    const y = (p - x) / w;
    push(x + 1, y);
    push(x - 1, y);
    push(x, y + 1);
    push(x, y - 1);
  }
  return seen;
}

export function iconTemplates(): Readonly<Record<IconName, IconDef>> {
  return ICONS;
}
