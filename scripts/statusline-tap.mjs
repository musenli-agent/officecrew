#!/usr/bin/env node
// OfficeCrew 的 statusline tap：在不读取凭证的前提下采集套餐用量（5 小时与每周）。
//
// Claude Code 会通过 stdin 向 statusline 命令发送一个包含 `rate_limits` 的 JSON
//（{five_hour:{used_percentage, resets_at}, seven_day:{...}}，resets_at 以秒为单位）。本脚本
// 位于原 statusline 的“前面”：
//
//   node /caminho/do/officecrew/scripts/statusline-tap.mjs -- <statusline 的原始命令>
//
// 1. 读取全部 stdin；
// 2. 如果有 rate_limits，写入 <OFFICECREW_USAGE_DIR 或 ~/.officecrew/usage>/<账户目录>.json，
//    其中“只”包含 {accountId, configDir, fetchedAt, five_hour, seven_day}（出于隐私，不含 stdin 的其他内容）；
// 3. 用“相同”的 stdin 运行原始命令，继承 stdout/stderr，并以它的退出码退出（在 Claude Code 会运行它的那个
//    shell 中：见 originalShell）。
//    没有原始命令时不输出任何内容。
//
// 规则：纯 Node 且无依赖；采集过程中的任何失败都静默忽略 ——
// statusline 绝不能因为 OfficeCrew 而崩溃或变慢。自动安装
//（会备份 settings.json）：npm run usage:install。
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 与之相同的数值若写入间隔短于此值，就不重复写入。 */
const MIN_REWRITE_MS = 10_000;

/** 原始命令：`--` 之后的所有内容（安装器会给不简单的部分加上单引号）。 */
export function originalCommand(argv) {
  const i = argv.indexOf('--');
  const rest = i >= 0 ? argv.slice(i + 1) : argv;
  return rest.join(' ').trim();
}

/** 账户的配置目录：由 transcript_path（"/projects/" 之前的部分）、CLAUDE_CONFIG_DIR 或 ~/.claude 得出。 */
export function configDirOf(input, env = process.env, home = env.HOME || homedir()) {
  const tp = typeof input?.transcript_path === 'string' ? input.transcript_path : '';
  const at = tp.lastIndexOf('/projects/');
  if (at > 0) return resolve(tp.slice(0, at));
  const fromEnv = (env.CLAUDE_CONFIG_DIR ?? '').split(',')[0].trim();
  if (fromEnv) return resolve(fromEnv.replace(/^~(?=\/|$)/, home));
  return join(home, '.claude');
}

function percent(w) {
  if (!w || typeof w !== 'object') return undefined;
  const raw = w.used_percentage ?? w.utilization ?? w.used_percent;
  const n = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : undefined;
}

function windowOf(w) {
  const utilization = percent(w);
  if (utilization === undefined) return undefined;
  const r = w.resets_at;
  const resets = typeof r === 'number' && Number.isFinite(r) ? r : typeof r === 'string' && r.trim() ? r.trim() : undefined;
  return resets === undefined ? { utilization } : { utilization, resets_at: resets };
}

/** 要写入的记录（若 JSON 中没有可用的 rate_limits 则为 undefined）。 */
export function usageRecord(input, now, env = process.env, home = env.HOME || homedir()) {
  const rl = input && typeof input === 'object' ? input.rate_limits : undefined;
  if (!rl || typeof rl !== 'object') return undefined;
  const five = windowOf(rl.five_hour);
  const week = windowOf(rl.seven_day);
  if (!five && !week) return undefined;
  const configDir = configDirOf(input, env, home);
  const rec = { accountId: basename(configDir), configDir, fetchedAt: now };
  if (five) rec.five_hour = five;
  if (week) rec.seven_day = week;
  return rec;
}

export function usageDirOf(env = process.env, home = env.HOME || homedir()) {
  const d = (env.OFFICECREW_USAGE_DIR ?? '').trim();
  return d ? resolve(d.replace(/^~(?=\/|$)/, home)) : join(home, '.officecrew', 'usage');
}

/** 原子写入（tmp + rename，权限 600）。当无需改动时返回 false。 */
export function writeUsage(rec, dir, now) {
  const file = join(dir, `${rec.accountId}.json`);
  try {
    const prev = JSON.parse(readFileSync(file, 'utf8'));
    const same =
      JSON.stringify([prev.configDir, prev.five_hour, prev.seven_day]) === JSON.stringify([rec.configDir, rec.five_hour, rec.seven_day]);
    if (same && typeof prev.fetchedAt === 'number' && now - prev.fetchedAt >= 0 && now - prev.fetchedAt < MIN_REWRITE_MS) return false;
  } catch {
    // 第一条记录（或无法解析）：写入
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(rec)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  return true;
}

function isFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * 原始命令所用的 shell：与 Claude Code 运行 statusline 的同一个。非 Windows 上是 /bin/sh。在 Windows 上是
 * Git Bash（CLAUDE_CODE_GIT_BASH_PATH，或 PATH 中 git.exe 安装目录下的 bin\bash.exe；绝不用 PATH 里的 `bash`，
 * 那可能是 WSL 的）；若没有，则用 Node 的默认值（cmd.exe）。
 */
export function originalShell(env = process.env) {
  if (process.platform !== 'win32') return true;
  const explicit = (env.CLAUDE_CODE_GIT_BASH_PATH ?? '').trim();
  if (explicit && isFile(explicit)) return explicit;
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir || !isAbsolute(dir) || !isFile(join(dir, 'git.exe'))) continue;
    // git.exe 在 <Git>\cmd（Windows PATH 中的那个）或 <Git>\mingw64\bin（Git Bash PATH 中的那个）。
    const bash = [resolve(dir, '..', 'bin', 'bash.exe'), resolve(dir, '..', '..', 'bin', 'bash.exe')].find(isFile);
    if (bash) return bash;
  }
  return true;
}

/** 采集：从不抛出。 */
export function tap(stdinText, env = process.env, now = Date.now()) {
  try {
    if (!stdinText || !stdinText.includes('rate_limits')) return false;
    const rec = usageRecord(JSON.parse(stdinText), now, env);
    return rec ? writeUsage(rec, usageDirOf(env), now) : false;
  } catch {
    return false;
  }
}

async function readStdin() {
  if (process.stdin.isTTY) return Buffer.alloc(0);
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks);
}

async function main() {
  let input = Buffer.alloc(0);
  try {
    input = await readStdin();
  } catch {
    // stdin 不可读：只用原始命令继续
  }
  const command = originalCommand(process.argv.slice(2));
  if (!command) {
    tap(input.toString('utf8'));
    return;
  }
  // 原始命令先启动（采集在它运行的同时进行）：不额外增加延迟。
  let child;
  try {
    child = spawn(command, { shell: originalShell(), stdio: ['pipe', 'inherit', 'inherit'] });
  } catch {
    tap(input.toString('utf8'));
    process.exitCode = 127;
    return;
  }
  const done = new Promise((ok) => {
    child.on('error', () => ok(127));
    child.on('close', (code, signal) => ok(code ?? (signal ? 1 : 0)));
  });
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => child.kill(sig));
  child.stdin.on('error', () => {}); // 命令可能不读 stdin 就退出（EPIPE）
  child.stdin.end(input);
  tap(input.toString('utf8'));
  process.exitCode = await done;
}

/** 被直接调用（而不是由测试 import）？比较真实路径（仓库可能是符号链接）。 */
function isMain() {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  main().catch(() => {
    process.exitCode = process.exitCode || 1;
  });
}
