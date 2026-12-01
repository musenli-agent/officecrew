// 把演示办公室叠到真实办公室上时：本机已经有的工具不要再放一份同名演示账号。
// Claude Code / Codex 的演示号有独立名字（Demo P、Demo Codex），始终保留。
import type { AccountInfo, AgentInfo, FeedItem, Notice, Provider, RoomInfo } from '../types';

/** 与真实账号并行展示的演示工具（有独立名字，不会看成重复）。 */
const PARALLEL = new Set<Provider>(['claude', 'codex']);

function providerOf(a: { provider?: Provider }): Provider {
  return a.provider ?? 'claude';
}

export function keepMergedDemoAccount(realProviders: ReadonlySet<Provider>, demo: Pick<AccountInfo, 'provider'>): boolean {
  const p = providerOf(demo);
  return PARALLEL.has(p) || !realProviders.has(p);
}

export function realProvidersOf(accounts: readonly Pick<AccountInfo, 'provider'>[]): Set<Provider> {
  return new Set(accounts.map(providerOf));
}

export interface DemoSlice {
  accounts: AccountInfo[];
  agents: AgentInfo[];
  rooms: RoomInfo[];
}

/** 丢掉本机已有工具的演示账号，以及挂在那些账号上的智能体和空房间。 */
export function filterMergedDemo(real: readonly Pick<AccountInfo, 'provider'>[], demo: DemoSlice): DemoSlice & { accountIds: Set<string> } {
  const taken = realProvidersOf(real);
  const accounts = demo.accounts.filter((a) => keepMergedDemoAccount(taken, a));
  const accountIds = new Set(accounts.map((a) => a.id));
  const agents = demo.agents.filter((a) => accountIds.has(a.account));
  const occupied = new Set(agents.map((a) => a.roomId));
  const rooms = demo.rooms.filter((r) => occupied.has(r.id));
  return { accounts, agents, rooms, accountIds };
}

export function isKeptDemoFeed(item: Pick<FeedItem, 'account'>, accountIds: Set<string>): boolean {
  return !item.account || accountIds.has(item.account);
}

export function isKeptDemoNotice(n: Notice, demo: DemoSlice, accountIds: Set<string>): boolean {
  if (n.agentId) {
    const agent = demo.agents.find((a) => a.id === n.agentId);
    if (agent) return accountIds.has(agent.account);
  }
  if (n.roomId) {
    const occupants = demo.agents.filter((a) => a.roomId === n.roomId);
    if (occupants.length) return occupants.some((a) => accountIds.has(a.account));
  }
  return true;
}
