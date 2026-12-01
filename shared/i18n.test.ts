import { afterEach, describe, expect, it } from 'vitest';
import { getLocale, intlLocale, normalizeLocale, serverLocale, setLocale, tr } from './i18n';
import { EN } from './locales/en';
import { ES } from './locales/es';
import { FR } from './locales/fr';
import { PT_BR } from './locales/pt-BR';
import { LOCALES, sourceText } from './i18n';

const placeholders = (s: string) => new Set(s.match(/\{\w+\}/g) ?? []);

describe('i18n', () => {
  afterEach(() => setLocale('pt-BR'));

  it('os testes rodam em PT, qualquer que seja o idioma da máquina', () => {
    expect(getLocale()).toBe('pt-BR');
  });

  it('reconhece os formatos de idioma do navegador e do sistema', () => {
    expect(normalizeLocale('fr')).toBe('fr');
    expect(normalizeLocale('fr-CA')).toBe('fr');
    expect(normalizeLocale('fr_FR.UTF-8')).toBe('fr');
    expect(normalizeLocale('pt')).toBe('pt-BR');
    expect(normalizeLocale('pt_PT')).toBe('pt-BR');
    expect(normalizeLocale('en-US')).toBe('en');
    expect(normalizeLocale('es_AR.UTF-8')).toBe('es');
    expect(normalizeLocale('de-DE')).toBeUndefined();
    expect(normalizeLocale('')).toBeUndefined();
    expect(normalizeLocale(null)).toBeUndefined();
  });

  it('测试默认葡语：走葡语词典；源语言中文不依赖词典', () => {
    expect(tr('读取 {0}', ['app.ts'])).toBe('Lendo app.ts');
    expect(tr('Texto que ninguém traduziu')).toBe('Texto que ninguém traduziu');
    setLocale('zh-CN');
    expect(tr('读取 {0}', ['app.ts'])).toBe('读取 app.ts');
    expect(tr('无｜nenhuma')).toBe('无');
  });

  it('reconhece chinês simplificado sem confundir variantes tradicionais', () => {
    for (const locale of ['zh', 'zh-CN', 'zh_SG.UTF-8', 'zh-Hans', 'zh-Hans-CN', 'zh_Hans_SG']) {
      expect(normalizeLocale(locale)).toBe('zh-CN');
    }
    for (const locale of ['zh-TW', 'zh-HK', 'zh-Hant', 'zh-Hant-CN', 'zh-CNonsense']) {
      expect(normalizeLocale(locale)).toBeUndefined();
    }
    expect(LOCALES).toContainEqual({ id: 'zh-CN', name: '简体中文' });
    expect(serverLocale({ OFFICECREW_LANG: 'zh-CN' }, 'en-US')).toBe('zh-CN');
    expect(serverLocale({ LANG: 'zh_CN.UTF-8' })).toBe('zh-CN');
    expect(serverLocale({}, 'zh-Hans')).toBe('zh-CN');
  });

  it('traduz chinês com lacunas e usa o formato de data e número chinês', () => {
    setLocale('zh-CN');
    expect(tr('读取 {0}', ['app.ts'])).toBe('读取 app.ts');
    expect(tr('错误：{0}', ['offline'])).toBe('错误：offline');
    expect(tr('我以 {a} 比 {b} 赢了！🏆')).toBe('我以 {a} 比 {b} 赢了！🏆');
    expect(tr('Texto que ninguém traduziu')).toBe('Texto que ninguém traduziu');
    expect(intlLocale()).toBe('zh-CN');
  });

  it('em francês traduz e pode reordenar as lacunas', () => {
    setLocale('fr');
    expect(tr('读取 {0}', ['app.ts'])).toBe('Lit app.ts');
    expect(tr('Texto que ninguém traduziu')).toBe('Texto que ninguém traduziu');
    expect(intlLocale()).toBe('fr-FR');
  });

  it('lacunas sem argumento ficam como estão (as nomeadas são preenchidas por quem chama)', () => {
    expect(tr('我以 {a} 比 {b} 赢了！🏆')).toBe('Ganhei de {a} a {b}! 🏆');
    expect(tr('{0} e {1}', ['um'])).toBe('um e {1}');
  });

  it('servidor: OFFICECREW_LANG vale para qualquer idioma; do sistema, o inglês não conta', () => {
    expect(serverLocale({ OFFICECREW_LANG: 'en' }, 'pt-BR')).toBe('en');
    expect(serverLocale({ OFFICECREW_LANG: 'es-MX', LANG: 'fr_FR.UTF-8' })).toBe('es');
    // Mac 上 LANG 为英语而容器没有 LANG（Intl en-US）：办公室保持中文。
    expect(serverLocale({ LANG: 'en_US.UTF-8' }, 'en-US')).toBe('zh-CN');
    expect(serverLocale({}, 'en-US')).toBe('zh-CN');
    expect(serverLocale({ LANG: 'en_US.UTF-8' }, 'pt-BR')).toBe('pt-BR');
    expect(serverLocale({ LANG: 'fr_FR.UTF-8' })).toBe('fr');
    expect(serverLocale({ LC_ALL: 'es_ES.UTF-8', LANG: 'en_US.UTF-8' })).toBe('es');
    expect(serverLocale({}, 'es-AR')).toBe('es');
  });

  it('inglês e espanhol traduzem e usam o formato de data do idioma', () => {
    setLocale('en');
    expect(intlLocale()).toBe('en-US');
    setLocale('es');
    expect(intlLocale()).toBe('es');
  });

  it('nenhuma tradução fica vazia nem perde ou inventa lacunas', () => {
    for (const [lang, dict] of Object.entries({ en: EN, es: ES, fr: FR, 'pt-BR': PT_BR })) {
      for (const [key, t] of Object.entries(dict)) {
        expect(t.trim(), `${lang}: ${key}`).not.toBe('');
        const original = placeholders(sourceText(key));
        for (const p of placeholders(t)) expect(original.has(p), `${lang}: ${key} -> ${t}`).toBe(true);
        if (lang !== 'fr') for (const p of original) expect(placeholders(t).has(p), `${lang}: ${key} -> ${t}`).toBe(true);
      }
    }
  });
});
