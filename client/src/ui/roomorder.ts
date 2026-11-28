// 用户在侧边列表中拖动房间标题决定房间顺序，按房间 id（项目文件夹）保存在浏览器中。
// 不在已保存顺序中的房间排到末尾，保持原顺序。
const ORDER_KEY = 'officecrew.rooms.order';
/** 记住的房间（列表中最新的那些）。 */
const MAX_ROOMS = 100;

export function orderRooms<T>(items: readonly T[], idOf: (item: T) => string): T[] {
  const saved = loadOrder();
  if (!saved.length) return items.slice();
  const rank = new Map(saved.map((id, i) => [id, i]));
  return items
    .map((item, i) => ({ item, i, r: rank.get(idOf(item)) }))
    .sort((x, y) => (x.r ?? Infinity) - (y.r ?? Infinity) || x.i - y.i)
    .map((x) => x.item);
}

/** 把房间 `from` 放到列表 `shown`（按显示顺序的 id）中 `to` 的前面（或后面）并保存。 */
export function moveRoom(shown: readonly string[], from: string, to: string, after: boolean): boolean {
  if (from === to || !shown.includes(from) || !shown.includes(to)) return false;
  const rest = shown.filter((id) => id !== from);
  rest.splice(rest.indexOf(to) + (after ? 1 : 0), 0, from);
  // 已保存但当前不在列表中的房间（已关闭或被过滤）保持相对顺序排在末尾
  const old = loadOrder().filter((id) => !rest.includes(id));
  saveOrder([...rest, ...old].slice(0, MAX_ROOMS));
  return true;
}

function loadOrder(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(ORDER_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function saveOrder(ids: string[]): void {
  try {
    localStorage.setItem(ORDER_KEY, JSON.stringify(ids));
  } catch {
    // 没有存储：顺序只保留到刷新为止
  }
}
