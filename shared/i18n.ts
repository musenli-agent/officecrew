// 界面语言。简体中文（zh-CN）是源语言：每段文本都用中文写在 tr() 里，由它返回当前语言的译文，
// 若缺失则返回中文原文。这样中文界面不依赖词典，翻译不完整也不会弄坏界面。
//
// 同一句中文对应多条外文时（葡语大小写、单复数等），源码里写成 `中文｜context`，界面只显示
// 竖线左边。
//
// 语言的选择（在加载本模块时执行一次）：
// - 浏览器：保存的偏好（设置 > 语言），否则用浏览器语言，再否则简体中文；
// - 服务器：OFFICECREW_LANG，否则系统语言（LC_ALL / LC_MESSAGES / LANG / Intl），排除英语（见
//   serverLocale）。
// 活动文本由服务器生成，因此跟随服务器的语言。
import { DICTIONARIES } from './locales/all';

export type Locale = 'pt-BR' | 'en' | 'es' | 'fr' | 'zh-CN';

/** 按选择器顺序排列；每种语言的名称用它自己的语言写，方便看不懂当前语言的人。 */
export const LOCALES: { id: Locale; name: string }[] = [
  { id: 'zh-CN', name: '简体中文' },
  { id: 'en', name: 'English' },
  { id: 'pt-BR', name: 'Português' },
  { id: 'es', name: 'Español' },
  { id: 'fr', name: 'Français' },
];

/** 浏览器中保存偏好的键。 */
export const LOCALE_STORAGE_KEY = 'officecrew:locale';

/** 源语言键里区分同文不同译的标记；界面不显示它及后面的内容。 */
export const SOURCE_CONTEXT_SEP = '｜';

/** 可用的词典（zh-CN 没有：它是源语言）。浏览器中初始为空：见 registerDictionary。 */
const DICTS: Partial<Record<Locale, Readonly<Record<string, string>>>> = { ...DICTIONARIES };

/** 浏览器只加载当前语言的词典，并在挂载界面之前在这里注册。 */
export function registerDictionary(l: Locale, dict: Readonly<Record<string, string>>): void {
  DICTS[l] = dict;
}

export function sourceText(src: string): string {
  const i = src.indexOf(SOURCE_CONTEXT_SEP);
  return i === -1 ? src : src.slice(0, i);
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
 * LC_MESSAGES、LANG，最后是 Intl）只采用中文、法语、西班牙语或葡萄牙语，不采用英语：很多机器和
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
  return 'zh-CN';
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
  // 测试会比较葡语文本：即使在其他语言的机器上也保持 PT，以便旧断言继续成立。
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
 * 翻译用中文书写的文本。编号空缺（{0}、{1}...）按顺序由 `args` 填充；翻译
 * 可以重新排列它们的顺序。当前语言没有译文时，返回中文原文（不含 ｜ 后的上下文）。
 */
export function tr(src: string, args?: readonly unknown[]): string {
  const dict = DICTS[current];
  const s = (dict && dict[src]) || sourceText(src);
  if (!args || args.length === 0) return s;
  return s.replace(/\{(\d+)\}/g, (m, i: string) => (Number(i) < args.length ? String(args[Number(i)]) : m));
}

/** Intl 格式的语言（日期、数字）。 */
export function intlLocale(): string {
  if (current === 'zh-CN') return 'zh-CN';
  return current === 'fr' ? 'fr-FR' : current === 'en' ? 'en-US' : current === 'es' ? 'es' : 'pt-BR';
}
