// 设置里「显示办公室与员工」：隐藏的房间/员工不出现在画面、侧栏、动态、计数和提醒里。
// 只影响本机界面，不改服务器发给 OfficeCrew World 的数据。
import type { AgentInfo, OfficeSnapshot } from '../../../shared/types';

export interface OfficeVisibility {
  hiddenRooms: readonly string[];
  hiddenAgents: readonly string[];
}

export function isRoomHidden(vis: OfficeVisibility, roomId: string | undefined): boolean {
  return !!roomId && vis.hiddenRooms.includes(roomId);
}

export function isAgentHidden(vis: OfficeVisibility, agent: Pick<AgentInfo, 'id' | 'roomId'>): boolean {
  return vis.hiddenAgents.includes(agent.id) || isRoomHidden(vis, agent.roomId);
}

/** 给画面和计数器用：去掉隐藏的房间与员工。原快照不改。 */
export function filterOfficeSnapshot(snap: OfficeSnapshot, vis: OfficeVisibility): OfficeSnapshot {
  if (!vis.hiddenRooms.length && !vis.hiddenAgents.length) return snap;
  const rooms = new Set(vis.hiddenRooms);
  const agents = new Set(vis.hiddenAgents);
  return {
    ...snap,
    rooms: snap.rooms.filter((r) => !rooms.has(r.id)),
    agents: snap.agents.filter((a) => !rooms.has(a.roomId) && !agents.has(a.id)),
  };
}
