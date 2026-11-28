// 前台的电梯：动画门（状态 0..4），有人进出时会打开。

/** 门的速度：每秒推进的状态数（0 -> 4 约 0.45 秒）。 */
const DOOR_SPEED = 9;
/** 最后一次使用后门保持打开的时间。 */
const HOLD_MS = 650;
/** 同一部电梯里两人出来的间隔。 */
export const ELEVATOR_STAGGER_MS = 520;

export class Elevator {
  /** 门的连续开度，0（关）.. 4（开）。 */
  door = 0;
  private holdUntil = 0;
  private users = new Set<string>();
  /** 下一个人可以出现的时刻（到达队列）。 */
  nextAppearAt = 0;

  constructor(
    readonly index: number,
    readonly spotId: string,
  ) {}

  request(id: string): void {
    this.users.add(id);
  }

  release(id: string, now: number): void {
    if (this.users.delete(id)) this.holdUntil = Math.max(this.holdUntil, now + HOLD_MS);
  }

  get load(): number {
    return this.users.size;
  }

  get isOpen(): boolean {
    return this.door >= 3.95;
  }

  get state(): number {
    return Math.max(0, Math.min(4, Math.round(this.door)));
  }

  update(dt: number, now: number): void {
    const want = this.users.size > 0 || now < this.holdUntil;
    this.door = Math.max(0, Math.min(4, this.door + (want ? 1 : -1) * DOOR_SPEED * dt));
  }

  /** 为在电梯内出现预留一个时刻（把同时到达错开）。 */
  reserveAppear(now: number): number {
    const at = Math.max(now, this.nextAppearAt);
    this.nextAppearAt = at + ELEVATOR_STAGGER_MS;
    return at;
  }

  reset(): void {
    this.users.clear();
    this.door = 0;
    this.holdUntil = 0;
    this.nextAppearAt = 0;
  }
}
