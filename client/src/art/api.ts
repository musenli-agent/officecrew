// 美术模块（程序化像素画）的接口契约。
//
// - 实现：client/src/art/index.ts（以及 art/ 内部的其它文件）。
// - 调用方：client/src/world/**（办公室渲染）和 client/src/ui/**（头像）。
// - 规则：此处的改动必须是增量的。不要重命名或删除类型、kind 或函数。
//
// 通用约定
// - 世界以“世界像素”为单位；1 tile = TILE px。全部是 1x 像素画，由摄像机放大
//   且 imageSmoothingEnabled = false。
// - 透视：俯视 3/4，类似现代办公室像素 tileset。见下方“美术方向”。我们看到顶部和正面（南侧）
//   的面。北墙显示墙面（2 个 tile 高）；侧墙和南墙只画成
//   薄薄的“顶盖”，以免遮住房间内部。
// - 光来自上方/左侧：顶面更亮，正面更暗，下方有柔和阴影。
// - 精灵是缓存的 HTMLCanvasElement（生成一次，反复使用）。

// 美术方向（科技风办公室：浅色舒适空间 + 灯带点缀的俯视 3/4 像素画）
// - 办公室明亮干净：浅色瓷砖配细缝，休息区用暖色木地板，浅色墙面带彩色踢脚灯带，
//   浅青玻璃隔断，放着彩色文件夹的置物架，盆栽，挂画，写着名字的门牌。
// - 工位岛：1–2 台发蓝光的显示器、键盘、鼠标、马克杯、纸张；石墨色座椅。
// - 茶水间：浅色台面配大理石挡板，不锈钢水槽，咖啡机，冰箱；带蓝色水桶的饮水机。
// - 休息区：蓝/蓝灰色沙发配橙色靠垫、地毯、茶几、盆景、大型复印机。
// - 浅色调色板（冷中性色 + 暖木色 + 灯带/屏幕点缀）；1px 蓝灰色轮廓
//   浅色（不用纯白）；每种材质 3–4 个色阶；高光；接触阴影；大量小细节。

import type { AppearanceParts } from '../../../shared/appearance';

export const TILE = 16;

export type Dir = 'down' | 'up' | 'left' | 'right';

/**
  * 角色姿势。括号内为预期的帧数。
  * “坐姿”（sit/type/sleep）假定角色位于座位上：双腿被遮挡/折叠，
  * 身体比站立时低约 4px。
  */
export type Pose =
  | 'stand' // 站立不动，轻微呼吸 (2)
  | 'walk' // 行走 (4)
  | 'run' // 奔跑，步幅更大、身体前倾 (4)
  | 'sit' // 坐着不动 (2)
  | 'type' // 坐着打字——通常 dir 'up'，背对摄像机，双臂交替 (4)
  | 'sleep' // 坐着打瞌睡：低着头 (2)
  | 'drink' // 站着把杯子送到嘴边 (2) — 配合 held 'coffee' 或 'water' 使用
  | 'use' // 站着操作机器：手臂向前伸出 (2)
  | 'raise_hand' // 举手挥动——请求注意 (2)；站立和坐着都可用（opts.seated）
  | 'talk' // 站着交谈、做手势 (2)
  | 'stretch' // 站着伸懒腰，双臂上举 (2)
  | 'read' // 站着或坐着，双手在身前拿着书/纸张 (2)
  | 'play' // 乒乓球：手持球拍，双臂交替 (2)
  | 'wait' // 坐着等某事结束（例如一个 shell），身体后靠 (2)。held 为 'popcorn' 时：手从桶里抓爆米花送到嘴边；无道具时：双臂交叉，手指/脚打拍子
  // --- 社交生活（增量）
  | 'cheer' // 庆祝：双臂高举、握拳、张嘴、第 1 帧轻跳 (2)。站立或坐着（opts.seated）
  | 'laugh' // 大笑：眼睛弯成弧线、张嘴、一只手捂着肚子、身体抖动 1px (2)。站立或坐着
  | 'game' // 玩电子游戏：双手在胸前握着手柄（held 'controller'），拇指在动，身体朝屏幕前倾 (2)。站立或坐着
  | 'rps' // 石头剪刀布。held 'none'：握拳随“jo-ken-pô”口令抬起（第 0 帧）再落下（第 1 帧）；held 'rock'|'paper'|'scissors'：手臂伸向前方展示手势 (2)。站立（坐着也可用）
  | 'groom' // 在镜子前（通常是 dir 'up'，背对）：一只手在脸/头发附近来回移动——口红、梳子、整理头发 (2)。held 可选 'lipstick'|'comb'。站立
  | 'sulk'; // 沮丧（输了赌注/比赛）：塌肩、低头、眯眼、双臂下垂 (2)。站立或坐着

export type HeldItem = 'none' | 'coffee' | 'water' | 'papers' | 'laptop' | 'book' | 'box' | 'paddle' | 'popcorn'
  // --- 社交生活（增量）
  | 'controller' // 电子游戏手柄（姿势 'game'；站立/行走时握在一只手中）
  | 'rock' // 姿势 'rps'：握拳（石头）
  | 'paper' // 姿势 'rps'：张开手，掌心向下（布）
  | 'scissors' // 姿势 'rps'：食指和中指比 V（剪刀）
  | 'phone' // 手机（配合 'read' 或 'sit'：看着屏幕，拇指滑动；屏幕亮起偏蓝）
  | 'lipstick' // 口红（姿势 'groom'）
  | 'comb'; // 梳子（姿势 'groom'）

export type HairStyle =
  | 'short' | 'buzz' | 'spiky' | 'side_part' | 'curly' | 'afro' | 'bob' | 'long' | 'ponytail' | 'bun' | 'pigtails'
  | 'mohawk' | 'bald' | 'wavy';

export type TopStyle = 'tshirt' | 'hoodie' | 'shirt_tie' | 'sweater' | 'jacket' | 'blouse' | 'polo';

export type Accessory = 'none' | 'glasses' | 'sunglasses' | 'headphones' | 'cap' | 'beanie' | 'earrings' | 'bow';

export interface Appearance {
  skin: string;
  hair: string;
  hairStyle: HairStyle;
  eyes: string;
  top: string;
  topAccent: string;
  topStyle: TopStyle;
  bottom: string;
  shoes: string;
  accessory: Accessory;
  accessoryColor: string;
  /** 脖子上的工牌/挂绳（用于区分 subagent）。null = 无工牌。 */
  lanyard: string | null;
  look: 'f' | 'm';
  /** （可选，增量）胡子/八字胡——只为 look 'm' 抽取。缺省 = 无面部毛发。 */
  facialHair?: 'none' | 'stubble' | 'beard' | 'mustache' | 'goatee';
  /** （可选，增量）裤子部分。缺省 = 长裤。 */
  bottomStyle?: 'pants' | 'shorts' | 'skirt';
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 精灵内部的动态区域（以精灵 px 表示，相对于左上角）。 */
export type SpriteRectName = 'screen' | 'board' | 'glass' | 'face' | 'tv' | 'sign' | 'art' | 'glow'
  /**
     * （增量）`desk` 的第二台显示器/笔记本（若存在）。精灵本身已带有固定的变暗
     * 内容（表格/编辑器/面板）；world 可以在其上绘制（例如房间熄灯时画
     * drawScreen 'off'，或主人工作时画别的内容）。忽略亦可。
     */
  | 'screen2';

export interface Sprite {
  canvas: HTMLCanvasElement;
  /** 精灵内的锚点（px）。约定见 FurnitureDef / characterSprite。 */
  ax: number;
  ay: number;
  rects?: Partial<Record<SpriteRectName, Rect>>;
}

/** `front` 会画在坐着/在里面的角色之上（例如椅背、隔间门）。 */
export interface FurnitureSprites {
  base: Sprite;
  front?: Sprite;
}

export interface CharacterFrameRequest {
  appearance: Appearance;
  dir: Dir;
  pose: Pose;
  frame: number;
  held?: HeldItem;
  /** 用于可站可坐的姿势（raise_hand、read、talk）。 */
  seated?: boolean;
  /** 季节性配饰；缺省时保持原有外观。 */
  costume?: 'santa' | 'witch' | 'pumpkin' | 'vampire';
}

export type FurnitureKind =
  // --- 办公室（项目房间）
  | 'desk' // 2x1。桌子，显示器朝南（屏幕面向摄像机），带键盘和马克杯。rects.screen = 屏幕区域。
  | 'desk_back' // 2x1。从另一侧看的桌子：看到显示器背面；人坐在北侧、朝下（脸可见）。用于面对面的工位岛。variants 与 desk 相同。
  | 'office_chair_front' // 1x1 朝下的座椅（靠背在北侧，在角色之前绘制；无 front）。与 desk_back 配对。
  | 'office_chair' // 1x1 座椅。靠背在南侧（角色朝上坐，背对）。front = 靠背。
  | 'bookshelf' // 2x1，靠北墙。彩色书本。
  | 'filing_cabinet' // 1x1 抽屉文件柜。
  | 'printer' // 1x1 放在矮柜上的打印机。
  | 'trash_bin' // 1x1 小垃圾桶（可以比 tile 小很多）。
  | 'plant_small' // 1x1 小盆栽。variants: 'fern' | 'succulent' | 'flower'
  | 'plant_tall' // 1x1 高盆栽（最高约 2 个 tile）。variants: 'palm' | 'ficus' | 'monstera' | 'bonsai'
  | 'glass_partition' // 1x1 玻璃隔断段，带白色基座（半墙 + 有反光的蓝色玻璃）。variants: 'h'（东西走向）| 'v'（南北走向）| 'end'（端头/立柱）
  | 'binder_shelf' // 1x1 高大窄书架，放彩色文件夹（蓝/橙/绿）和纸箱。
  | 'meeting_table' // 3x2 会议桌/供 subagent 使用的长桌。
  | 'stool' // 1x1 简易座椅（圆凳）。角色可以朝任意方向坐下。
  | 'floor_lamp' // 1x1 落地灯。rects.glow = 光源中心。
  | 'water_cooler' // 1x1 带蓝色水桶的饮水机。用法：角色站在南侧，朝上。
  // --- 安装在北墙（mount: 'wall'）
  | 'whiteboard' // 3 个 tile 宽。kanban 看板。rects.board = 渲染绘制便利贴的区域。
  | 'window' // 2 个 tile。窗户；rects.glass = 玻璃（渲染先画天空再画窗框）。
  | 'clock' // 1 个 tile。时钟；rects.face = 表盘（指针由渲染绘制）。
  | 'poster' // 1 个 tile。variants: 'code' | 'coffee' | 'rocket' | 'cat' | 'bug' | 'ship_it'
  | 'painting' // 2 个 tile。带框的挂画；rects.art = 画作区域（可接收 AI 生成的图像）。
  | 'tv' // 2 个 tile。壁挂电视；rects.tv = 屏幕。
  | 'light_switch' // 1 个 tile（精灵较小）。variants: 'on' | 'off'
  | 'elevator' // 2 个 tile。电梯门；state 0..4 = 门关闭 .. 完全打开。包含上方的灯/箭头。
  | 'door_frame' // 2 个 tile。画在北墙面通道上的门框。
  | 'sign' // 3 个 tile。写有房间名的门牌；rects.sign = 文字区域（渲染写入房名）。
  | 'mirror' // 1 个 tile。镜子（卫生间洗手台上方）。（增量）rects.glass = 反射区域（world 可以绘制站在前方的人的倒影）。
  | 'shelf_wall' // 2 个 tile。摆放物品的壁架。
  // --- 茶水间 / 咖啡
  | 'counter' // 1x1 台面段（靠北墙）。variants: 'plain' | 'drawers'
  | 'counter_sink' // 1x1 带水槽的台面。
  | 'coffee_machine' // 1x1 台面，上面放着咖啡机。用法：角色在南侧，朝上。state 0 = 空闲，1 = 正在冲咖啡。
  | 'microwave' // 1x1 带微波炉的台面。
  | 'fridge' // 1x1 高冰箱。
  | 'vending_machine' // 1x1 高大且带灯的零食售卖机。
  | 'cafe_table' // 1x1 小圆桌。
  | 'cafe_chair' // 1x1 座椅。variant = 坐着的人朝向：'up' | 'down' | 'left' | 'right'。为 'up' 时绘制 front。
  // --- 休息区
  | 'sofa' // 3x1 座椅。variant 'down'（面向摄像机）| 'up'（背对，front = 靠背）。
  | 'armchair' // 1x1 座椅。variants 同 cafe_chair。
  | 'coffee_table' // 2x1 茶几。
  | 'pingpong_table' // 3x2 乒乓球桌（中间竖直的球网；玩家在东西两端）。
  | 'beanbag' // 1x1 懒人沙发（座位）。颜色 variants: 'red' | 'blue' | 'yellow' | 'green'
  | 'arcade' // 1x1 街机（当作机器使用：角色在南侧朝上）。（增量）rects.screen = 屏幕（对局时 world 可在其上绘制 drawScreen 'game'）。
  // --- 卫生间
  | 'toilet_stall' // 2x2 带马桶的隔间。角色从门（南侧）进入后消失。front = 隔断/门。state 0 = 空闲（门半开），1 = 占用（门关闭，红色指示）。
  | 'sink' // 1x1 带柜体的洗手台（靠北墙；在上方墙面使用 'mirror'）。
  // --- 前台
  | 'reception_desk' // 3x1 前台接待台。
  | 'bench'; // 2x1 等候长椅（座位，朝下）。

export interface FurnitureDef {
  mount: 'floor' | 'wall';
  /**
     * Floor：地面上占用的 tile（w x h）。
     * Wall：墙面上的宽度（按 tile，h 忽略）。
     */
  footprint: { w: number; h: number };
  /** Floor：这些 tile 是否阻挡通行。座椅不阻挡（角色会“进入”其中）。 */
  blocks: boolean;
  /** 是否为座椅（角色可以坐上去）。 */
  seat?: boolean;
  variants?: readonly string[];
  /** 视觉状态的数量（例如 elevator 5、toilet_stall 2）。 */
  states?: number;
}

/**
  * 家具目录。家具精灵的锚点 (ax, ay)：
  * - mount 'floor'：(ax, ay) 对应 world 中占地范围底部中心点，
  *   即 (x0 + w*TILE/2, y0 + h*TILE)，其中 (x0, y0) 是占地范围的左上角。
  *   精灵可以向上（高度）和向两侧略微延伸。
  * - mount 'wall'：(ax, ay) 对应墙面段底部中心点，即
  *   踢脚线所在行（墙面底部）。精灵自行“悬浮”在正确高度。
  * 深度排序：按锚点在 world 中的 y 值（y 越大越后绘制）。
  */
export const FURNITURE: Readonly<Record<FurnitureKind, FurnitureDef>> = {
  desk: { mount: 'floor', footprint: { w: 2, h: 1 }, blocks: true, variants: ['wood', 'white', 'dark'] },
  desk_back: { mount: 'floor', footprint: { w: 2, h: 1 }, blocks: true, variants: ['wood', 'white', 'dark'] },
  office_chair_front: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: false, seat: true, variants: ['black', 'blue', 'red', 'green', 'gray'] },
  office_chair: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: false, seat: true, variants: ['black', 'blue', 'red', 'green', 'gray'] },
  bookshelf: { mount: 'floor', footprint: { w: 2, h: 1 }, blocks: true },
  filing_cabinet: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: true },
  printer: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: true },
  trash_bin: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: true },
  plant_small: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: true, variants: ['fern', 'succulent', 'flower'] },
  plant_tall: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: true, variants: ['palm', 'ficus', 'monstera', 'bonsai'] },
  glass_partition: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: true, variants: ['h', 'v', 'end'] },
  binder_shelf: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: true },
  meeting_table: { mount: 'floor', footprint: { w: 3, h: 2 }, blocks: true },
  stool: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: false, seat: true },
  floor_lamp: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: true },
  water_cooler: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: true },
  whiteboard: { mount: 'wall', footprint: { w: 3, h: 0 }, blocks: false },
  window: { mount: 'wall', footprint: { w: 2, h: 0 }, blocks: false },
  clock: { mount: 'wall', footprint: { w: 1, h: 0 }, blocks: false },
  poster: { mount: 'wall', footprint: { w: 1, h: 0 }, blocks: false, variants: ['code', 'coffee', 'rocket', 'cat', 'bug', 'ship_it'] },
  painting: { mount: 'wall', footprint: { w: 2, h: 0 }, blocks: false },
  tv: { mount: 'wall', footprint: { w: 2, h: 0 }, blocks: false },
  light_switch: { mount: 'wall', footprint: { w: 1, h: 0 }, blocks: false, variants: ['on', 'off'] },
  elevator: { mount: 'wall', footprint: { w: 2, h: 0 }, blocks: false, states: 5 },
  door_frame: { mount: 'wall', footprint: { w: 2, h: 0 }, blocks: false },
  sign: { mount: 'wall', footprint: { w: 3, h: 0 }, blocks: false },
  mirror: { mount: 'wall', footprint: { w: 1, h: 0 }, blocks: false },
  shelf_wall: { mount: 'wall', footprint: { w: 2, h: 0 }, blocks: false },
  counter: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: true, variants: ['plain', 'drawers'] },
  counter_sink: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: true },
  coffee_machine: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: true, states: 2 },
  microwave: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: true },
  fridge: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: true },
  vending_machine: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: true },
  cafe_table: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: true },
  cafe_chair: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: false, seat: true, variants: ['up', 'down', 'left', 'right'] },
  sofa: { mount: 'floor', footprint: { w: 3, h: 1 }, blocks: false, seat: true, variants: ['down', 'up'] },
  armchair: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: false, seat: true, variants: ['up', 'down', 'left', 'right'] },
  coffee_table: { mount: 'floor', footprint: { w: 2, h: 1 }, blocks: true },
  pingpong_table: { mount: 'floor', footprint: { w: 3, h: 2 }, blocks: true },
  beanbag: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: false, seat: true, variants: ['red', 'blue', 'yellow', 'green'] },
  arcade: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: true },
  toilet_stall: { mount: 'floor', footprint: { w: 2, h: 2 }, blocks: true, states: 2 },
  sink: { mount: 'floor', footprint: { w: 1, h: 1 }, blocks: true },
  reception_desk: { mount: 'floor', footprint: { w: 3, h: 1 }, blocks: true },
  bench: { mount: 'floor', footprint: { w: 2, h: 1 }, blocks: false, seat: true },
};

export type FloorKind =
  | 'carpet' // 项目房间（使用房间主题的 tint/tint2）
  | 'wood' // 休息区
  | 'tile_check' // 茶水间（棋盘格）
  | 'tile_white' // 卫生间
  | 'concrete' // 走廊（抹平/抛光水泥）
  | 'marble' // 前台
  | 'grass' // 室外区域
  | 'sidewalk' // 室外人行道
  | 'street'; // 外部街道（如需车道线，由渲染绘制）

export type WallPattern = 'plain' | 'stripes' | 'tiles' | 'wood_panel' | 'brick' | 'glass' | 'marble';

export interface WallStyle {
  /** 墙面的基础色。 */
  base: string;
  /** 细节色（踢脚线/条纹）。 */
  trim?: string;
  pattern?: WallPattern;
  /** 建筑外墙（色调更沉稳，可带砖块/混凝土纹理）。 */
  exterior?: boolean;
}

export interface Doorway {
  /** 通道起点（绝对 world px）与宽度（px）。 */
  x: number;
  w: number;
}

export type ScreenMode =
  | 'off' // 显示器关闭（哑光海军蓝，带斜向反光；绝不接近纯黑）
  | 'standby' // （增量）亮着但没人用：蓝色背景配缓慢脉动的 logo——例如房间开着灯的空工位
  | 'idle' // 柔和屏保
  | 'code' // 滚动着彩色代码行的编辑器
  | 'terminal' // 深色终端，绿色文字逐渐浮现
  | 'browser' // 网页（地址栏 + 内容块）
  | 'search' // 搜索结果 / 放大镜
  | 'chat' // 对话（交替气泡）
  | 'docs' // 文本文档
  | 'tasks' // 复选框列表
  | 'alert' // 屏幕闪琥珀色（需要关注）
  | 'progress' // 深色终端，带推进的进度条/spinner（等待某个命令结束）
  // --- 社交生活（增量；为休息区的电视和街机设计，但适用于任何屏幕）
  | 'show' // 动画电视节目；按 `seed` 固定映射：seed % 3 === 0 为足球（球场、球员、球；球时不时进门并闪烁 "GOL"），1 为电视剧（两张脸部特写、爱心），2 为卡通（鲜艳色彩）
  | 'game'; // 电子游戏（两名玩家）；按 `seed` 固定映射：seed % 2 === 0 为分屏竞速（赛道上有两辆小车），1 为格斗（两个角色和血条）

export interface RoomTheme {
  carpet: string;
  carpet2: string;
  wall: WallStyle;
  accent: string;
  deskVariant: string;
  chairVariant: string;
}

/** 用于头顶状态的小像素图标（约 8–12px）。 */
export type IconName = 'alert' | 'question' | 'zzz' | 'check' | 'heart' | 'coffee' | 'music' | 'idea' | 'sweat' | 'star' | 'lightning' | 'chat' | 'box' | 'wave'
  | 'hourglass' // 沙漏（等待一个 shell）
  | 'hourglass_flip' // 同一个沙漏翻转（与 'hourglass' 交替即可产生动画）
  | 'cobweb' // 蜘蛛网（约 12px），等待过久时出现在椅子/角色的角落
  | 'storm' // 带闪电的小雨云（某事失败了）
  // --- 社交生活（增量）
  | 'coin' // 带闪光的金币（约 8px）— 赚到钱了
  | 'sparkle' // 四角闪光（约 9px）— 在镜子前整理好了
  | 'trophy' // 金色奖杯（约 10px）— 赢得了比赛/赌注
  | 'hand_rock' // 石头手势（握拳）（约 10px）— 石头剪刀布揭晓
  | 'hand_paper' // 布手势（张开手）（约 10px）
  | 'hand_scissors'; // 剪刀手势（V）（约 10px）

/** art/index.ts 必须导出的签名（world 和 UI 依赖它）。 */
export interface ArtModule {
  appearanceFromSeed(seed: number, opts?: { look?: 'f' | 'm'; sub?: boolean; parts?: AppearanceParts }): Appearance;
  /** 锚点：(ax, ay) = 双脚中心（地面上的点）。角色约 14–18px 宽、24–28px 高。 */
  characterSprite(req: CharacterFrameRequest): Sprite;
  poseFrameCount(pose: Pose): number;
  /** 姿势每帧的时长，单位 ms。 */
  poseFrameDuration(pose: Pose): number;
  /**
     * `opts.seed`（可选，增量）让重复物品的细节产生变化（桌上的物件、书架上的书、
     * 文件夹……）。没有 seed 时使用变体 0。精灵仍按 (kind, variant, state, seed % N) 缓存。
     */
  furnitureSprites(kind: FurnitureKind, variant?: string, state?: number, opts?: { seed?: number }): FurnitureSprites;
  /** 绘制一块地面（world px，TILE 的倍数）。`seed` 让各 tile 细节变化。 */
  drawFloor(ctx: CanvasRenderingContext2D, kind: FloorKind, x: number, y: number, w: number, h: number, opts: { seed: number; tint?: string; tint2?: string }): void;
  /** 铺在地面上的装饰地毯。 */
  drawRug(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string, seed: number): void;
  /** 北墙面：从 y 起高 2*TILE，顶部有深色“顶盖”，底部有踢脚线。 */
  drawWallFace(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, style: WallStyle, opts?: { doorways?: Doorway[] }): void;
  /** 墙顶盖（侧墙及无面墙的部分），任意矩形。 */
  drawWallTop(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, style: WallStyle): void;
  /** 南墙：1 个 tile 高（顶盖 + 矮墙），可选通道。 */
  drawSouthWall(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, style: WallStyle, opts?: { doorways?: Doorway[] }): void;
  /** 屏幕的动画内容（显示器/电视）。`r` 为 world px。`t` 为 ms。 */
  drawScreen(ctx: CanvasRenderingContext2D, r: Rect, mode: ScreenMode, t: number, seed: number): void;
  /** kanban 看板上的便利贴（列：待办 / 进行中 / 已完成）。 */
  drawBoard(ctx: CanvasRenderingContext2D, r: Rect, items: readonly { status: 'pending' | 'in_progress' | 'completed' }[], t: number): void;
  /** 按本地时间（0–24，可带小数）从窗户看到的天空与地平线。 */
  drawWindowView(ctx: CanvasRenderingContext2D, r: Rect, hour: number, t: number, seed: number): void;
  drawClock(ctx: CanvasRenderingContext2D, r: Rect, date: Date): void;
  roomTheme(seed: number): RoomTheme;
  iconSprite(name: IconName): Sprite;
  /**
     * （可选，增量）seed % 3 === 0 时 drawScreen('show') 的足球回合，在时刻 `t`：
     * 从 `progress >= goalAt` 起屏幕闪烁 "GOL"（`right` 为真时球进右侧球门）。world
     * 用它让看台与电视一起庆祝。
     */
  footballLance?(t: number, seed: number): { lance: number; progress: number; right: boolean; period: number; goalAt: number };
  /** 放大后用于 UI 的头像（头 + 肩）。`parts`：被编辑角色的各部件（见 AgentInfo.parts）。 */
  avatarCanvas(seed: number, opts?: { look?: 'f' | 'm'; sub?: boolean; scale?: number; parts?: AppearanceParts }): HTMLCanvasElement;
}
