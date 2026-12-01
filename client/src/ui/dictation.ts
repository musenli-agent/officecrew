// 口述：麦克风按钮在浏览器中录音（MediaRecorder），把音频发给 OfficeCrew（POST /api/dictation），
// 返回 Mac 本地 Whisper 转写的文本，语言自动识别（葡萄牙语或英语；见
// server/dictation/whisper.ts）。出现在「新 agent」和消息输入框（抽屉与终端）。麦克风只在
// 安全页面（HTTPS 或 localhost）可用：其他情况下按钮消失。
import { tr } from '../../../shared/i18n';
import { h, setText } from './dom';
import { ICONS } from './icons';

export const MAX_RECORD_MS = 180_000;
const POLL_MS = 600;
const WAIT_MS = 150_000;
/** 按优先顺序的格式：iPhone 的 Safari 录制 mp4（AAC）；Chrome 和 Firefox 录制 webm/ogg（Opus）。 */
const MIME_TYPES = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];

/** 口述完成的提示，带识别出的语言（每种语言一整句，便于翻译）。 */
export function dictationDone(lang: string | undefined): string {
  if (lang === 'pt') return tr('葡萄牙语听写完成，请核对文本。');
  if (lang === 'en') return tr('英语听写完成，请核对文本。');
  if (lang === 'es') return tr('西班牙语听写完成，请核对文本。');
  return tr('听写完成，请核对文本。');
}

export interface DictationText {
  text: string;
  lang?: string;
}

type State = 'idle' | 'recording' | 'working';

interface DictationReply {
  id: string;
  status: 'queued' | 'sent' | 'done' | 'failed';
  text?: string;
  lang?: string;
  error?: string;
}

/** 把口述文本按光标位置并入输入框已有内容，并处理好空格/换行。 */
export function insertDictation(value: string, start: number, end: number, text: string): { value: string; caret: number } {
  const t = text.trim();
  if (!t) return { value, caret: end };
  const before = value.slice(0, start);
  const after = value.slice(end);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const trail = after && !/^\s/.test(after) ? ' ' : '';
  const next = `${before}${lead}${t}${trail}${after}`;
  return { value: next, caret: before.length + lead.length + t.length };
}

export function pickMimeType(isSupported: (t: string) => boolean): string | undefined {
  return MIME_TYPES.find((t) => {
    try {
      return isSupported(t);
    } catch {
      return false;
    }
  });
}

export function canRecord(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => fail(new Error(tr('无法读取录音')));
    r.readAsDataURL(blob);
  });
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: 'same-origin', cache: 'no-store', ...init });
  } catch {
    throw new Error(tr('OfficeCrew 未响应'));
  }
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? tr('错误 {0}', [res.status]));
  return body;
}

const AVAILABLE_TTL_MS = 30_000;
let availableCache: { at: number; value: Promise<boolean> } | null = null;

/** 这里能口述吗（浏览器能录音且 Mac 装了 Whisper）？每 30 s 查询一次，在各输入框之间共享。 */
export function dictationAvailable(now = Date.now()): Promise<boolean> {
  if (!canRecord()) return Promise.resolve(false);
  if (availableCache && now - availableCache.at < AVAILABLE_TTL_MS) return availableCache.value;
  const value = api<{ available: boolean }>('/api/dictation').then(
    (r) => r.available === true,
    () => false,
  );
  availableCache = { at: now, value };
  return value;
}

export interface DictationButtonOptions {
  /** 只显示图标（消息输入框）；录音时显示时长。 */
  compact?: boolean;
  /** 开始录音时调用（输入框记住这段口述是给哪个 agent 的）。 */
  onStart?: () => void;
}

export class DictationButton {
  readonly el: HTMLButtonElement;
  private readonly label: HTMLElement;
  private state: State = 'idle';
  private recorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: Blob[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private startedAt = 0;
  private cancelled = false;

  constructor(
    private readonly onText: (t: DictationText) => void,
    private readonly say: (text: string, error?: boolean) => void,
    private readonly opts: DictationButtonOptions = {},
  ) {
    this.label = h('span', { class: 'ui-dictate__label', text: opts.compact ? '' : tr('听写') });
    this.el = h('button', {
      class: `ui-btn ui-dictate${opts.compact ? ' ui-dictate--compact' : ''}`,
      type: 'button',
      attrs: { 'aria-pressed': 'false', 'aria-label': tr('听写'), title: tr('听写（葡萄牙语或英语，自动识别语言）') },
      on: { click: () => void this.toggle() },
    });
    const icon = h('span', { class: 'ui-dictate__icon', attrs: { 'aria-hidden': 'true' } });
    icon.innerHTML = ICONS.mic;
    this.el.append(icon, this.label);
  }

  get busy(): boolean {
    return this.state !== 'idle';
  }

  /** 停止录音且不转写（面板关闭）。 */
  cancel(): void {
    if (this.state !== 'recording') return;
    this.cancelled = true;
    this.stopRecorder();
  }

  private async toggle(): Promise<void> {
    if (this.state === 'recording') return this.stopRecorder();
    if (this.state === 'working') return;
    await this.start();
  }

  private async start(): Promise<void> {
    if (!canRecord()) return this.say(tr('此浏览器无法在这里录音（需 HTTPS）。'), true);
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (err) {
      const denied = (err as DOMException)?.name === 'NotAllowedError';
      return this.say(denied ? tr('没有麦克风权限，请在浏览器设置中允许后重试。') : tr('无法打开麦克风。'), true);
    }
    const mimeType = pickMimeType((t) => MediaRecorder.isTypeSupported(t));
    try {
      this.recorder = new MediaRecorder(this.stream, mimeType ? { mimeType } : undefined);
    } catch {
      this.release();
      return this.say(tr('此浏览器不支持录音。'), true);
    }
    this.chunks = [];
    this.cancelled = false;
    this.recorder.addEventListener('dataavailable', (e) => {
      if (e.data.size) this.chunks.push(e.data);
    });
    this.recorder.addEventListener('stop', () => void this.finish(), { once: true });
    this.recorder.start(1_000);
    this.startedAt = Date.now();
    this.opts.onStart?.();
    this.set('recording');
    this.say(this.opts.compact ? tr('录音中…再次点击麦克风停止。') : tr('录音中…请说葡萄牙语或英语，然后点击停止。'));
    this.timer = setInterval(() => {
      const ms = Date.now() - this.startedAt;
      const s = Math.floor(ms / 1000);
      const clock = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
      setText(this.label, this.opts.compact ? clock : tr('停止{0}', [clock]));
      if (ms >= MAX_RECORD_MS) this.stopRecorder();
    }, 250);
  }

  private stopRecorder(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    try {
      if (this.recorder?.state !== 'inactive') this.recorder?.stop();
    } catch {
      // 已停止
    }
  }

  private release(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }

  private async finish(): Promise<void> {
    const type = this.recorder?.mimeType || this.chunks[0]?.type || 'audio/mp4';
    const blob = new Blob(this.chunks, { type });
    this.chunks = [];
    this.recorder = null;
    this.release();
    if (this.cancelled) {
      this.cancelled = false;
      return this.set('idle');
    }
    if (blob.size < 512) {
      this.set('idle');
      return this.say(tr('没有听到声音，请靠近麦克风重试。'), true);
    }
    this.set('working');
    this.say(tr('正在电脑上转写…'));
    try {
      let r = await api<DictationReply>('/api/dictation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: type.split(';')[0], data: await blobToBase64(blob) }),
      });
      const end = Date.now() + WAIT_MS;
      while ((r.status === 'queued' || r.status === 'sent') && Date.now() < end) {
        await new Promise((ok) => setTimeout(ok, POLL_MS));
        r = await api<DictationReply>(`/api/dictation/${encodeURIComponent(r.id)}`);
      }
      if (r.status !== 'done') throw new Error(r.error || tr('电脑响应超时'));
      if (!r.text?.trim()) this.say(tr('未识别出录音内容，请重试。'), true);
      else {
        this.onText({ text: r.text, lang: r.lang });
        this.say(dictationDone(r.lang));
      }
    } catch (err) {
      this.say(tr('听写失败：{0}', [(err as Error).message]), true);
    } finally {
      this.set('idle');
    }
  }

  private set(state: State): void {
    this.state = state;
    this.el.classList.toggle('is-recording', state === 'recording');
    this.el.classList.toggle('is-working', state === 'working');
    this.el.setAttribute('aria-pressed', String(state === 'recording'));
    this.el.disabled = state === 'working';
    const icon = this.el.querySelector('.ui-dictate__icon');
    if (icon) icon.innerHTML = state === 'recording' ? ICONS.stopRec : ICONS.mic;
    this.el.setAttribute('aria-label', state === 'recording' ? tr('停止听写') : state === 'working' ? tr('正在转写') : tr('听写'));
    if (this.opts.compact) setText(this.label, state === 'recording' ? '0:00' : state === 'working' ? '…' : '');
    else setText(this.label, state === 'recording' ? tr('停止{0}', ['0:00']) : state === 'working' ? tr('正在转写…') : tr('听写'));
  }
}
