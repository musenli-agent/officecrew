// 仓库自身的 Claude Code 插件（.claude-plugin/marketplace.json + mod/）：版本与
// package.json 对齐，且结构是 Claude Code 能加载的。mod 本身的行为由
// Claude Code 测试（mod/officecrew 和 mod/officecrew-mensagens 中的 `claude plugin test`）；这里放的是
// vitest 在没有 Claude Code 时也能检查的内容：文件、版本、真正运行的插件权限 hook。
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hookCommand, hookEntry, STATUS_MESSAGE } from '../../scripts/hooks-install';
import { MAX_TIMEOUT_MS } from '../permissions/registry';
import { posixShell } from './fixtures';

const ROOT = resolve(__dirname, '../..');
const SH = posixShell();
const PLUGINS = ['officecrew', 'officecrew-permissoes', 'officecrew-mensagens'];

type Rec = Record<string, unknown>;

function json(path: string): Rec {
  return JSON.parse(readFileSync(join(ROOT, path), 'utf8')) as Rec;
}

const pkg = json('package.json');
const market = json('.claude-plugin/marketplace.json');
const entries = (market.plugins as Rec[]) ?? [];

/** 插件 hooks.json 中的 settings hooks：按事件分组的 {matcher, hooks:[{type, command, ...}]}。 */
function settingsHooks(file: Rec): Array<{ event: string; matcher: unknown; hook: Rec }> {
  const out: Array<{ event: string; matcher: unknown; hook: Rec }> = [];
  for (const [event, groups] of Object.entries((file.hooks as Rec | undefined) ?? {})) {
    for (const g of groups as Rec[]) for (const hook of g.hooks as Rec[]) out.push({ event, matcher: g.matcher, hook });
  }
  return out;
}

/** 文件中 `import ... from '...'`、`import '...'` 和 `export ... from '...'` 的说明符。 */
function importsOf(path: string): string[] {
  const src = readFileSync(path, 'utf8');
  const imports = [...src.matchAll(/^\s*import\s+(?:[^'";]*?\s*from\s*)?['"]([^'"]+)['"]/gm)];
  const reexports = [...src.matchAll(/^\s*export\s+[^'";]*?\s*from\s*['"]([^'"]+)['"]/gm)];
  return [...imports, ...reexports].map((m) => m[1]);
}

describe('marketplace e plugins do Claude Code', () => {
  it('plugins e marketplace usam o author do package.json', () => {
    expect(pkg.author).toEqual({ name: 'musenli', url: 'https://github.com/musenli-agent' });
    expect(market.owner).toEqual(pkg.author);
    for (const name of PLUGINS) {
      expect(json(`mod/${name}/.claude-plugin/plugin.json`).author, name).toEqual(pkg.author);
    }
  });

  it('versões do marketplace e dos plugin.json = versão do package.json', () => {
    expect(typeof pkg.version).toBe('string');
    expect(market.version).toBe(pkg.version);
    for (const name of PLUGINS) {
      expect(json(`mod/${name}/.claude-plugin/plugin.json`).version, name).toBe(pkg.version);
      const entry = entries.find((e) => e.name === name);
      if (entry?.version !== undefined) expect(entry.version, `entrada ${name}`).toBe(pkg.version);
    }
  });

  it('marketplace "officecrew" com os três plugins, cada um numa pasta que existe e com o mesmo nome', () => {
    expect(market.name).toBe('officecrew');
    expect(entries.map((e) => e.name)).toEqual(PLUGINS);
    for (const e of entries) {
      const source = String(e.source);
      expect(source.startsWith('./'), source).toBe(true);
      expect(source).not.toContain('..');
      const dir = join(ROOT, source);
      expect(statSync(dir).isDirectory(), source).toBe(true);
      expect(json(join(source, '.claude-plugin/plugin.json')).name).toBe(e.name);
      expect(existsSync(join(dir, 'hooks', 'hooks.json')), `${source}/hooks/hooks.json`).toBe(true);
    }
  });

  it('hooks.json: os módulos dos mods e o script do hook de permissão existem', () => {
    for (const e of entries) {
      const dir = join(ROOT, String(e.source));
      const hooksJson = join(dir, 'hooks', 'hooks.json');
      const file = JSON.parse(readFileSync(hooksJson, 'utf8')) as Rec;
      for (const m of (file.modules as string[] | undefined) ?? []) {
        expect(m.startsWith('./'), m).toBe(true);
        expect(existsSync(resolve(dirname(hooksJson), m)), m).toBe(true);
      }
      for (const { hook } of settingsHooks(file)) {
        const path = /\$\{CLAUDE_PLUGIN_ROOT\}(\/[^"'\s]+)/.exec(String(hook.command))?.[1];
        expect(path, String(hook.command)).toBeDefined();
        expect(existsSync(join(dir, path!)), path).toBe(true);
      }
    }
    expect(json('mod/officecrew/hooks/hooks.json').modules).toEqual(['./register.ts']);
    expect(json('mod/officecrew-mensagens/hooks/hooks.json').modules).toEqual(['./register.ts']);
  });

  it('os mods só importam arquivos deles mesmos e tipos de "claude-code" (regra do Claude Code)', () => {
    for (const mod of ['officecrew', 'officecrew-mensagens']) {
      for (const spec of importsOf(join(ROOT, `mod/${mod}/hooks/register.ts`))) {
        expect(spec === 'claude-code' || spec.startsWith('./') || spec.startsWith('../'), `${mod}: ${spec}`).toBe(true);
      }
    }
  });
});

describe('plugin officecrew-permissoes', () => {
  const dir = join(ROOT, 'mod/officecrew-permissoes');
  const hooks = settingsHooks(json('mod/officecrew-permissoes/hooks/hooks.json'));

  // 在插件中，等待时间来自环境（OFFICECREW_PERMISSION_TIMEOUT），而不是命令：Claude Code 的超时
  // 必须能容纳 hook 接受的最长等待，否则它会提前杀掉 hook（以前是 330 秒，5 分钟就被截断；现在等待最长 24 小时）。
  it('o mesmo hook do instalador: PermissionRequest, matcher "*", mensagem igual e tempo limite que cabe a espera máxima', () => {
    const installed = hookEntry(hookCommand('node', '/x/permission-hook.mjs', { port: 8181, timeoutS: MAX_TIMEOUT_MS / 1000 }), { port: 8181, timeoutS: MAX_TIMEOUT_MS / 1000 });
    expect(hooks).toHaveLength(1);
    expect(hooks[0]).toEqual({
      event: 'PermissionRequest',
      matcher: '*',
      hook: { type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/permission-hook.mjs"', timeout: installed.timeout, statusMessage: STATUS_MESSAGE },
    });
  });

  it('o script é Node puro (só node:*): o Claude Code copia sozinha a pasta do plugin para o cache', () => {
    const specs = importsOf(join(dir, 'hooks/permission-hook.mjs'));
    expect(specs.length).toBeGreaterThan(0);
    for (const spec of specs) expect(spec.startsWith('node:'), spec).toBe(true);
  });

  it.skipIf(!SH)('o comando do plugin roda de verdade: com o OfficeCrew fora do ar, sai rápido e sem decisão', () => {
    const input = JSON.stringify({ session_id: 's', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' } });
    const t0 = Date.now();
    // Claude Code 会在命令中替换 ${CLAUDE_PLUGIN_ROOT} 并同时导出它；sh 从环境展开的效果相同。
    const r = spawnSync(SH!, ['-c', String(hooks[0]?.hook.command)], {
      input,
      encoding: 'utf8',
      env: { PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}`, CLAUDE_PLUGIN_ROOT: dir, OFFICECREW_PORT: '1' },
      timeout: 10_000,
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
    expect(Date.now() - t0).toBeLessThan(5_000);
  });

  it('o caminho antigo (scripts/permission-hook.mjs, das instalações até a 0.2) continua funcionando como atalho', () => {
    const input = JSON.stringify({ session_id: 's', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' } });
    const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'permission-hook.mjs')], {
      input,
      encoding: 'utf8',
      // 开启 debug 时脚本会把做过的事写到 stderr：证明新脚本的 main 运行了。
      env: { PATH: process.env.PATH ?? '', OFFICECREW_PORT: '1', OFFICECREW_HOOK_DEBUG: '1' },
      timeout: 10_000,
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(/officecrew/i);
  });
});
