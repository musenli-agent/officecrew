"""手工绘制的像素画（字符映射），用于自动缩小 AI 图像后不够清晰的尺寸：32x32 和 16x16 的 mark
（对 AI 绘制的图形做 "hinting" 微调，使用同一套调色板），以及用比例位图字体（5x7，带重音符号）绘制的
"OfficeCrew" 标牌和 og-image 文字。

参考图是选定的 `logo-mark` 版本（正面楼宇、蓝绿色屋顶、木纹条带、黄色亮灯窗户和两块蓝色屏幕，
以及带遮阳篷的玻璃门）。
"""

from __future__ import annotations

import numpy as np
from PIL import Image

# 从 AI 原生图像（logo-mark，已量化）采样的调色板：每种材质一个色调。
PALETTE: dict[str, str] = {
    "O": "#111931",  # 深蓝色轮廓
    "J": "#0e4060",  # 屋顶轮廓
    "L": "#d2efec",  # 屋顶亮边 / 玻璃高光
    "R": "#3e8da0",  # 屋顶
    "U": "#61bac5",  # 屋顶（亮部）/ 遮阳篷
    "F": "#c9bab2",  # 外墙
    "H": "#eadacb",  # 外墙（亮部）
    "f": "#8f7b7f",  # 外墙（暗部）
    "K": "#3e526f",  # 窗户边框
    "Y": "#fee074",  # 亮灯窗户
    "y": "#fab63f",  # 亮灯窗户（暗部）
    "S": "#20b6fd",  # 蓝色屏幕
    "s": "#0b6bf0",  # 蓝色屏幕（暗部）
    "W": "#db954f",  # 木材 / 花盆
    "w": "#ecb761",  # 木材（亮部）
    "b": "#7c4116",  # 木材（暗部）
    "u": "#b05b39",  # 花盆（暗部）/ 门框
    "p": "#692a18",  # 花盆（轮廓）
    "G": "#67c53d",  # 叶子
    "g": "#198834",  # 叶子（中间调）
    "q": "#033e1f",  # 叶子（轮廓）
    "D": "#a3d4e5",  # 门玻璃
}

# Mark 32x32：平屋顶带亮边，右下角花盆，木纹条带，6x5 带边框窗户
# （二楼左侧和中间各一块蓝色屏幕），以及带遮阳篷的玻璃门。
MARK_32 = [
    "....................qGq.qGq.....",
    "...................qGgGqGgGq....",
    "...................qgpWWWpgq....",
    "..JJJJJJJJJJJJJJJJJJJpWWupJJJJ..",
    ".JLRRRRRRRRRRRRRRRRRRRpppRRRRLJ.",
    "JLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLJ",
    "JURRRRRRRRRRRRRRRRRRRRRRRRRRRRUJ",
    "JJJJJJJJJJJJJJJJJJJJJJJJJJJJJJJJ",
    "..OffffffffffffffffffffffffffO..",
    "..OHFKKKKKKFFKKKKKKFFKKKKKKFHO..",
    "..OHFKYYYYKFFKYYYYKFFKYYYYKFHO..",
    "..OHFKYYYYKFFKYYYYKFFKYYYYKFHO..",
    "..OHFKyyyyKFFKyyyyKFFKyyyyKFHO..",
    "..OHFKKKKKKFFKKKKKKFFKKKKKKFHO..",
    "..OHFffffffFFffffffFFffffffFHO..",
    ".bwwwwwwwwwwwwwwwwwwwwwwwwwwwwb.",
    ".bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.",
    "..OffffffffffffffffffffffffffO..",
    "..OHFKKKKKKFFKKKKKKFFKKKKKKFHO..",
    "..OHFKSSSSKFFKSSSSKFFKYYYYKFHO..",
    "..OHFKSSSSKFFKSSSSKFFKYYYYKFHO..",
    "..OHFKssssKFFKssssKFFKyyyyKFHO..",
    "..OHFKKKKKKFFKKKKKKFFKKKKKKFHO..",
    "..OHFffffffFFffffffFFffffffFHO..",
    ".bwwwwwwwwwJJJJJJJJJJwwwwwwwwwb.",
    ".bbbbbbbbbbJUUUUUUUUJbbbbbbbbbb.",
    "..OHFKKKKKKJJJJJJJJJJKKKKKKFHO..",
    "..OHFKYYYYKFuDLDDLDuFKYYYYKFHO..",
    "..OHFKYYYYKFuLDKKDLuFKYYYYKFHO..",
    "..OHFKyyyyKFuDDKKDDuFKyyyyKFHO..",
    "..OHFKKKKKKFuDDKKDDuFKKKKKKFHO..",
    "..OOOOOOOOOOOOOOOOOOOOOOOOOOOO..",
]

# Mark 16x16（favicon）：相同色块，2x2 窗户不带边框。
MARK_16 = [
    ".........qGgGq..",
    "..........pWWp..",
    "..JJJJJJJJJJJJ..",
    ".JLLLLLLLLLLLLJ.",
    "JRRRRRRRRRRRRRRJ",
    "JJJJJJJJJJJJJJJJ",
    ".OffffffffffffO.",
    ".OHYYFFYYFFYYHO.",
    ".OHyyFFyyFFyyHO.",
    "bwwwwwwwwwwwwwwb",
    ".OHSSFFSSFFYYHO.",
    ".OHssFFssFFyyHO.",
    "bwwwwJUUUUJwwwwb",
    ".OHYYFuDLuFYYHO.",
    ".OHyyFuLDuFyyHO.",
    ".OOOOOOOOOOOOOO.",
]

# 比例位图字体（大写 5x7）。单元格共 9 行：大写字母和升部占第 0-6 行，
# x 高度占 5 行（第 2-6 行），降部占第 7-8 行，小写字母的重音符号占第 0-1 行。
# 只有 7 行的字形没有降部。字间距：1px。
_GLYPHS: dict[str, list[str]] = {
    "A": [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
    "B": ["####.", "#...#", "#...#", "####.", "#...#", "#...#", "####."],
    "C": [".###.", "#...#", "#....", "#....", "#....", "#...#", ".###."],
    "D": ["####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."],
    "E": ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
    "F": ["#####", "#....", "#....", "####.", "#....", "#....", "#...."],
    "G": [".###.", "#...#", "#....", "#.###", "#...#", "#...#", ".####"],
    "H": ["#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
    "I": ["###", ".#.", ".#.", ".#.", ".#.", ".#.", "###"],
    "J": ["..###", "...#.", "...#.", "...#.", "#..#.", "#..#.", ".##.."],
    "K": ["#...#", "#..#.", "#.#..", "##...", "#.#..", "#..#.", "#...#"],
    "L": ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
    "M": ["#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#"],
    "N": ["#...#", "##..#", "#.#.#", "#..##", "#...#", "#...#", "#...#"],
    "O": [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
    "P": ["####.", "#...#", "#...#", "####.", "#....", "#....", "#...."],
    "Q": [".###.", "#...#", "#...#", "#...#", "#.#.#", "#..#.", ".##.#"],
    "R": ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
    "S": [".####", "#....", "#....", ".###.", "....#", "....#", "####."],
    "T": ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
    "U": ["#...#", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
    "V": ["#...#", "#...#", "#...#", "#...#", "#...#", ".#.#.", "..#.."],
    "W": ["#...#", "#...#", "#...#", "#.#.#", "#.#.#", "#.#.#", ".#.#."],
    "X": ["#...#", "#...#", ".#.#.", "..#..", ".#.#.", "#...#", "#...#"],
    "Y": ["#...#", "#...#", ".#.#.", "..#..", "..#..", "..#..", "..#.."],
    "Z": ["#####", "....#", "...#.", "..#..", ".#...", "#....", "#####"],
    "a": [".....", ".....", ".###.", "....#", ".####", "#...#", ".####"],
    "b": ["#....", "#....", "####.", "#...#", "#...#", "#...#", "####."],
    "c": ["....", "....", ".###", "#...", "#...", "#...", ".###"],
    "d": ["....#", "....#", ".####", "#...#", "#...#", "#...#", ".####"],
    "e": [".....", ".....", ".###.", "#...#", "#####", "#....", ".###."],
    "f": ["..##", ".#..", ".#..", "###.", ".#..", ".#..", ".#.."],
    "g": [".....", ".....", ".####", "#...#", "#...#", "#...#", ".####", "....#", ".###."],
    "h": ["#....", "#....", "####.", "#...#", "#...#", "#...#", "#...#"],
    "i": [".#.", "...", "##.", ".#.", ".#.", ".#.", "###"],
    "j": ["...#", "....", "..##", "...#", "...#", "...#", "...#", "#..#", ".##."],
    "k": ["#...", "#...", "#..#", "#.#.", "##..", "#.#.", "#..#"],
    "l": ["##.", ".#.", ".#.", ".#.", ".#.", ".#.", "###"],
    "m": [".....", ".....", "##.#.", "#.#.#", "#.#.#", "#.#.#", "#.#.#"],
    "n": [".....", ".....", "####.", "#...#", "#...#", "#...#", "#...#"],
    "o": [".....", ".....", ".###.", "#...#", "#...#", "#...#", ".###."],
    "p": [".....", ".....", "####.", "#...#", "#...#", "#...#", "####.", "#....", "#...."],
    "q": [".....", ".....", ".####", "#...#", "#...#", "#...#", ".####", "....#", "....#"],
    "r": ["....", "....", "#.##", "##..", "#...", "#...", "#..."],
    "s": [".....", ".....", ".####", "#....", ".###.", "....#", "####."],
    "t": [".#..", ".#..", "###.", ".#..", ".#..", ".#..", "..##"],
    "u": [".....", ".....", "#...#", "#...#", "#...#", "#...#", ".####"],
    "v": [".....", ".....", "#...#", "#...#", "#...#", ".#.#.", "..#.."],
    "w": [".....", ".....", "#...#", "#...#", "#.#.#", "#.#.#", ".#.#."],
    "x": [".....", ".....", "#...#", ".#.#.", "..#..", ".#.#.", "#...#"],
    "y": [".....", ".....", "#...#", "#...#", "#...#", "#...#", ".####", "....#", ".###."],
    "z": [".....", ".....", "#####", "...#.", "..#..", ".#...", "#####"],
    "0": [".###.", "#...#", "#..##", "#.#.#", "##..#", "#...#", ".###."],
    "1": ["..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."],
    "2": [".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"],
    "3": ["####.", "....#", "....#", ".###.", "....#", "....#", "####."],
    "4": ["...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."],
    "5": ["#####", "#....", "####.", "....#", "....#", "#...#", ".###."],
    "6": [".###.", "#....", "#....", "####.", "#...#", "#...#", ".###."],
    "7": ["#####", "....#", "...#.", "..#..", ".#...", ".#...", ".#..."],
    "8": [".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."],
    "9": [".###.", "#...#", "#...#", ".####", "....#", "....#", ".###."],
    " ": ["...", "...", "...", "...", "...", "...", "..."],
    ".": [".", ".", ".", ".", ".", ".", "#"],
    ",": ["..", "..", "..", "..", "..", "..", ".#", "#."],
    "!": ["#", "#", "#", "#", "#", ".", "#"],
    "?": [".###.", "#...#", "....#", "...#.", "..#..", ".....", "..#.."],
    ":": [".", ".", "#", ".", ".", ".", "#"],
    "-": ["....", "....", "....", "####", "....", "....", "...."],
    "'": ["#", "#", ".", ".", ".", ".", "."],
    "/": ["....#", "....#", "...#.", "..#..", ".#...", "#....", "#...."],
    "%": ["##..#", "##..#", "...#.", "..#..", ".#...", "#..##", "#..##"],
}

# 小写字母的重音符号（第 0-1 行），按字形宽度右对齐或居中。
_ACCENTS: dict[str, tuple[str, str]] = {
    "acute": ("...#.", "..#.."),
    "grave": (".#...", "..#.."),
    "circ": ("..#..", ".#.#."),
    "tilde": (".##.#", "#..#."),
}
_ACCENTED: dict[str, tuple[str, str]] = {
    "á": ("a", "acute"), "à": ("a", "grave"), "â": ("a", "circ"), "ã": ("a", "tilde"),
    "é": ("e", "acute"), "ê": ("e", "circ"), "ó": ("o", "acute"), "ô": ("o", "circ"),
    "õ": ("o", "tilde"), "ú": ("u", "acute"), "í": ("i", "acute"),
}


def _build_font() -> dict[str, list[str]]:
    font = {ch: rows + ["." * len(rows[0])] * (9 - len(rows)) for ch, rows in _GLYPHS.items()}
    for ch, (base, accent) in _ACCENTED.items():
        rows = list(font[base])
        width = len(rows[0])
        top, bottom = _ACCENTS[accent]
        if width < 5:  # 窄字形（i）：重音符号按 3 列居中
            top, bottom = top[1:4], bottom[1:4]
        rows[0], rows[1] = top, bottom
        font[ch] = rows
    c = list(font["c"])
    c[7], c[8] = ".#..", "##.."
    font["ç"] = c
    return font


FONT: dict[str, list[str]] = _build_font()
CELL_HEIGHT = 9
CAP_HEIGHT = 7


def hex_rgba(value: str) -> tuple[int, int, int, int]:
    value = value.lstrip("#")
    return int(value[0:2], 16), int(value[2:4], 16), int(value[4:6], 16), 255


def render_map(rows: list[str], palette: dict[str, str] = PALETTE) -> Image.Image:
    """把字符映射转换成 RGBA 图像（'.' = 透明）。"""
    width = len(rows[0])
    if any(len(r) != width for r in rows):
        raise ValueError("mapa com linhas de larguras diferentes")
    img = np.zeros((len(rows), width, 4), dtype=np.uint8)
    for y, row in enumerate(rows):
        for x, ch in enumerate(row):
            if ch != ".":
                img[y, x] = hex_rgba(palette[ch])
    return Image.fromarray(img, "RGBA")


def _glyph(ch: str) -> list[str]:
    if ch not in FONT:
        raise KeyError(f"a fonte bitmap não tem o caractere {ch!r}")
    return FONT[ch]


def text_width(text: str) -> int:
    return sum(len(_glyph(ch)[0]) + 1 for ch in text) - 1 if text else 0


def draw_text(img: Image.Image, x: int, y: int, text: str, color: str) -> None:
    """用位图字体绘制 `text`；(x, y) = 单元格左上角（第 0 行）。"""
    px = img.load()
    rgba = hex_rgba(color)
    for ch in text:
        glyph = _glyph(ch)
        for gy, row in enumerate(glyph):
            for gx, bit in enumerate(row):
                if bit == "#":
                    px[x + gx, y + gy] = rgba
        x += len(glyph[0]) + 1


def text_image(text: str, color: str, scale: int = 1, shadow: str | None = None) -> Image.Image:
    """把文字作为 RGBA 图像返回（高度 = 9 行单元格），可带 1px 阴影，按整数倍放大。"""
    w, h = text_width(text) + (1 if shadow else 0), CELL_HEIGHT + (1 if shadow else 0)
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    if shadow:
        draw_text(img, 1, 1, text, shadow)
    draw_text(img, 0, 0, text, color)
    return img.resize((w * scale, h * scale), Image.NEAREST) if scale > 1 else img


def signage() -> Image.Image:
    """前台标牌，64x16：深蓝色带斜面的金属板、螺丝和 "OfficeCrew" 字样。"""
    w, h = 64, 16
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    px = img.load()
    outline, top, face, bottom = hex_rgba("#1c2541"), hex_rgba("#3a4a70"), hex_rgba("#2a3656"), hex_rgba("#222b47")
    for y in range(h):
        for x in range(w):
            if x in (0, w - 1) and y in (0, h - 1):
                continue  # 圆角
            if x in (0, w - 1) or y in (0, h - 1):
                px[x, y] = outline
            elif y == 1:
                px[x, y] = top
            elif y == h - 2:
                px[x, y] = bottom
            else:
                px[x, y] = face
    for sx in (3, w - 4):  # 螺丝
        px[sx, 7] = hex_rgba("#c9d3e3")
        px[sx, 8] = hex_rgba("#7d8aa3")
    # 文字居中，带 1px 阴影；"Office" 用浅色，"Crew" 用亮灯窗户的颜色
    word, tail = "Office", "Crew"
    total = text_width(word) + 1 + text_width(tail)
    tx, ty = (w - total) // 2, 4
    tail_x = tx + text_width(word) + 1
    draw_text(img, tx, ty + 1, word, "#151c33")
    draw_text(img, tail_x, ty + 1, tail, "#151c33")
    draw_text(img, tx, ty, word, "#f4f1ea")
    draw_text(img, tail_x, ty, tail, "#fac665")
    return img


def mark(size: int) -> Image.Image:
    if size == 32:
        return render_map(MARK_32)
    if size == 16:
        return render_map(MARK_16)
    raise ValueError(f"mark desenhado só existe em 16 e 32 px (pedido: {size})")
