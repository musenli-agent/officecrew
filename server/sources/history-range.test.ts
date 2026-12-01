import { describe, expect, it } from 'vitest';
import { HISTORY_DAYS } from './history';
import { defaultHistoryRange, isoDate, parseHistoryRange, parseIsoDate, startOfLocalDay } from './history-range';

const NOW = new Date(2026, 10, 30, 23, 10, 0).getTime();

describe('janela do histórico', () => {
  it('parseIsoDate só aceita calendário local válido', () => {
    expect(isoDate(NOW)).toBe('2026-11-30');
    expect(parseIsoDate('2026-11-30')).toBe(startOfLocalDay(NOW));
    expect(parseIsoDate('2026-13-01')).toBeUndefined();
    expect(parseIsoDate('nope')).toBeUndefined();
  });

  it('sem query = últimos 7 dias', () => {
    const r = parseHistoryRange('', NOW);
    expect(r.days).toBe(HISTORY_DAYS);
    expect(r.since).toBe(defaultHistoryRange(NOW).since);
    expect(parseHistoryRange(undefined, NOW).days).toBe(HISTORY_DAYS);
  });

  it('from+to, um dia, e days=', () => {
    const day = parseHistoryRange('from=2026-11-28&to=2026-11-28', NOW);
    expect(day.days).toBe(1);
    expect(isoDate(day.since)).toBe('2026-11-28');
    expect(isoDate(day.until)).toBe('2026-11-28');
    const span = parseHistoryRange('?from=2026-11-01&to=2026-11-30', NOW);
    expect(span.days).toBe(30);
    expect(parseHistoryRange('days=30', NOW).days).toBe(30);
    expect(parseHistoryRange('days=999', NOW).days).toBe(90);
    expect(parseHistoryRange('days=0', NOW).days).toBe(1);
  });
});
