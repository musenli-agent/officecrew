import type { Locale } from '../i18n';
import type { WorldLocale } from './protocol';

/** World 的公共服务器目前仍只接受协议中的四种语言。 */
export function toWorldLocale(locale: Locale): WorldLocale {
  return locale === 'zh-CN' ? 'en' : locale;
}
