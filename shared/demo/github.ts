// 演示模式中虚构的 GitHub 事件：时不时有人打开或合入一个 PR、
// 发布一个 release，或者看到 CI 失败（随后又通过），好让房间的庆祝和警报
// 出现在截图里，而不用任何真实数据。
import type { GitHubEvent } from '../github';
import { tr } from '../i18n';

const WORKFLOWS = ['CI', 'build-test', tr('Testes'), tr('Lint e tipos'), 'Deploy'];

/**
 * 随机抽一个事件。`alarm` = 该房间的 CI 已经是红色：此时大多数情况下下一个
 * 事件就是修复（CI 变绿）。`pr` = 下一个虚构 PR 的编号。
 */
export function demoGitHubEvent(rng: () => number, opts: { branch?: string; alarm: boolean; pr: number }): GitHubEvent {
  const branch = opts.branch ?? 'main';
  const workflow = WORKFLOWS[Math.floor(rng() * WORKFLOWS.length)];
  if (opts.alarm && rng() < 0.75) return { kind: 'ci_passed', branch, workflow };
  const r = rng();
  if (r < 0.32) return { kind: 'pr_opened', number: opts.pr };
  if (r < 0.58) return { kind: 'pr_merged', number: Math.max(1, opts.pr - 1 - Math.floor(rng() * 3)) };
  if (r < 0.84) return { kind: 'ci_failed', branch, workflow };
  if (r < 0.92) return { kind: 'ci_passed', branch, workflow };
  return { kind: 'release', tag: `v${1 + Math.floor(rng() * 3)}.${Math.floor(rng() * 10)}.${Math.floor(rng() * 10)}` };
}
