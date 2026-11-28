// 客户端入口：先加载当前语言的词典（只有它会被送到浏览器），再加载 app
//（client/src/app.ts），因为多个模块在加载时就会调用 tr()。若词典加载失败，则保持葡萄牙语。
import { getLocale, registerDictionary, type Locale } from '../../shared/i18n';

const LOADERS: Partial<Record<Locale, () => Promise<Readonly<Record<string, string>>>>> = {
  en: () => import('../../shared/locales/en').then((m) => m.EN),
  es: () => import('../../shared/locales/es').then((m) => m.ES),
  fr: () => import('../../shared/locales/fr').then((m) => m.FR),
  'zh-CN': () => import('../../shared/locales/zh-CN').then((m) => m.ZH_CN),
};

const locale = getLocale();
const load = LOADERS[locale];
const dictionary = load ? load().then((d) => registerDictionary(locale, d)).catch(() => undefined) : Promise.resolve();
void dictionary.then(() => import('./app')).then((app) => app.start());
