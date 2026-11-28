// 界面语言。葡萄牙语（pt-BR）仍是源语言：每段文本都用 PT 书写
// 并经过 tr()，由它返回当前语言的译文，若缺失则返回 PT 原文。
// 这样对使用葡萄牙语的人毫无变化，而翻译不完整也绝不会弄坏界面。
//
// 语言的选择（在加载本模块时执行一次）：
// - 浏览器：保存的偏好（设置 > 语言），否则用浏览器语言；
// - 服务器：OFFICECREW_LANG，否则系统语言（LC_ALL / LC_MESSAGES / LANG / Intl），排除英语（见
//   serverLocale）。
// 活动文本由服务器生成，因此跟随服务器的语言。
import { DICTIONARIES } from './locales/all';

export type Locale = 'pt-BR' | 'en' | 'es' | 'fr' | 'zh-CN';

/** 按选择器顺序排列；每种语言的名称用它自己的语言写，方便看不懂当前语言的人。 */
export const LOCALES: { id: Locale; name: string }[] = [
  { id: 'pt-BR', name: 'Português' },
  { id: 'en', name: 'English' },
  { id: 'es', name: 'Español' },
  { id: 'fr', name: 'Français' },
  { id: 'zh-CN', name: '简体中文' },
];

/** 浏览器中保存偏好的键。 */
export const LOCALE_STORAGE_KEY = 'officecrew:locale';

/** 可用的词典（PT 没有：它是源语言）。浏览器中初始为空：见 registerDictionary。 */
const DICTS: Partial<Record<Locale, Readonly<Record<string, string>>>> = { ...DICTIONARIES };

/** 浏览器只加载当前语言的词典，并在挂载界面之前在这里注册。 */
export function registerDictionary(l: Locale, dict: Readonly<Record<string, string>>): void {
  DICTS[l] = dict;
}

/** "fr-FR"、"fr_CA.UTF-8"、"pt"、"pt_BR"... -> 受支持的语言；若都不匹配则返回 undefined。 */
export function normalizeLocale(v: string | null | undefined): Locale | undefined {
  const s = (v ?? '').trim().toLowerCase().replaceAll('_', '-');
  if (!s) return undefined;
  // zh 是泛指的偏好；繁体变体仍然没有自己的译文。
  if (s === 'zh' || /^zh-(?:cn|sg)(?:[.\-@]|$)/.test(s) || /^zh-hans(?:[.\-@]|$)/.test(s)) return 'zh-CN';
  if (s === 'fr' || s.startsWith('fr-')) return 'fr';
  if (s === 'pt' || s.startsWith('pt-')) return 'pt-BR';
  if (s === 'en' || s.startsWith('en-')) return 'en';
  if (s === 'es' || s.startsWith('es-')) return 'es';
  return undefined;
}

/**
 * 服务器的语言（活动、提示、日志）。OFFICECREW_LANG 对任何语言都有效。对系统语言（LC_ALL、
 * LC_MESSAGES、LANG，最后是 Intl）只采用法语、西班牙语或葡萄牙语，不采用英语：很多机器和
 * 容器默认就是英语（en_US，或者没有 LANG 时 Node 的 en-US），即使用户使用其他语言，办公室
 * 也会自己换语言。要让服务器使用英语：OFFICECREW_LANG=en。
 */
export function serverLocale(env: Record<string, string | undefined>, intl?: string): Locale {
  const own = normalizeLocale(env.OFFICECREW_LANG);
  if (own) return own;
  for (const v of [env.LC_ALL, env.LC_MESSAGES, env.LANG, intl]) {
    const n = normalizeLocale(v);
    if (n && n !== 'en') return n;
  }
  return 'pt-BR';
}

function detect(): Locale {
  const g = globalThis as {
    window?: unknown;
    localStorage?: { getItem(k: string): string | null };
    navigator?: { languages?: readonly string[]; language?: string };
    process?: { env?: Record<string, string | undefined> };
  };
  if (g.window !== undefined) {
    try {
      const choice = g.localStorage?.getItem(LOCALE_STORAGE_KEY);
      if (choice === 'auto') {
        for (const language of g.navigator?.languages ?? [g.navigator?.language ?? '']) {
          const locale = normalizeLocale(language);
          if (locale) return locale;
        }
      }
      const saved = normalizeLocale(choice);
      if (saved) return saved;
    } catch {
      // localStorage 被禁用（隐私模式、iframe）：转而使用浏览器语言。
    }
    return 'zh-CN';
  }
  const env = g.process?.env ?? {};
  // 测试会比较 PT 文本：即使在其他语言的机器上也保持 PT。
  if (env.VITEST) return normalizeLocale(env.OFFICECREW_LANG_TEST) ?? 'pt-BR';
  let intl: string | undefined;
  try {
    intl = Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    intl = undefined;
  }
  return serverLocale(env, intl);
}

let current: Locale = detect();

export function getLocale(): Locale {
  return current;
}

/** 切换当前语言（测试用；在浏览器中通过界面切换会重新加载页面）。 */
export function setLocale(l: Locale): void {
  current = l;
}

/**
 * 翻译用 PT 书写的文本。编号空缺（{0}、{1}...）按顺序由 `args` 填充；翻译
 * 可以重新排列它们的顺序。当前语言没有译文时，返回原文。
 */
export function tr(src: string, args?: readonly unknown[]): string {
  const dict = DICTS[current];
  const s = (dict && dict[src]) || src;
  if (!args || args.length === 0) return s;
  return s.replace(/\{(\d+)\}/g, (m, i: string) => (Number(i) < args.length ? String(args[Number(i)]) : m));
}

/** Intl 格式的语言（日期、数字）。 */
export function intlLocale(): string {
  if (current === 'zh-CN') return 'zh-CN';
  return current === 'fr' ? 'fr-FR' : current === 'en' ? 'en-US' : current === 'es' ? 'es' : 'pt-BR';
}
