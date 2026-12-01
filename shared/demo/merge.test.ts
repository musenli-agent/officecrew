import { describe, expect, it } from 'vitest';
import type { AccountInfo, AgentInfo, RoomInfo } from '../types';
import { filterMergedDemo, keepMergedDemoAccount, realProvidersOf } from './merge';

const acc = (id: string, extra: Partial<AccountInfo> = {}): AccountInfo => ({
  id,
  short: id.slice(-1).toUpperCase(),
  name: extra.name ?? id,
  color: '#000',
  configDir: id,
  sessions: 0,
  usageStatus: 'disabled',
  ...extra,
});

const agent = (id: string, account: string, roomId: string): AgentInfo => ({
  id,
  kind: 'main',
  roomId,
  name: id,
  look: 'f',
  role: 'Agente principal',
  sessionId: id,
  account,
  status: 'idle',
  recent: [],
  tasks: [],
  startedAt: 1,
  lastEventAt: 1,
  statusSince: 1,
  stats: { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 },
  seed: 1,
});

const room = (id: string): RoomInfo => ({ id, name: id, path: id, slot: 0, seed: 1, createdAt: 1 });

const demo: { accounts: AccountInfo[]; agents: AgentInfo[]; rooms: RoomInfo[] } = {
  accounts: [
    acc('demo:.claude', { name: 'Demo P', short: 'P' }),
    acc('demo:.codex', { name: 'Demo Codex', short: 'Z', provider: 'codex' }),
    acc('demo:.workbuddy', { name: 'WorkBuddy', short: 'W', provider: 'workbuddy' }),
    acc('demo:.trae-cn', { name: 'TRAE CN', short: 'T', provider: 'trae' }),
    acc('demo:doubao', { name: '豆包工作', short: 'B', provider: 'doubao' }),
    acc('demo:.dsh', { name: 'DeepSeek', short: 'S', provider: 'deepseek' }),
  ],
  agents: [
    agent('demo:1', 'demo:.claude', 'demo:/p/a'),
    agent('demo:2', 'demo:.workbuddy', 'demo:/p/wb'),
    agent('demo:3', 'demo:doubao', 'demo:/p/db'),
  ],
  rooms: [room('demo:/p/a'), room('demo:/p/wb'), room('demo:/p/db')],
};

describe('filterMergedDemo', () => {
  it('Claude e Codex de demonstração ficam; as ferramentas desktop somem se a conta real já existe', () => {
    const real = [
      acc('.claude', { name: 'Claude Code', short: 'C' }),
      acc('.workbuddy', { name: 'WorkBuddy', short: 'W', provider: 'workbuddy' }),
      acc('doubao', { name: '豆包工作', short: 'B', provider: 'doubao' }),
    ];
    expect([...realProvidersOf(real)]).toEqual(['claude', 'workbuddy', 'doubao']);
    expect(keepMergedDemoAccount(realProvidersOf(real), acc('demo:.workbuddy', { provider: 'workbuddy' }))).toBe(false);
    expect(keepMergedDemoAccount(realProvidersOf(real), acc('demo:.claude'))).toBe(true);

    const out = filterMergedDemo(real, demo);
    expect(out.accounts.map((a) => a.id)).toEqual(['demo:.claude', 'demo:.codex', 'demo:.trae-cn', 'demo:.dsh']);
    expect(out.agents.map((a) => a.id)).toEqual(['demo:1']);
    expect(out.rooms.map((r) => r.id)).toEqual(['demo:/p/a']);
  });

  it('sem conta real da ferramenta, a de demonstração entra para mostrar o recurso', () => {
    const out = filterMergedDemo([acc('.claude', { name: 'Claude Code' })], demo);
    expect(out.accounts.map((a) => a.provider ?? 'claude')).toEqual(['claude', 'codex', 'workbuddy', 'trae', 'doubao', 'deepseek']);
    expect(out.agents).toHaveLength(3);
    expect(out.rooms).toHaveLength(3);
  });
});
