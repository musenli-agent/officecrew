// 美术模块的预览页（client/art-preview.html）：放大并加标签显示该模块
// 绘制的全部内容——角色、姿势、道具、家具、地面、墙面、屏幕、看板、
// 窗户、时钟、图标、主题和头像——另有一个示例场景用于检查整体协调性。
import '@fontsource/pixelify-sans/400.css';
import * as art from './index';
import { pixelText, pixelTextWidth } from './pixelfont';
import {
  FURNITURE,
  TILE,
  type Dir,
  type FloorKind,
  type FurnitureKind,
  type HeldItem,
  type IconName,
  type Pose,
  type ScreenMode,
  type Sprite,
  type WallPattern,
  type WallStyle,
} from './api';

const SCALE = 3;
const DIRS: readonly Dir[] = ['down', 'left', 'up', 'right'];
const DIR_PT: Record<Dir, string> = { down: '下', left: '左', up: '上', right: '右' };
const POSES: readonly Pose[] = [
  'stand', 'walk', 'run', 'sit', 'type', 'sleep', 'drink', 'use', 'raise_hand', 'talk', 'stretch', 'read', 'play', 'wait',
  'cheer', 'laugh', 'game', 'rps', 'groom', 'sulk',
];
const POSE_PT: Record<Pose, string> = {
  stand: '站立', walk: '行走', run: '奔跑', sit: '坐姿', type: '打字', sleep: '打盹', drink: '喝水',
  use: '使用机器', raise_hand: '举手', talk: '交谈', stretch: '伸懒腰', read: '阅读', play: '乒乓球',
  wait: '等待', cheer: '庆祝', laugh: '大笑', game: '电子游戏', rps: '猜拳', groom: '照镜子', sulk: '不高兴',
};
/** 始终为坐姿的姿势（其余可以站立或坐着）。 */
const SEATED_POSES: readonly Pose[] = ['sit', 'type', 'sleep', 'wait'];
const HELD: readonly HeldItem[] = ['coffee', 'water', 'papers', 'laptop', 'book', 'box', 'paddle', 'popcorn', 'controller', 'phone', 'lipstick', 'comb', 'rock', 'paper', 'scissors'];
const HELD_PT: Record<HeldItem, string> = {
  none: '空手', coffee: '咖啡', water: '水', papers: '文件', laptop: '笔记本电脑', book: '书', box: '箱子', paddle: '球拍', popcorn: '爆米花',
  controller: '手柄', phone: '手机', lipstick: '口红', comb: '梳子', rock: '石头', paper: '布', scissors: '剪刀',
};
const SCREENS: readonly ScreenMode[] = ['off', 'standby', 'idle', 'code', 'terminal', 'browser', 'search', 'chat', 'docs', 'tasks', 'alert', 'progress', 'show', 'game'];
const SCREEN_PT: Record<ScreenMode, string> = {
  off: '关闭', standby: '待机', idle: '休息', code: '代码', terminal: '终端', browser: '浏览器', search: '搜索', chat: '聊天', docs: '文档', tasks: '任务', alert: '警告',
  progress: '进度', show: '节目', game: '电子游戏',
};
const FLOORS: readonly FloorKind[] = ['carpet', 'wood', 'tile_check', 'tile_white', 'concrete', 'marble', 'grass', 'sidewalk', 'street'];
const FLOOR_PT: Record<FloorKind, string> = {
  carpet: '地毯', wood: '木地板', tile_check: '棋盘格', tile_white: '瓷砖', concrete: '水磨石', marble: '大理石', grass: '草地', sidewalk: '人行道', street: '柏油路',
};
const ICONS: readonly IconName[] = [
  'alert', 'question', 'zzz', 'check', 'heart', 'coffee', 'music', 'idea', 'sweat', 'star', 'lightning', 'chat', 'box', 'wave',
  'hourglass', 'hourglass_flip', 'cobweb', 'storm', 'coin', 'sparkle', 'trophy', 'hand_rock', 'hand_paper', 'hand_scissors',
];

type Painter = (ctx: CanvasRenderingContext2D, t: number) => void;
const painters: { ctx: CanvasRenderingContext2D; w: number; h: number; bg: string; paint: Painter }[] = [];

const root = document.getElementById('root') as HTMLElement;
const nav = document.getElementById('nav') as HTMLElement;

function section(id: string, title: string, desc: string): HTMLElement {
  const s = document.createElement('section');
  s.id = id;
  s.innerHTML = `<h2>${title}</h2><p class="desc">${desc}</p>`;
  root.appendChild(s);
  const a = document.createElement('a');
  a.href = `#${id}`;
  a.textContent = title;
  nav.appendChild(a);
  return s;
}

/** 以 1x 分辨率绘制、放大显示的 canvas；每帧调用 `paint`。 */
function canvas(parent: HTMLElement, w: number, h: number, paint: Painter, bg = '#e9ecf1', scale = SCALE): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.className = 'px';
  c.style.width = `${w * scale}px`;
  c.style.height = `${h * scale}px`;
  const wrap = document.createElement('div');
  wrap.className = 'scroll';
  wrap.appendChild(c);
  parent.appendChild(wrap);
  const ctx = c.getContext('2d') as CanvasRenderingContext2D;
  ctx.imageSmoothingEnabled = false;
  painters.push({ ctx, w, h, bg, paint });
  return c;
}

function blit(ctx: CanvasRenderingContext2D, s: Sprite, x: number, y: number): void {
  ctx.drawImage(s.canvas, Math.round(x - s.ax), Math.round(y - s.ay));
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color = '#5b6576'): void {
  pixelText(ctx, text, x, y, color);
}

/** 在单元格 [x0, x0 + w) 内居中的标签。 */
function labelCentered(ctx: CanvasRenderingContext2D, text: string, x0: number, w: number, y: number, color = '#5b6576'): void {
  pixelText(ctx, text, x0 + Math.floor((w - pixelTextWidth(text)) / 2), y, color);
}

function frameOf(pose: Pose, t: number, offset = 0): number {
  return Math.floor((t + offset) / art.poseFrameDuration(pose)) % art.poseFrameCount(pose);
}

function anchorMark(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  ctx.fillStyle = '#ff2bd6';
  ctx.fillRect(x - 1, y, 3, 1);
  ctx.fillRect(x, y - 1, 1, 3);
}

function dotted(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  ctx.fillStyle = 'rgba(80,90,110,0.55)';
  for (let i = 0; i < w; i += 2) {
    ctx.fillRect(x + i, y, 1, 1);
    ctx.fillRect(x + i, y + h - 1, 1, 1);
  }
  for (let i = 0; i < h; i += 2) {
    ctx.fillRect(x, y + i, 1, 1);
    ctx.fillRect(x + w - 1, y + i, 1, 1);
  }
}

const SEAT_FOOT_DY = 3; // 与 world 一致：坐着的人双脚在座位底部上方 3px

// ------------------------------------------------------------------ 示例场景

function sampleScene(): void {
  const s = section('cena', '示例场景', '项目房间 + 休息室，全部只用美术模块搭建（世界就是这么做的）：面对面的桌岛、动画屏幕、搭在坐着的人上方的椅背、玻璃、茶水间和走动的人。');
  const W = 26 * TILE;
  const H = 15 * TILE;
  const theme = art.roomTheme(0);
  const lounge: WallStyle = { base: '#f3efe7', trim: '#a88a6a', pattern: 'wood_panel' };
  type D = { y: number; draw: Painter };
  const cast = (seed: number, sub = false) => art.appearanceFromSeed(seed, { sub });

  canvas(s, W, H, (ctx, t) => {
    const ds: D[] = [];
    // 地面。
    art.drawFloor(ctx, 'carpet', 0, 2 * TILE, 15 * TILE, 12 * TILE, { seed: 1, tint: theme.carpet, tint2: theme.carpet2 });
    art.drawFloor(ctx, 'wood', 15 * TILE, 2 * TILE, 7 * TILE, 12 * TILE, { seed: 2 });
    art.drawFloor(ctx, 'tile_check', 22 * TILE, 2 * TILE, 4 * TILE, 12 * TILE, { seed: 3 });
    art.drawRug(ctx, 16 * TILE, 6 * TILE + 4, 5 * TILE, 3 * TILE, '#6fae7a', 4);
    // 墙面。
    art.drawWallFace(ctx, 0, 0, 15 * TILE, theme.wall, { doorways: [{ x: 10 * TILE, w: 2 * TILE }] });
    art.drawWallFace(ctx, 15 * TILE, 0, 7 * TILE, lounge);
    art.drawWallFace(ctx, 22 * TILE, 0, 4 * TILE, { base: '#eceae6', trim: '#9aa2ae', pattern: 'marble' });
    // 墙面物品（与墙面一起绘制）。
    const wall = (kind: FurnitureKind, tx: number, variant?: string, extra?: (sp: Sprite, x: number, y: number) => void, seed = 0) => {
      const sp = art.furnitureSprites(kind, variant, 0, { seed }).base;
      const x = tx * TILE + (FURNITURE[kind].footprint.w * TILE) / 2;
      const y = 2 * TILE;
      if (kind === 'window' && sp.rects?.glass) {
        const g = sp.rects.glass;
        art.drawWindowView(ctx, { x: x - sp.ax + g.x, y: y - sp.ay + g.y, w: g.w, h: g.h }, 15.5, t, 3);
      }
      blit(ctx, sp, x, y);
      extra?.(sp, x - sp.ax, y - sp.ay);
    };
    wall('window', 0.5);
    wall('whiteboard', 3, undefined, (sp, ox, oy) => {
      const r = sp.rects?.board;
      if (r) art.drawBoard(ctx, { x: ox + r.x, y: oy + r.y, w: r.w, h: r.h }, [{ status: 'completed' }, { status: 'completed' }, { status: 'in_progress' }, { status: 'pending' }, { status: 'pending' }, { status: 'pending' }, { status: 'completed' }], t);
    });
    wall('sign', 6.5, undefined, (sp, ox, oy) => {
      const r = sp.rects?.sign;
      if (!r) return;
      ctx.fillStyle = '#2b3142';
      ctx.font = '8px "Pixelify Sans", monospace';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      ctx.fillText('officecrew', ox + r.x + r.w / 2, oy + r.y + r.h / 2 + 0.5);
      ctx.textAlign = 'left';
    });
    wall('door_frame', 10);
    wall('light_switch', 9, 'on');
    wall('clock', 13, undefined, (sp, ox, oy) => {
      const r = sp.rects?.face;
      if (r) art.drawClock(ctx, { x: ox + r.x, y: oy + r.y, w: r.w, h: r.h }, new Date());
    });
    wall('painting', 15.5, undefined, undefined, 1);
    wall('tv', 18.5, undefined, (sp, ox, oy) => {
      const r = sp.rects?.tv;
      if (r) art.drawScreen(ctx, { x: ox + r.x, y: oy + r.y, w: r.w, h: r.h }, 'browser', t, 9);
    });
    wall('shelf_wall', 22, undefined, undefined, 2);
    // 地面家具。
    const furn = (kind: FurnitureKind, tx: number, ty: number, variant?: string, o: { dx?: number; state?: number; seed?: number; screen?: ScreenMode; sseed?: number } = {}) => {
      const f = art.furnitureSprites(kind, variant, o.state ?? 0, { seed: o.seed });
      const def = FURNITURE[kind];
      const x = tx * TILE + (def.footprint.w * TILE) / 2 + (o.dx ?? 0);
      const y = (ty + def.footprint.h) * TILE;
      ds.push({
        y,
        draw: (c) => {
          blit(c, f.base, x, y);
          const r = f.base.rects?.screen;
          if (r && o.screen) art.drawScreen(c, { x: x - f.base.ax + r.x, y: y - f.base.ay + r.y, w: r.w, h: r.h }, o.screen, t, o.sseed ?? tx);
        },
      });
      if (f.front) ds.push({ y: y + 0.5, draw: (c) => blit(c, f.front as Sprite, x, y) });
      return { x, y };
    };
    const person = (seed: number, x: number, y: number, dir: Dir, pose: Pose, o: { held?: HeldItem; seated?: boolean; sub?: boolean; sortY?: number } = {}) => {
      const a = cast(seed, o.sub);
      ds.push({
        y: o.sortY ?? y,
        draw: (c) => blit(c, art.characterSprite({ appearance: a, dir, pose, frame: frameOf(pose, t, seed * 37), held: o.held, seated: o.seated }), x, y),
      });
    };
    const modes: ScreenMode[] = ['code', 'terminal', 'browser', 'docs', 'chat', 'search'];
    for (let i = 0; i < 3; i++) {
      const lx = 1 + i * 2;
      furn('desk_back', lx, 5, theme.deskVariant, { seed: i + 1 });
      furn('desk', lx, 6, theme.deskVariant, { seed: i * 2, screen: modes[i], sseed: i * 7 });
      const cf = furn('office_chair_front', lx, 4, theme.chairVariant, { dx: TILE / 2 });
      const cb = furn('office_chair', lx, 7, theme.chairVariant, { dx: TILE / 2 });
      if (i !== 1) person(10 + i, cf.x, cf.y - SEAT_FOOT_DY, 'down', i === 0 ? 'type' : 'raise_hand', { seated: true, sortY: cf.y + 0.25, sub: i === 2 });
      person(20 + i, cb.x, cb.y - SEAT_FOOT_DY, 'up', i === 1 ? 'sleep' : 'type', { seated: true, sortY: cb.y + 0.25 });
    }
    furn('meeting_table', 8, 5, undefined, { seed: 1 });
    for (const [tx, ty] of [[8, 4], [10, 4], [8, 7], [10, 7]] as const) furn('stool', tx, ty);
    person(31, 8 * TILE + 8, 5 * TILE - SEAT_FOOT_DY, 'down', 'talk', { seated: true, sortY: 5 * TILE + 0.25, sub: true });
    furn('bookshelf', 12, 2, undefined, { seed: 2 });
    furn('plant_tall', 0, 2, 'ficus', { seed: 1 });
    furn('plant_tall', 14, 2, 'bonsai');
    furn('binder_shelf', 14, 4, undefined, { seed: 1 });
    furn('printer', 13, 9);
    furn('filing_cabinet', 14, 9);
    furn('trash_bin', 7, 6);
    furn('plant_small', 0, 12, 'fern');
    furn('floor_lamp', 0, 9);
    for (let ty = 2; ty < 14; ty++) if (ty < 10 || ty > 11) furn('glass_partition', 15, ty, 'v');
    // 休息区。
    furn('sofa', 16, 5, 'down');
    furn('coffee_table', 17, 7, undefined, { seed: 1 });
    furn('armchair', 21, 7, 'left');
    furn('beanbag', 16, 11, 'yellow');
    furn('beanbag', 18, 11, 'blue');
    furn('plant_tall', 21, 2, 'monstera');
    furn('plant_small', 15, 3, 'flower');
    person(41, 17 * TILE + 8, 6 * TILE - SEAT_FOOT_DY, 'down', 'read', { seated: true, sortY: 6 * TILE + 0.25 });
    person(42, 18 * TILE + 4, 6 * TILE - SEAT_FOOT_DY, 'down', 'talk', { seated: true, sortY: 6 * TILE + 0.25, held: 'coffee' });
    person(43, 21 * TILE + 8, 8 * TILE - SEAT_FOOT_DY, 'left', 'sit', { seated: true, sortY: 8 * TILE + 0.25 });
    // 茶水间。
    furn('fridge', 22, 2);
    furn('coffee_machine', 23, 2, undefined, { state: Math.floor(t / 2500) % 2 });
    furn('counter_sink', 24, 2);
    furn('counter', 25, 2, 'drawers');
    furn('water_cooler', 25, 6);
    furn('vending_machine', 22, 8);
    furn('cafe_table', 24, 10);
    furn('cafe_chair', 23, 10, 'right');
    furn('cafe_chair', 25, 10, 'left');
    person(51, 23 * TILE + 8, 4 * TILE - 5, 'up', 'use');
    person(52, 25 * TILE + 8, 8 * TILE - 5, 'up', 'drink', { held: 'water' });
    person(53, 25 * TILE + 8, 11 * TILE - SEAT_FOOT_DY, 'left', 'drink', { seated: true, sortY: 11 * TILE + 0.25, held: 'coffee' });
    // 沿路线行走的人。
    const loop = (seed: number, pts: readonly [number, number][], speed: number, held?: HeldItem, sub = false) => {
      const segs = pts.map((p, i) => [p, pts[(i + 1) % pts.length]] as const);
      const lens = segs.map(([a, b]) => Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]));
      const total = lens.reduce((x, y) => x + y, 0);
      let d = ((t / 1000) * speed + seed * 13) % total;
      let k = 0;
      while (d > lens[k]) d -= lens[k++];
      const [a, b] = segs[k];
      const u = d / Math.max(1, lens[k]);
      const x = a[0] + (b[0] - a[0]) * u;
      const y = a[1] + (b[1] - a[1]) * u;
      const dir: Dir = b[0] > a[0] ? 'right' : b[0] < a[0] ? 'left' : b[1] > a[1] ? 'down' : 'up';
      person(seed, Math.round(x), Math.round(y), dir, speed > 60 ? 'run' : 'walk', { held, sub });
    };
    loop(61, [[2 * 16, 10 * 16 + 11], [12 * 16, 10 * 16 + 11], [12 * 16, 13 * 16 + 11], [2 * 16, 13 * 16 + 11]], 40, 'coffee');
    loop(62, [[11 * 16, 3 * 16 + 11], [11 * 16, 9 * 16 + 11], [5 * 16, 9 * 16 + 11], [5 * 16, 8 * 16 + 11]], 32, 'papers', true);
    loop(63, [[16 * 16, 13 * 16 + 11], [24 * 16, 13 * 16 + 11], [24 * 16, 12 * 16 + 11]], 70);
    // 按深度排序。
    ds.sort((a, b) => a.y - b.y);
    for (const d of ds) d.draw(ctx, t);
    // 南墙，带通道和两侧顶盖。
    art.drawSouthWall(ctx, 0, 14 * TILE, W, theme.wall, { doorways: [{ x: 6 * TILE, w: 2 * TILE }, { x: 18 * TILE, w: 2 * TILE }] });
    art.drawWallTop(ctx, 0, 0, 3, H, theme.wall);
    art.drawWallTop(ctx, W - 3, 0, 3, H, theme.wall);
  });
}

// ------------------------------------------------------------------ 等待 shell

/**
  * 仅用美术模块的部件搭出的 'shell' 状态笑料，随 shell 时长逐级夸张：
  * 爆米花（0–3 min）、在椅子上转圈的不耐烦（3–10）、逐渐生长的蛛网（> 10）、
  * 被蛛网盖住打瞌睡（> 25）以及结局（成功撒彩纸 / 失败带雨云）。
  * 上方：正面，在 desk_back 之后（显示器背面遮住腿）。下方：背面，
  * 在 'progress' 模式的显示器前。粒子（爆米花、彩纸）和旋转只是在这里为
  * 预览模拟——在办公室里由 world 负责动画。
  */
function shellWait(): void {
  const s = section(
    'shell',
    '等待 shell',
    'wait 姿势（有/无爆米花）、旋转的沙漏、progress 屏幕、蛛网（1× 和 2×）、打盹，以及结局：带彩纸的星星（成功）或雨云（失败）。上排正面（在 desk_back 后面）；下排背面，面向显示器。',
  );
  type Stage = { name: string; pose: Pose; held?: HeldItem; icon?: IconName | 'hourglass'; web?: 1 | 2; spin?: boolean; fx?: 'popcorn' | 'confetti' };
  const stages: Stage[] = [
    { name: '0-3 min', pose: 'wait', held: 'popcorn', icon: 'hourglass', fx: 'popcorn' },
    { name: '3-10 min', pose: 'wait', icon: 'hourglass', spin: true },
    { name: '> 10 min', pose: 'wait', icon: 'hourglass', web: 1 },
    { name: '> 25 min', pose: 'sleep', icon: 'zzz', web: 2 },
    { name: '完成', pose: 'raise_hand', icon: 'star', fx: 'confetti' },
    { name: '失败', pose: 'sit', icon: 'storm' },
  ];
  const cw = 64;
  const rowH = 78;
  const theme = art.roomTheme(3);
  const who = art.appearanceFromSeed(5150, { look: 'f' });
  const SPIN_DOWN: readonly Dir[] = ['down', 'left', 'up', 'right'];
  const SPIN_UP: readonly Dir[] = ['up', 'right', 'down', 'left'];
  const CONFETTI = ['#ff6b6b', '#ffd84d', '#5bd1ff', '#7be07b', '#c38cff', '#ff9f43'];
  const H = rowH * 2 + 6;
  canvas(s, cw * stages.length, H, (ctx, t) => {
    art.drawFloor(ctx, 'carpet', 0, 0, cw * stages.length, H, { seed: 3, tint: theme.carpet, tint2: theme.carpet2 });
    stages.forEach((st, i) => {
      const cx = i * cw + cw / 2;
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.fillRect(i * cw + 1, 0, cw - 2, 11);
      labelCentered(ctx, st.name, i * cw, cw, 4, '#2b3142');
      for (const row of [0, 1] as const) {
        const front = row === 0;
        const cy = front ? 60 : 60 + rowH;
        // 在椅子上转圈：每 5 s 转四个方向，用时 0.8 s。
        let dir: Dir = front ? 'down' : 'up';
        const ph = (t + i * 700) % 5000;
        if (st.spin && ph < 800) dir = (front ? SPIN_DOWN : SPIN_UP)[Math.floor(ph / 200) % 4];
        const sprite = art.characterSprite({ appearance: who, dir, pose: st.pose, frame: frameOf(st.pose, t, i * 90), held: st.held, seated: true });
        if (front) {
          blit(ctx, art.furnitureSprites('office_chair_front', theme.chairVariant).base, cx, cy);
          blit(ctx, sprite, cx, cy - SEAT_FOOT_DY);
          blit(ctx, art.furnitureSprites('desk_back', theme.deskVariant, 0, { seed: 0 }).base, cx, cy + TILE);
        } else {
          const desk = art.furnitureSprites('desk', theme.deskVariant, 0, { seed: 0 }).base;
          blit(ctx, desk, cx, cy - TILE);
          const r = desk.rects?.screen;
          const mode: ScreenMode = st.name === '完成' ? 'tasks' : st.name === '失败' ? 'alert' : 'progress';
          if (r) art.drawScreen(ctx, { x: cx - desk.ax + r.x, y: cy - TILE - desk.ay + r.y, w: r.w, h: r.h }, mode, t, 4);
          const chair = art.furnitureSprites('office_chair', theme.chairVariant);
          blit(ctx, chair.base, cx, cy);
          blit(ctx, sprite, cx, cy - SEAT_FOOT_DY);
          if (chair.front) blit(ctx, chair.front, cx, cy);
        }
        const headTop = cy - SEAT_FOOT_DY - 23;
        // 蛛网：1× 在椅子旁的角落；2× 已覆盖打瞌睡者。
        if (st.web) {
          const web = art.iconSprite('cobweb').canvas;
          if (st.web === 1) ctx.drawImage(web, cx - 21, headTop + 6);
          else ctx.drawImage(web, cx - 22, headTop - 4, web.width * 2, web.height * 2);
        }
        // 爆米花从桶里跳出（正面时在下巴下方；背面时在胯侧）。
        if (st.fx === 'popcorn') {
          const u = ((t + row * 900) % 2300) / 650;
          if (u < 1) {
            const bx = front ? cx - 1 : cx - 10;
            const by = front ? cy - 15 : cy - 12;
            const px = Math.round(bx + (front ? 5 : -4) * u);
            const py = Math.round(by - 7 * Math.sin(u * Math.PI) + 2 * u);
            ctx.fillStyle = '#fff9e6';
            ctx.fillRect(px, py, 1, 1);
            ctx.fillStyle = '#ffd75e';
            ctx.fillRect(px + 1, py, 1, 1);
          }
        }
        if (st.fx === 'confetti') {
          for (let k = 0; k < 14; k++) {
            const life = ((t / 1600 + k / 14) % 1 + 1) % 1;
            const px = Math.round(cx - 12 + ((k * 37) % 25) + Math.sin(life * 9 + k) * 2);
            const py = Math.round(headTop - 14 + life * 30);
            ctx.fillStyle = CONFETTI[k % CONFETTI.length];
            ctx.fillRect(px, py, k % 3 === 0 ? 2 : 1, 1);
          }
        }
        // 头顶的图标（沙漏每 1.2 s 与横放版本交替）。
        if (st.icon) {
          const name: IconName = st.icon === 'hourglass' ? (Math.floor(t / 1200) % 2 ? 'hourglass_flip' : 'hourglass') : st.icon;
          const bob = st.icon === 'zzz' ? Math.round(Math.sin(t / 500) * 1.5) : 0;
          blit(ctx, art.iconSprite(name), cx + (st.web === 2 ? 3 : 0), headTop - 1 + bob);
        }
      }
    });
  }, '#e9ecf1', 4);
}

// ------------------------------------------------------------------ 社交生活

/**
  * 仅用美术模块的部件搭出的社交生活：电视前的观众（节目在切换）、
  * 玩电子游戏的一对与围观者、赌硬币的石头剪刀布（数数、揭晓时手势在
  * 头顶、赢家举着硬币庆祝、输家沮丧）以及卫生间的镜子，映出
  * 整理仪容者的倒影（倒影裁剪在 rects.glass 中——供 world 参考）。
  */
function socialLife(): void {
  const s = section(
    'social',
    '社交生活',
    '有观众看电视（节目每 6 秒切换：足球、肥皂剧、动画片）、有围观者的电子游戏、四个方向赌硬币的石头剪刀布（数数、揭晓、胜利和失败），以及带倒影的镜子。下方是按种子决定的电视节目和街机游戏。',
  );
  const W = 31 * TILE;
  const H = 12 * TILE;
  const lounge: WallStyle = { base: '#e6e2ea', trim: '#8f8aa3', pattern: 'plain' };
  const bath: WallStyle = { base: '#dce8ee', trim: '#8fb0c4', pattern: 'tiles' };
  type D = { y: number; draw: Painter };
  const G = ['rock', 'paper', 'scissors'] as const;
  const HAND: Record<(typeof G)[number], IconName> = { rock: 'hand_rock', paper: 'hand_paper', scissors: 'hand_scissors' };
  canvas(s, W, H, (ctx, t) => {
    const ds: D[] = [];
    const icons: { name: IconName; x: number; y: number }[] = [];
    art.drawFloor(ctx, 'wood', 0, 2 * TILE, 18 * TILE, 10 * TILE, { seed: 7 });
    art.drawFloor(ctx, 'marble', 18 * TILE, 2 * TILE, 8 * TILE, 10 * TILE, { seed: 8 });
    art.drawFloor(ctx, 'tile_white', 26 * TILE, 2 * TILE, 5 * TILE, 10 * TILE, { seed: 9 });
    art.drawRug(ctx, 1 * TILE, 5 * TILE, 15 * TILE, 4 * TILE, '#4f8a5b', 2);
    art.drawWallFace(ctx, 0, 0, 18 * TILE, lounge);
    art.drawWallFace(ctx, 18 * TILE, 0, 8 * TILE, { base: '#e9e5dc', trim: '#a88e6c', pattern: 'wood_panel' });
    art.drawWallFace(ctx, 26 * TILE, 0, 5 * TILE, bath);
    const wall = (kind: FurnitureKind, cx: number, fn?: (sp: Sprite, ox: number, oy: number) => void) => {
      const sp = art.furnitureSprites(kind).base;
      const x = cx * TILE;
      blit(ctx, sp, x, 2 * TILE);
      fn?.(sp, x - sp.ax, 2 * TILE - sp.ay);
    };
    const program = Math.floor(t / 6000) % 3;
    wall('tv', 4.5, (sp, ox, oy) => {
      const r = sp.rects?.tv;
      if (r) art.drawScreen(ctx, { x: ox + r.x, y: oy + r.y, w: r.w, h: r.h }, 'show', t, program);
    });
    wall('tv', 12.5, (sp, ox, oy) => {
      const r = sp.rects?.tv;
      if (r) art.drawScreen(ctx, { x: ox + r.x, y: oy + r.y, w: r.w, h: r.h }, 'game', t, Math.floor(t / 8000) % 2);
    });
    // 镜子映出站在洗手台前的人的倒影。
    const groomers = [
      { seed: 404, tx: 27, held: 'lipstick' as HeldItem },
      { seed: 505, tx: 29, held: 'comb' as HeldItem },
    ];
    for (const g of groomers) {
      wall('mirror', g.tx + 0.5, (sp, ox, oy) => {
        const r = sp.rects?.glass;
        if (!r) return;
        const who = art.characterSprite({ appearance: art.appearanceFromSeed(g.seed), dir: 'down', pose: 'groom', frame: frameOf('groom', t, g.seed), held: g.held });
        ctx.save();
        ctx.beginPath();
        ctx.rect(ox + r.x, oy + r.y, r.w, r.h);
        ctx.clip();
        ctx.globalAlpha = 0.8;
        // 脸居中在玻璃上：顶部是刘海，中间是眼睛和嘴（身体在边框下方）。
        ctx.drawImage(who.canvas, Math.round(ox + r.x + r.w / 2 - who.ax), Math.round(oy + r.y - 6));
        ctx.globalAlpha = 0.28;
        ctx.fillStyle = '#cfe6f2';
        ctx.fillRect(ox + r.x, oy + r.y, r.w, r.h);
        ctx.restore();
      });
    }
    const furn = (kind: FurnitureKind, tx: number, ty: number, variant?: string) => {
      const f = art.furnitureSprites(kind, variant);
      const def = FURNITURE[kind];
      const x = tx * TILE + (def.footprint.w * TILE) / 2;
      const y = (ty + def.footprint.h) * TILE;
      ds.push({ y, draw: (c) => blit(c, f.base, x, y) });
      if (f.front) ds.push({ y: y + 0.5, draw: (c) => blit(c, f.front as Sprite, x, y) });
      return { x, y };
    };
    const person = (seed: number, x: number, y: number, dir: Dir, pose: Pose, o: { held?: HeldItem; seated?: boolean; sortY?: number; icon?: IconName } = {}) => {
      const a = art.appearanceFromSeed(seed);
      ds.push({
        y: o.sortY ?? y,
        draw: (c) => blit(c, art.characterSprite({ appearance: a, dir, pose, frame: frameOf(pose, t, seed * 37), held: o.held, seated: o.seated }), x, y),
      });
      if (o.icon) icons.push({ name: o.icon, x, y: y - (o.seated ? 26 : 30) });
    };
    // 电视：三人坐在沙发上（背对）切换反应；扶手椅上有人在看手机。
    const sofa = furn('sofa', 3, 6, 'up');
    const react: { pose: Pose; held?: HeldItem }[] = [{ pose: 'wait', held: 'popcorn' }, { pose: 'laugh' }, { pose: 'cheer' }, { pose: 'sit' }];
    for (let i = 0; i < 3; i++) {
      const r = react[(Math.floor(t / 2500) + i) % react.length];
      person(700 + i, sofa.x + (i - 1) * TILE, sofa.y - SEAT_FOOT_DY, 'up', r.pose, { seated: true, held: r.held, sortY: sofa.y + 0.25 });
    }
    const chair = furn('armchair', 7, 4, 'left');
    person(710, chair.x, chair.y - SEAT_FOOT_DY, 'left', 'read', { seated: true, held: 'phone', sortY: chair.y + 0.25 });
    // 电子游戏：两人坐在沙发上玩，一人站在后面加油，另一人站在前面。
    const sofa2 = furn('sofa', 11, 6, 'up');
    person(720, sofa2.x - TILE, sofa2.y - SEAT_FOOT_DY, 'up', 'game', { seated: true, held: 'controller', sortY: sofa2.y + 0.25 });
    person(721, sofa2.x, sofa2.y - SEAT_FOOT_DY, 'up', 'game', { seated: true, held: 'controller', sortY: sofa2.y + 0.25 });
    person(722, sofa2.x + 2 * TILE, sofa2.y + TILE + 11, 'up', Math.floor(t / 3000) % 2 ? 'cheer' : 'laugh');
    person(723, 15 * TILE + 8, 5 * TILE + 11, 'left', 'game', { held: 'controller' });
    // 石头剪刀布：每轮 4 s——数数、揭晓（手势在头顶）、胜利/失败。
    const duel = (k: number, ax: number, ay: number, adir: Dir, bx: number, by: number, bdir: Dir) => {
      const round = Math.floor((t + k * 900) / 4000);
      const ph = ((t + k * 900) % 4000) / 4000;
      const ga = G[(round * 7 + k) % 3];
      let gb = G[(round * 5 + k * 2 + 1) % 3];
      if (gb === ga) gb = G[(G.indexOf(ga) + 1) % 3];
      const beats = (x: string, y: string) => (x === 'rock' && y === 'scissors') || (x === 'scissors' && y === 'paper') || (x === 'paper' && y === 'rock');
      const aWins = beats(ga, gb);
      const side = (seed: number, x: number, y: number, dir: Dir, g: (typeof G)[number], win: boolean) => {
        if (ph < 0.3) person(seed, x, y, dir, 'rps');
        else if (ph < 0.65) person(seed, x, y, dir, 'rps', { held: g, icon: HAND[g] });
        else person(seed, x, y, dir, win ? 'cheer' : 'sulk', { icon: win ? 'coin' : undefined });
      };
      side(800 + k, ax, ay, adir, ga, aWins);
      side(810 + k, bx, by, bdir, gb, !aWins);
    };
    duel(0, 19 * TILE + 8, 5 * TILE + 11, 'right', 22 * TILE + 8, 5 * TILE + 11, 'left');
    duel(1, 21 * TILE + 8, 8 * TILE + 11, 'down', 21 * TILE + 8, 10 * TILE + 11, 'up');
    // 卫生间：镜子前的洗手台。
    for (const g of groomers) {
      furn('sink', g.tx, 2);
      person(g.seed, g.tx * TILE + 8, 3 * TILE + 8, 'up', 'groom', { held: g.held, icon: Math.floor(t / 2200) % 2 ? 'sparkle' : undefined });
    }
    furn('plant_tall', 17, 2, 'monstera');
    furn('plant_small', 25, 2, 'flower');
    ds.sort((a, b) => a.y - b.y);
    for (const d of ds) d.draw(ctx, t);
    for (const ic of icons) blit(ctx, art.iconSprite(ic.name), ic.x, ic.y);
    for (const [txt, cx] of [['看电视', 4.5], ['电子游戏', 12.5], ['猜拳', 22], ['镜子', 28.5]] as const) {
      const w = pixelTextWidth(txt) + 6;
      ctx.fillStyle = 'rgba(22,26,38,0.78)';
      ctx.fillRect(Math.round(cx * TILE - w / 2), H - 10, w, 9);
      labelCentered(ctx, txt, Math.round(cx * TILE - w / 2), w, H - 8, '#f5f7fb');
    }
  }, '#e9ecf1', 3);
  // 按种子决定节目（world 使用同一套固定映射）。
  const progs: { mode: ScreenMode; seed: number; name: string }[] = [
    { mode: 'show', seed: 0, name: '足球' },
    { mode: 'show', seed: 1, name: '肥皂剧' },
    { mode: 'show', seed: 2, name: '动画片' },
    { mode: 'game', seed: 0, name: '赛车' },
    { mode: 'game', seed: 1, name: '格斗' },
  ];
  const tv = art.furnitureSprites('tv').base;
  const arcade = art.furnitureSprites('arcade').base;
  const cw = 56;
  canvas(s, cw * progs.length + 2 * 36, 64, (ctx, t) => {
    progs.forEach((p, i) => {
      const x = i * cw + cw / 2;
      blit(ctx, tv, x, 34);
      const r = tv.rects?.tv;
      if (r) art.drawScreen(ctx, { x: x - tv.ax + r.x, y: 34 - tv.ay + r.y, w: r.w, h: r.h }, p.mode, t, p.seed);
      labelCentered(ctx, `${p.mode} ${p.seed}`, i * cw, cw, 40, '#2b3142');
      labelCentered(ctx, p.name, i * cw, cw, 48);
    });
    // 街机，含两局游戏。
    [0, 1].forEach((seed, j) => {
      const ax = progs.length * cw + 18 + j * 36;
      blit(ctx, arcade, ax, 56);
      const ra = arcade.rects?.screen;
      if (ra) art.drawScreen(ctx, { x: ax - arcade.ax + ra.x, y: 56 - arcade.ay + ra.y, w: ra.w, h: ra.h }, 'game', t, seed);
    });
  }, '#dfe3e8', 4);
}

// ------------------------------------------------------------------ 角色

function characters(): void {
  const s = section('personagens', '人物 — 40 个种子', '各种种子（每第 5 个是戴胸牌的子智能体）朝四个方向行走。肤色、发型、服装和配饰各不相同。');
  const cw = 26;
  const ch = 36;
  canvas(s, cw * 16, ch * 10, (ctx, t) => {
    for (let i = 0; i < 40; i++) {
      const a = art.appearanceFromSeed(i * 7919 + 13, { sub: i % 5 === 4 });
      DIRS.forEach((dir, k) => {
        const col = (i % 4) * 4 + k;
        const row = Math.floor(i / 4);
        blit(ctx, art.characterSprite({ appearance: a, dir, pose: 'walk', frame: frameOf('walk', t, i * 50) }), col * cw + cw / 2, row * ch + 32);
      });
    }
  });
}

function poses(): void {
  const s = section('poses', '姿势 × 方向', '契约中的所有姿势，带动画。坐姿分别使用办公椅（背面）和正面椅子（正面），与世界中的摆放一致。');
  const cw = 30;
  const ch = 40;
  const list: { pose: Pose; seated: boolean; held?: HeldItem }[] = [
    ...POSES.map((pose) => ({ pose, seated: SEATED_POSES.includes(pose) })),
    { pose: 'wait', seated: true, held: 'popcorn' },
    { pose: 'raise_hand', seated: true },
    { pose: 'talk', seated: true },
    { pose: 'read', seated: true, held: 'papers' },
    { pose: 'cheer', seated: true },
    { pose: 'laugh', seated: true },
    { pose: 'game', seated: true, held: 'controller' },
    { pose: 'rps', seated: false, held: 'rock' },
    { pose: 'rps', seated: false, held: 'paper' },
    { pose: 'rps', seated: false, held: 'scissors' },
    { pose: 'groom', seated: false, held: 'lipstick' },
    { pose: 'groom', seated: false, held: 'comb' },
    { pose: 'sulk', seated: true },
    { pose: 'read', seated: false, held: 'phone' },
    { pose: 'sit', seated: true, held: 'phone' },
  ];
  const a = art.appearanceFromSeed(2024, { look: 'f', sub: true });
  const b = art.appearanceFromSeed(77, { look: 'm' });
  canvas(s, cw * 8 + 66, ch * list.length + 10, (ctx, t) => {
    DIRS.forEach((dir, k) => label(ctx, DIR_PT[dir], 72 + k * 2 * cw - 10, 1, '#3e4757'));
    ctx.save();
    ctx.translate(0, 6);
    list.forEach((p, row) => {
      label(ctx, POSE_PT[p.pose], 2, row * ch + 16);
      let ly = row * ch + 23;
      if (p.held) {
        label(ctx, `(${HELD_PT[p.held]})`, 2, ly);
        ly += 7;
      }
      if (p.seated && !SEATED_POSES.includes(p.pose)) label(ctx, '(坐姿)', 2, ly);
      DIRS.forEach((dir, k) => {
        [a, b].forEach((ap, j) => {
          const x = 72 + (k * 2 + j) * cw;
          const y = row * ch + 36;
          if (p.seated) {
            const kind: FurnitureKind = dir === 'up' ? 'office_chair' : dir === 'down' ? 'office_chair_front' : 'cafe_chair';
            const f = art.furnitureSprites(kind, kind === 'cafe_chair' ? dir : 'blue');
            blit(ctx, f.base, x, y);
            blit(ctx, art.characterSprite({ appearance: ap, dir, pose: p.pose, frame: frameOf(p.pose, t), seated: true, held: p.held }), x, y - SEAT_FOOT_DY);
            if (f.front) blit(ctx, f.front, x, y);
          } else {
            blit(ctx, art.characterSprite({ appearance: ap, dir, pose: p.pose, frame: frameOf(p.pose, t), held: p.held }), x, y);
          }
        });
      });
    });
    ctx.restore();
  });
}

function heldItems(): void {
  const s = section('itens', '手持物品', '每件物品在 4 个方向、站立和行走时的样子。');
  const cw = 26;
  const ch = 38;
  const a = art.appearanceFromSeed(5150, { look: 'm' });
  canvas(s, cw * 8 + 46, ch * HELD.length, (ctx, t) => {
    HELD.forEach((held, row) => {
      label(ctx, HELD_PT[held], 2, row * ch + 18);
      DIRS.forEach((dir, k) => {
        (['stand', 'walk'] as const).forEach((pose, j) => {
          blit(ctx, art.characterSprite({ appearance: a, dir, pose, frame: frameOf(pose, t), held }), 52 + (k * 2 + j) * cw, row * ch + 34);
        });
      });
    });
  });
}

// ------------------------------------------------------------------ 家具

function furniture(): void {
  const s = section('moveis', '家具', '目录中的所有 kind、变体和状态，带锚点（洋红色）和足迹（虚线）。动态矩形已填充（屏幕、白板、玻璃、时钟、电视）。');
  const cells: { kind: FurnitureKind; variant?: string; state: number }[] = [];
  for (const kind of Object.keys(FURNITURE) as FurnitureKind[]) {
    const def = FURNITURE[kind];
    for (const v of def.variants ?? [undefined]) for (let st = 0; st < (def.states ?? 1); st++) cells.push({ kind, variant: v, state: st });
  }
  const cols = 6;
  const cw = 76;
  const ch = 82;
  const wallStyle: WallStyle = { base: '#eef1f4', trim: '#9fb0c4', pattern: 'plain' };
  canvas(s, cols * cw, Math.ceil(cells.length / cols) * ch, (ctx, t) => {
    cells.forEach((c, i) => {
      const def = FURNITURE[c.kind];
      const ox = (i % cols) * cw;
      const oy = Math.floor(i / cols) * ch;
      const ax = ox + cw / 2;
      const ay = oy + 62;
      ctx.fillStyle = (i + Math.floor(i / cols)) % 2 ? '#e3e6ea' : '#e9ecef';
      ctx.fillRect(ox, oy, cw, ch);
      if (def.mount === 'wall') {
        art.drawWallFace(ctx, ox, ay - 2 * TILE, cw, wallStyle, c.kind === 'door_frame' || c.kind === 'elevator' ? { doorways: [{ x: ax - TILE, w: 2 * TILE }] } : {});
      } else {
        dotted(ctx, ax - (def.footprint.w * TILE) / 2, ay - def.footprint.h * TILE, def.footprint.w * TILE, def.footprint.h * TILE);
      }
      const f = art.furnitureSprites(c.kind, c.variant, c.state);
      const sx = ax - f.base.ax;
      const sy = ay - f.base.ay;
      const g = f.base.rects?.glass;
      if (g) art.drawWindowView(ctx, { x: sx + g.x, y: sy + g.y, w: g.w, h: g.h }, 10, t, 1);
      blit(ctx, f.base, ax, ay);
      const r = f.base.rects ?? {};
      if (r.screen) art.drawScreen(ctx, { x: sx + r.screen.x, y: sy + r.screen.y, w: r.screen.w, h: r.screen.h }, 'code', t, i);
      if (r.tv) art.drawScreen(ctx, { x: sx + r.tv.x, y: sy + r.tv.y, w: r.tv.w, h: r.tv.h }, 'idle', t, i);
      if (r.board) art.drawBoard(ctx, { x: sx + r.board.x, y: sy + r.board.y, w: r.board.w, h: r.board.h }, [{ status: 'pending' }, { status: 'in_progress' }, { status: 'completed' }, { status: 'pending' }], t);
      if (r.face) art.drawClock(ctx, { x: sx + r.face.x, y: sy + r.face.y, w: r.face.w, h: r.face.h }, new Date());
      if (f.front) blit(ctx, f.front, ax, ay);
      anchorMark(ctx, ax, ay);
      label(ctx, c.kind, ox + 2, oy + 66, '#3e4757');
      if (c.variant || def.states) label(ctx, `${c.variant ?? ''}${def.states ? ` #${c.state}` : ''}`.trim(), ox + 2, oy + 73, '#6b7586');
    });
  });
}

// ------------------------------------------------------------------ 表面

function floors(): void {
  const s = section('pisos', '地面', '所有 FloorKind，带逐 tile 变化；主题色的三种地毯；地垫。');
  const cw = 5 * TILE + 8;
  const items: { kind: FloorKind; tint?: string; tint2?: string; name: string }[] = FLOORS.map((k) => ({ kind: k, name: FLOOR_PT[k] }));
  for (const seed of [2, 4, 8]) {
    const th = art.roomTheme(seed);
    items.push({ kind: 'carpet', tint: th.carpet, tint2: th.carpet2, name: `主题地毯 ${seed}` });
  }
  canvas(s, cw * 6, (4 * TILE + 14) * 2 + 4 * TILE + 14, (ctx) => {
    items.forEach((it, i) => {
      const x = (i % 6) * cw;
      const y = Math.floor(i / 6) * (4 * TILE + 14);
      art.drawFloor(ctx, it.kind, x, y, 5 * TILE, 4 * TILE, { seed: i + 1, tint: it.tint, tint2: it.tint2 });
      // +4：为重音留出空间（位于文字行上方 3 px）。
      label(ctx, it.name, x + 1, y + 4 * TILE + 4);
    });
    const ry = 2 * (4 * TILE + 14);
    ['#6fae7a', '#d67a5a', '#5b7fbd', '#c9a14a'].forEach((c, i) => {
      art.drawFloor(ctx, 'wood', i * cw, ry, 5 * TILE, 4 * TILE, { seed: 9 + i });
      art.drawRug(ctx, i * cw + 8, ry + 8, 4 * TILE, 3 * TILE - 4, c, i);
      label(ctx, `地毯 ${i + 1}`, i * cw + 1, ry + 4 * TILE + 4);
    });
  });
}

function walls(): void {
  const s = section('paredes', '墙面', '所有图案的北面墙（2 tile，深色顶盖 + 踢脚线），带通道开口；下方是南墙（顶盖 + 矮墙）和侧顶盖。');
  const patterns: { name: string; style: WallStyle }[] = [
    ...(['plain', 'stripes', 'tiles', 'wood_panel', 'brick', 'glass', 'marble'] as WallPattern[]).map((p) => ({
      name: p,
      style: { base: p === 'brick' ? '#c98a6a' : p === 'tiles' ? '#e8eef2' : '#eef1f4', trim: '#9fb0c4', pattern: p },
    })),
    { name: '外墙', style: { base: '#b9bcc4', trim: '#6d7583', pattern: 'plain', exterior: true } },
    { name: '外墙砖', style: { base: '#b5745a', trim: '#5a4a44', pattern: 'brick', exterior: true } },
  ];
  const w = 7 * TILE;
  const cw = w + 10;
  canvas(s, cw * 3, Math.ceil(patterns.length / 3) * (4 * TILE + 16), (ctx) => {
    patterns.forEach((p, i) => {
      const x = (i % 3) * cw;
      const y = Math.floor(i / 3) * (4 * TILE + 16);
      art.drawFloor(ctx, 'concrete', x, y, w, 4 * TILE, { seed: i });
      art.drawWallFace(ctx, x, y, w, p.style, { doorways: [{ x: x + 3 * TILE, w: 2 * TILE }] });
      art.drawSouthWall(ctx, x, y + 3 * TILE, w, p.style, { doorways: [{ x: x + TILE, w: 2 * TILE }] });
      art.drawWallTop(ctx, x, y + 2 * TILE, 4, TILE, p.style);
      label(ctx, p.name, x + 1, y + 4 * TILE + 3);
    });
  });
}

// ------------------------------------------------------------------ 屏幕、看板、窗户、时钟

function screens(): void {
  const s = section('telas', '动画屏幕', '所有 ScreenMode 在桌子显示器（14×9）和电视（28×15）上。下方是带副屏/笔记本的桌子（内容变暗固定）和 3 种变体的显示器背面（desk_back）。');
  const desk = art.furnitureSprites('desk', 'white');
  const tv = art.furnitureSprites('tv');
  const cw = 44;
  canvas(s, cw * SCREENS.length, 168, (ctx, t) => {
    // 下面一行：带副屏的桌子，以及各变体的显示器背面。
    ctx.fillStyle = '#d3d9e2';
    ctx.fillRect(0, 112, cw * SCREENS.length, 56);
    (['white', 'wood', 'dark'] as const).forEach((v, k) => {
      const x0 = k * 150 + 6;
      [1, 2, 4].forEach((seed, j) => {
        const d = art.furnitureSprites('desk', v, 0, { seed });
        const x = x0 + 18 + j * 34;
        blit(ctx, d.base, x, 136);
        const r = d.base.rects?.screen;
        if (r) art.drawScreen(ctx, { x: x - d.base.ax + r.x, y: 136 - d.base.ay + r.y, w: r.w, h: r.h }, (['code', 'terminal', 'off'] as const)[j], t, j);
      });
      [0, 1].forEach((seed, j) => blit(ctx, art.furnitureSprites('desk_back', v, 0, { seed }).base, x0 + 34 + j * 40, 162));
    });
    SCREENS.forEach((m, i) => {
      const x = i * cw + cw / 2;
      const y = 40;
      blit(ctx, desk.base, x, y);
      const r = desk.base.rects?.screen;
      if (r) art.drawScreen(ctx, { x: x - desk.base.ax + r.x, y: y - desk.base.ay + r.y, w: r.w, h: r.h }, m, t, i * 3);
      labelCentered(ctx, SCREEN_PT[m], i * cw, cw, 48);
      ctx.fillStyle = '#dfe3e8';
      ctx.fillRect(i * cw, 58, cw, 54);
      blit(ctx, tv.base, x, 100);
      const rt = tv.base.rects?.tv;
      if (rt) art.drawScreen(ctx, { x: x - tv.base.ax + rt.x, y: 100 - tv.base.ay + rt.y, w: rt.w, h: rt.h }, m, t, i * 5);
    });
  });
}

function boards(): void {
  const s = section('quadro', '看板', '待办 / 进行中 / 已完成，分别 0、5、18 项（超出变成小点）。');
  const wb = art.furnitureSprites('whiteboard');
  const sets: { status: 'pending' | 'in_progress' | 'completed' }[][] = [
    [],
    [{ status: 'pending' }, { status: 'pending' }, { status: 'in_progress' }, { status: 'completed' }, { status: 'completed' }],
    Array.from({ length: 18 }, (_, i) => ({ status: (['pending', 'in_progress', 'completed'] as const)[i % 3 === 1 ? 2 : i % 4 === 0 ? 1 : 0] })),
  ];
  canvas(s, 60 * 3, 40, (ctx, t) => {
    sets.forEach((items, i) => {
      const x = i * 60 + 30;
      const y = 36;
      blit(ctx, wb.base, x, y);
      const r = wb.base.rects?.board;
      if (r) art.drawBoard(ctx, { x: x - wb.base.ax + r.x, y: y - wb.base.ay + r.y, w: r.w, h: r.h }, items, t);
    });
  }, '#eef1f4');
}

function windows(): void {
  const s = section('janela', '六个时段的窗户', '夜晚（星星和月亮）、黎明、早晨、下午（云朵飘过）、黄昏和入夜（窗户亮灯的城市）。');
  const win = art.furnitureSprites('window');
  const hours = [1, 6, 9.5, 14, 18.2, 20.5];
  const names = ['凌晨', '黎明', '早晨', '下午', '黄昏', '夜晚'];
  // 比最长标签更宽的固定单元格（"entardecer" = 39 px）+ 窗户下方居中的标签。
  const cw = 48;
  canvas(s, cw * hours.length, 50, (ctx, t) => {
    hours.forEach((h, i) => {
      const x = i * cw + cw / 2;
      const y = 36;
      const g = win.base.rects?.glass;
      art.drawWallFace(ctx, i * cw, y - 32, cw, { base: '#eef1f4', trim: '#9fb0c4' });
      if (g) art.drawWindowView(ctx, { x: x - win.base.ax + g.x, y: y - win.base.ay + g.y, w: g.w, h: g.h }, h, t, 5);
      blit(ctx, win.base, x, y);
      labelCentered(ctx, names[i], i * cw, cw, 42);
    });
  });
}

function clockAndIcons(): void {
  const s = section('icones', '时钟、图标与主题', `带本地时间的时钟；${ICONS.length} 个状态图标（蛛网带半透明描边，也有 2×）；房间主题（地面、墙面、桌子和椅子）。`);
  const row = document.createElement('div');
  row.className = 'row';
  s.appendChild(row);
  const clk = art.furnitureSprites('clock');
  canvas(row, 40, 40, (ctx) => {
    art.drawWallFace(ctx, 0, 4, 40, { base: '#eef1f4', trim: '#9fb0c4' });
    blit(ctx, clk.base, 20, 36);
    const r = clk.base.rects?.face;
    if (r) art.drawClock(ctx, { x: 20 - clk.base.ax + r.x, y: 36 - clk.base.ay + r.y, w: r.w, h: r.h }, new Date());
  });
  canvas(row, ICONS.length * 16, 16, (ctx) => {
    ICONS.forEach((n, i) => blit(ctx, art.iconSprite(n), i * 16 + 8, 14));
  }, '#5b6b85');
  // 旋转的沙漏（每 1.2 s 交替两个版本，与 world 一致）以及 1× 和 2× 的蛛网，置于
  // 浅色和深色背景上。
  canvas(row, 82, 30, (ctx, t) => {
    ctx.fillStyle = '#e9ecf1';
    ctx.fillRect(16, 0, 66, 30);
    blit(ctx, art.iconSprite(Math.floor(t / 1200) % 2 ? 'hourglass_flip' : 'hourglass'), 8, 24);
    const web = art.iconSprite('cobweb');
    ctx.drawImage(web.canvas, 20, 2);
    ctx.drawImage(web.canvas, 36, 2, web.canvas.width * 2, web.canvas.height * 2);
    ctx.fillStyle = '#3f62a3';
    ctx.fillRect(66, 0, 16, 30);
    ctx.drawImage(web.canvas, 67, 2);
  }, '#5b6b85');
  const th = document.createElement('div');
  s.appendChild(th);
  canvas(th, 10 * 70, 76, (ctx, t) => {
    for (let i = 0; i < 10; i++) {
      const theme = art.roomTheme(i);
      const x = i * 70;
      art.drawFloor(ctx, 'carpet', x, 32, 64, 32, { seed: i, tint: theme.carpet, tint2: theme.carpet2 });
      art.drawWallFace(ctx, x, 0, 64, theme.wall);
      const d = art.furnitureSprites('desk', theme.deskVariant, 0, { seed: i });
      blit(ctx, d.base, x + 32, 50);
      const r = d.base.rects?.screen;
      if (r) art.drawScreen(ctx, { x: x + 32 - d.base.ax + r.x, y: 50 - d.base.ay + r.y, w: r.w, h: r.h }, 'code', t, i);
      const c = art.furnitureSprites('office_chair', theme.chairVariant);
      blit(ctx, c.base, x + 32, 64);
      if (c.front) blit(ctx, c.front, x + 32, 64);
      ctx.fillStyle = theme.accent;
      ctx.fillRect(x + 2, 66, 8, 8);
      label(ctx, `主题 ${i}`, x + 12, 66);
    }
  });
}

function avatars(): void {
  const s = section('avatares', '头像', '供界面使用的 avatarCanvas（放大的半身像，透明背景）。');
  const row = document.createElement('div');
  row.className = 'row';
  s.appendChild(row);
  for (let i = 0; i < 24; i++) {
    const c = art.avatarCanvas(i * 101 + 7, { sub: i % 6 === 5, scale: 3 });
    c.style.background = '#2a3142';
    c.style.borderRadius = '8px';
    c.className = 'px';
    row.appendChild(c);
  }
}

// ------------------------------------------------------------------ 动画循环

sampleScene();
shellWait();
socialLife();
characters();
poses();
heldItems();
furniture();
floors();
walls();
screens();
boards();
windows();
clockAndIcons();
avatars();

function loop(t: number): void {
  for (const p of painters) {
    p.ctx.fillStyle = p.bg;
    p.ctx.fillRect(0, 0, p.w, p.h);
    p.paint(p.ctx, t);
  }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

Object.assign(window, { art });
