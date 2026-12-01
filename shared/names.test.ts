import { describe, expect, it } from 'vitest';
import { NAME_POOL, pickName } from './names';

describe('NAME_POOL', () => {
  it('120 个不重复的两字中文名，男女各半且交错排列', () => {
    expect(NAME_POOL).toHaveLength(120);
    expect(new Set(NAME_POOL.map((p) => p.name)).size).toBe(120);
    expect(NAME_POOL.filter((p) => p.look === 'f')).toHaveLength(60);
    expect(NAME_POOL.filter((p) => p.look === 'm')).toHaveLength(60);
    for (const [i, p] of NAME_POOL.entries()) {
      expect(p.name, p.name).toMatch(/^[\u4e00-\u9fff]{2}$/);
      expect(p.look).toBe(i % 2 === 0 ? 'f' : 'm');
    }
  });

  it('pickName 对同一 id 稳定，并避开已占用的名字', () => {
    const a = pickName('sess-1', new Set());
    expect(pickName('sess-1', new Set())).toEqual(a);
    const b = pickName('sess-1', new Set([a.name]));
    expect(b.name).not.toBe(a.name);
    expect(NAME_POOL.some((p) => p.name === b.name && p.look === b.look)).toBe(true);
  });
});
