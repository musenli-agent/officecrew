// 示例楼房，格式与世界服务器在进入某栋楼时下发的一致（`WorldBuildingDetail`）：仅用于
// 测试和访问演示模式（?mock=1）。只向下读取：这里的任何内容都不会上传到世界，也不会进入
// 楼房数据包（数据包只由 projection.ts 从真实办公室生成）。3 个楼层和 6 个 Claude Code 与 Codex 的 agent：
// 工作中、等待中、盯着一个 shell（在楼房的汇总中算作工作中）和空闲，附带一个子 agent
// 其父 agent 在本楼，另一个的父 agent 已离开。
import { hash32 } from '../hash';
import { flattenAppearance } from './appearance-flat';
import type { WorldAgent, WorldBuildingDetail } from './protocol';

function agent(id: string, name: string, look: 'f' | 'm', kind: WorldAgent['kind'], provider: WorldAgent['provider'], status: WorldAgent['status'], parentId?: string): WorldAgent {
  return { id, kind, ...(parentId ? { parentId } : {}), provider, status, look, name, parts: flattenAppearance(hash32(id), undefined, look) };
}

/** 内部示例：实时；`discreet` = 隐蔽模式；`away` = 熄灯（暂停）。两种情况楼层都保留。 */
export function sampleBuildingDetail(mode: 'live' | 'discreet' | 'away' = 'live'): WorldBuildingDetail {
  const live = mode === 'live';
  const floors: WorldBuildingDetail['floors'] = [
    {
      id: 'f_0a1b2c3d4e',
      label: 'ipe',
      agents: [agent('a_1f2e3d4c', 'Marina', 'f', 'main', 'claude', 'working'), agent('a_2a3b4c5d', 'Rafael', 'm', 'sub', 'claude', 'working', 'a_1f2e3d4c')],
    },
    {
      id: 'f_1b2c3d4e5f',
      label: 'jade',
      agents: [agent('a_3c4d5e6f', 'Beatriz', 'f', 'main', 'codex', 'waiting'), agent('a_4d5e6f70', 'Thiago', 'm', 'sub', 'codex', 'shell')],
    },
    {
      id: 'f_2c3d4e5f60',
      label: 'aurora',
      agents: [agent('a_5e6f7081', 'Larissa', 'f', 'main', 'claude', 'idle'), agent('a_6f708192', 'Gustavo', 'm', 'main', 'codex', 'idle')],
    },
  ].map((f) => (live ? f : { ...f, agents: [] }));
  return {
    building: {
      id: 'o_7a8b9c0d1e2f',
      lot: { district: 'centro', x: 3, y: 5 },
      owner: { id: 'o_7a8b9c0d1e2f', name: 'Helena', country: 'BR' },
      state: mode === 'away' ? 'away' : 'online',
      theme: 'none',
      floors: floors.length,
      ...(live ? { agents: { total: 6, working: 3, waiting: 1, idle: 2 } } : {}),
      ...(mode === 'discreet' ? { discreet: true } : {}),
      rev: 12,
      likes: 3,
      sinceMonth: '2026-10',
    },
    floors,
    visitors: 1,
  };
}
