// 项目旧名（截至 1.0.0）迁移到 OfficeCrew 的代码。仍需认识旧名的部分都留在这里，
// 等日后没人再来自 1.0 的安装时一次性删掉。
import { existsSync, readdirSync, renameSync, rmdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tr } from '../shared/i18n';

/** 旧名的小写形式：状态目录、plugins、marketplace、项目与 Docker 卷。 */
export const LEGACY_NAME = 'habblaud';
const LEGACY_ENV_PREFIX = 'HABBLAUD_';
const ENV_PREFIX = 'OFFICECREW_';

/** `keys` 中出现的旧名变量（HABBLAUD_*），以及各自对应的新名。 */
export function legacyEnvVars(keys: Iterable<string>): Array<{ from: string; to: string }> {
  const out: Array<{ from: string; to: string }> = [];
  for (const k of keys) {
    if (k.startsWith(LEGACY_ENV_PREFIX)) out.push({ from: k, to: ENV_PREFIX + k.slice(LEGACY_ENV_PREFIX.length) });
  }
  return out.sort((a, b) => a.from.localeCompare(b.from));
}

/** 旧变量的提示（旧变量已不再生效），一个都没有时返回 undefined。 */
export function legacyEnvWarning(keys: Iterable<string>, where = tr('no ambiente')): string | undefined {
  const vars = legacyEnvVars(keys);
  if (!vars.length) return undefined;
  return tr('{0} {1}: {2}. Renomeie para valer de novo.', [vars.length === 1 ? tr('variável do nome antigo ignorada') : tr('variáveis do nome antigo ignoradas'), where, vars.map((v) => `${v.from} → ${v.to}`).join(', ')]);
}

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const isFile = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/** 把 `from` 里缺少的内容搬到 `to`（同名文件夹合并）；两边都有的文件，以较新的为准。 */
function mergeInto(from: string, to: string, moved: string[], rel: string): void {
  for (const name of readdirSync(from)) {
    const src = join(from, name);
    const dst = join(to, name);
    const relName = rel ? `${rel}/${name}` : name;
    if (!existsSync(dst)) {
      renameSync(src, dst);
      moved.push(relName);
    } else if (isDir(src) && isDir(dst)) mergeInto(src, dst, moved, relName);
    else if (isFile(src) && isFile(dst) && statSync(src).mtimeMs > statSync(dst).mtimeMs) {
      // 例如：新目录出现之后，旧的 mod 仍在往旧目录写入用量。
      renameSync(src, dst);
      moved.push(relName);
    }
  }
  try {
    rmdirSync(from);
  } catch {
    // 目标处还剩着已存在的条目：旧文件夹保留，只装着这些条目
  }
}

/**
 * 把旧目录（~/.habblaud）的状态搬到 ~/.officecrew（mod/tap 捕获的用量，以及 Docker 之外的名字、时间线和统计）。
 * 新目录不存在时就是一次 rename；如果它已存在（mod 先前写过用量），则搬运缺少的内容和较新的内容。
 * 返回被移动的条目（空 = 无需处理），且永不抛异常。
 */
export function migrateLegacyStateDir(home: string): { moved: string[]; error?: string } {
  const from = join(home, `.${LEGACY_NAME}`);
  const to = join(home, '.officecrew');
  const moved: string[] = [];
  if (!isDir(from)) return { moved };
  try {
    if (!existsSync(to)) {
      renameSync(from, to);
      moved.push('.');
    } else if (isDir(to)) mergeInto(from, to, moved, '');
    else return { moved, error: tr('{0} existe e não é uma pasta', [to]) };
    return { moved };
  } catch (err) {
    return { moved, error: (err as Error).message };
  }
}

/** 给迁移日志用的一句话（什么都没变时为 undefined）。 */
export function describeStateMigration(r: { moved: string[]; error?: string }): string | undefined {
  if (r.error) return tr('não consegui levar ~/.{0} para ~/.officecrew ({1}); mova a pasta à mão.', [LEGACY_NAME, r.error]);
  if (!r.moved.length) return undefined;
  return r.moved[0] === '.' ? tr('~/.{0} (nome antigo) agora é ~/.officecrew.', [LEGACY_NAME]) : tr('de ~/.{0} (nome antigo) para ~/.officecrew: {1}.', [LEGACY_NAME, r.moved.join(', ')]);
}
