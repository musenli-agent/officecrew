// 界面偏好设置，持久化在 localStorage（'officecrew:prefs'）。
// 纯逻辑：存储是注入的（可在 node 中测试）。
import { DEFAULT_SOUND_SETTINGS, sanitizeSoundSettings, type SoundSettings } from '../audio/scheduler';
import type { DaylightMode, WorldOptions } from '../world/api';
import { DEFAULT_WORLD_OPTIONS } from '../world/api';

export const PREFS_KEY = 'officecrew:prefs';

/**
 * 仅识别 OfficeCrew 桌面 App（主进程会在 UA 末尾加上 OfficeCrewDesktop/）。
 * 不能只看 Electron：Cursor 等内嵌浏览器的 UA 也带 Electron。
 */
export function isOfficeCrewDesktop(): boolean {
  return typeof navigator !== 'undefined' && /OfficeCrewDesktop\//.test(navigator.userAgent);
}

/** 桌面版默认不展示会话历史；其余环境默认展示。 */
export function defaultShowSessionHistory(): boolean {
  return !isOfficeCrewDesktop();
}

export interface UiPrefs {
  showNames: boolean;
  bubbles: WorldOptions['bubbles'];
  liveliness: WorldOptions['liveliness'];
  /** 昼夜循环：自动（本地时间）、始终白天或始终夜晚。 */
  daylight: DaylightMode;
  theme: NonNullable<WorldOptions['theme']>;
  /** 合成音效（总开关；默认关闭）。 */
  sound: boolean;
  /** 主音量与音效分类。 */
  sounds: SoundSettings;
  /** 标签页隐藏时用浏览器 Notification 提醒。 */
  browserNotifications: boolean;
  /**
   * 顶栏显示「会话历史」日历按钮。桌面版默认关闭（会话内容等同于本机对话记录）；
   * 浏览器 / 本机 Node 默认开启。
   */
  showSessionHistory: boolean;
  sidebarOpen: boolean;
  feedOpen: boolean;
  /** 侧边栏中隐藏的账号（AccountInfo.id）。 */
  hiddenAccounts: string[];
  /** 画面中不显示的办公室（RoomInfo.id）。 */
  hiddenRooms: string[];
  /** 画面中不显示的员工（AgentInfo.id）。 */
  hiddenAgents: string[];
  /** OfficeCrew World：第一个访客进入你的大楼时提示（每次连接一次）。默认开启。 */
  worldVisitNotify: boolean;
  /** 用看板代替办公室画面。只影响本机界面。 */
  board: boolean;
}

export const DEFAULT_PREFS: UiPrefs = {
  showNames: DEFAULT_WORLD_OPTIONS.showNames,
  bubbles: DEFAULT_WORLD_OPTIONS.bubbles,
  liveliness: DEFAULT_WORLD_OPTIONS.liveliness,
  daylight: 'auto',
  theme: 'auto',
  sound: false,
  sounds: DEFAULT_SOUND_SETTINGS,
  browserNotifications: false,
  showSessionHistory: defaultShowSessionHistory(),
  sidebarOpen: true,
  feedOpen: true,
  hiddenAccounts: [],
  hiddenRooms: [],
  hiddenAgents: [],
  worldVisitNotify: true,
  board: false,
};

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

const oneOf = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T =>
  typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);

/** 逐字段校验：未知或损坏的值回退到默认值。 */
export function sanitizePrefs(raw: unknown): UiPrefs {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const d = DEFAULT_PREFS;
  return {
    showNames: bool(o.showNames, d.showNames),
    bubbles: oneOf(o.bubbles, ['all', 'important', 'none'] as const, d.bubbles),
    liveliness: oneOf(o.liveliness, ['calm', 'normal', 'lively'] as const, d.liveliness),
    // 旧偏好：关闭的「昼夜」开关变成「始终白天」
    daylight: oneOf(o.daylight, ['auto', 'day', 'night'] as const, o.dayNight === false ? 'day' : d.daylight),
    theme: oneOf(o.theme, ['auto', 'none', 'christmas', 'halloween', 'mid_autumn', 'national_day', 'spring_festival'] as const, d.theme),
    sound: bool(o.sound, d.sound),
    sounds: sanitizeSoundSettings(o.sounds),
    browserNotifications: bool(o.browserNotifications, d.browserNotifications),
    showSessionHistory: bool(o.showSessionHistory, defaultShowSessionHistory()),
    sidebarOpen: bool(o.sidebarOpen, d.sidebarOpen),
    feedOpen: bool(o.feedOpen, d.feedOpen),
    hiddenAccounts: Array.isArray(o.hiddenAccounts) ? o.hiddenAccounts.filter((x): x is string => typeof x === 'string').slice(0, 20) : [],
    hiddenRooms: Array.isArray(o.hiddenRooms) ? o.hiddenRooms.filter((x): x is string => typeof x === 'string').slice(0, 80) : [],
    hiddenAgents: Array.isArray(o.hiddenAgents) ? o.hiddenAgents.filter((x): x is string => typeof x === 'string').slice(0, 200) : [],
    worldVisitNotify: bool(o.worldVisitNotify, d.worldVisitNotify),
    board: bool(o.board, d.board),
  };
}

export function loadPrefs(storage: StorageLike | null): UiPrefs {
  if (!storage) return { ...DEFAULT_PREFS };
  try {
    const raw = storage.getItem(PREFS_KEY);
    return sanitizePrefs(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function savePrefs(storage: StorageLike | null, prefs: UiPrefs): void {
  if (!storage) return;
  try {
    storage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // 存储已满或被禁用（无痕标签页）：偏好只在本会话内有效。
  }
}

/** 世界（canvas）消费的那部分偏好。 */
export function worldOptionsFrom(p: UiPrefs): Partial<WorldOptions> {
  return {
    showNames: p.showNames,
    bubbles: p.bubbles,
    liveliness: p.liveliness,
    dayNight: p.daylight !== 'day',
    daylight: p.daylight,
    theme: p.theme,
    hiddenRooms: p.hiddenRooms,
    hiddenAgents: p.hiddenAgents,
  };
}

/** 带保护的 localStorage，应对访问时抛异常的浏览器。 */
export function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * 从旧名称迁移（OfficeCrew，直到 1.0.0）：当时的键是 `officecrew:prefs`、
 * `officecrew:update-seen`、`officecrew.wallets.v1`……之后改为以 `officecrew` 开头。
 */
const LEGACY_NAME = 'habblaud';
const LEGACY_PREFIXES = [`${LEGACY_NAME}:`, `${LEGACY_NAME}.`];
const NAME = 'officecrew';

type ListableStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

/**
 * 把旧名称的键改名，让升级的用户不丢失偏好和硬币。
 * 在启动时、任何读取之前运行。如果新键已存在，则以新键为准，旧键只被删除。
 * 返回复制了多少个键。
 */
export function migrateLegacyKeys(storage: ListableStorage | null): number {
  if (!storage) return 0;
  const legacy: string[] = [];
  try {
    // 先列出来再改动：遍历过程中删除会改变 key(i) 的索引。
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key && LEGACY_PREFIXES.some((p) => key.startsWith(p))) legacy.push(key);
    }
  } catch {
    return 0;
  }
  let copied = 0;
  for (const old of legacy) {
    try {
      const value = storage.getItem(old);
      const key = NAME + old.slice(LEGACY_NAME.length);
      if (value !== null && storage.getItem(key) === null) {
        storage.setItem(key, value);
        copied++;
      }
      // 复制完再删除：如果写入失败（配额已满），旧键保留到下一次。
      storage.removeItem(old);
    } catch {
      // 继续处理其他键
    }
  }
  return copied;
}
