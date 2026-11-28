// 通过办公室听写（“新建 agent”中的麦克风）：浏览器录制，用 POST /api/dictation 发送音频（JSON
// base64：guard 要求所有 POST 都是 JSON），并轮询 GET /api/dictation/:id 直到文本到达。转写者是
// 本地 Whisper（dictation/whisper.ts）：
// - Node 模式：服务器本身，前提是找到了 whisper-cli、ffmpeg 和模型；
// - Docker：主机辅助程序（scripts/codex-bridge.ts）在 POST /api/host/dictation/poll 取，并在
//   POST /api/host/dictation/ack 返回文本。它只在有 Whisper 时才会取，所以“可用” = 辅助程序最近出现过。
// 音频只留在内存中，一旦交付就消失；文本则保留到被读取（或 5 分钟）。
import { randomUUID } from 'node:crypto';
import { tr } from '../../shared/i18n';
import { HostWait, pollWithWait } from '../host-wait';
import type { Transcriber } from './whisper';

/** 最长约 3 分钟的音频（手机录制 AAC/Opus，每分钟远小于此）。 */
export const AUDIO_MAX_BYTES = 12 * 1024 * 1024;
export const AUDIO_BODY_MAX = Math.ceil((AUDIO_MAX_BYTES * 4) / 3) + 16 * 1024;
export const HOST_PRESENCE_MS = 10_000;
const QUEUED_TIMEOUT_MS = 30_000;
const SENT_TIMEOUT_MS = 150_000;
const KEEP_MS = 5 * 60_000;
const MAX_OPEN = 4;
const TEXT_MAX = 20_000;
const ERROR_MAX = 300;

export type DictationStatus = 'queued' | 'sent' | 'done' | 'failed';

export interface DictationInfo {
  id: string;
  status: DictationStatus;
  text?: string;
  lang?: string;
  error?: string;
}

interface Entry {
  info: DictationInfo;
  audio: Buffer | null;
  type: string;
  at: number;
}

export interface DictationServiceOptions {
  /** 带 Whisper 的 Node 模式：在这里转写。缺失：排队交给主机辅助程序。 */
  transcriber?: Transcriber;
  now?: () => number;
  newId?: () => string;
}

export type DictationSubmit = { dictation: DictationInfo } | { error: 'invalid' | 'unavailable' | 'too-many'; reason: string };

/** 校验 POST /api/dictation 的请求体：{type, data (base64)}。 */
export function parseAudio(raw: unknown): { type: string; data: Buffer } | { error: string } {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const type = typeof r.type === 'string' && /^audio\/[\w.+-]+(;\s*codecs=[\w.,"' -]+)?$/i.test(r.type) ? r.type : '';
  if (!type) return { error: tr('formato de áudio desconhecido') };
  if (typeof r.data !== 'string' || !r.data || !/^[A-Za-z0-9+/]*={0,2}$/.test(r.data)) return { error: tr('áudio ilegível') };
  const data = Buffer.from(r.data, 'base64');
  if (data.length < 64) return { error: tr('gravação curta demais') };
  if (data.length > AUDIO_MAX_BYTES) return { error: tr('gravação longa demais (até uns 3 minutos)') };
  return { type, data };
}

export class DictationService {
  private readonly entries = new Map<string, Entry>();
  private readonly host: HostWait;
  private readonly now: () => number;

  constructor(private readonly opts: DictationServiceOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.host = new HostWait(HOST_PRESENCE_MS, this.now);
  }

  available(): boolean {
    return !!this.opts.transcriber || this.host.present();
  }

  submit(raw: unknown): DictationSubmit {
    this.prune();
    const audio = parseAudio(raw);
    if ('error' in audio) return { error: 'invalid', reason: audio.error };
    if (!this.available()) {
      return { error: 'unavailable', reason: tr('ditado indisponível: o Whisper não está instalado no computador ou o auxiliar (npm run codex:bridge) parou') };
    }
    let open = 0;
    for (const e of this.entries.values()) if (e.info.status === 'queued' || e.info.status === 'sent') open++;
    if (open >= MAX_OPEN) return { error: 'too-many', reason: tr('ditados demais esperando: aguarde o anterior') };
    const info: DictationInfo = { id: this.opts.newId?.() ?? randomUUID(), status: 'queued' };
    const entry: Entry = { info, audio: audio.data, type: audio.type, at: this.now() };
    this.entries.set(info.id, entry);
    if (this.opts.transcriber) void this.transcribeHere(entry, this.opts.transcriber);
    else this.host.wake();
    return { dictation: { ...info } };
  }

  get(id: string): DictationInfo | undefined {
    this.prune();
    const e = this.entries.get(id);
    return e && { ...e.info };
  }

  /** 辅助程序的一轮：标记在场并交付队列中的音频（base64），它们从这里离开内存。 */
  poll(): Array<{ id: string; type: string; data: string }> {
    this.host.seen();
    this.prune();
    const out: Array<{ id: string; type: string; data: string }> = [];
    for (const e of this.entries.values()) {
      if (e.info.status !== 'queued' || !e.audio) continue;
      e.info.status = 'sent';
      e.at = this.now();
      out.push({ id: e.info.id, type: e.type, data: e.audio.toString('base64') });
      e.audio = null;
    }
    return out;
  }

  /** 带等待的一轮（?wait=1）：队列中没有音频时，停在这里直到有音频到达或 `ms` 过去。 */
  pollWait(ms: number, signal?: AbortSignal): Promise<Array<{ id: string; type: string; data: string }>> {
    return pollWithWait(this.host, () => this.poll(), ms, signal);
  }

  ack(raw: unknown): void {
    this.host.seen();
    const list = raw && typeof raw === 'object' && Array.isArray((raw as { results?: unknown }).results) ? (raw as { results: unknown[] }).results : [];
    for (const r of list) {
      const x = r && typeof r === 'object' ? (r as Record<string, unknown>) : {};
      const e = typeof x.id === 'string' ? this.entries.get(x.id) : undefined;
      if (!e || e.info.status !== 'sent') continue;
      if (x.ok === true && typeof x.text === 'string') this.finish(e, { text: x.text, lang: typeof x.lang === 'string' ? x.lang : '' });
      else this.fail(e, typeof x.error === 'string' && x.error ? x.error : tr('o auxiliar não transcreveu'));
    }
  }

  private async transcribeHere(e: Entry, transcribe: Transcriber): Promise<void> {
    const audio = e.audio;
    e.audio = null;
    e.info.status = 'sent';
    if (!audio) return this.fail(e, tr('áudio perdido'));
    try {
      this.finish(e, await transcribe(audio, e.type));
    } catch (err) {
      this.fail(e, (err as Error).message || tr('o Whisper falhou'));
    }
  }

  private finish(e: Entry, t: { text: string; lang: string }): void {
    e.info.status = 'done';
    e.info.text = t.text.slice(0, TEXT_MAX);
    e.info.lang = /^[a-z]{2,3}$/.test(t.lang) ? t.lang : undefined;
    e.at = this.now();
  }

  private fail(e: Entry, error: string): void {
    e.audio = null;
    e.info.status = 'failed';
    e.info.error = error.slice(0, ERROR_MAX);
    e.at = this.now();
  }

  private prune(): void {
    const now = this.now();
    for (const [id, e] of this.entries) {
      const age = now - e.at;
      if (e.info.status === 'queued' && age > QUEUED_TIMEOUT_MS) this.fail(e, tr('o auxiliar do computador não buscou o áudio'));
      else if (e.info.status === 'sent' && age > SENT_TIMEOUT_MS) this.fail(e, tr('a transcrição demorou demais'));
      else if ((e.info.status === 'done' || e.info.status === 'failed') && age > KEEP_MS) this.entries.delete(id);
    }
  }
}
