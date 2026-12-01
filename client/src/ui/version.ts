// OfficeCrew 版本：顶栏上的版本号，GitHub 上有更新版本时显示「新版本」徽标
//（由服务器查询，server/updates/checker.ts），每个版本只提示一次，以及设置中的「关于」
// 区块（检查状态、「立即检查」、更新内容以及如何更新）。
import type { Notice, OfficeSnapshot, UpdateStatus } from '../../../shared/types';
import type { UiComponent, UiContext } from './context';
import { h, setAttr, setHidden, setText, setTitle, setVariant } from './dom';
import { formatDateTime, relativeTime } from './format';
import { pixelIcon } from './icons';
import { safeLocalStorage } from './prefs';
import { tr } from '../../../shared/i18n';

/** 本浏览器中已提示过的最后一个新版本（每个版本只提示一次）。 */
export const UPDATE_SEEN_KEY = 'officecrew:update-seen';

export const VERSION_ICONS = {
  up: pixelIcon(['...##...', '..####..', '.######.', '########', '..####..', '..####..', '..####..', '..####..']),
};

/** 正在使用的版本以及检查结果，来自实时 snapshot（在 timelapse 和 ?mock=1 中没有真实版本）。 */
export function versionInfo(snap: OfficeSnapshot | null | undefined): { version: string; updates?: UpdateStatus } | null {
  const v = snap?.meta.version;
  if (!v || !/^\d+\.\d+\.\d+/.test(v)) return null;
  return { version: v, updates: snap.meta.updates };
}

/** 只有 GitHub 自身的链接才会变成页面上的链接。 */
export function safeGithubUrl(url: string | undefined): string | undefined {
  return url && /^https:\/\/github\.com\/[^\s"'<>]+$/.test(url) ? url : undefined;
}

export type UpdateTone = 'new' | 'ok' | 'pending' | 'warn' | 'off';

/** 「关于」区块的状态行。 */
export function updateStatusLine(version: string, s: UpdateStatus | undefined, now: number): { tone: UpdateTone; text: string } {
  if (!s) return { tone: 'off', text: tr('此服务器不检查新版本。') };
  const checked = s.checkedAt ? tr(' · 已检查 {0}', [relativeTime(s.checkedAt, now)]) : '';
  switch (s.state) {
    case 'off':
      return {
        tone: 'off',
        text: s.repo
          ? tr('新版本检查已关闭（OFFICECREW_UPDATE_CHECK=0）。')
          : tr('新版本检查已关闭：package.json 未指定 GitHub 仓库。'),
      };
    case 'pending':
      return { tone: 'pending', text: tr('正在检查新版本…') };
    case 'error':
      if (s.available && s.latest) return { tone: 'new', text: tr('新版本可用：v{0}。上次检查失败（{1}）。', [s.latest, s.error ?? tr('错误')]) };
      return { tone: 'warn', text: tr('目前无法检查：{0}{1}。', [s.error ?? tr('未知错误'), s.checkedAt ? tr('· 上次检查 {0}', [relativeTime(s.checkedAt, now)]) : '']) };
    case 'ok':
      if (s.available && s.latest) return { tone: 'new', text: tr('新版本可用：v{0}{1}。', [s.latest, s.publishedAt ? tr('，发布于 {0}', [formatDateTime(s.publishedAt)]) : '']) };
      // GitHub 上还没有 release 时，本地版本就是当前可用的最新版，不必说成「尚未发布」。
      if (s.latest && s.latest !== version) return { tone: 'ok', text: tr('当前版本领先于最新发布版本（v{0}）{1}。', [s.latest, checked]) };
      return { tone: 'ok', text: tr('你正在使用最新版本{0}。', [checked]) };
  }
}

/** 顶栏版本号的气泡提示。 */
export function versionChipTitle(version: string, s: UpdateStatus | undefined, now: number): string {
  if (s?.available && s.latest) return tr('OfficeCrew 新版本：v{0}（当前 v{1}）。点击查看更新内容和更新方法。', [s.latest, version]);
  return tr('OfficeCrew v{0}。点击查看详情。', [version]);
}

/** 顶栏上的版本号；有更新的 release 时变成「新版本」徽标。 */
export class VersionChip implements UiComponent {
  readonly el: HTMLButtonElement;
  private text: HTMLElement;

  constructor(
    private ctx: UiContext,
    private settingsBtn: HTMLElement,
  ) {
    const icon = h('span', { class: 'ui-version__icon', attrs: { 'aria-hidden': 'true' } });
    icon.innerHTML = VERSION_ICONS.up;
    this.text = h('span', { class: 'ui-version__text' });
    this.el = h('button', { class: 'ui-version', type: 'button', hidden: true, on: { click: () => ctx.openAbout() } }, icon, this.text);
  }

  render(): void {
    const info = versionInfo(this.ctx.store.liveSnapshot);
    setHidden(this.el, !info);
    const fresh = !!info?.updates?.available && !!info.updates.latest;
    this.settingsBtn.classList.toggle('has-update', fresh);
    const label = fresh ? tr('设置（有新版本）') : tr('设置');
    setAttr(this.settingsBtn, 'aria-label', label);
    setTitle(this.settingsBtn, label);
    if (!info) return;
    this.el.classList.toggle('is-new', fresh);
    setText(this.text, fresh ? tr('新版本') : `v${info.version}`);
    const title = versionChipTitle(info.version, info.updates, this.ctx.now());
    setTitle(this.el, title);
    setAttr(this.el, 'aria-label', title);
  }
}

/** 出现新版本时提示（本浏览器中每个版本一次）。 */
export class UpdateToaster implements UiComponent {
  constructor(
    private ctx: UiContext,
    private push: (n: Notice) => void,
  ) {}

  private shown: string | undefined;

  render(): void {
    if (this.ctx.store.connection !== 'open') return;
    const s = versionInfo(this.ctx.store.liveSnapshot)?.updates;
    if (!s?.available || !s.latest || this.shown === s.latest) return;
    this.shown = s.latest;
    const storage = safeLocalStorage();
    try {
      if (storage?.getItem(UPDATE_SEEN_KEY) === s.latest) return;
      storage?.setItem(UPDATE_SEEN_KEY, s.latest);
    } catch {
      // 没有存储：每个打开的页面提示一次。
    }
    this.push({ id: `update:${s.latest}`, level: 'success', text: tr('OfficeCrew 新版本：v{0}。在“设置 › 关于”中查看更新内容和更新方法。', [s.latest]), at: this.ctx.now() });
  }
}

/** 设置中的「关于」区块。 */
export class AboutGroup {
  readonly el: HTMLElement;
  private name: HTMLElement;
  private status: HTMLElement;
  private checkBtn: HTMLButtonElement;
  private fresh: HTMLElement;
  private notes: HTMLAnchorElement;
  private repo: HTMLAnchorElement;
  private checking = false;
  private failure: string | undefined;

  constructor(private ctx: UiContext) {
    this.name = h('strong', { class: 'ui-about__version' });
    this.checkBtn = h('button', { class: 'ui-btn ui-btn--sm', type: 'button', text: tr('立即检查'), on: { click: () => void this.check() } });
    this.status = h('p', { class: 'ui-about__status', role: 'status' });
    this.notes = h('a', { class: 'ui-link-btn', attrs: { target: '_blank', rel: 'noopener noreferrer' } });
    this.fresh = h(
      'div',
      { class: 'ui-about__new', hidden: true },
      this.notes,
      h(
        'p',
        { class: 'ui-set__hint' },
        tr('要更新，请在 OfficeCrew 文件夹中执行：'),
        h('code', { class: 'ui-usage-setup__cmd', text: 'git pull' }),
        tr('然后执行'),
        h('code', { class: 'ui-usage-setup__cmd', text: 'npm run docker:up' }),
        tr('（不使用 Docker 时：'),
        h('code', { class: 'ui-usage-setup__cmd', text: 'npm run build && npm start' }),
        ').',
      ),
    );
    this.repo = h('a', { class: 'ui-link-btn', text: tr('GitHub 源码'), attrs: { target: '_blank', rel: 'noopener noreferrer' } });
    this.el = h(
      'div',
      { class: 'ui-set-group ui-about', attrs: { id: 'ui-about' } },
      h('h3', { text: tr('关于'), tabIndex: -1 }),
      h('div', { class: 'ui-about__head' }, h('span', { class: 'ui-about__name' }, 'OfficeCrew ', this.name), this.checkBtn),
      h('p', { class: 'ui-about__copy', text: tr('© {0} musenli', ['2026']) }),
      this.status,
      this.fresh,
      this.repo,
    );
  }

  render(): void {
    const info = versionInfo(this.ctx.store.liveSnapshot);
    setHidden(this.el, !info);
    if (!info) return;
    const s = info.updates;
    setText(this.name, `v${info.version}`);
    const line = this.failure ? { tone: 'warn' as const, text: this.failure } : updateStatusLine(info.version, s, this.ctx.now());
    setText(this.status, this.checking ? tr('正在检查 GitHub…') : line.text);
    setVariant(this.status, 'is-', this.checking ? 'pending' : line.tone);
    setHidden(this.checkBtn, !s || s.state === 'off');
    this.checkBtn.disabled = this.checking || this.ctx.store.connection !== 'open';

    const fresh = !!s?.available && !!s.latest;
    setHidden(this.fresh, !fresh);
    if (fresh) {
      setText(this.notes, tr('查看 v{0} 的更新内容', [s!.latest]));
      const url = safeGithubUrl(s!.url);
      setHidden(this.notes, !url);
      if (url) setAttr(this.notes, 'href', url);
    }
    const repoUrl = s?.repo ? safeGithubUrl(`https://github.com/${s.repo}`) : undefined;
    setHidden(this.repo, !repoUrl);
    if (repoUrl) setAttr(this.repo, 'href', repoUrl);
  }

  /** 滚动到该区块并短暂高亮（点击版本号时）。 */
  highlight(): void {
    this.el.scrollIntoView({ block: 'nearest' });
    this.el.classList.remove('is-highlight');
    void this.el.offsetWidth;
    this.el.classList.add('is-highlight');
  }

  private async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    this.failure = undefined;
    this.render();
    try {
      if (!(await this.ctx.store.checkUpdates())) this.failure = tr('无法连接 OfficeCrew 服务器。');
    } catch {
      this.failure = tr('无法连接 OfficeCrew 服务器。');
    } finally {
      this.checking = false;
      this.render();
      this.ctx.invalidate();
    }
  }
}
