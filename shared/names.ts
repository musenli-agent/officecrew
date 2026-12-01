import { hash32 } from './hash';

export interface PersonName {
  name: string;
  look: 'f' | 'm';
}

// 角色使用的中文名（两字名，不含姓）。没有重复，也没有几乎一样的变体
// （例如 嘉慧/佳慧），这样在办公室里每个角色都不会被认错。
const F = [
  '晓雯', '佳宁', '雨桐', '诗涵', '思琪', '美琳', '雅婷', '静怡', '欣怡', '可欣',
  '婉清', '若曦', '清雅', '慧敏', '雪莹', '嘉慧', '梦琪', '语嫣', '梓萱', '心怡',
  '佳琪', '雅静', '文静', '思颖', '嘉怡', '梦洁', '美琪', '晨曦', '晚晴', '明月',
  '欣然', '若琳', '诗雨', '雅琴', '佳颖', '诗琪', '欣悦', '静雯', '丽娜', '婷玉',
  '雪梅', '美华', '嘉敏', '婉婷', '慧欣', '紫琪', '乐瑶', '安然', '书瑶', '念慈',
  '清秋', '星辰', '夏荷', '秋水', '冬雪', '春晓', '岚烟', '佩珊', '怡君', '锦瑟',
];
const M = [
  '浩然', '子轩', '俊杰', '明辉', '文博', '鹏飞', '嘉豪', '天宇', '思远', '晨阳',
  '博文', '立伟', '晓东', '海峰', '宇轩', '泽宇', '家辉', '永康', '志强', '建华',
  '浩宇', '子豪', '俊熙', '明哲', '文昊', '鹏程', '嘉诚', '天佑', '思齐', '晨辉',
  '立昂', '晓宇', '海涛', '宇泽', '泽楷', '宏达', '永辉', '志远', '伟豪', '嘉俊',
  '浩轩', '子墨', '俊楠', '明轩', '文轩', '鹏宇', '嘉晖', '天成', '博远', '立晨',
  '晓峰', '海亮', '宇浩', '泽瑞', '家明', '永杰', '志伟', '建辉', '伟杰', '嘉伟',
];

export const NAME_POOL: readonly PersonName[] = Object.freeze(
  // 交错排列，让池中相邻的名字交替出现视觉提示。
  F.flatMap((f, i) => [{ name: f, look: 'f' as const }, ...(M[i] ? [{ name: M[i], look: 'm' as const }] : [])]),
);

/**
 * 为 `id` 选择一个确定性的名字，避开已使用的名字。
 * 如果名字池用完，就追加数字后缀（"晓雯 2"）。
 */
export function pickName(id: string, used: ReadonlySet<string>): PersonName {
  const n = NAME_POOL.length;
  const start = hash32(id) % n;
  for (let i = 0; i < n; i++) {
    const cand = NAME_POOL[(start + i) % n];
    if (!used.has(cand.name)) return cand;
  }
  const base = NAME_POOL[start];
  for (let k = 2; ; k++) {
    const name = `${base.name} ${k}`;
    if (!used.has(name)) return { name, look: base.look };
  }
}
