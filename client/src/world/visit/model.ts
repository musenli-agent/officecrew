// Visita 场景展示的内容，无 DOM（可测试）：顶栏、侧边面板（房间和智能体，只读）、
// 一张智能体卡片和楼宇灯光。全部来自世界传下来的 `WorldBuildingDetail`：虚拟房间名、
// 每个智能体的姓名、角色、工具和状态，没有时间信息（访问里没有"多久以前"）。
import { tr } from '../../../../shared/i18n';
import { floorLabel } from '../../../../shared/world/floor-labels';
import { hidesAgents, WORLD_TOOL_ACCOUNTS, worldId } from '../../../../shared/world/office-from-world';
import type { WorldAgent, WorldBuildingDetail, WorldBuildingPublic } from '../../../../shared/world/protocol';
import { floorsLabel } from '../city/cards';
import type { VisitLight } from '../sim/sim';

/** 访问中的楼宇灯光：熄灯（暂停、远离）、低调（空房间亮灯）或实时。 */
export function visitLightOf(b: Pick<WorldBuildingPublic, 'state' | 'discreet'>): VisitLight {
  if (b.state === 'away') return 'away';
  return b.discreet === true ? 'discreet' : 'live';
}

/** 葡语文案示例："1 agente"（1 个智能体）、"6 agentes"（6 个智能体）。 */
export function agentsLabel(n: number): string {
  return n === 1 ? tr('1 agente') : tr('{0} agentes', [n]);
}

/** 葡语文案示例："1 visitante agora"（当前 1 位访客）、"3 visitantes agora"（当前 3 位访客）。 */
export function visitorsLabel(n: number): string {
  return n === 1 ? tr('1 visitante agora') : tr('{0} visitantes agora', [n]);
}

/** 出现的智能体数量（低调模式和熄灯模式下为 0，即使数据包里误带了也不算）。 */
function shownAgents(d: WorldBuildingDetail): number {
  if (hidesAgents(d.building)) return 0;
  return d.floors.reduce((n, f) => n + (Array.isArray(f.agents) ? f.agents.length : 0), 0);
}

export interface VisitBanner {
  /** 葡语文案示例："Prédio de Helena"（海伦娜的楼宇）（或 "Seu prédio, como os outros veem"，即"你的楼宇，别人眼中的样子"）。 */
  title: string;
  /** 葡语文案示例："3 andares · 6 agentes · modo discreto"（3 层 · 6 个智能体 · 低调模式）。 */
  details: string[];
  /** 状态徽章：实时时为 null。 */
  mode: 'discreet' | 'away' | null;
}

/** 顶栏：是谁的楼、多少层和智能体，以及是低调还是熄灯。 */
export function visitBanner(d: WorldBuildingDetail, mine: boolean): VisitBanner {
  const b = d.building;
  const light = visitLightOf(b);
  const details = [floorsLabel(d.floors.length)];
  if (light === 'live') details.push(agentsLabel(shownAgents(d)));
  else details.push(light === 'away' ? tr('apagado') : tr('modo discreto'));
  return {
    title: mine ? tr('Seu prédio, como os outros veem') : tr('Prédio de {0}', [b.owner.name]),
    details,
    mode: light === 'live' ? null : light,
  };
}

export type VisitStatus = 'working' | 'waiting' | 'idle' | 'shell';

export interface VisitAgentRow {
  /** 智能体在访问办公室里的 id（`world:` + 世界 id）：与画出的人物相同。 */
  id: string;
  name: string;
  role: string;
  tool: string;
  status: VisitStatus;
  statusText: string;
}

export interface VisitRoomRow {
  id: string;
  name: string;
  agents: VisitAgentRow[];
}

export interface VisitPanel {
  rooms: VisitRoomRow[];
  /** 房间为何空着（低调、熄灯），否则为 null。 */
  empty: string | null;
}

const STATUS: readonly VisitStatus[] = ['working', 'waiting', 'idle', 'shell'];

/** 葡语文案示例："trabalhando"（工作中）、"esperando o dono"（等待主人）、"à toa"（闲着）、"de olho no terminal"（盯着终端）。 */
export function statusText(s: VisitStatus): string {
  switch (s) {
    case 'working':
      return tr('trabalhando');
    case 'waiting':
      return tr('esperando o dono');
    case 'shell':
      return tr('de olho no terminal');
    default:
      return tr('à toa');
  }
}

/** 面板中的一行（姓名、角色、工具和状态：访问里没有其他信息）。 */
export function agentRow(a: WorldAgent): VisitAgentRow {
  const status: VisitStatus = STATUS.includes(a.status) ? a.status : 'idle';
  const provider = a.provider === 'codex' ? 'codex' : 'claude';
  return {
    id: worldId(a.id),
    name: typeof a.name === 'string' && a.name ? a.name : tr('Agente'),
    role: a.kind === 'sub' ? tr('Subagente') : tr('Agente principal'),
    tool: WORLD_TOOL_ACCOUNTS[provider].name,
    status,
    statusText: statusText(status),
  };
}

/** 侧边面板：每个房间（虚拟名字已翻译）及其中的智能体。 */
export function visitPanel(d: WorldBuildingDetail): VisitPanel {
  const hidden = hidesAgents(d.building);
  const rooms = d.floors.map((f) => ({
    id: f.id,
    name: floorLabel(typeof f.label === 'string' ? f.label : ''),
    agents: hidden || !Array.isArray(f.agents) ? [] : f.agents.map(agentRow),
  }));
  const light = visitLightOf(d.building);
  const empty =
    light === 'away'
      ? tr('Prédio apagado: o dono pausou ou não está com o OfficeCrew aberto. As salas ficam escuras e vazias.')
      : light === 'discreet'
        ? tr('Modo discreto: o dono não mostra os agentes. As salas aparecem vazias, com a luz acesa.')
        : null;
  return { rooms, empty };
}

/** 按访问办公室 id（`world:...`）查找面板中的智能体，用于卡片。 */
export function findAgent(d: WorldBuildingDetail, id: string): (VisitAgentRow & { room: string }) | null {
  if (hidesAgents(d.building)) return null;
  for (const f of d.floors) {
    for (const a of Array.isArray(f.agents) ? f.agents : []) {
      if (worldId(a.id) === id) return { ...agentRow(a), room: floorLabel(f.label) };
    }
  }
  return null;
}
