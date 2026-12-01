import { describe, expect, it } from 'vitest';
import { WORLD_THEME_CHOICES, isWorldThemeChoice } from '../../shared/world/api';
import { resolveWorldTheme } from './theme';

const d = (m: number, day: number, h = 12) => new Date(2026, m - 1, day, h);

describe('resolveWorldTheme', () => {
  it('escolha fixa vai como está', () => {
    for (const t of ['none', 'halloween', 'christmas', 'mid_autumn', 'national_day', 'spring_festival'] as const) {
      expect(resolveWorldTheme(t, d(7, 1))).toBe(t);
    }
  });

  it('automático: Dia Nacional 1–7/10, Festival da Lua pela tabela, Halloween 8–31/10, Natal 1/11–26/12', () => {
    const cases: Array<[Date, string]> = [
      [d(9, 23), 'none'],
      [d(9, 24), 'mid_autumn'],    // 2026: lua cheia em 25/9, janela ±1 dia
      [d(9, 25), 'mid_autumn'],
      [d(9, 26), 'mid_autumn'],
      [d(9, 27), 'none'],
      [d(10, 1, 0), 'national_day'],
      [d(10, 7, 23), 'national_day'],
      [d(10, 8, 0), 'halloween'],
      [d(10, 31, 23), 'halloween'],
      [d(11, 1, 0), 'christmas'],
      [d(12, 26, 23), 'christmas'],
      [d(12, 27, 0), 'none'],
      // 春节：2026 年正月初一为 2/17，窗口为除夕 2/16 至初六 2/23。
      [d(2, 15), 'none'],
      [d(2, 16), 'spring_festival'],
      [d(2, 23), 'spring_festival'],
      [d(2, 24), 'none'],
      [d(1, 1), 'none'],
      [d(6, 15), 'none'],
    ];
    for (const [date, theme] of cases) expect(resolveWorldTheme('auto', date), date.toString()).toBe(theme);
    expect(resolveWorldTheme(undefined, d(10, 15))).toBe('halloween');
  });

  it('escolhas aceitas', () => {
    expect([...WORLD_THEME_CHOICES]).toEqual(['auto', 'none', 'halloween', 'christmas', 'mid_autumn', 'national_day', 'spring_festival']);
    expect(isWorldThemeChoice('mid_autumn')).toBe(true);
    expect(isWorldThemeChoice('national_day')).toBe(true);
    expect(isWorldThemeChoice('spring_festival')).toBe(true);
    expect(isWorldThemeChoice('pascoa')).toBe(false);
    expect(isWorldThemeChoice(undefined)).toBe(false);
  });
});
