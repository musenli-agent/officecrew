# OfficeCrew 素材（AI 图片 + 像素画）

OfficeCrew 的品牌标识、UI 插画和墙面画。OpenRouter 的图片模型绘制
图像，再由 Python 的后期处理把它们变成真正的像素画：清晰的网格、
有限的调色板、不用抖动、二值 alpha，以及只用 NEAREST 的放大。角色和家具
**不在**这里：它们是程序化生成的（`client/src/art`）。

```
scripts/assets/
  specs.json            每个素材的配方：模型、比例、prompt、风格和后期处理参数
  generate.mjs          调用 OpenRouter（Node 24，无依赖），带缓存、重试、预算和日志
  postprocess.py        CLI：处理原始图片，并合成品牌、图标、画框、og-image 和 manifest
  pixelops.py           图片操作（chroma key、网格检测、众数降采样、调色板……）
  pixelart.py           手工绘制的像素画：mark 32/16 px、位图字体和“OfficeCrew”标牌
  test_pixelops.py      测试（stdlib 的 unittest）
  generation-log.json   所有请求：模型、确切的 prompt、文件、成本和选用的版本
  .cache/               （已忽略）raw/ = 正在使用的原始图片，takes/ = 所有版本，contact-sheet.png
client/public/assets/   最终产物，由 Vite 在 /assets/ 提供（manifest.json 描述全部内容）
```

## 用法

前置条件：Node 24、导出的 `OPENROUTER_KEY` 环境变量（仅生成时需要）以及装有 Pillow 和
numpy 的 Python 3（本机的 macOS 上，`/usr/bin/python3` 已在用户的 site-packages 中装好这两者）。

```sh
node scripts/assets/generate.mjs models            # 带图片输出的模型
node scripts/assets/generate.mjs list              # 素材与缓存状态
node scripts/assets/generate.mjs gen               # 生成 .cache/raw/ 中缺少的内容
node scripts/assets/generate.mjs gen poster-cat --force                          # 新版本
node scripts/assets/generate.mjs gen logo-mark --model openai/gpt-5.4-image-2 --as gpt   # 备选版本
node scripts/assets/generate.mjs pick logo-mark gpt                              # 采用该备选版本
python3 -E scripts/assets/postprocess.py           # 生成 client/public/assets/** + manifest + 缩略总览图
python3 -E scripts/assets/postprocess.py --only painting-cat --out /tmp/teste    # 单独测试一个素材
python3 -E scripts/assets/test_pixelops.py         # 测试（网格/降采样、chroma key、众数、字体、mark）
```

- `gen` 每个素材最多重试 2 次，按 `--concurrency`（默认 3）并发，并拒绝超出
  预算（`--budget`，默认为日志中 45 次请求）。一个锁文件（`.cache/generate.lock`）阻止
  两次同时执行，因为其中一次会覆盖另一次的日志。
- 后期处理是确定性的：想跑多少次都行，没有成本。
- 密钥只放在 `Authorization` 头里：绝不打印、不记录、不写入磁盘。
- 用 `python3 -E`（而不是 `-I`）：`-I` 会禁用用户的 site-packages，而 Pillow 和 numpy 就在那里。
  `-E` 仍然会忽略 `PYTHONPATH`。脚本位于 `scripts/assets/`，下载的数据位于
  `.cache/`（另一个目录），因此 `sys.path` 中只包含我们自己的代码。
- QA：打开 `scripts/assets/.cache/contact-sheet.png`（品牌和墙面画为 4 倍，另有插画和 og-image）。

## 艺术方向（原始 prompt）

这些 prompt 用通用词汇描述风格，不提及游戏、tileset、艺术家或品牌：
现代、明亮而舒适的办公室，冷调中性灰，浅色瓷砖，蜜色木材，
偏蓝的玻璃，亮着的蓝色显示器，带橙色靠垫的蓝色沙发，陶土花盆和彩色文件夹，
深蓝灰色轮廓线（`#2b3245`），光线从左上照来。共享风格
`pixel`（在 `specs.json` 中）仍然要求原创艺术，不得复制或模仿既有作品。

logo 和插画最早的几版使用了该风格的一个早期版本，其中引用了第三方的
商业作品作为参考。它们已被废弃并移出日志；logo、由它手工绘制的 mark、
图标、og-image 和插画都用当前的 prompt 重做了。画作和海报从未使用过那种参考
（它们的风格是 `wallart`/`poster`）。

## 模型选择

2026 年 6 月 10 日的列表：有 11 个模型在 `output_modalities` 中带有 `image`。我用同一个 prompt
（“山脉”画作）比较了三个强模型，logo 方面则用同一个 prompt 比较了 Flash 和 Pro，
并在**缩小到原生尺寸之后**评判结果 —— 那才是游戏里显示的样子：

| 模型 | 原图 | 缩小后 | 耗时 | 成本/张 |
|---|---|---|---|---|
| `google/gemini-3.1-flash-image` | 扁平大胆的色块，干净的品红；“像素”大小不规则 | **在 26x16 和 12x16 下最清晰** | ~10 秒 | ~0.07 美元 |
| `google/gemini-3-pro-image` | 丰富而连贯的像素画，网格更规整 | 在原生 logo 和场景中最好 | ~25–35 秒 | ~0.14 美元 |
| `openai/gpt-5.4-image-2` | 细节最多 | 细节过多：变成噪点 | 75–120 秒 | 最高 |

决定：
- **Gemini 3.1 Flash Image**（默认）：画作和海报。大块扁平的形状能保留到
  26x16 和 12x16；它又快又便宜，因此有预算重做效果较弱的部分。
- **Gemini 3 Pro Image**：logo 和空办公室插画。logo 方面，Flash 的版本有跑到网格外的
  “像素”（降采样后窗户上留下噪点）；Pro 的版本很干净。在插画方面，它能复现游戏本身的
  元素：浅色瓷砖、带蓝色显示器的白色桌子、带橙色靠垫的蓝色沙发、饮水机、陶土和彩色文件夹。
  因此它与世界保持一致。

## 后期处理流程

1. **Chroma key**：背景色取图片边框的中位数（AI 并不总能准确给出
   `#FF00FF`），再加上任何明显的品红色调（边缘色晕）。小岛状区域会被移除。
2. **降采样**（`kind: native`）：AI 在“大像素”网格上作画（1024 的图片中每个像素约 10 px）。
   一个周期性检测器（在两个轴上用梳状函数扫描颜色边缘，优先选择最佳周期的最小除数）
   找出网格，每个块变成一个像素（取中心的众数）。结果就是 AI 的原生像素画，无损。
   `logo-detailed.png`（78x86）就是这样产生的。
3. **按众数缩减**（`art`、`poster`、`scene`）：按比例裁剪后缩减，每个格子取中间调色板中
   出现最多的颜色，不混合颜色。与取平均值不同，这样能得到锐利的边缘。
   `darkBias` 偏向暗色调（轮廓），若为负值则偏向亮色调（亮着的窗户）。
4. **调色板**：median cut + k-means，**不用抖动**。`balance` 选项按 1/频率^b 重新采样，
   以免面积小的颜色（植物的绿色）消失。有了它，场景可以压到 32 色。
   logo 方面，`merge` 会合并 k-means 有时在同一块扁平区域产生的近乎相同的色调（RGB 距离小于该值）；
   最终每种材质只留一个色调（24 色）。
5. **收尾**：`despeckle` 移除孤立像素；海报加 1px 的 `#2b3245` 轮廓；
   画作加 3px 画框（木色、黑色、白色、金色），光源在上方和左侧。

### 哪些是手工绘制的（以及原因）

- **32x32 的 Mark 和 16x16 的 favicon**（`pixelart.py`）。AI 的原生作品是 78x86 px，把它缩到 32
  或 16 总会让窗户和线条乱掉。所以小 mark 是对 AI 绘图的一种“hinting”：
  同一栋楼（带浅色边缘的楼板、右侧的花盆、木质条纹、二楼的两块蓝色屏幕、
  带遮篷的玻璃门），同样的采样调色板，一个像素一个像素地重画。AI 版本出现在
  空间足够的地方（`logo-detailed.png`、`icon-512.png`、og-image）。
- **og-image 的标牌和文字**：AI 生成后缩小的文字无法辨认，而像素尺寸下的
  Pixelify Sans 会让“C”的开口闭合（“Oode Town”）。因此这里有一套自有的
  5x7 比例位图字体，包含小写、下伸部和葡萄牙语变音符号（á à â ã é ê í ó ô õ ú ç）。

## 交付物（`client/public/assets/`）

| 文件 | 尺寸 | 说明 |
|---|---|---|
| `brand/logo-mark.png` / `@4x` | 32x32 / 128x128 | 透明，基于 AI 图手工绘制 |
| `brand/logo-detailed.png` | 78x86 | AI 的原生作品（透明） |
| `brand/favicon-16.png`、`favicon-32.png` | 16、32 | 透明 |
| `brand/apple-touch-icon.png`、`icon-192.png`、`icon-512.png` | 180、192、512 | 条带状的黄昏天空 + 人行道；512 使用细节版建筑 |
| `brand/signage.png` / `@4x` | 64x16 / 256x64 | 前台标牌 |
| `illustrations/empty-office.png` | 960x540 | 原生 480x270，NEAREST x2，32 色 |
| `art/painting-*.png`（8） | 26x16 | 只有画布（无画框），供 sprite `painting` 的 `rects.art` 使用 |
| `art/painting-wide-*.png`（3） | 58x24 | 休息区 |
| `art/framed/painting-*.png` | 32x22 和 64x30 | 同样的画作加 3px 画框，正好占 2 或 4 个 tile |
| `art/poster-*.png`（6） | 12x16 | 带轮廓；id 与家具 `poster` 的 variants 一致 |
| `og-image.png` | 1200x630 | 原生 600x315 x2 |

### manifest.json

```jsonc
{
  "version": 1,
  "brand": {
    "mark": { "file": "brand/logo-mark.png", "w": 32, "h": 32 },
    "markLarge": { "file": "brand/logo-mark@4x.png", "w": 128, "h": 128 },
    "markDetailed": { "file": "brand/logo-detailed.png", "w": 78, "h": 86 },   // extra
    "signage": { "file": "brand/signage.png", "w": 64, "h": 16 },
    "signageLarge": { "file": "brand/signage@4x.png", "w": 256, "h": 64 },    // extra
    "favicon16": "brand/favicon-16.png", "favicon32": "brand/favicon-32.png",
    "appleTouch": "brand/apple-touch-icon.png", "icon192": "brand/icon-192.png", "icon512": "brand/icon-512.png"
  },
  "illustrations": { "emptyOffice": { "file": "illustrations/empty-office.png", "w": 960, "h": 540, "scale": 2 } },
  "wallArt": [
    { "id": "painting-mountains", "kind": "painting", "file": "art/painting-mountains.png", "w": 26, "h": 16,
      "tiles": 2, "title": "Montanhas ao amanhecer", "framed": { "file": "art/framed/painting-mountains.png", "w": 32, "h": 22 } },
    { "id": "poster-coffee", "kind": "poster", "variant": "coffee", "file": "art/poster-coffee.png", "w": 12, "h": 16, "tiles": 1, "title": "Café" }
  ],
  "og": "og-image.png"
}
```

路径相对于 `/assets/`。`w`/`h` 是文件的尺寸。`tiles` 是墙上那个空位的宽度（以
tile 计）（海报 1、画作 2、宽画 4），可用于为每个画框选择合适的画作。在插画中，`scale` 表示已经应用的
NEAREST 放大倍数（原生 = w/scale）。海报的 `variant` 就是 `client/src/art/api.ts` 中家具 `poster`
的 variant 值（包含 `ship_it`）。

## 预算与日志

日志中 45 次里用了 32 次请求（25 次 Flash、6 次 Pro、1 次 GPT 5.4），没有失败，API 报告约 2.58 美元。
日志不包含 logo 和插画中废弃的那 10 个版本（见“艺术方向”）；`n` 编号
已按顺序重新编号。细节在 `generation-log.json` 中。`picks` 记录了
通过比较而采用的版本（`logo-mark@v2e`、`empty-office@v2a`、
`painting-mountains@gemini31flash`）。`painting-mountains` 的 Flash 版本记录
是重建的（未报告成本），因为两次并行执行覆盖了日志；这也正是引入锁的原因。
`specs.json` 是当前的配方；日志保存每个版本的确切 prompt（在 `wallart` 风格补上“满版出血”
要求之前生成的画作使用的是该文本的早期版本，而 `logo-mark@v2a` 到 `@v2c` 的版本
使用的是 logo prompt 的早期版本）。
