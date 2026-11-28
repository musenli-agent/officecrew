// 音频板：所有声音共用一个 AudioContext（只在用户手势之后创建，符合
// 自动播放策略的要求）、带限幅器的主音量，以及决定播放什么的声音调度器。
import { SoundScheduler, type SoundKind, type SoundSettings } from './scheduler';
import { makeNoise, playVoice } from './synth';

export class SoundBoard {
  readonly scheduler = new SoundScheduler();
  private ac: AudioContext | null = null;
  private out: AudioNode | null = null;
  private noise: AudioBuffer | null = null;
  private enabled = false;

  configure(enabled: boolean, settings: SoundSettings): void {
    this.enabled = enabled;
    this.scheduler.configure(enabled, settings);
  }

  /**
      * 必须在用户手势（点击/按键）中调用，浏览器才会放出音频权限。
      * 音频就绪（或确认无法放出）时 resolve。
      */
  unlock(): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    try {
      if (!this.ac) {
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return Promise.resolve();
        const ac = new Ctor();
        // 柔和限幅器：多个声音同时播放也不会爆音
        const comp = ac.createDynamicsCompressor();
        comp.threshold.value = -18;
        comp.knee.value = 12;
        comp.ratio.value = 6;
        comp.connect(ac.destination);
        this.ac = ac;
        this.out = comp;
        this.noise = makeNoise(ac);
      }
      if (this.ac.state === 'suspended') return this.ac.resume().catch(() => undefined);
    } catch {
      this.ac = null;
      this.out = null;
    }
    return Promise.resolve();
  }

  /** 若偏好设置和各项限制允许，则播放 `kind`。返回是否播放了。 */
  play(kind: SoundKind, opts: { gain?: number; pan?: number; count?: number } = {}): boolean {
    const ac = this.ac;
    if (!ac || !this.out || ac.state !== 'running') return false;
    const hidden = typeof document !== 'undefined' && document.hidden;
    const gain = this.scheduler.decide(kind, performance.now(), { hidden, gain: opts.gain });
    if (gain === null) return false;
    try {
      playVoice(ac, this.out, kind, ac.currentTime + 0.01, { gain, pan: opts.pan, count: opts.count, rng: Math.random, noise: this.noise });
      return true;
    } catch {
      return false;
    }
  }
}
