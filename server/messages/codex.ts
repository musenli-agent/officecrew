// 通过办公室转发给 Codex 会话的消息：`codex queue --thread <threadId> --message <texto>` 会把
// 消息放入该 thread 的队列（会话空闲时才会入队；thread 的宿主每约 10 秒查询一次队列；
// 由它触发的 turn 带有 turn_trigger "queue"）。命令必须在 Mac（宿主机）上运行，并带上该账号的 CODEX_HOME：
// - Node 模式：由服务器自己执行该命令（二进制为 OFFICECREW_CODEX_BIN 或 PATH 中的 `codex`）；
// - Docker：宿主机上的辅助程序（scripts/codex-bridge.ts，npm run codex:bridge）在
//   POST /api/codex/bridge/poll 取消息，执行同一命令，并在 POST /api/codex/bridge/ack 确认。
// 不经 shell（execFile），带超时，且绝不使用 -c、--enable、--disable 或 --no-daemon（它们会改动配置或
// 会话的服务端）。返回 0（"Queued message <id> for thread <thread>."）表示已入队——即使当前没有
// 人打开该 thread；其他返回值表示失败，stderr 的第一行说明原因（"Error: ... no rollout
// found for thread id ..."）。若 Codex 的共享服务（daemon）未运行，命令自身会把它拉起。
// 纯 Node、无依赖：宿主机的辅助程序（通过 tsx）也会导入本文件。
import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { tr } from '../../shared/i18n';

/** 一次 `codex queue` 的超时时间。 */
export const QUEUE_TIMEOUT_MS = 20_000;
/** Codex 的 thread id（UUID；`codex queue --thread` 也接受名称，但 OfficeCrew 只发送 id）。 */
export const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ERROR_MAX = 300;

export interface CodexQueueJob {
  /** 账号的 CODEX_HOME 目录（宿主机路径）。 */
  codexHome: string;
  /** thread 的 id（Codex 代理的 AgentInfo.sessionId）。 */
  thread: string;
  /** 按原样输入的文字。 */
  text: string;
}

export type CodexQueueResult = { ok: true } | { ok: false; error: string };
export type CodexQueueRunner = (job: CodexQueueJob) => Promise<CodexQueueResult>;

function canExecute(p: string): boolean {
  try {
    accessSync(p, constants.X_OK);
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * PATH 中的二进制名。在 Windows 上只用 `codex.exe`：无扩展名的 `codex` 和 npm 放在旁边的
 * `codex.cmd` 都是脚本，execFile（不经 shell）无法执行它们。
 */
export const CODEX_BIN_NAME = process.platform === 'win32' ? 'codex.exe' : 'codex';

/** Codex 二进制：OFFICECREW_CODEX_BIN（可执行文件的路径）或 PATH 中的 `codex`。undefined = 未找到。 */
export function findCodexBin(env: NodeJS.ProcessEnv, isExecutable: (p: string) => boolean = canExecute): string | undefined {
  const explicit = env.OFFICECREW_CODEX_BIN?.trim();
  if (explicit) return isExecutable(explicit) ? explicit : undefined;
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const p = join(dir, CODEX_BIN_NAME);
    if (isExecutable(p)) return p;
  }
  return undefined;
}

/** `codex queue` 的参数（用 "="：以 "-" 开头的文字永远不会被当成选项）。 */
export function queueArgs(thread: string, text: string): string[] {
  return ['queue', `--thread=${thread}`, `--message=${text}`];
}

/** 第一行非空内容（Codex 把错误写成 "Error: ..."），并做截断。 */
export function firstLine(s: string | undefined): string | undefined {
  const line = (s ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  if (!line) return undefined;
  return line.length > ERROR_MAX ? `${line.slice(0, ERROR_MAX - 1)}…` : line;
}

/** 用给定二进制运行 `codex queue`。永不 reject：失败返回 `{ok: false, error}`。 */
export function createCodexQueueRunner(bin: string, opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): CodexQueueRunner {
  const timeoutMs = opts.timeoutMs ?? QUEUE_TIMEOUT_MS;
  return (job) =>
    new Promise<CodexQueueResult>((done) => {
      if (!THREAD_ID.test(job.thread)) return done({ ok: false, error: tr('id de thread do Codex inválido') });
      if (!isAbsolute(job.codexHome)) return done({ ok: false, error: tr('pasta da conta do Codex inválida') });
      const env = { ...(opts.env ?? process.env), CODEX_HOME: job.codexHome };
      try {
        execFile(bin, queueArgs(job.thread, job.text), { env, timeout: timeoutMs, maxBuffer: 256 * 1024, windowsHide: true, encoding: 'utf8' }, (err, _stdout, stderr) => {
          if (!err) return done({ ok: true });
          const e = err as NodeJS.ErrnoException & { killed?: boolean };
          if (e.killed) return done({ ok: false, error: tr('o codex queue não respondeu em {0} s (a mensagem pode ter entrado na fila mesmo assim)', [Math.round(timeoutMs / 1_000)]) });
          if (e.code === 'ENOENT' || e.code === 'EACCES') return done({ ok: false, error: tr('não consegui rodar o Codex ({0})', [bin]) });
          done({ ok: false, error: firstLine(stderr) ?? tr('o codex queue falhou (código {0})', [String(e.code ?? '?')]) });
        });
      } catch {
        // 无法传给进程的参数（例如文字中含有 NUL 字符）。
        done({ ok: false, error: tr('a mensagem tem caracteres que não dá para mandar ao Codex') });
      }
    });
}
