// 用于消息测试的假 Codex 二进制：模仿 `codex queue`（0.162）的真实输出，并把每次
// 调用（参数和 CODEX_HOME）记到一个文件。绝不调用真正的 Codex。
// - 以 0199aaaa 开头的 thread：stderr 输出 "Error: ... no rollout found for thread id ..."，返回 1；
// - 以 0199bbbb 开头的 thread：耗时 10 秒（触发超时）；
// - 被禁止的选项（-c、--enable、--disable、--no-daemon）或缺少参数：返回 2；
// - 其他：stdout 输出 "Queued message <id> for thread <thread>."，返回 0。
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CODEX_BIN_NAME } from '../messages/codex';

/**
 * 假二进制能在这里运行吗？它是一个带 shebang 的脚本，而在 Windows 上 execFile（不带 shell）只能运行 .exe：那里
 * 执行它的测试会被跳过（按名称查找仍然有测试）。
 */
export const FAKE_CODEX_RUNS = process.platform !== 'win32';

const SCRIPT = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (process.env.FAKE_CODEX_LOG) fs.appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify({ args, codexHome: process.env.CODEX_HOME }) + '\\n');
const thread = (args.find((a) => a.startsWith('--thread=')) || '').slice('--thread='.length);
const message = args.find((a) => a.startsWith('--message='));
if (args[0] !== 'queue' || args.some((a) => /^(-c|--config|--enable|--disable|--no-daemon)/.test(a))) {
  process.stderr.write("error: unexpected argument found\\n\\nUsage: codex queue --thread <THREAD> --message <TEXT>\\n");
  process.exit(2);
} else if (!thread || message === undefined) {
  process.stderr.write('error: the following required arguments were not provided:\\n  --thread <THREAD>\\n');
  process.exit(2);
} else if (thread.startsWith('0199aaaa')) {
  process.stderr.write('Error: failed to queue session message: thread/queue/add failed: failed to read thread: invalid thread-store request: no rollout found for thread id ' + thread + ' (code -32603)\\n');
  process.exit(1);
} else if (thread.startsWith('0199bbbb')) {
  setTimeout(() => process.stdout.write('tarde demais\\n'), 10000);
} else {
  process.stdout.write('Queued message 01a11fb4-27d1-7450-947c-e3c97aa47303 for thread ' + thread + '.\\n');
}
`;

/** 把假二进制写成 <dir>/codex（在 Windows 上是 codex.exe：查找所用的名称）并返回路径。 */
export function writeFakeCodex(dir: string): string {
  const bin = join(dir, CODEX_BIN_NAME);
  writeFileSync(bin, SCRIPT);
  chmodSync(bin, 0o755);
  return bin;
}

/** 假二进制记录的调用。 */
export function fakeCodexCalls(log: string): Array<{ args: string[]; codexHome?: string }> {
  if (!existsSync(log)) return [];
  return readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { args: string[]; codexHome?: string });
}
