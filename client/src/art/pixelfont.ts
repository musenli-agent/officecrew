// 用于预览页清晰标签的极小位图字体（3x5）。纯函数。
// 重音和波浪号位于字形上方 2 行（y-3..y-2，留 1 行间隙），软音符在
// 下方 2 行（y+5..y+6）：放置带重音的标签时要预留这些空间。
const GLYPHS: Readonly<Record<string, string>> = {
  a: '010101111101101', b: '110101110101110', c: '011100100100011', d: '110101101101110', e: '111100110100111',
  f: '111100110100100', g: '011100101101011', h: '101101111101101', i: '111010010010111', j: '001001001101010',
  k: '101101110101101', l: '100100100100111', m: '101111111101101', n: '110101101101101', o: '010101101101010',
  p: '110101110100100', q: '010101101110011', r: '110101110101101', s: '011100010001110', t: '111010010010010',
  u: '101101101101111', v: '101101101101010', w: '101101111111101', x: '101101010101101', y: '101101010010010',
  z: '111001010100111', '0': '111101101101111', '1': '010110010010111', '2': '110001010100111', '3': '110001010001110',
  '4': '101101111001001', '5': '111100110001110', '6': '011100111101111', '7': '111001010010010', '8': '111101111101111',
  '9': '111101111001110', '_': '000000000000111', '-': '000000111000000', '#': '101111101111101', '.': '000000000000010',
  '(': '010100100100010', ')': '010001001001010', '/': '001001010100100', ' ': '000000000000000', ':': '000010000010000',
  ',': '000000000010100', '×': '000101010101000', '—': '000000111000000', '>': '100010001010100', '<': '001010100010001',
  '+': '000010111010000',
};

/** 变音符号：3 列宽的行以及第一行的垂直偏移。 */
const MARKS = {
  acute: { dy: -3, rows: ['001', '010'] },
  grave: { dy: -3, rows: ['100', '010'] },
  circ: { dy: -3, rows: ['010', '101'] },
  tilde: { dy: -3, rows: ['011', '110'] },
  cedilla: { dy: 5, rows: ['010', '110'] },
} as const;

type Mark = keyof typeof MARKS;

const DIACRITIC: Readonly<Record<string, readonly [string, Mark]>> = {
  á: ['a', 'acute'], à: ['a', 'grave'], â: ['a', 'circ'], ã: ['a', 'tilde'],
  é: ['e', 'acute'], ê: ['e', 'circ'], í: ['i', 'acute'],
  ó: ['o', 'acute'], ô: ['o', 'circ'], õ: ['o', 'tilde'], ú: ['u', 'acute'], ç: ['c', 'cedilla'],
};

/** pixelText 绘制 `text` 的宽度（px）（每字母 3 px + 1 px 间距）。 */
export function pixelTextWidth(text: string): number {
  return Math.max(0, [...text].reduce((width, ch) => width + (isHan(ch) ? 9 : 4), 0) - 1);
}

const isHan = (ch: string): boolean => /\p{Script=Han}/u.test(ch);

/** 通过 fillRect 绘制小写文本（每字母 3x5，1px 间距，含重音和软音符）。 */
export function pixelText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string): number {
  ctx.fillStyle = color;
  let cx = x;
  for (const raw of text.toLowerCase()) {
    // 3×5 位图字母表没有表意文字：预留 8 px 并使用本地 CJK 字体。
    if (isHan(raw)) {
      ctx.save();
      ctx.font = '8px "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(raw, cx, y - 2);
      ctx.restore();
      cx += 9;
      continue;
    }
    const dia = DIACRITIC[raw];
    const ch = dia ? dia[0] : raw;
    const g = GLYPHS[ch] ?? GLYPHS[' '];
    for (let i = 0; i < 15; i++) if (g[i] === '1') ctx.fillRect(cx + (i % 3), y + Math.floor(i / 3), 1, 1);
    if (dia) {
      const m = MARKS[dia[1]];
      m.rows.forEach((row, r) => {
        for (let c = 0; c < 3; c++) if (row[c] === '1') ctx.fillRect(cx + c, y + m.dy + r, 1, 1);
      });
    }
    cx += 4;
  }
  return cx - x;
}
