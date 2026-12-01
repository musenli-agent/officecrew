// 一次性加载所有词典：服务端、脚本和测试使用本模块。在浏览器中，vite.config.ts
// 会把它替换为 locales/none.ts，客户端只加载当前激活语言的词典（client/src/main.ts）。
import type { Locale } from '../i18n';
import { EN } from './en';
import { ES } from './es';
import { FR } from './fr';
import { PT_BR } from './pt-BR';

export const DICTIONARIES: Partial<Record<Locale, Readonly<Record<string, string>>>> = { en: EN, es: ES, fr: FR, 'pt-BR': PT_BR };
