// “前往 HB-XXXX”和“随机访问一栋楼”（阶段 5）：城市中唯一的传送。输入框和按钮
// 位于小地图上；代码按输入的原样（只校验格式）通过 ↑ `teleport {code}` 发送，世界服务器
// 以门口人行道上的 `pos` 回应（或 `notice` not_found）。期间场景会淡出变暗。
// 纯模型（有测试）：输入的代码和淡出的各个阶段。DOM 部分使用 city/social.css 的 `ui-city-tp*`。
import { tr } from '../../../../shared/i18n';
import { h, setHidden, setText } from '../../ui/dom';

/** 代码的 30 个符号（不含容易混淆的 0/O、1/I/L 和 U）。 */
export const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_RE = /^HB-[2-9A-HJKMNP-TV-Z]{4}$/;

/** 把某人输入的代码（"hb-4f2k"、"HB 4F2K"、"4f2k"）转成规范格式，不是代码则返回 null。 */
export function normalizeBuildingCode(raw: string): string | null {
  const s = raw.trim().toUpperCase().replace(/[\s_]+/g, '');
  const body = s.startsWith('HB-') ? s.slice(3) : s.startsWith('HB') && s.length === 6 ? s.slice(2) : s;
  const code = `HB-${body}`;
  return CODE_RE.test(code) ? code : null;
}

/** 淡出每个阶段持续的时间（ms）：变暗、等待回应（最多）和变亮。 */
export const FADE = { out: 320, wait: 5_000, in: 520 } as const;

export type FadePhase = 'idle' | 'out' | 'wait' | 'in';

/**
 * 传送的淡出：变暗，等待 `pos`（或在 FADE.wait 后放弃）再变亮。`arrived` 由 `pos` 置位；
 * `failed` 由 `notice`（代码不存在）置位：在原地变亮。
 */
export class TeleportFade {
  private phase: FadePhase = 'idle';
  private since = 0;
  private landed = false;

  get busy(): boolean {
    return this.phase !== 'idle';
  }

  start(now: number): void {
    this.phase = 'out';
    this.since = now;
    this.landed = false;
  }

  /** `pos` 到了（或出错）：变暗结束后立即变亮。 */
  arrived(): void {
    if (this.phase === 'out' || this.phase === 'wait') this.landed = true;
  }

  failed(): void {
    this.arrived();
  }

  /** 当前阶段和暗度（0..1）。FADE.wait 之后放弃等待。 */
  tick(now: number): { phase: FadePhase; dark: number; timedOut: boolean } {
    let timedOut = false;
    if (this.phase === 'out' && now - this.since >= FADE.out) {
      this.phase = 'wait';
      this.since = now;
    }
    if (this.phase === 'wait' && (this.landed || now - this.since >= FADE.wait)) {
      timedOut = !this.landed;
      this.phase = 'in';
      this.since = now;
    }
    if (this.phase === 'in' && now - this.since >= FADE.in) this.phase = 'idle';
    const t = now - this.since;
    const dark = this.phase === 'out' ? Math.min(1, t / FADE.out) : this.phase === 'wait' ? 1 : this.phase === 'in' ? Math.max(0, 1 - t / FADE.in) : 0;
    return { phase: this.phase, dark, timedOut };
  }
}

// ====================================================================== DOM

export interface TeleportActions {
  /** 带已规范化代码的“前往”。 */
  go(code: string): void;
  /** “随机访问一栋楼”。 */
  random(): void;
}

/** “前往 HB-XXXX”输入框和“随机访问一栋楼”按钮，位于小地图上方。 */
export class TeleportPanel {
  readonly el: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly error: HTMLElement;
  private readonly goBtn: HTMLButtonElement;
  private readonly diceBtn: HTMLButtonElement;

  constructor(private readonly actions: TeleportActions) {
    this.input = h('input', {
      class: 'ui-city-tp__input',
      type: 'text',
      attrs: { placeholder: 'HB-XXXX', maxlength: 9, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-label': tr('Código do prédio') },
    });
    this.goBtn = h('button', { class: 'ui-city-tp__go', type: 'submit', text: tr('Ir'), title: tr('Ir até a porta deste prédio') });
    this.diceBtn = h(
      'button',
      { class: 'ui-city-tp__dice', type: 'button', title: tr('Visitar um prédio aleatório'), attrs: { 'aria-label': tr('Visitar um prédio aleatório') }, on: { click: () => this.actions.random() } },
      h('span', { text: '🎲', attrs: { 'aria-hidden': 'true' } }),
      h('span', { class: 'ui-city-tp__dice-text', text: tr('Aleatório') }),
    );
    this.error = h('p', { class: 'ui-city-tp__error', role: 'alert', hidden: true });
    const form = h(
      'form',
      { class: 'ui-city-tp__form', attrs: { 'aria-label': tr('Ir para um prédio pelo código') } },
      h('span', { class: 'ui-city-tp__label', text: tr('Ir para'), attrs: { 'aria-hidden': 'true' } }),
      this.input,
      this.goBtn,
    );
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.submit();
    });
    this.input.addEventListener('input', () => setHidden(this.error, true));
    this.input.addEventListener('keydown', (e) => {
      // 输入框获得焦点时城市按键无效；Esc 退出输入框
      e.stopPropagation();
      if (e.key === 'Escape') this.input.blur();
    });
    this.el = h('div', { class: 'ui-city-tp' }, form, this.diceBtn, this.error);
  }

  /** 输入框下方的错误（代码格式不符、没有对应楼宇）。 */
  showError(text: string): void {
    setText(this.error, text);
    setHidden(this.error, false);
  }

  setBusy(on: boolean): void {
    this.goBtn.disabled = on;
    this.diceBtn.disabled = on;
  }

  clear(): void {
    this.input.value = '';
    setHidden(this.error, true);
  }

  private submit(): void {
    const code = normalizeBuildingCode(this.input.value);
    if (!code) {
      this.showError(tr('O código tem o formato HB-XXXX (letras e números, sem 0, O, 1, I, L e U).'));
      return;
    }
    this.input.value = code;
    this.input.blur();
    this.actions.go(code);
  }
}
