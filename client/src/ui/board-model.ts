// 看板：把当前办公室和「我的一天」收成几块数字。不发明监视器、磁盘或 PaaS。
import type { AgentStatus } from '../../../shared/types';
import type { DayStats } from '../../../shared/daystats';
import { formatInt } from './format';
import { tr } from '../../../shared/i18n';
import { formatAgentTime, roomRows, ALL_VISIBLE } from './daystats-model';

export interface BoardAgent {
  status: AgentStatus;
  account: string;
  roomId: string;
}

export interface BoardAccount {
  id: string;
  name: string;
  usageStatus?: 'ok' | 'stale' | 'disabled';
}

export interface BoardRoom {
  id: string;
  name: string;
}

export interface BoardLive {
  working: number;
  waiting: number;
  idle: number;
  shell: number;
  total: number;
}

const LIVE: AgentStatus[] = ['working', 'waiting', 'idle', 'shell'];

export function boardLive(agents: readonly BoardAgent[]): BoardLive {
  const count = (status: AgentStatus) => agents.filter((a) => a.status === status).length;
  return {
    working: count('working'),
    waiting: count('waiting'),
    idle: count('idle'),
    shell: count('shell'),
    total: agents.filter((a) => LIVE.includes(a.status)).length,
  };
}

export interface BoardTool {
  id: string;
  name: string;
  online: number;
  usage: string;
}

export function boardTools(accounts: readonly BoardAccount[], agents: readonly BoardAgent[]): BoardTool[] {
  return accounts.map((a) => ({
    id: a.id,
    name: a.name,
    online: agents.filter((g) => g.account === a.id && LIVE.includes(g.status)).length,
    usage: a.usageStatus === 'ok' || a.usageStatus === 'stale' ? tr('可看用量') : tr('无用量'),
  }));
}

export interface BoardProject {
  id: string;
  name: string;
  people: number;
  waiting: number;
}

export function boardProjects(rooms: readonly BoardRoom[], agents: readonly BoardAgent[]): BoardProject[] {
  return rooms
    .map((room) => {
      const here = agents.filter((a) => a.roomId === room.id && LIVE.includes(a.status));
      return { id: room.id, name: room.name, people: here.length, waiting: here.filter((a) => a.status === 'waiting').length };
    })
    .filter((room) => room.people > 0)
    .sort((a, b) => b.waiting - a.waiting || b.people - a.people || a.name.localeCompare(b.name));
}

export interface BoardOutcome {
  done: number;
  waits: number;
  /** 0–100。两边都是 0 时为 null，界面不画半环。 */
  donePct: number | null;
  doneText: string;
  waitText: string;
}

export function boardOutcome(stats: DayStats | null): BoardOutcome {
  const done = stats?.totals.counts.tasksDone ?? 0;
  const waits = stats?.totals.waits ?? 0;
  const sum = done + waits;
  return {
    done,
    waits,
    donePct: sum > 0 ? Math.round((done / sum) * 100) : null,
    doneText: formatInt(done),
    waitText: formatInt(waits),
  };
}

export interface BoardProjectTime {
  name: string;
  waiting: string;
  total: string;
}

export function boardProjectTimes(stats: DayStats | null): BoardProjectTime[] {
  if (!stats) return [];
  return roomRows(stats.rooms, ALL_VISIBLE).map((r) => ({
    name: r.name,
    waiting: formatAgentTime(r.ms.waiting),
    total: formatAgentTime(r.total),
  }));
}
