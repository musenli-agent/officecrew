import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../../shared/i18n';
import type { DayStats } from '../../../shared/daystats';
import { boardLive, boardOutcome, boardProjects, boardTools } from './board-model';

afterEach(() => setLocale('pt-BR'));

describe('看板数字', () => {
  it('只数还在办公室里的人', () => {
    const live = boardLive([
      { status: 'working', account: 'a', roomId: 'r' },
      { status: 'waiting', account: 'a', roomId: 'r' },
      { status: 'idle', account: 'b', roomId: 's' },
      { status: 'shell', account: 'b', roomId: 's' },
      { status: 'done', account: 'a', roomId: 'r' },
      { status: 'offline', account: 'a', roomId: 'r' },
    ]);
    expect(live).toEqual({ working: 1, waiting: 1, idle: 1, shell: 1, total: 4 });
  });

  it('工具标出在线人数和能不能看用量', () => {
    setLocale('zh-CN');
    const tools = boardTools(
      [
        { id: 'c', name: 'Claude Code', usageStatus: 'ok' },
        { id: 'r', name: 'Cursor', usageStatus: 'disabled' },
      ],
      [
        { status: 'working', account: 'c', roomId: 'p' },
        { status: 'done', account: 'c', roomId: 'p' },
      ],
    );
    expect(tools).toEqual([
      { id: 'c', name: 'Claude Code', online: 1, usage: '可看用量' },
      { id: 'r', name: 'Cursor', online: 0, usage: '无用量' },
    ]);
  });

  it('项目按等待人数排，空房间不出现', () => {
    const rows = boardProjects(
      [
        { id: 'a', name: '客服' },
        { id: 'b', name: '官网' },
        { id: 'c', name: '空房' },
      ],
      [
        { status: 'waiting', account: 'x', roomId: 'b' },
        { status: 'working', account: 'x', roomId: 'a' },
        { status: 'working', account: 'x', roomId: 'a' },
      ],
    );
    expect(rows.map((r) => [r.name, r.people, r.waiting])).toEqual([
      ['官网', 1, 1],
      ['客服', 2, 0],
    ]);
  });

  it('没有完成也没有等待时不画比例', () => {
    expect(boardOutcome(null).donePct).toBeNull();
    const stats = { totals: { counts: { tasksDone: 3 }, waits: 1 } } as DayStats;
    expect(boardOutcome(stats)).toMatchObject({ done: 3, waits: 1, donePct: 75 });
  });
});
