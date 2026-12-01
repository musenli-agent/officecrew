// OfficeCrew World 玩家的自我介绍短语：协议只传 id（IntroId）；文本在
// 查看者的浏览器中翻译。纯代码：无 Node 也无 DOM。
import { tr } from '../i18n';
import { INTRO_IDS, type IntroId } from './protocol';

export { INTRO_IDS, type IntroId };

/** 每个 id 一个函数（tr 在调用时按当前语言执行）。Record 强制要求覆盖所有 id。 */
const LABELS: Readonly<Record<IntroId, () => string>> = {
  night_owl: () => tr('我爱深夜写代码'),
  early_bird: () => tr('我爱早起写代码'),
  coffee: () => tr('咖啡驱动'),
  tea: () => tr('喝茶派'),
  tabs: () => tr('Tab 派'),
  spaces: () => tr('空格派'),
  dark_mode: () => tr('永远深色模式'),
  light_mode: () => tr('浅色模式，无所畏惧'),
  vim: () => tr('Vim 到底'),
  tests_first: () => tr('先写测试再写代码'),
  ship_fast: () => tr('快速交付'),
  refactor: () => tr('重构是我的爱好'),
  pixel_art: () => tr('像素艺术爱好者'),
  music: () => tr('听音乐写代码'),
  silence: () => tr('安静写代码'),
  cats: () => tr('猫派'),
  dogs: () => tr('狗派'),
  open_source: () => tr('开源到底'),
  learning: () => tr('一直在学习'),
  hello: () => tr('你好，很高兴认识你！'),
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
