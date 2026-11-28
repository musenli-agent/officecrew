// “我的一天”路由：GET /api/stats?day=AAAA-MM-DD&tz=<IANA>&source=real|demo 与 GET /api/stats/days?tz=<IANA>。
// 只有汇总数字以及项目、账号和 agent 的名称——与 /api/snapshot 的暴露程度相同，因此在端口对外时也可用
// （没有终端的本地 bind 开关）。参数会被严格校验（400）。
import type { IncomingMessage, ServerResponse } from 'node:http';
import { addDays, canonicalTimeZone, parseDayKey, RETENTION_DAYS, type StatsSource } from '../../shared/daystats';
import type { DayStatsService } from '../history/daystats';
import { tr } from '../../shared/i18n';

type Send = (res: ServerResponse, status: number, body: unknown) => void;

export type StatsQuery = { ok: true; day: string; tz: string; source?: StatsSource } | { ok: false; status: number; error: string };

/** 每个参数最多出现一次（值由调用方校验）。 */
function single(url: URL, name: string): { value?: string; error?: string } {
  const all = url.searchParams.getAll(name);
  if (all.length > 1) return { error: tr('parâmetro "{0}" repetido', [name]) };
  if (!all.length) return {};
  return { value: all[0] };
}

/** 读取并校验 `tz`（默认：服务器时区）。 */
function parseTz(url: URL, fallback: string): { tz?: string; error?: string } {
  const p = single(url, 'tz');
  if (p.error) return { error: p.error };
  if (p.value === undefined) return { tz: fallback };
  const tz = canonicalTimeZone(p.value);
  if (!tz) return { error: tr('fuso inválido: use um nome IANA, ex.: America/Sao_Paulo') };
  return { tz };
}

/**
 * 校验 GET /api/stats 的查询。`today(tz)` 返回指定时区里的今天。错误：400（格式、
 * 日期不存在、日期在未来、参数重复、时区或数据源无效）和 404（超出保留期）。
 */
export function parseStatsQuery(url: URL, defaultTz: string, today: (tz: string) => string): StatsQuery {
  const t = parseTz(url, defaultTz);
  if (!t.tz) return { ok: false, status: 400, error: t.error ?? tr('fuso inválido') };
  const d = single(url, 'day');
  if (d.error) return { ok: false, status: 400, error: d.error };
  const now = today(t.tz);
  const day = d.value ?? now;
  if (!parseDayKey(day)) return { ok: false, status: 400, error: tr('dia inválido: use AAAA-MM-DD (ex.: 2026-10-08)') };
  if (day > now) return { ok: false, status: 400, error: tr('dia no futuro') };
  if (day < addDays(now, -RETENTION_DAYS)) return { ok: false, status: 404, error: tr('o OfficeCrew guarda só os últimos {0} dias', [RETENTION_DAYS]) };
  const s = single(url, 'source');
  if (s.error) return { ok: false, status: 400, error: s.error };
  if (s.value !== undefined && s.value !== 'real' && s.value !== 'demo') return { ok: false, status: 400, error: tr('fonte inválida: use real ou demo') };
  const out: StatsQuery = { ok: true, day, tz: t.tz };
  if (s.value) out.source = s.value;
  return out;
}

/** 处理 /api/stats 和 /api/stats/*。 */
export function handleStatsRoute(req: IncomingMessage, res: ServerResponse, url: URL, stats: DayStatsService | undefined, send: Send): void {
  const method = req.method ?? 'GET';
  const path = url.pathname;
  if (path !== '/api/stats' && path !== '/api/stats/days') {
    send(res, 404, { error: tr('rota desconhecida') });
    return;
  }
  if (method !== 'GET' && method !== 'HEAD') {
    res.setHeader('Allow', 'GET');
    send(res, 405, { error: tr('método não permitido') });
    return;
  }
  if (!stats) {
    send(res, 404, { error: tr('estatísticas indisponíveis') });
    return;
  }
  if (path === '/api/stats/days') {
    const t = parseTz(url, stats.tz);
    if (!t.tz) send(res, 400, { error: t.error ?? tr('fuso inválido') });
    else send(res, 200, stats.days(t.tz));
    return;
  }
  const q = parseStatsQuery(url, stats.tz, (tz) => stats.today(tz));
  if (!q.ok) {
    send(res, q.status, { error: q.error });
    return;
  }
  if (q.source === 'demo' && !stats.isDemo()) {
    send(res, 404, { error: tr('o modo demonstração está desligado') });
    return;
  }
  const body = stats.day(q.day, q.tz, q.source);
  if (body) send(res, 200, body);
  else send(res, 404, { error: tr('sem estatísticas para este dia') });
}
