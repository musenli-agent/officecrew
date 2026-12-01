// OfficeCrew World 玩家名字的规则（第 1 阶段契约，第 1 节）。OfficeCrew 发送前先校验，
// 以便立刻提示；最终决定权在世界服务器，它应用同样的规则，外加只存在于那边的屏蔽词列表。
// 只导入 ./protocol：可以原样复制到世界服务器。纯代码：无 Node 也无 DOM。
//
// 名字经过 NFC、去首尾空白并合并重复空格之后：
// - 长度为 3 到 20 个字符（码点）；
// - 只含字母、组合重音（在一个字母之后最多连续 3 个）、数字 0-9、空格、`_`、`-` 和 `.`，
//   并且至少有一个字母；
// - 不含控制字符、格式字符、方向标记、特殊空格或不可见字符（包括 Unicode 中
//   归类为字母但什么也不显示的字符，例如 Hangul 填充符 U+3164）；
// - 只使用一种文字系统（拉丁、西里尔、希腊、阿拉伯...）；日语（kanji + hiragana + katakana）、韩语
//   （hangul + hanja）和中文（han + bopomofo）算作同一种；
// - 不是保留名（按 key 比较，去掉空格以及 `_`、`-`、`.`）。
// 唯一性 key（playerNameKey）会把仅在宽度、大小写、重音或空格上有差异的名字视为相同。
import { PLAYER_NAME_LIMITS, RESERVED_PLAYER_NAMES } from './protocol';

/** 名字被拒绝的原因（服务器只返回代码；这里的原因为了生成本地提示）。 */
export type PlayerNameProblem =
  | 'type' // 不是文本
  | 'length' // 不在 3 到 20 个字符之间
  | 'invisible' // 控制、格式、方向、特殊空格或不可见字符
  | 'chars' // 字符不在允许列表中（或叠加了太多重音）
  | 'scripts' // 含多个文字系统的字母
  | 'no_letter' // 没有字母
  | 'reserved'; // 保留名

export type PlayerNameResult =
  | { ok: true; name: string; key: string }
  | { ok: false; code: 'name_invalid' | 'name_blocked'; problem: PlayerNameProblem };

/** 一个字母之后允许的连续组合重音数（更多就是 "zalgo 文本"）。 */
const MAX_MARKS = 3;

/**
 * 不可见之类：控制、格式、私有区、未分配（\p{C}）、行分隔符和段落分隔符、
 * 默认被忽略的字符（ZWJ、变体选择符、Hangul 填充符...）以及方向标记。
 */
const INVISIBLE = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\p{Bidi_Control}]/u;
/** 不是普通空格的空格（NBSP、表意空格、tab...）。 */
const ODD_SPACE = /(?! )[\p{Zs}\s]/u;
const LETTER = /^\p{L}$/u;
const MARK = /^\p{M}$/u;
const OTHER_ALLOWED = /^[0-9 _.-]$/;

/** 已识别的文字系统，依据 Unicode 的 Script_Extensions。 */
const SCRIPTS = [
  'Latin', 'Greek', 'Cyrillic', 'Armenian', 'Hebrew', 'Arabic', 'Syriac', 'Thaana', 'Devanagari', 'Bengali', 'Gurmukhi',
  'Gujarati', 'Oriya', 'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Sinhala', 'Thai', 'Lao', 'Tibetan', 'Myanmar',
  'Georgian', 'Hangul', 'Ethiopic', 'Khmer', 'Mongolian', 'Hiragana', 'Katakana', 'Bopomofo', 'Han',
] as const;
const SCRIPT_RE = SCRIPTS.map((s) => [s, new RegExp(`^\\p{Script_Extensions=${s}}$`, 'u')] as const);
/** 不在列表中的某个文字系统的字母：单独出现时有效（两个未知系统一起无法区分）。 */
const OTHER = 'Other';
/** 视为同一种文字系统的组合。 */
const WRITING_SYSTEMS: readonly (readonly string[])[] = [
  ...SCRIPTS.map((s) => [s]),
  ['Han', 'Hiragana', 'Katakana'],
  ['Hangul', 'Han'],
  ['Han', 'Bopomofo'],
  [OTHER],
];

function scriptsOf(letter: string): string[] {
  const found = SCRIPT_RE.filter(([, re]) => re.test(letter)).map(([s]) => s);
  return found.length ? found : [OTHER];
}

/** 这些字母能归入同一种文字系统吗？（每个字母可能属于多个系统，例如日语的 "ー"。） */
function oneWritingSystem(letters: readonly string[]): boolean {
  const sets = [...new Set(letters)].map(scriptsOf);
  return WRITING_SYSTEMS.some((system) => sets.every((s) => s.some((x) => system.includes(x))));
}

/** 去掉首尾空格并合并重复空格的名字（只处理普通空格：其他空格会被拒绝）。 */
function tidy(raw: string): string {
  return raw.normalize('NFC').trim().replace(/ {2,}/g, ' ');
}

/**
 * 名字的唯一性 key：NFKC → 小写 → 去掉变音符 → 合并空格。"Márcio"、"MARCIO"、
 * "ｍａｒｃｉｏ" 和 "marcio " 会得到同一个 key。
 */
export function playerNameKey(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\p{Mn}\p{Me}]/gu, '')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 去掉允许的分隔符（空格、`_`、`-`、`.`）后的 key，用于与保留名比较。 */
function compactKey(key: string): string {
  return key.replace(/[ _.-]/g, '');
}

const invalid = (problem: PlayerNameProblem): PlayerNameResult => ({ ok: false, code: 'name_invalid', problem });

/** 校验并整理玩家名；返回要保存的名字及其 key，或服务器的代码和原因。 */
export function parsePlayerName(raw: unknown): PlayerNameResult {
  if (typeof raw !== 'string') return invalid('type');
  // 超长文本直接不处理。
  if (raw.length > PLAYER_NAME_LIMITS.max * 8) return invalid('length');
  const name = tidy(raw);
  if (INVISIBLE.test(name) || ODD_SPACE.test(name)) return invalid('invisible');
  const chars = [...name];
  if (chars.length < PLAYER_NAME_LIMITS.min || chars.length > PLAYER_NAME_LIMITS.max) return invalid('length');
  const letters: string[] = [];
  let marks = 0;
  let prevLetter = false;
  for (const ch of chars) {
    if (LETTER.test(ch)) {
      letters.push(ch);
      marks = 0;
      prevLetter = true;
    } else if (MARK.test(ch)) {
      if (!prevLetter || ++marks > MAX_MARKS) return invalid('chars');
    } else if (OTHER_ALLOWED.test(ch)) {
      marks = 0;
      prevLetter = false;
    } else return invalid('chars');
  }
  if (!letters.length) return invalid('no_letter');
  if (!oneWritingSystem(letters)) return invalid('scripts');
  const key = playerNameKey(name);
  if ((RESERVED_PLAYER_NAMES as readonly string[]).includes(compactKey(key))) return { ok: false, code: 'name_blocked', problem: 'reserved' };
  return { ok: true, name, key };
}
