// host 辅助程序（scripts/codex-bridge.ts）轮次的长等待：它不再每半秒问一次，而是
// 用 `?wait=1` 请求，应答就停在这里直到有任务到达（或到 HOST_WAIT_MS）。等待期间
// 辅助程序仍算作在线。

/** 一个轮次最多停在这里等多久任务（之后辅助程序会再问一次）。 */
export const HOST_WAIT_MS = 20_000;

export class HostWait {
  private readonly waiters = new Set<() => void>();
  private seenAt = -Infinity;

  constructor(
    private readonly presenceMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** 辅助程序此刻正在等待，或者最近 `presenceMs` 内出现过。 */
  present(): boolean {
    return this.waiters.size > 0 || this.now() - this.seenAt <= this.presenceMs;
  }

  seen(): void {
    this.seenAt = this.now();
  }

  /** 有任务到达：把等待者全部放行。 */
  wake(): void {
    const list = [...this.waiters];
    this.waiters.clear();
    for (const done of list) done();
  }

  /** 等待 wake()、`ms` 或 `signal`（辅助程序的连接断开）。 */
  wait(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted || ms <= 0) return Promise.resolve();
    return new Promise((ok) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        this.waiters.delete(done);
        this.seen();
        ok();
      };
      const timer = setTimeout(done, ms);
      timer.unref?.();
      signal?.addEventListener('abort', done, { once: true });
      this.waiters.add(done);
    });
  }
}

/**
 * 带等待的轮次：`take` 此刻有内容就直接返回；为空则等任务到达后再试一次。连接在
 * 等待中途断开时，返回空，且不从队列里取走任何内容。
 */
export async function pollWithWait<T>(wait: HostWait, take: () => T[], ms: number, signal?: AbortSignal): Promise<T[]> {
  wait.seen();
  const now = take();
  if (now.length || ms <= 0) return now;
  await wait.wait(ms, signal);
  return signal?.aborted ? [] : take();
}
