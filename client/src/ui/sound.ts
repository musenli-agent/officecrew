// 界面音效（可选开启）：把音效台接到偏好设置上，播放世界建议的环境音
//（键盘、电梯、轮子），并在用户首次操作时解锁音频。
import { SoundBoard } from '../audio/board';
import type { SoundKind } from '../audio/scheduler';
import type { UiComponent, UiContext } from './context';

export class SoundControl implements UiComponent {
  readonly board = new SoundBoard();
  private previewAt = 0;

  constructor(private ctx: UiContext) {
    this.sync();
    ctx.world.onSound?.((cue) => this.board.play(cue.kind, cue));
    // 浏览器只有在用户操作之后才会解锁音频。
    const unlock = () => {
      if (this.ctx.prefs.sound) void this.board.unlock();
    };
    addEventListener('pointerdown', unlock, { passive: true });
    addEventListener('keydown', unlock);
  }

  render(): void {
    this.sync();
  }

  /** 应用当前偏好设置（总开关、音量、分类）。 */
  sync(): void {
    this.board.configure(this.ctx.prefs.sound, this.ctx.prefs.sounds);
  }

  /** 调整设置时试听（由点击触发：可解锁音频）。 */
  preview(kind: SoundKind = 'pop'): void {
    this.sync();
    const now = performance.now();
    const ready = this.board.unlock();
    if (now - this.previewAt < 250) return;
    this.previewAt = now;
    // AudioContext 首次 "resume" 是异步的
    void ready.then(() => this.board.play(kind));
  }
}
