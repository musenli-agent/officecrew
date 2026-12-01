// 用户拖动侧边列表中的行决定每个项目的 agent 顺序：每个项目只有一套顺序，
// 按 Claude Code 会话（而不是进程，进程在恢复会话时会变）保存在浏览器中。
const ORDER_KEY = 'officecrew.tabs.order';
/** 记住的项目（最新的那些）。 */
const MAX_ROOMS = 50;

type OrderMap = Record<string, string[]>;

/** 已保存的顺序优先（按会话）；不在其中的排到末尾，保持原顺序。 */
export function orderAgents<T>(roomId: string, items: readonly T[], sessionOf: (item: T) => string): T[] {
  const saved = loadOrder()[roomId];
  if (!saved?.length) return items.slice();
  const rank = new Map(saved.map((sid, i) => [sid, i]));
  return items
    .map((item, i) => ({ item, i, r: rank.get(sessionOf(item)) }))
    .sort((x, y) => (x.r ?? Infinity) - (y.r ?? Infinity) || x.i - y.i)
    .map((x) => x.item);
}

/** 把 `from` 放到 `items`（已按显示顺序）中 `to` 的前面（或后面），并保存该项目的顺序。 */
export function moveAgent<T>(roomId: string, items: readonly T[], idOf: (item: T) => string, sessionOf: (item: T) => string, from: string, to: string, after: boolean): boolean {
  const moved = items.find((a) => idOf(a) === from);
  const rest = items.filter((a) => idOf(a) !== from);
  const at = rest.findIndex((a) => idOf(a) === to);
  if (!moved || at < 0) return false;
  rest.splice(after ? at + 1 : at, 0, moved);
  saveOrder(roomId, rest.map(sessionOf));
  return true;
}

function loadOrder(): OrderMap {
  try {
    const v = JSON.parse(localStorage.getItem(ORDER_KEY) ?? '{}') as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    // 只接受会话列表：其他格式的值（手工编辑的、别的版本写入的）不能弄坏侧边列表。
    const map: OrderMap = {};
    for (const [room, ids] of Object.entries(v)) {
      if (Array.isArray(ids)) map[room] = ids.filter((x): x is string => typeof x === 'string');
    }
    return map;
  } catch {
    return {};
  }
}

function saveOrder(roomId: string, sessions: string[]): void {
  try {
    const map = loadOrder();
    delete map[roomId];
    map[roomId] = sessions;
    const keys = Object.keys(map);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_ROOMS))) delete map[k];
    localStorage.setItem(ORDER_KEY, JSON.stringify(map));
  } catch {
    // 没有存储：顺序只保留到刷新为止
  }
}
