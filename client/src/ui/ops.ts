// 办公室能对智能体做什么：顶栏「需要你处理」名单，以及设置里只读的能力说明。
// 不打开新能力，只把已经存在的开关和原因说清楚。测试在 ui/ops.test.ts。
import type { AccessInfo, AgentInfo, OfficeSnapshot } from '../../../shared/types';
import { tr } from '../../../shared/i18n';
import { PLUGIN_HINT } from './composer-model';
import { waitingAgents } from './model';
import { isQuestionRequest, permissionAgents } from './permission';
import { isOfficeWatchOnly, providerOf } from './provider';

export interface WaitingQueueItem {
  id: string;
  name: string;
  reason: string;
  /** 可以在详情里批准或回答（权限插件）。 */
  answerable: boolean;
}

/** 需要你处理的智能体：能在办公室回答的排前面，其余按等待时间。 */
export function waitingQueue(agents: readonly AgentInfo[]): WaitingQueueItem[] {
  const seen = new Set<string>();
  const out: WaitingQueueItem[] = [];
  const push = (a: AgentInfo, reason: string, answerable: boolean) => {
    if (seen.has(a.id)) return;
    seen.add(a.id);
    out.push({ id: a.id, name: a.name, reason, answerable });
  };
  for (const a of permissionAgents(agents)) {
    push(a, isQuestionRequest(a.permission) ? tr('待你在此回答问题') : tr('待你在此批准权限'), true);
  }
  for (const a of waitingAgents(agents)) {
    push(a, a.waitingFor ? tr('需要你处理：{0}', [a.waitingFor]) : tr('等待你在终端回复'), false);
  }
  return out;
}

export type OpsKind = 'on' | 'off' | 'hint';

export interface OpsRow {
  id: 'messages' | 'permissions' | 'terminal' | 'pty' | 'spawn';
  label: string;
  kind: OpsKind;
  state: string;
  hint: string;
}

export interface OpsEnv {
  mock: boolean;
  replaying: boolean;
  messagesEnabled: boolean;
  messagesAllowed: boolean;
  terminalEnabled: boolean;
  terminalAllowed: boolean;
  permissionsAllowed: boolean;
  spawnAllowed: boolean;
  ptyEnabled: boolean;
  ptyReason?: string;
  pluginReady: boolean;
  /** 办公室里有 Claude Code / Codex 主智能体（才谈得上装插件发消息）。 */
  hasControllable: boolean;
}

export function opsEnvFrom(snap: Pick<OfficeSnapshot, 'agents' | 'meta'> | null | undefined, acc: AccessInfo, mock: boolean, replaying: boolean): OpsEnv {
  const agents = snap?.agents ?? [];
  return {
    mock,
    replaying,
    messagesEnabled: mock || !!snap?.meta.messages,
    messagesAllowed: mock || acc.messages,
    terminalEnabled: !!snap?.meta.terminal,
    terminalAllowed: acc.terminal,
    permissionsAllowed: acc.permissions,
    spawnAllowed: acc.spawn,
    ptyEnabled: !!snap?.meta.pty?.enabled,
    ptyReason: snap?.meta.pty?.reason,
    pluginReady: agents.some((a) => a.kind === 'main' && a.canMessage && !isOfficeWatchOnly(providerOf(a))),
    hasControllable: agents.some((a) => a.kind === 'main' && !isOfficeWatchOnly(providerOf(a))),
  };
}

const ON = () => tr('已开启');
const OFF = () => tr('已关闭');
const HINT = () => tr('需安装插件');

export function opsRows(env: OpsEnv): OpsRow[] {
  return [messagesRow(env), permissionsRow(env), terminalRow(env), ptyRow(env), spawnRow(env)];
}

function messagesRow(env: OpsEnv): OpsRow {
  const label = tr('发消息');
  if (env.replaying) return { id: 'messages', label, kind: 'off', state: OFF(), hint: tr('回放中无法操作') };
  if (env.mock) return { id: 'messages', label, kind: 'on', state: tr('演示中可用'), hint: tr('点智能体详情底部输入，效果等同在终端输入。') };
  if (!env.messagesAllowed || !env.messagesEnabled) {
    return { id: 'messages', label, kind: 'off', state: OFF(), hint: tr('仅本机可用，且未设置 OFFICECREW_MENSAGENS=0。') };
  }
  if (!env.pluginReady) {
    if (!env.hasControllable) {
      return {
        id: 'messages',
        label,
        kind: 'off',
        state: OFF(),
        hint: tr('发消息只支持 Claude Code 和 Codex。WorkBuddy、TRAE CN、豆包工作、DeepSeek、Cursor 请到各自工具里继续。'),
      };
    }
    return { id: 'messages', label, kind: 'hint', state: HINT(), hint: PLUGIN_HINT };
  }
  return { id: 'messages', label, kind: 'on', state: ON(), hint: tr('点智能体详情底部输入，效果等同在终端输入。') };
}

function permissionsRow(env: OpsEnv): OpsRow {
  const label = tr('办公室审批');
  const on = env.mock || (env.permissionsAllowed && env.terminalEnabled);
  return {
    id: 'permissions',
    label,
    kind: on ? 'on' : 'off',
    state: on ? ON() : OFF(),
    hint: on ? tr('举手时在详情里批准、拒绝或回答。需 npm run mod:install。') : tr('仅本机且终端锁开启时可用。'),
  };
}

function terminalRow(env: OpsEnv): OpsRow {
  const label = tr('查看会话');
  const on = env.terminalEnabled && env.terminalAllowed && !env.mock;
  return {
    id: 'terminal',
    label,
    kind: on ? 'on' : 'off',
    state: on ? ON() : OFF(),
    hint: on ? tr('详情里「打开终端」可看对话；Claude Code 和 Codex 是实时的，其它工具只读。') : tr('仅本机且终端锁开启时可用。'),
  };
}

function ptyRow(env: OpsEnv): OpsRow {
  const label = tr('交互式终端');
  return {
    id: 'pty',
    label,
    kind: env.ptyEnabled ? 'on' : 'off',
    state: env.ptyEnabled ? ON() : OFF(),
    hint: env.ptyEnabled ? tr('在页面里输入，如同嵌进办公室的终端。') : (env.ptyReason || tr('需要 OFFICECREW_PTY=1 和 node-pty。')),
  };
}

function spawnRow(env: OpsEnv): OpsRow {
  const label = tr('新建智能体');
  return {
    id: 'spawn',
    label,
    kind: env.spawnAllowed ? 'on' : 'off',
    state: env.spawnAllowed ? ON() : OFF(),
    hint: env.spawnAllowed ? tr('从顶栏启动新的 Claude Code 会话。') : tr('需要交互式终端。'),
  };
}
