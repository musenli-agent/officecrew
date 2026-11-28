// 回到城市：初始 `pos` 与最后一次相同则一切都保持原样；不同位置则直接过去；没有保存
// 任何内容时，使用通常的出生点。
import { describe, expect, it } from 'vitest';
import { RESUME_SAME_TILES, resumePlacement, type CityResume } from './resume';

const R: CityResume = { camX: 640, camY: 480, zoom: 2.5, following: true, me: { x: 21.4, y: 15.6 } };

describe('resumePlacement', () => {
  it('o mesmo lugar (com o arredondamento do servidor): keep', () => {
    expect(resumePlacement(R, { x: 21.4, y: 15.6 })).toBe('keep');
    expect(resumePlacement(R, { x: 21, y: 16 })).toBe('keep');
    expect(resumePlacement(R, { x: 21.4 + RESUME_SAME_TILES - 0.01, y: 15.6 })).toBe('keep');
  });

  it('outro lugar: snap (direto, sem animar)', () => {
    expect(resumePlacement(R, { x: 21.4 + RESUME_SAME_TILES + 0.01, y: 15.6 })).toBe('snap');
    expect(resumePlacement(R, { x: 3, y: 40 })).toBe('snap');
  });

  it('nada guardado, sem personagem antes ou sem pos: fresh', () => {
    expect(resumePlacement(null, { x: 1, y: 1 })).toBe('fresh');
    expect(resumePlacement({ ...R, me: null }, { x: 21.4, y: 15.6 })).toBe('fresh');
    expect(resumePlacement(R, null)).toBe('fresh');
    expect(resumePlacement(R, { x: Number.NaN, y: 1 })).toBe('fresh');
  });
});
