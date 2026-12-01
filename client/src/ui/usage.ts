// 顶栏上的按账号用量卡片：5 小时会话窗口和周窗口，带重置时间和数据来源。
// 展示规则：
// - 旧数据绝不冒充最新：读取之后已重置的窗口显示「—」和「已重置」；
//   旧数据在标题处用灰色显示其时效（"há 6 d"），手机上则用 chip 上的徽标；
// - 重置使用 ↻ 图标隐含动词，不足一天时显示倒计时；
// - 没有数据的账号显示「无用量数据」并提供「如何启用」（OfficeCrew 的 mod，推荐）。
// Codex 账号：数据来自它的会话文件，只有某个会话在运行时才会更新；因此
// 时效（"há 12 min"）始终显示。没有配额也没有额度（「无配额」）绝不显示为 0%。用量方面
// 无需安装什么：「如何运作」会在 Codex 区块打开帮助。没有 Opus/Sonnet 也没有邮箱（只有套餐）。
import type { AccountInfo } from '../../../shared/types';
import type { UiContext } from './context';
import { h, KeyedList, setAttr, setHidden, setStyleVar, setText, setTitle, setVariant } from './dom';
import { FIVE_HOURS_MS, relativeTime, usageLevel, usageWindowView, WEEK_MS, type UsageWindowView } from './format';
import { ICONS } from './icons';
import { isCodex, isOfficeWatchOnly, PROVIDER_NAME, providerOf } from './provider';
import { usageRowFits } from './usage-row';
import { createAccountChip, createProviderTag, updateAccountChip, updateProviderTag } from './widgets';
import { tr } from '../../../shared/i18n';

export const SOURCE_LABEL: Record<NonNullable<AccountInfo['usage']>['source'], string> = {
  cache: tr('Claude Code /usage 缓存'),
  statusline: tr('实时（Claude Code 状态栏）'),
  codex: tr('Codex 文件'),
};

/** 要显示的来源：实时文件可能由 OfficeCrew 的 mod 或 tap 写入。 */
export function sourceLabel(u: NonNullable<AccountInfo['usage']>): string {
  if (u.source === 'statusline' && u.via === 'mod') return tr('实时（OfficeCrew mod）');
  return SOURCE_LABEL[u.source] ?? u.source;
}

/**
 * 如何启用某个账号的用量，按优先顺序（卡片提示与帮助）。
 * 反引号中的片段会渲染为代码（命令中间不换行）。
 */
export const USAGE_SETUP_STEPS: readonly [string, string][] = [
  [
    'npm run mod:install',
    tr('推荐：在 Claude Code（2.1.287 或更新版本）中安装 OfficeCrew mod，实时同步 5 小时和每周用量。请在运行 Claude Code 的电脑上的 OfficeCrew 文件夹中执行；已有会话请运行 `/reload-plugins`。'),
  ],
  [
    'npm run usage:install',
    tr('Claude Code 低于 2.1.287 时：在状态栏接入采集器，实时同步同样的数据。'),
  ],
  ['/usage', tr('无需安装：在此账号的 Claude Code 中运行 `/usage` 更新缓存（数据在下次执行前不会刷新）。')],
];

/** 把 `这样` 的片段渲染为代码的文本。 */
export function richText(text: string): Node[] {
  return text.split('`').map((part, i) => (i % 2 ? h('code', { class: 'ui-usage-setup__inline', text: part }) : document.createTextNode(part)));
}

interface Meter {
  el: HTMLElement;
  bar: HTMLElement;
  pct: HTMLElement;
  reset: HTMLElement;
  resetLong: HTMLElement;
  resetShort: HTMLElement;
}

interface CardRefs {
  chip: HTMLElement;
  flag: HTMLElement;
  name: HTMLElement;
  prov: HTMLElement;
  email: HTMLElement;
  state: HTMLElement;
  stateText: HTMLElement;
  meters: HTMLElement;
  five: Meter;
  week: Meter;
  msg: HTMLElement;
  msgLong: HTMLElement;
  msgShort: HTMLElement;
  how: HTMLButtonElement;
  howLong: HTMLElement;
  howShort: HTMLElement;
  tip: HTMLElement;
  tipTitle: HTMLElement;
  tipRows: HTMLElement;
  tipNote: HTMLElement;
  tipSetup: HTMLElement;
}

let tipSeq = 0;

function createMeter(long: string, short: string, title: string): Meter {
  const bar = h('span', { class: 'ui-meter__bar' }, h('span', { class: 'ui-meter__fill' }));
  const pct = h('span', { class: 'ui-meter__pct' });
  const resetLong = h('span', { class: 'ui-meter__reset-long' });
  const resetShort = h('span', { class: 'ui-meter__reset-short' });
  const reset = h('span', { class: 'ui-meter__reset' }, resetLong, resetShort);
  const label = h(
    'span',
    { class: 'ui-meter__label' },
    h('span', { class: 'ui-meter__label-long', text: long }),
    h('span', { class: 'ui-meter__label-short', text: short, attrs: { 'aria-hidden': 'true' } }),
  );
  const el = h('div', { class: 'ui-meter', role: 'img', attrs: { 'aria-label': title } }, label, bar, pct, reset);
  return { el, bar, pct, reset, resetLong, resetShort };
}

function updateMeter(m: Meter, view: UsageWindowView | null, windowName: string): void {
  if (!view || view.pct === null) {
    setVariant(m.el, 'is-', 'none');
    m.el.classList.remove('is-zero');
    m.el.classList.toggle('is-renewed', !!view?.renewed);
    setStyleVar(m.bar, '--pct', '0');
    setText(m.pct, '—');
    setText(m.resetLong, view?.renewed ? tr('↻ 重置') : '');
    setText(m.resetShort, '');
    const text = view ? `${windowName}: ${view.summary}` : tr('{0}：无数据', [windowName]);
    setAttr(m.el, 'aria-label', text);
    setTitle(m.el, view?.renewed ? tr('{0}：自上次读取后窗口已重置，当前用量未知。', [windowName]) : text);
    return;
  }
  const p = view.pct;
  m.el.classList.remove('is-renewed');
  setVariant(m.el, 'is-', usageLevel(p));
  m.el.classList.toggle('is-zero', p === 0);
  setStyleVar(m.bar, '--pct', String(p));
  setText(m.pct, `${p}%`);
  setText(m.resetLong, view.reset ? `↻ ${view.reset}` : '');
  setText(m.resetShort, view.resetShort ? `↻${view.resetShort}` : '');
  setAttr(m.el, 'aria-label', `${windowName}: ${view.summary}`);
  setTitle(m.el, `${windowName}: ${view.summary}`);
}

function syncRows(dl: HTMLElement, rows: [string, string][]): void {
  while (dl.children.length > rows.length * 2) dl.lastElementChild!.remove();
  rows.forEach(([k, v], i) => {
    let dt = dl.children[i * 2] as HTMLElement | undefined;
    let dd = dl.children[i * 2 + 1] as HTMLElement | undefined;
    if (!dt || !dd) {
      dt = h('dt');
      dd = h('dd');
      dl.append(dt, dd);
    }
    setText(dt, k);
    setText(dd, v);
  });
}

/** 启用用量的分步说明（卡片提示与帮助）。 */
export function createUsageSetup(): HTMLElement {
  return h(
    'ol',
    { class: 'ui-usage-setup' },
    ...USAGE_SETUP_STEPS.map(([cmd, text]) => h('li', {}, h('code', { class: 'ui-usage-setup__cmd', text: cmd }), h('span', {}, ...richText(text)))),
  );
}

/** ok/stale：数据新/旧；empty：没有数据；noquota：Codex 无配额也无额度（绝不显示 0%）。 */
export type CardState = 'ok' | 'stale' | 'empty' | 'noquota';

function hasWindows(a: Pick<AccountInfo, 'usage'>): boolean {
  return !!a.usage && !!(a.usage.fiveHour || a.usage.sevenDay);
}

/** 卡片的实际状态。 */
export function cardState(a: Pick<AccountInfo, 'usage' | 'usageStatus'>): CardState {
  // 「无配额」优先：读取结果里没有窗口，但这不等于「无数据」。
  if (a.usage?.noQuota) return 'noquota';
  // 读取结果里没有任何窗口（例如 /usage 缓存中没有数字）按「无数据」处理。
  if (!hasWindows(a)) return 'empty';
  return a.usageStatus === 'ok' ? 'ok' : 'stale';
}

/** 是否始终显示数据的时效？（Codex：只有某个会话运行时数据才会更新。） */
export function showsUsageAge(a: Pick<AccountInfo, 'usage' | 'usageStatus' | 'provider'>): boolean {
  if (!a.usage) return false;
  const state = cardState(a);
  return state === 'stale' || (isCodex(a) && state !== 'empty');
}

/** 名字下面一行：邮箱；Codex 没有邮箱，显示套餐；只读工具显示工具名；其他则显示文件夹。 */
export function usageSubtitle(a: Pick<AccountInfo, 'email' | 'plan' | 'configDir' | 'provider' | 'name'>): string {
  if (a.email) return a.email;
  if (isCodex(a)) return a.plan ? tr('{0} 套餐', [a.plan]) : 'Codex';
  if (isOfficeWatchOnly(a.provider)) return a.name?.trim() || PROVIDER_NAME[providerOf(a)];
  return a.configDir;
}

/** 取代进度条的消息（无数据状态）：[长, 短]。 */
export function usageMessage(a: Pick<AccountInfo, 'usage' | 'usageStatus' | 'provider'>): [string, string] {
  const state = cardState(a);
  if (state === 'noquota') return [tr('无额度'), tr('无额度')];
  if (isOfficeWatchOnly(a.provider)) return [tr('不显示用量'), tr('无用量')];
  if (isCodex(a)) return [tr('暂无数据'), tr('无数据')];
  return [tr('暂无用量数据'), tr('无数据')];
}

/** 只读工具弹层说明：没有套餐用量，也不装 Claude Code 插件。 */
export function watchOnlyUsageNote(a: Pick<AccountInfo, 'provider' | 'name'>): string {
  if (!isOfficeWatchOnly(a.provider)) return '';
  const name = a.name?.trim() || PROVIDER_NAME[providerOf(a)];
  const base = tr('办公室只能查看 {0}，不能从这里发消息或看套餐用量。请到 {0} 里继续对话。', [name]);
  if (a.provider === 'workbuddy') return `${base} ${tr('要查看当前登录账号和积分，请打开 WorkBuddy 左下角的个人主页。')}`;
  return base;
}

/** Claude Code 的分步安装说明：只读工具和 Codex 都不显示。 */
export function showsUsageSetup(a: Pick<AccountInfo, 'usage' | 'usageStatus' | 'provider'>): boolean {
  if (isOfficeWatchOnly(a.provider) || isCodex(a)) return false;
  const live = a.usage?.source === 'statusline' && cardState(a) === 'ok';
  return !live;
}

/** Codex 账号卡片的说明（提示）；其他为空字符串。 */
export function codexUsageNote(a: Pick<AccountInfo, 'usage' | 'usageStatus' | 'provider'>, now: number): string {
  if (!isCodex(a)) return '';
  const u = a.usage;
  const state = cardState(a);
  if (state === 'empty') return tr('无需安装：下次 Codex 会话运行时会获取数据。');
  const age = u ? relativeTime(u.fetchedAt, now) : '';
  if (state === 'noquota')
    return tr('上次读取时（{0}），此账号没有可用额度或余额（例如工作区余额已耗尽）。这不代表用量为 0%，而是 Codex 未提供窗口数据。下次会话运行时将再次获取。', [age]);
  return tr('Codex 仅在会话运行时记录用量：这些数据来自上次读取（{0}）。', [age]);
}

export class UsageCards {
  readonly el: HTMLElement;
  private list: KeyedList<AccountInfo>;
  private refs = new WeakMap<HTMLElement, CardRefs>();

  constructor(private ctx: UiContext) {
    this.el = h('div', { class: 'ui-usage', role: 'group', attrs: { 'aria-label': tr('账号用量') } });
    this.list = new KeyedList<AccountInfo>(this.el, {
      key: (a) => a.id,
      create: () => this.createCard(),
      update: (el, a) => this.updateCard(el, a),
    });
    // 窗口宽度变了：重新计算是否放得下（见 fit()）。
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => this.fit()).observe(ctx.root);
  }

  render(): void {
    const accounts = this.ctx.store.snapshot?.accounts ?? [];
    this.list.sync(accounts);
    this.el.classList.toggle('is-empty', accounts.length === 0);
    setStyleVar(this.el, '--count', String(accounts.length));
    // 测量会强制页面布局，而 replay 中每次渲染都跑：所以只在账号变化时测量（窗口宽度
    // 交给构造函数里的 ResizeObserver）。
    const key = accounts.map((a) => a.id).join('|');
    if (key !== this.fitKey) {
      this.fitKey = key;
      this.fit();
    }
  }

  /** fit() 上次测量时的账号（见 render）。 */
  private fitKey = '';

  /**
   * 卡片放不进顶栏那一行吗（账号太多或窗口太窄）？那就移到第二行
   *（根元素上的 `has-usage-row`，规则在 styles.css）。只计入最小尺寸，它不取决于这一行排在哪，
   * 所以结果不会来回跳。手机上顶栏本来就是两行（CSS 中有独立规则）。
   */
  private fit(): void {
    const bar = this.el.parentElement;
    if (!bar) return;
    if (window.matchMedia('(max-width: 600px)').matches) {
      this.ctx.root.classList.remove('has-usage-row');
      return;
    }
    const barStyle = getComputedStyle(bar);
    const px = (v: string) => Number.parseFloat(v) || 0;
    // 其他条目的自然宽度（scrollWidth）：单行时它们会收缩，下一行时不会，而判断
    // 不能取决于顶栏当前处于哪种状态。
    const others = [...bar.children]
      .filter((c) => c !== this.el && getComputedStyle(c).display !== 'none')
      .map((c) => Math.max((c as HTMLElement).offsetWidth, c.scrollWidth));
    const fits = usageRowFits({
      barWidth: bar.clientWidth - px(barStyle.paddingLeft) - px(barStyle.paddingRight),
      others,
      gap: px(barStyle.columnGap),
      cardGap: px(getComputedStyle(this.el).columnGap),
      cards: [...this.el.children].map((c) => px(getComputedStyle(c).minWidth)),
    });
    this.ctx.root.classList.toggle('has-usage-row', !fits);
  }

  private createCard(): HTMLElement {
    const tipId = `ui-usage-tip-${++tipSeq}`;
    const chip = createAccountChip('lg');
    const flag = h('span', { class: 'ui-usage-card__flag', hidden: true, attrs: { 'aria-hidden': 'true' } });
    flag.innerHTML = ICONS.clock;
    const name = h('span', { class: 'ui-usage-card__name' });
    const prov = createProviderTag('ui-prov--xs');
    const email = h('span', { class: 'ui-usage-card__email' });
    const stateIcon = h('span', { class: 'ui-usage-card__state-icon', attrs: { 'aria-hidden': 'true' } });
    stateIcon.innerHTML = ICONS.clock;
    const stateText = h('span');
    const state = h('span', { class: 'ui-usage-card__state' }, stateIcon, stateText);
    const five = createMeter('5h', '5h', tr('5 小时窗口'));
    const week = createMeter(tr('本周'), tr('周'), tr('每周限额'));
    const meters = h('div', { class: 'ui-usage-card__meters' }, five.el, week.el);
    const msgLong = h('span', { class: 'ui-usage-card__msg-long', text: tr('暂无用量数据') });
    const msgShort = h('span', { class: 'ui-usage-card__msg-short', text: tr('无数据'), attrs: { 'aria-hidden': 'true' } });
    const howLong = h('span', { class: 'ui-usage-card__how-long', text: tr('如何启用') });
    const howShort = h('span', { class: 'ui-usage-card__how-short', text: tr('启用'), attrs: { 'aria-hidden': 'true' } });
    const howBtn = h(
      'button',
      {
        class: 'ui-usage-card__how',
        type: 'button',
        title: tr('如何显示此账号用量（打开“账号与用量”帮助）'),
        on: { click: () => this.ctx.openHelp(howBtn.dataset.help === 'codex' ? 'codex' : 'usage') },
      },
      howLong,
      howShort,
    );
    const msg = h('div', { class: 'ui-usage-card__msg' }, h('span', { class: 'ui-usage-card__msg-text' }, msgLong, msgShort), howBtn);
    const tipTitle = h('div', { class: 'ui-usage-tip__title' });
    const tipRows = h('dl', { class: 'ui-kv' });
    const tipNote = h('p', { class: 'ui-usage-tip__note' });
    const tipSetup = h('div', { class: 'ui-usage-tip__setup' }, h('p', { class: 'ui-usage-tip__setup-title', text: tr('如何获取实时用量') }), createUsageSetup());
    const tip = h('div', { class: 'ui-usage-tip', role: 'tooltip', attrs: { id: tipId } }, tipTitle, tipRows, tipNote, tipSetup);
    const card = h(
      'div',
      { class: 'ui-usage-card', tabIndex: 0, attrs: { 'aria-describedby': tipId } },
      chip,
      flag,
      h('div', { class: 'ui-usage-card__body' }, h('div', { class: 'ui-usage-card__head' }, name, prov, email, state), meters, msg),
      tip,
    );
    this.refs.set(card, {
      chip,
      flag,
      name,
      prov,
      email,
      state,
      stateText,
      meters,
      five,
      week,
      msg,
      msgLong,
      msgShort,
      how: howBtn,
      howLong,
      howShort,
      tip,
      tipTitle,
      tipRows,
      tipNote,
      tipSetup,
    });
    return card;
  }

  private updateCard(card: HTMLElement, a: AccountInfo): void {
    const r = this.refs.get(card)!;
    const now = this.ctx.now();
    const codex = isCodex(a);
    const watchOnly = isOfficeWatchOnly(a.provider);
    updateAccountChip(r.chip, a);
    setStyleVar(card, '--acc', a.color);
    setText(r.name, a.name);
    updateProviderTag(r.prov, codex ? 'codex' : 'claude', a.name);
    setText(r.email, usageSubtitle(a));
    card.classList.toggle('is-watch', watchOnly);
    setAttr(
      card,
      'aria-label',
      watchOnly ? tr('{0}：账号', [a.name]) : tr('{0}{1}：套餐用量', [a.name, codex ? ' (Codex)' : '']),
    );

    const usage = a.usage;
    const state = cardState(a);
    setVariant(card, 'is-', state);
    const five = usage ? usageWindowView(usage.fiveHour, usage.fetchedAt, now, FIVE_HOURS_MS) : null;
    const week = usage ? usageWindowView(usage.sevenDay, usage.fetchedAt, now, WEEK_MS) : null;
    const showMeters = !watchOnly && hasWindows(a);
    setHidden(r.meters, !showMeters);
    if (usage && showMeters) {
      updateMeter(r.five, five, tr('5 小时窗口'));
      updateMeter(r.week, week, tr('本周'));
    }
    r.meters.classList.toggle('is-dim', state !== 'ok');

    // 标题处显示旧数据的时效（手机上由 chip 上的徽标承担）。Codex 的时效
    // 始终显示（数据只在某个会话运行时更新），较新时则弱化显示。
    const stale = state === 'stale';
    const showAge = showsUsageAge(a);
    setHidden(r.state, !showAge);
    setHidden(r.flag, !stale);
    r.state.classList.toggle('is-fresh', showAge && a.usageStatus === 'ok');
    if (showAge && usage) {
      const age = relativeTime(usage.fetchedAt, now);
      setText(r.stateText, age);
      setTitle(
        r.state,
        codex
          ? tr('更新于 {0}：Codex 仅在会话运行时记录用量。', [age])
          : tr('数据来自 {0}，可能不反映当前用量。', [age]),
      );
    }

    // 没有数据：「无用量数据」+「如何启用」（Codex 是「如何运作」：无需安装什么）。无配额：
    // 只显示消息，没有按钮。
    const [msgLong, msgShort] = usageMessage(a);
    setText(r.msgLong, msgLong);
    setText(r.msgShort, msgShort);
    setHidden(r.msg, state !== 'empty' && state !== 'noquota');
    setHidden(r.how, state === 'noquota' || watchOnly || (a.provider !== undefined && a.provider !== 'claude' && a.provider !== 'codex'));
    r.msg.classList.toggle('is-noquota', state === 'noquota');
    setTitle(r.msg, state === 'noquota' ? codexUsageNote(a, now) : '');
    setText(r.howLong, codex ? tr('工作原理') : tr('如何启用'));
    setText(r.howShort, codex ? tr('了解更多') : tr('启用'));
    r.how.dataset.help = codex ? 'codex' : 'usage';
    setTitle(r.how, codex ? tr('Codex 用量如何传入 OfficeCrew（打开“Codex”帮助）') : tr('如何显示此账号用量（打开“账号与用量”帮助）'));
    this.updateTip(r, a, state, five, week, now);
  }

  private updateTip(r: CardRefs, a: AccountInfo, state: CardState, five: UsageWindowView | null, week: UsageWindowView | null, now: number): void {
    const codex = isCodex(a);
    const watchOnly = isOfficeWatchOnly(a.provider);
    setText(r.tipTitle, `${a.name}${codex && !/codex/i.test(a.name) ? ' · Codex' : ''}${a.plan ? tr('· {0} 套餐', [a.plan]) : ''}`);
    const rows: [string, string][] = [];
    if (codex || watchOnly) rows.push([tr('工具'), watchOnly ? PROVIDER_NAME[providerOf(a)] : 'Codex']);
    if (a.email) rows.push(['E-mail', a.email]);
    if (a.organization) rows.push([tr('组织'), a.organization]);
    if (a.plan) rows.push([tr('套餐'), a.plan]);
    rows.push([tr('文件夹'), a.configDir]);
    rows.push([tr('打开的会话'), String(a.sessions)]);
    const u = a.usage;
    if (!watchOnly && u && (u.fiveHour || u.sevenDay)) {
      rows.push([tr('5 小时窗口｜Sessão de 5 h'), five?.summary ?? '—']);
      rows.push([tr('本周'), week?.summary ?? '—']);
      // Opus 和 Sonnet 是 Claude 的窗口：Codex 没有。
      const opus = codex ? null : usageWindowView(u.sevenDayOpus, u.fetchedAt, now, WEEK_MS);
      const sonnet = codex ? null : usageWindowView(u.sevenDaySonnet, u.fetchedAt, now, WEEK_MS);
      if (opus) rows.push([tr('Opus（本周）'), opus.summary]);
      if (sonnet) rows.push([tr('Sonnet（本周）'), sonnet.summary]);
    }
    if (u && state === 'noquota') rows.push([tr('额度'), tr('当前无可用额度或余额')]);
    if (!watchOnly && u && (state !== 'empty' || codex)) {
      rows.push([tr('来源'), sourceLabel(u)]);
      rows.push([tr('更新时间'), relativeTime(u.fetchedAt, now)]);
    }
    syncRows(r.tipRows, rows);

    if (watchOnly) {
      const note = watchOnlyUsageNote(a);
      setText(r.tipNote, note);
      setHidden(r.tipNote, !note);
      setHidden(r.tipSetup, true);
      return;
    }

    // Codex：显示它自己的说明，不含 Claude Code 的分步步骤（用量方面无需安装）。
    if (codex) {
      const note = codexUsageNote(a, now);
      setText(r.tipNote, note);
      setHidden(r.tipNote, !note);
      setHidden(r.tipSetup, true);
      return;
    }

    let note = '';
    if (state === 'empty')
      note = u ? tr('上次读取（{0}，{1}）没有 5 小时或每周数据。', [sourceLabel(u), relativeTime(u.fetchedAt, now)]) : tr('此账号暂无用量数据。');
    else if (state === 'stale') note = tr('数据已过时：反映上次读取时的用量，并非当前用量。');
    else if (u?.source === 'cache') note = tr('/usage 缓存：在此账号执行 /usage 时更新。');
    else if (five?.renewed || week?.renewed) note = tr('自上次读取后，某个窗口已重置。');
    setText(r.tipNote, note);
    setHidden(r.tipNote, !note);
    setHidden(r.tipSetup, !showsUsageSetup(a));
  }
}
