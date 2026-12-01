import { describe, expect, it } from 'vitest';
import { seasonalThemeFor } from './api';

describe('tema do escritório', () => {
  const at = (month: number, day: number, hour = 12) => new Date(2026, month - 1, day, hour);

  it('automático segue o calendário (hora local)', () => {
    // 国庆：10/1–7（2026 年中秋在 9/25，不冲突）
    expect(seasonalThemeFor('auto', at(10, 1, 0))).toBe('national_day');
    expect(seasonalThemeFor('auto', at(10, 7, 23))).toBe('national_day');
    expect(seasonalThemeFor('auto', at(10, 8, 0))).toBe('halloween');
    expect(seasonalThemeFor('auto', at(10, 31, 23))).toBe('halloween');
    // 圣诞：11/1–12/26
    expect(seasonalThemeFor('auto', at(11, 1, 0))).toBe('christmas');
    expect(seasonalThemeFor('auto', at(12, 26, 23))).toBe('christmas');
    expect(seasonalThemeFor('auto', at(12, 27, 0))).toBe('none');
    expect(seasonalThemeFor('auto', at(1, 1))).toBe('none');
    expect(seasonalThemeFor('auto', at(7, 15))).toBe('none');
    // 春节：2026 年正月初一为 2/17，窗口为除夕 2/16 至初六 2/23。
    expect(seasonalThemeFor('auto', at(2, 15))).toBe('none');
    expect(seasonalThemeFor('auto', at(2, 16))).toBe('spring_festival');
    expect(seasonalThemeFor('auto', at(2, 23))).toBe('spring_festival');
    expect(seasonalThemeFor('auto', at(2, 24))).toBe('none');
    // 无偏好（世界的旧选项）时按自动处理。
    expect(seasonalThemeFor(undefined, at(10, 13))).toBe('halloween');
  });

  it('automático: Festival da Lua pela tabela (2026: 25/9, com um dia antes e depois)', () => {
    expect(seasonalThemeFor('auto', at(9, 23))).toBe('none');
    expect(seasonalThemeFor('auto', at(9, 24))).toBe('mid_autumn');
    expect(seasonalThemeFor('auto', at(9, 25))).toBe('mid_autumn');
    expect(seasonalThemeFor('auto', at(9, 26))).toBe('mid_autumn');
    expect(seasonalThemeFor('auto', at(9, 27))).toBe('none');
    // 表外年份（2024）不显示中秋。
    expect(seasonalThemeFor('auto', new Date(2024, 8, 17))).toBe('none');
  });

  it('escolha fixa vale o ano todo', () => {
    for (const date of [at(1, 1), at(10, 13), at(12, 1)]) {
      expect(seasonalThemeFor('none', date)).toBe('none');
      expect(seasonalThemeFor('christmas', date)).toBe('christmas');
      expect(seasonalThemeFor('halloween', date)).toBe('halloween');
      expect(seasonalThemeFor('mid_autumn', date)).toBe('mid_autumn');
      expect(seasonalThemeFor('national_day', date)).toBe('national_day');
      expect(seasonalThemeFor('spring_festival', date)).toBe('spring_festival');
    }
  });
});
