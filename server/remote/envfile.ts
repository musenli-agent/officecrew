// 编辑项目的 .env 而不破坏其余内容：只替换（或删除）指定的键，保留注释和顺序。

/** `set[k] = 值` 写入/替换；`null` 删除。重复的键合并为一个（保留第一个位置）。 */
export function updateEnv(content: string, set: Record<string, string | null>): string {
  const lines = content.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of lines) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    const key = m?.[1];
    if (!key || !(key in set)) {
      out.push(line);
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    const value = set[key];
    if (value !== null) out.push(`${key}=${value}`);
  }
  for (const [key, value] of Object.entries(set)) {
    if (!seen.has(key) && value !== null) out.push(`${key}=${value}`);
  }
  return out.length ? `${out.join('\n')}\n` : '';
}

/** .env 中某个键的值（第一次出现），去掉引号。 */
export function readEnvValue(content: string, key: string): string | undefined {
  for (const line of content.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (m?.[1] === key) return m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return undefined;
}

/** 把名字加入逗号分隔的列表（OFFICECREW_ALLOWED_HOSTS），不重复。 */
export function addToList(current: string | undefined, ...names: string[]): string {
  const list = (current ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const n of names) if (n && !list.includes(n)) list.push(n);
  return list.join(',');
}
