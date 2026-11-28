// OfficeCrew World 玩家的自我介绍短语：协议只传 id（IntroId）；文本在
// 查看者的浏览器中翻译。纯代码：无 Node 也无 DOM。
import { tr } from '../i18n';
import { INTRO_IDS, type IntroId } from './protocol';

export { INTRO_IDS, type IntroId };

/** 每个 id 一个函数（tr 在调用时按当前语言执行）。Record 强制要求覆盖所有 id。 */
const LABELS: Readonly<Record<IntroId, () => string>> = {
  night_owl: () => tr('Codo de madrugada'),
  early_bird: () => tr('Acordo cedo para codar'),
  coffee: () => tr('Movido a café'),
  tea: () => tr('Time do chá'),
  tabs: () => tr('Time dos tabs'),
  spaces: () => tr('Time dos espaços'),
  dark_mode: () => tr('Modo escuro sempre'),
  light_mode: () => tr('Modo claro, sem medo'),
  vim: () => tr('Vim até o fim'),
  tests_first: () => tr('Testo antes de escrever'),
  ship_fast: () => tr('Entrego rápido'),
  refactor: () => tr('Refatorar é meu hobby'),
  pixel_art: () => tr('Fã de pixel art'),
  music: () => tr('Codo ouvindo música'),
  silence: () => tr('Codo em silêncio'),
  cats: () => tr('Gente de gato'),
  dogs: () => tr('Gente de cachorro'),
  open_source: () => tr('Vivo de código aberto'),
  learning: () => tr('Sempre aprendendo'),
  hello: () => tr('Oi, prazer!'),
};

export function isIntroId(v: unknown): v is IntroId {
  return typeof v === 'string' && (INTRO_IDS as readonly string[]).includes(v);
}

/** 当前语言下的短语文本（来自更新版本服务器的、此版本不认识的 id：返回 id 本身）。 */
export function introLabel(id: IntroId): string {
  return LABELS[id]?.() ?? String(id);
}

/** 所有短语，按 INTRO_IDS 的顺序（用于选择器）。 */
export function introOptions(): { id: IntroId; label: string }[] {
  return INTRO_IDS.map((id) => ({ id, label: introLabel(id) }));
}
