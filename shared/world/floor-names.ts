// OfficeCrew World 的虚构项目名（PLANO.md 第 4.3 和 6.2 节）：一栋楼的每个楼层都从该列表
// 获得一个 id（"ipe"、"jade"、"aurora"...），由服务器根据楼层的随机 id 抽取，
// 访问者的浏览器再翻译（"Projeto Ipê"、"Project Ipê"、"Proyecto Ipê"、"Projet Ipê"）。标签随
// 楼层 id 一起变化（24 小时 ± 6 小时轮换），因此不会指认任何真实项目。
//
// 只用 ASCII、中性且无品牌的 id：20 棵树、20 块石头和 20 个星座（外加极光）。顺序参与
// 抽取（索引 = 楼层 id 的哈希）：不要重排，也不要删除条目；在末尾追加只会改变下一次
// 轮换之后新楼层的抽取结果。
//
// 自包含文件（无 imports），以便在两个仓库之间原样复制。源头是公开仓库
// （shared/world/floor-names.ts，标签由 shared/world/floor-labels.ts 中的 tr() 翻译）；世界
// 服务器保存完全相同的副本（protocol/floor-names.ts，哈希在测试中校验）。

export const FLOOR_NAME_IDS = [
  // 树
  'ipe', 'jacaranda', 'jatoba', 'peroba', 'cedro', 'aroeira', 'araucaria', 'buriti', 'carnauba', 'figueira',
  'oliveira', 'carvalho', 'salgueiro', 'sequoia', 'baoba', 'acacia', 'magnolia', 'cerejeira', 'pinheiro', 'palmeira',
  // 石头
  'jade', 'ambar', 'ametista', 'quartzo', 'topazio', 'turmalina', 'agata', 'onix', 'opala', 'safira',
  'rubi', 'esmeralda', 'granada', 'jaspe', 'malaquita', 'obsidiana', 'turquesa', 'citrino', 'peridoto', 'lapislazuli',
  // 星座（以及极光）
  'aurora', 'orion', 'lyra', 'cygnus', 'draco', 'andromeda', 'cassiopeia', 'perseus', 'phoenix', 'hydra',
  'aquila', 'carina', 'vela', 'centaurus', 'crux', 'pavo', 'columba', 'auriga', 'lupus', 'tucana',
] as const;

export type FloorNameId = (typeof FLOOR_NAME_IDS)[number];
