// 演示模式的 "Meu dia" 虚构历史。纯代码（无 Node/DOM）：服务器用在
// demo 桶里，浏览器用在 ?mock=1 时。从昨天（自午夜起）填充到现在，写入合理的工作日
// （上午和下午忙碌、午休较平静、夜间几乎停滞），使用 demo 自己的项目和账号，好让
// 面板在 demo 启动时就有内容可显示。由种子确定；这里没有任何真实数据。
// Codex 账号的房间只累计 token（Codex 不记录费用）。
import { addDays, dayKeyOf, dayStart, HOUR_MS, hourStart, localHourOf, type AgentRef, type StatsBook, type StatsView, type TimedStatus } from '../daystats';
import { hash32, mulberry32 } from '../hash';
import { pickName } from '../names';
import { baseOf, slashPath } from '../paths';
import { DEMO_PROJECT_NAMES } from './simulator';
import { tr } from '../i18n';

/** 按本地时间划分的工作强度（0 = 停滞，1 = 峰值）。 */
const PROFILE = [0.03, 0.01, 0, 0, 0, 0, 0.02, 0.1, 0.4, 0.75, 0.95, 0.85, 0.4, 0.55, 0.9, 1, 0.95, 0.8, 0.55, 0.35, 0.3, 0.25, 0.15, 0.06];

const REASONS = [tr('aprovar uma permissão'), tr('responder uma pergunta'), tr('escolher uma opção'), tr('aprovar o plano')];

interface FakeRoom {
  id: string;
  name: string;
  account: string;
  accountMeta?: { name: string; short: string; color: string };
  /** Codex 账号的房间：只有 token，没有费用。 */
  codex: boolean;
  /** 房间的活跃权重，以及它通常为你等待的程度。 */
  weight: number;
  waitiness: number;
  people: string[];
}

/**
 * 用从昨天 00:00（在 `tz` 时区）到 `now` 的虚构小时数据填充 `book`，覆盖 demo 的项目（`view` 中的项目
 * 以及模拟器列表中的其余项目）和 `view.accounts` 中的账号（只传入 demo 的账号）。
 * `tz` 决定该分布曲线的"工作时间"（服务器的时区，或在 ?mock=1 时浏览器的时区）。
 */
export function seedDemoHistory(book: StatsBook, view: StatsView, now: number, tz: string, seed = hash32(`meu-dia:${hourStart(now)}`)): void {
  const rng = mulberry32(seed);
  const between = (a: number, b: number) => a + rng() * (b - a);
  const accounts = view.accounts.map((a) => ({ id: a.id, codex: 'provider' in a && a.provider === 'codex', meta: { name: a.name, short: a.short, color: a.color } }));
  // 其他项目：一半放在第一个 Claude Code 账号，30% 放在最后一个，20% 放在 Codex 账号（若存在）。
  const claude = accounts.filter((a) => !a.codex);
  const codex = accounts.find((a) => a.codex);
  const accountFor = (r: number) => (codex && claude.length ? (r < 0.5 ? claude[0] : r < 0.8 ? claude[claude.length - 1] : codex) : accounts[r < 0.6 ? 0 : accounts.length - 1]);
  const roomNames = new Map(view.rooms.map((r) => [r.id, r.name]));
  const usedNames = new Set(view.agents.map((a) => a.name));

  // 现在有 agent 的房间（归到它们中最常见的账号），以及紧挨着它们的 demo 其他项目。
  const byRoom = new Map<string, Map<string, number>>();
  for (const a of view.agents) {
    const accs = byRoom.get(a.roomId) ?? new Map<string, number>();
    accs.set(a.account, (accs.get(a.account) ?? 0) + 1);
    byRoom.set(a.roomId, accs);
  }
  const first = [...byRoom.keys()][0];
  if (!first || !accounts.length) return;
  const normalizedFirst = slashPath(first);
  const base = normalizedFirst.slice(0, normalizedFirst.lastIndexOf('/'));
  const extra: string[] = [];
  for (const name of DEMO_PROJECT_NAMES) {
    const id = `${base}/${name}`;
    if (byRoom.has(id)) continue;
    byRoom.set(id, new Map([[accountFor(rng()).id, 1]]));
    extra.push(id);
  }
  // Codex 在历史里总会有某个项目（面板会显示它的 token，不带费用）。
  const extraCodex = extra.some((id) => byRoom.get(id)!.has(codex?.id ?? ''));
  if (codex && extra.length && !extraCodex) byRoom.set(extra[extra.length - 1], new Map([[codex.id, 1]]));
  const rooms: FakeRoom[] = [...byRoom].map(([id, accs]) => {
    const account = [...accs].sort((x, y) => y[1] - x[1])[0]?.[0] ?? accounts[0].id;
    const people = [0, 1, 2].map((k) => {
      const p = pickName(`${id}:${k}:${seed}`, usedNames);
      usedNames.add(p.name);
      return p.name;
    });
    const room: FakeRoom = {
      id,
      name: roomNames.get(id) ?? baseOf(id),
      account,
      codex: !!accounts.find((a) => a.id === account)?.codex,
      weight: between(0.35, 1.1),
      waitiness: between(0.05, 0.3),
      people,
    };
    const meta = accounts.find((a) => a.id === account)?.meta;
    if (meta) room.accountMeta = meta;
    return room;
  });

  const current = hourStart(now);
  const from = hourStart(dayStart(addDays(dayKeyOf(now, tz), -1), tz));
  for (let hs = from; hs <= current; hs += HOUR_MS) {
    const span = Math.min(HOUR_MS, now - hs);
    if (span <= 0) continue;
    const frac = span / HOUR_MS;
    const base = PROFILE[localHourOf(hs, tz)] ?? 0;
    let wall = 0;
    rooms.forEach((room, ri) => {
      const level = base * room.weight * between(0.7, 1.3);
      if (level < 0.04) return;
      const mains = level > 0.6 ? 2 : 1;
      const ref = (key: string): AgentRef => {
        const r: AgentRef = { key, room: room.id, roomName: room.name, account: room.account };
        if (room.accountMeta) r.accountMeta = room.accountMeta;
        return r;
      };
      const mainRefs = Array.from({ length: mains }, (_, k) => ref(`m:demo-dia-${ri}-${k}`));
      const working = Math.min(0.92, level * between(0.55, 0.85)) * HOUR_MS * frac;
      const waiting = working * room.waitiness * between(0.5, 1.4);
      const shell = working * between(0, 0.12);
      const idle = Math.max(0, mains * HOUR_MS * frac * 0.9 - working - waiting - shell) * between(0.3, 0.7);
      const parts: Array<[TimedStatus, number]> = [
        ['working', working],
        ['waiting', waiting],
        ['shell', shell],
        ['idle', idle],
      ];
      for (const [status, ms] of parts) for (const r of mainRefs) book.addMsAt(r, status, hs, ms / mains, Math.min(now, hs + span));
      // 子 agent：在繁忙时段多一些额外工作。
      const subs = Math.round(level * between(0, 2.2));
      for (let j = 0; j < subs; j++) book.addMsAt(ref(`s:demo-dia-${ri}-${hs}-${j}`), 'working', hs, working * between(0.15, 0.45), Math.min(now, hs + span));

      const workMin = working / 60_000;
      const at = hs + span / 2;
      const r0 = mainRefs[0];
      book.addCount(r0, 'prompts', Math.round((workMin / 7) * between(0.6, 1.4)), at);
      book.addCount(r0, 'toolCalls', Math.round(workMin * between(1.5, 3)), at);
      book.addCount(r0, 'tasksDone', Math.round((workMin / 12) * between(0.4, 1.2)), at);
      const tokensIn = Math.round(workMin * between(90_000, 160_000));
      const tokensOut = Math.round(workMin * between(1_000, 2_200));
      book.addCount(r0, 'tokensIn', tokensIn, at);
      book.addCount(r0, 'tokensOut', tokensOut, at);
      if (!room.codex) book.addCount(r0, 'costUSD', Math.round((tokensIn * 0.3e-6 + tokensOut * 15e-6) * 10_000) / 10_000, at);

      // 这一小时的等待变成房间中人的 1 到 3 段等待事件。
      if (waiting >= 30_000) {
        const n = 1 + Math.floor(rng() * Math.min(3, waiting / 60_000));
        let left = waiting;
        for (let k = 0; k < n && left >= 5_000; k++) {
          const dur = k === n - 1 ? left : left * between(0.3, 0.7);
          left -= dur;
          const start = hs + rng() * Math.max(0, span - dur);
          const who = room.people[Math.floor(rng() * room.people.length)];
          // Codex 只会为了批准命令而等待（随机抽取照常进行，以免影响其余部分）。
          const reason = REASONS[Math.floor(rng() * REASONS.length)];
          book.addWait({
            agentId: `demo-dia:${ri}:${who}`,
            agentName: who,
            roomId: room.id,
            account: room.account,
            start: Math.round(start),
            end: Math.round(start + dur),
            reason: room.codex ? tr('aprovar um comando') : reason,
          });
        }
        wall += waiting * between(0.75, 0.95);
      }
    });
    book.addWaitWallAt(hs, Math.min(wall, span), Math.min(now, hs + span));
  }
}
