// 设置 › 工具目录：读取/保存本机各 AI 工具的数据路径（~/.officecrew/paths.json）。
// 留空 = 自动发现；有改动才可保存。保存只写文件，新数据源下次启动才接入。
import { access } from '../net/access';
import type { UiContext } from './context';
import { h, setHidden, setText, setTitle } from './dom';
import { tr } from '../../../shared/i18n';

export interface PathStatus {
  file: {
    claudeDirs?: string[];
    codexDirs?: string[];
    workbuddyDir?: string;
    traeDir?: string;
    traeWorkspaces?: string;
    traeEvents?: string;
    doubaoDir?: string;
    deepseekDir?: string;
    cursorDir?: string;
  };
  resolved: {
    claudeDirs: string[];
    codexDirs: string[];
    workbuddyDir?: string;
    traeDir?: string;
    traeWorkspaces?: string;
    traeEvents: string;
    doubaoDir?: string;
    deepseekDir?: string;
    cursorDir?: string;
  };
  exists: {
    claudeDirs: boolean[];
    codexDirs: boolean[];
    workbuddyDir: boolean;
    traeDir: boolean;
    traeWorkspaces: boolean;
    traeEvents: boolean;
    doubaoDir: boolean;
    deepseekDir: boolean;
    cursorDir: boolean;
  };
  envLocked: Record<string, boolean>;
}

type Field = {
  key: keyof PathStatus['file'];
  label: string;
  list?: boolean;
  placeholder: string;
  env: string;
};

const FIELDS: Field[] = [
  { key: 'claudeDirs', label: tr('Claude Code 账号目录'), list: true, placeholder: '~/.claude', env: 'OFFICECREW_CLAUDE_DIRS' },
  { key: 'codexDirs', label: tr('Codex 目录'), list: true, placeholder: '~/.codex', env: 'OFFICECREW_CODEX_DIRS' },
  { key: 'workbuddyDir', label: tr('WorkBuddy 目录'), placeholder: '~/.workbuddy', env: 'OFFICECREW_WORKBUDDY_DIR' },
  { key: 'traeDir', label: tr('TRAE CN 目录'), placeholder: '~/.trae-cn', env: 'OFFICECREW_TRAE_DIR' },
  { key: 'traeWorkspaces', label: tr('TRAE 工作区'), placeholder: '', env: 'OFFICECREW_TRAE_WORKSPACES' },
  { key: 'traeEvents', label: tr('TRAE 事件目录'), placeholder: '~/.officecrew/trae-events', env: 'OFFICECREW_TRAE_EVENTS' },
  { key: 'doubaoDir', label: tr('豆包工作目录'), placeholder: '', env: 'OFFICECREW_DOUBAO_DIR' },
  { key: 'deepseekDir', label: tr('DeepSeek 目录'), placeholder: '~/.dsh', env: 'OFFICECREW_DEEPSEEK_DIR' },
  { key: 'cursorDir', label: tr('Cursor 目录'), placeholder: '~/.cursor', env: 'OFFICECREW_CURSOR_DIR' },
];

export type PathBadgeKind = 'found' | 'missing' | 'locked';

export function fileValue(status: PathStatus | undefined, field: Pick<Field, 'key' | 'list'>): string {
  if (!status) return '';
  const v = status.file[field.key];
  return Array.isArray(v) ? v.join(', ') : (v ?? '');
}

export function pathPlaceholder(status: PathStatus | undefined, field: Pick<Field, 'key' | 'list' | 'placeholder'>): string {
  if (!status) return field.placeholder;
  if (field.list) {
    const dirs = field.key === 'claudeDirs' ? status.resolved.claudeDirs : status.resolved.codexDirs;
    return dirs[0] ?? field.placeholder;
  }
  const resolved = status.resolved[field.key as Exclude<Field['key'], 'claudeDirs' | 'codexDirs'>];
  return resolved || field.placeholder;
}

export function pathFound(status: PathStatus | undefined, field: Pick<Field, 'key' | 'list'>): boolean {
  if (!status) return false;
  if (field.list) {
    const flags = field.key === 'claudeDirs' ? status.exists.claudeDirs : status.exists.codexDirs;
    return flags.some(Boolean);
  }
  return !!status.exists[field.key as Exclude<Field['key'], 'claudeDirs' | 'codexDirs'>];
}

export function pathBadgeKind(status: PathStatus | undefined, field: Pick<Field, 'key' | 'list'>, envLocked: boolean): PathBadgeKind {
  if (envLocked) return 'locked';
  return pathFound(status, field) ? 'found' : 'missing';
}

function badgeLabel(kind: PathBadgeKind): string {
  if (kind === 'locked') return tr('环境变量锁定');
  return kind === 'found' ? tr('已找到') : tr('未找到');
}

function draftsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  return FIELDS.every((f) => (a[f.key] ?? '') === (b[f.key] ?? ''));
}

export class PathsSettingsGroup {
  readonly el: HTMLElement;
  private inputs = new Map<Field['key'], HTMLInputElement>();
  private badges = new Map<Field['key'], HTMLElement>();
  private autos = new Map<Field['key'], HTMLButtonElement>();
  private saveBtn: HTMLButtonElement;
  private revertBtn: HTMLButtonElement;
  private dirtyEl: HTMLElement;
  private statusEl: HTMLElement;
  private loaded: PathStatus | undefined;
  private saved: Record<string, string> = {};
  private busy = false;

  constructor(private ctx: UiContext) {
    const rows: HTMLElement[] = [];
    for (const field of FIELDS) {
      const input = h('input', {
        class: 'ui-rename__input ui-set__path',
        type: 'text',
        attrs: {
          spellcheck: 'false',
          autocomplete: 'off',
          autocapitalize: 'off',
          'aria-label': field.label,
          placeholder: field.placeholder,
        },
        on: { input: () => this.syncDirty() },
      });
      const badge = h('span', { class: 'ui-path-badge' });
      const auto = h('button', {
        class: 'ui-link-btn ui-path-row__auto',
        type: 'button',
        text: tr('自动'),
        title: tr('恢复自动发现'),
        attrs: { 'aria-label': tr('恢复自动发现') },
        on: {
          click: () => {
            input.value = '';
            this.syncDirty();
          },
        },
      }) as HTMLButtonElement;
      this.inputs.set(field.key, input);
      this.badges.set(field.key, badge);
      this.autos.set(field.key, auto);
      const hint = field.list ? h('span', { class: 'ui-set__hint', text: tr('多个目录用逗号分隔') }) : null;
      rows.push(
        h(
          'div',
          { class: 'ui-path-row' },
          h('div', { class: 'ui-path-row__head' }, h('span', { class: 'ui-set__label', text: field.label }), badge),
          h('div', { class: 'ui-path-row__field' }, input, auto),
          hint,
        ),
      );
    }
    this.dirtyEl = h('span', { class: 'ui-set__hint ui-path-bar__dirty', text: tr('有未保存的更改'), hidden: true });
    this.revertBtn = h('button', {
      class: 'ui-btn ui-btn--sm',
      type: 'button',
      text: tr('还原'),
      on: { click: () => this.revert() },
    }) as HTMLButtonElement;
    this.saveBtn = h('button', {
      class: 'ui-btn ui-btn--sm ui-set__save',
      type: 'button',
      text: tr('保存'),
      on: { click: () => void this.save() },
    }) as HTMLButtonElement;
    this.statusEl = h('span', { class: 'ui-set__hint', attrs: { role: 'status' } });
    this.saveBtn.disabled = true;
    this.revertBtn.disabled = true;
    this.el = h(
      'div',
      { class: 'ui-set-group ui-set-group--paths' },
      h('h3', { text: tr('工具目录') }),
      h('span', {
        class: 'ui-set__hint',
        text: tr('留空则自动发现本机常见安装位置。环境变量优先于这里的设置。不扫描整台电脑，只看这些路径和用户主目录下的常见文件夹。'),
      }),
      ...rows,
      h(
        'div',
        { class: 'ui-path-bar' },
        this.dirtyEl,
        h('div', { class: 'ui-path-bar__spacer' }),
        this.statusEl,
        this.revertBtn,
        this.saveBtn,
      ),
    );
  }

  async render(): Promise<void> {
    setHidden(this.el, this.ctx.store.mock || access().remote || this.ctx.store.connection === 'closed');
    if (this.el.hidden || this.busy) return;
    if (this.isDirty()) return;
    try {
      const res = await fetch('/api/paths');
      if (!res.ok) {
        setHidden(this.el, true);
        return;
      }
      this.loaded = (await res.json()) as PathStatus;
      this.fill(this.loaded);
    } catch {
      setHidden(this.el, true);
    }
  }

  private fill(status: PathStatus): void {
    for (const field of FIELDS) {
      const input = this.inputs.get(field.key)!;
      const locked = !!status.envLocked[field.key];
      input.value = fileValue(status, field);
      input.placeholder = pathPlaceholder(status, field);
      input.disabled = locked;
      this.paintBadge(field, status);
    }
    this.saved = this.readDraft();
    this.syncDirty();
  }

  private paintBadge(field: Field, status: PathStatus): void {
    const badge = this.badges.get(field.key)!;
    const locked = !!status.envLocked[field.key];
    const kind = pathBadgeKind(status, field, locked);
    badge.className = `ui-path-badge is-${kind}`;
    setText(badge, badgeLabel(kind));
    setTitle(badge, locked ? field.env : pathPlaceholder(status, field));
  }

  private readDraft(): Record<string, string> {
    const body: Record<string, string> = {};
    for (const field of FIELDS) body[field.key] = this.inputs.get(field.key)!.value.trim();
    return body;
  }

  private isDirty(): boolean {
    return !draftsEqual(this.readDraft(), this.saved);
  }

  private syncDirty(): void {
    const dirty = this.isDirty();
    this.saveBtn.disabled = !dirty || this.busy;
    this.revertBtn.disabled = !dirty || this.busy;
    setHidden(this.dirtyEl, !dirty);
    if (dirty) setText(this.statusEl, '');
    for (const field of FIELDS) {
      const input = this.inputs.get(field.key)!;
      const auto = this.autos.get(field.key)!;
      setHidden(auto, input.disabled || !input.value.trim());
    }
  }

  private revert(): void {
    if (!this.loaded) return;
    this.fill(this.loaded);
    setText(this.statusEl, '');
  }

  private async save(): Promise<void> {
    if (this.busy || !this.isDirty()) return;
    this.busy = true;
    this.saveBtn.disabled = true;
    this.revertBtn.disabled = true;
    setText(this.statusEl, '');
    const body = this.readDraft();
    try {
      const res = await fetch('/api/paths', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) {
        this.ctx.announce(tr('无法保存工具目录。'));
        setText(this.statusEl, tr('无法保存工具目录。'));
        return;
      }
      this.loaded = (await res.json()) as PathStatus;
      this.fill(this.loaded);
      this.ctx.announce(tr('已保存。新接入的工具会在下次启动 OfficeCrew 时出现。'));
      setText(this.statusEl, tr('已保存。新接入的工具会在下次启动 OfficeCrew 时出现。'));
    } catch {
      this.ctx.announce(tr('无法连接服务器。'));
      setText(this.statusEl, tr('无法连接服务器。'));
    } finally {
      this.busy = false;
      this.syncDirty();
    }
  }
}
