// 在浏览器中用它替代 locales/all.ts（见 vite.config.ts）：当前语言的词典通过
// client/src/main.ts 中的动态 import 加载，避免把三份词典都发给所有用户。
import type { Locale } from '../i18n';

export const DICTIONARIES: Partial<Record<Locale, Readonly<Record<string, string>>>> = {};
