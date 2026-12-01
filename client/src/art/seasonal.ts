// 程序化的像素画装饰。与办公室家具使用相同比例。
import { PixelBuf } from './core/pixbuf';
import type { BufSprite } from './core/sprite';

export type SeasonalProp = 'tree' | 'gift' | 'pumpkin' | 'ghost' | 'wreath' | 'bat'
  | 'lantern' | 'mooncake' | 'flag' | 'couplet' | 'firecracker';

export function renderSeasonalProp(kind: SeasonalProp): BufSprite {
  const b = new PixelBuf(40, 64);
  const rect = (x: number, y: number, w: number, h: number, c: string) => b.rect(x, y, w, h, c);
  if (kind === 'tree') {
    b.shadow(20, 59, 17, 3, '#252c39', 0.22);
    rect(17, 49, 6, 9, '#80573d');
    for (let row = 0; row < 4; row++) {
      const y = 13 + row * 8;
      const half = 6 + row * 3;
      rect(20 - half, y, half * 2 + 1, 9, '#245644');
      rect(22 - half, y, half * 2 - 4, 6, '#387956');
      rect(22 - half, y + 1, half - 1, 3, '#4d9361');
    }
    b.vline(20, 5, 13, '#ffe0a0');
    b.hline(16, 24, 9, '#ffe0a0');
    rect(18, 7, 5, 5, '#ffc45d');
    for (const [x, y] of [[16, 20], [24, 24], [13, 31], [25, 36], [9, 42], [20, 43], [31, 44]]) {
      rect(x, y, 3, 3, '#e05250');
      b.set(x, y, '#ffb27b');
    }
    for (const [x, y] of [[21, 17], [15, 26], [23, 30], [15, 38], [26, 42], [11, 47]]) {
      rect(x, y, 2, 2, '#ffe8b2');
    }
    rect(3, 52, 10, 8, '#a82d42');
    rect(6, 51, 2, 9, '#e5c17b');
    rect(3, 54, 10, 1, '#e5c17b');
    rect(26, 51, 10, 9, '#e6b357');
    rect(30, 50, 2, 10, '#b33549');
    rect(26, 54, 10, 1, '#b33549');
  } else if (kind === 'gift') {
    b.shadow(20, 59, 9, 2, '#252c39', 0.2);
    rect(11, 49, 17, 11, '#bf3849');
    rect(11, 49, 17, 3, '#e35a58');
    rect(18, 49, 3, 11, '#efd1a0');
    rect(11, 54, 17, 2, '#efd1a0');
    rect(14, 46, 5, 3, '#e8b860');
    rect(21, 46, 5, 3, '#e8b860');
  } else if (kind === 'pumpkin') {
    b.shadow(20, 59, 11, 2, '#252c39', 0.2);
    rect(18, 41, 3, 6, '#557342');
    rect(11, 46, 18, 14, '#c56832');
    rect(8, 49, 24, 8, '#e18b39');
    rect(13, 46, 4, 13, '#f0a647');
    rect(23, 47, 3, 12, '#f0a647');
    rect(12, 50, 4, 3, '#523347');
    rect(24, 50, 4, 3, '#523347');
    rect(17, 56, 7, 2, '#523347');
    b.set(13, 51, '#ffd680');
    b.set(25, 51, '#ffd680');
    b.hline(18, 22, 56, '#ffd680');
  } else if (kind === 'ghost') {
    rect(15, 39, 10, 3, '#e0dae9');
    rect(12, 42, 16, 15, '#e0dae9');
    rect(14, 41, 11, 15, '#fff4ed');
    rect(10, 47, 4, 4, '#e0dae9');
    rect(26, 47, 4, 4, '#e0dae9');
    for (const x of [12, 18, 24]) rect(x, 56, 4, 3, '#e0dae9');
    rect(16, 46, 2, 3, '#574563');
    rect(23, 46, 2, 3, '#574563');
    rect(19, 51, 3, 2, '#574563');
  } else if (kind === 'wreath') {
    rect(12, 39, 16, 4, '#347653');
    rect(10, 43, 5, 10, '#245644');
    rect(25, 43, 5, 10, '#347653');
    rect(13, 53, 15, 4, '#245644');
    for (const [x, y] of [[14, 41], [26, 47], [12, 50], [23, 54]]) rect(x, y, 2, 2, '#e45c58');
    rect(15, 55, 4, 4, '#c93945');
    rect(21, 55, 4, 4, '#c93945');
    rect(19, 54, 2, 4, '#f07368');
  } else if (kind === 'lantern') {
    // 中国灯笼：金色吊绳、红灯笼身、金色顶盖和流苏。
    rect(19, 8, 2, 10, '#d8b45c');            // 吊绳
    rect(14, 17, 12, 3, '#e8c26a');           // 顶盖
    rect(12, 20, 16, 22, '#d63a3a');          // 灯笼身
    rect(10, 25, 20, 12, '#e85046');          // 灯笼中部鼓起
    rect(14, 20, 3, 22, '#f0705a');           // 高光
    rect(15, 42, 10, 3, '#e8c26a');           // 底座
    for (const x of [14, 18, 22, 26]) rect(x, 45, 2, 8, '#e8c26a'); // 流苏
    rect(18, 27, 4, 9, '#f6d98a');            // 中间金色字牌
    b.set(19, 29, '#c9332f');
    b.set(21, 31, '#c9332f');
  } else if (kind === 'mooncake') {
    // 月饼：金色圆饼、花纹与蛋黄中心。
    b.shadow(20, 58, 15, 3, '#252c39', 0.2);
    rect(11, 44, 18, 14, '#b9793a');
    rect(13, 42, 14, 18, '#d99a50');
    rect(15, 41, 10, 20, '#e8b062');
    for (const [x, y] of [[11, 48], [28, 48], [15, 43], [24, 43], [15, 56], [24, 56]]) {
      rect(x, y, 2, 4, '#a96630');
    }
    rect(17, 48, 6, 6, '#f6d98a');            // 蛋黄
    rect(19, 50, 2, 2, '#e8963c');
  } else if (kind === 'flag') {
    // 中国国旗：旗杆与五颗星（简化为红底金星）。
    rect(9, 8, 2, 50, '#d8d8d8');             // 旗杆
    rect(12, 10, 22, 15, '#d63a3a');          // 旗面
    rect(15, 13, 4, 4, '#f6d98a');            // 大星
    for (const [x, y] of [[21, 13], [24, 16], [24, 20], [21, 22]]) rect(x, y, 2, 2, '#f6d98a');
    rect(12, 10, 22, 1, '#b32828');
  } else if (kind === 'couplet') {
    // 春联：红底金边，中间是像素化的「福」字。
    rect(10, 6, 20, 52, '#8f2020');
    rect(12, 8, 16, 48, '#c9332f');
    rect(11, 7, 18, 1, '#f6d98a');
    rect(11, 56, 18, 1, '#f6d98a');
    rect(11, 7, 1, 50, '#e8c26a');
    rect(28, 7, 1, 50, '#e8c26a');
    // 宝盖头与竖笔
    rect(15, 14, 10, 2, '#f6d98a');
    rect(19, 12, 2, 14, '#f6d98a');
    // 口
    rect(15, 26, 10, 1, '#f6d98a');
    rect(15, 26, 1, 8, '#f6d98a');
    rect(24, 26, 1, 8, '#f6d98a');
    rect(15, 33, 10, 1, '#f6d98a');
    // 田
    rect(14, 39, 12, 1, '#f6d98a');
    rect(14, 39, 1, 12, '#f6d98a');
    rect(25, 39, 1, 12, '#f6d98a');
    rect(14, 50, 12, 1, '#f6d98a');
    rect(19, 39, 1, 12, '#f6d98a');
    rect(14, 44, 12, 1, '#f6d98a');
  } else if (kind === 'firecracker') {
    // 一串鞭炮：金色吊绳、四枚红炮仗与下方流苏。
    rect(19, 7, 2, 11, '#d8b45c');
    for (const y of [18, 26, 34, 42]) {
      rect(15, y, 10, 7, '#8f2020');
      rect(16, y + 1, 8, 5, '#d63a3a');
      rect(18, y + 1, 2, 5, '#f6d98a');
      rect(16, y + 5, 8, 1, '#e85046');
    }
    rect(18, 49, 4, 9, '#e8c26a');
    b.set(14, 20, '#ffe9a8');
    b.set(26, 30, '#ffe9a8');
    b.set(14, 40, '#ffe9a8');
    b.set(26, 46, '#ffe9a8');
  } else {
    rect(18, 51, 5, 6, '#47344f');
    rect(10, 50, 9, 4, '#47344f');
    rect(22, 50, 9, 4, '#47344f');
    rect(7, 48, 4, 4, '#47344f');
    rect(30, 48, 4, 4, '#47344f');
    rect(13, 53, 3, 3, '#47344f');
    rect(25, 53, 3, 3, '#47344f');
    b.set(19, 52, '#f5b95f');
    b.set(21, 52, '#f5b95f');
  }
  b.outline();
  return { buf: b, ax: 20, ay: 60 };
}
