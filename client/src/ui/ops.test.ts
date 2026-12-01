import { describe, expect, it } from 'vitest';
import type { AccessInfo, AgentInfo, PermissionRequestInfo } from '../../../shared/types';
import { PLUGIN_HINT } from './composer-model';
import { opsEnvFrom, opsRows, waitingQueue, type OpsEnv } from './ops';

function agent(p: Partial<AgentInfo> & Pick<AgentInfo, 'id'>): AgentInfo {
  return {
    kind: 'main',
    roomId: 'r',
    name: p.id,
    look: 'f',
    role: 'Agente principal',
    sessionId: `s-${p.id}`,
    account: 'acc',
    status: 'idle',
    recent: [],
    tasks: [],
    startedAt: 0,
    lastEventAt: 0,
    statusSince: 0,
    stats: { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 },
    seed: 1,
    ...p,
  };
}

function perm(over: Partial<PermissionRequestInfo> = {}): PermissionRequestInfo {
  return { id: 'p1', tool: 'Bash', title: 'Bash(ls)', text: 'Listando', icon: '💻', createdAt: 10, expiresAt: 99, ...over };
}

const LOCAL: AccessInfo = { remote: false, local: true, permissions: true, messages: true, terminal: true, spawn: false };

const READY: OpsEnv = {
  mock: false,
  replaying: false,
  messagesEnabled: true,
  messagesAllowed: true,
  terminalEnabled: true,
  terminalAllowed: true,
  permissionsAllowed: true,
  spawnAllowed: false,
  ptyEnabled: false,
  pluginReady: true,
  hasControllable: true,
};

describe('waitingQueue', () => {
  it('coloca quem dá para responder no escritório na frente e não duplica', () => {
    const ask = agent({
      id: 'ask',
      name: 'Ana',
      status: 'waiting',
      statusSince: 5,
      permission: perm({ id: 'q', tool: 'AskUserQuestion', questions: [{ index: 0, question: 'ok?', options: [] }] }),
    });
    const bash = agent({
      id: 'bash',
      name: 'Bia',
      status: 'waiting',
      statusSince: 1,
      permission: perm({ id: 'p', createdAt: 1 }),
    });
    const wait = agent({ id: 'wait', name: 'Caio', status: 'waiting', statusSince: 0, waitingFor: 'aprovar uma permissão' });
    const q = waitingQueue([wait, ask, bash]);
    expect(q.map((i) => i.id)).toEqual(['bash', 'ask', 'wait']);
    expect(q[0]).toMatchObject({ answerable: true, reason: 'Aprovar uma permissão daqui' });
    expect(q[1]).toMatchObject({ answerable: true, reason: 'Responder uma pergunta daqui' });
    expect(q[2]).toMatchObject({ answerable: false, reason: 'Precisa de você: aprovar uma permissão' });
  });

  it('quem só espera no terminal entra com o waitingFor', () => {
    const a = agent({ id: 'x', name: 'X', status: 'waiting', waitingFor: 'escolher uma opção' });
    expect(waitingQueue([a])).toEqual([{ id: 'x', name: 'X', reason: 'Precisa de você: escolher uma opção', answerable: false }]);
    expect(waitingQueue([agent({ id: 'y', name: 'Y', status: 'waiting' })])[0].reason).toBe('Esperando você no terminal');
  });
});

describe('opsRows', () => {
  it('mensagens: ligada, plugin faltando, desligada', () => {
    expect(opsRows(READY).find((r) => r.id === 'messages')).toMatchObject({
      kind: 'on',
      state: 'ligado',
    });
    expect(opsRows({ ...READY, pluginReady: false }).find((r) => r.id === 'messages')).toMatchObject({
      kind: 'hint',
      state: 'precisa do plugin',
      hint: PLUGIN_HINT,
    });
    expect(opsRows({ ...READY, messagesEnabled: false }).find((r) => r.id === 'messages')?.kind).toBe('off');
    expect(opsRows({ ...READY, mock: true, pluginReady: false }).find((r) => r.id === 'messages')?.kind).toBe('on');
    expect(opsRows({ ...READY, replaying: true }).find((r) => r.id === 'messages')?.kind).toBe('off');
    const watch = opsRows({ ...READY, pluginReady: false, hasControllable: false }).find((r) => r.id === 'messages');
    expect(watch?.kind).toBe('off');
    expect(watch?.hint).toMatch(/WorkBuddy/);
  });

  it('terminal, pty e spawn descrevem o que o servidor já liga ou desliga', () => {
    const rows = opsRows(READY);
    expect(rows.find((r) => r.id === 'terminal')?.kind).toBe('on');
    expect(rows.find((r) => r.id === 'pty')?.kind).toBe('off');
    expect(rows.find((r) => r.id === 'spawn')?.kind).toBe('off');
    expect(opsRows({ ...READY, ptyEnabled: true, spawnAllowed: true }).find((r) => r.id === 'spawn')?.kind).toBe('on');
  });

  it('opsEnvFrom lê snapshot, access e se algum principal tem o plugin', () => {
    const env = opsEnvFrom(
      {
        agents: [agent({ id: 'a', canMessage: true })],
        meta: { demo: false, sources: [], startedAt: 0, version: '0', messages: true, terminal: true, pty: { enabled: false, reason: 'x' } },
      },
      LOCAL,
      false,
      false,
    );
    expect(env).toMatchObject({ messagesEnabled: true, pluginReady: true, ptyReason: 'x', spawnAllowed: false });
  });
});
