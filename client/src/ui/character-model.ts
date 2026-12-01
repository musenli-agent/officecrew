// 角色编辑器，纯逻辑部分（不碰 DOM）：抽屉何时提供编辑、部件如何分组、样式标签
// 以及发送给服务器 `parts` 的内容。界面在 character-editor.ts。
import { PART_KEYS, type AppearanceParts, type PartKey } from '../../../shared/appearance';
import { isDemoId } from '../../../shared/timeline';
import type { AgentInfo } from '../../../shared/types';
import type { Appearance } from '../art/api';
import { tr } from '../../../shared/i18n';

export interface EditGate {
  /** 该 agent 仍在办公区。 */
  live: boolean;
  /** meta.terminal：OfficeCrew 只能从本机访问（本地绑定）。 */
  terminal: boolean;
  /** 页面是通过 localhost/127.x 打开的（其他来源服务器会拒绝）。 */
  local: boolean;
  replaying: boolean;
  mock: boolean;
}

/**
 * 是否显示「编辑角色」铅笔？仅对真实的主 agent、实时在线、未在退出（offline：服务器会
 * 返回 404）且具备本地访问权限（终端锁）时显示。
 */
export function canEditCharacter(a: Pick<AgentInfo, 'id' | 'kind' | 'status'>, g: EditGate): boolean {
  return a.kind === 'main' && a.status !== 'offline' && g.live && g.terminal && g.local && !g.replaying && !g.mock && !isDemoId(a.id);
}

/** 与 seed 随机生成的外观不同的部件（即放进 `parts` 的内容），按 PART_KEYS 顺序。 */
export function changedParts(base: Appearance, edited: Appearance): AppearanceParts {
  const out: Record<string, string> = {};
  for (const k of PART_KEYS) {
    const v = edited[k];
    if (v !== undefined && v !== base[k]) out[k] = v;
  }
  return out as AppearanceParts;
}

export interface EditorRow {
  key: PartKey;
  label: string;
  kind: 'style' | 'color';
}

export const EDITOR_GROUPS: readonly { title: string; rows: readonly EditorRow[] }[] = [
  { title: tr('肤色'), rows: [{ key: 'skin', label: tr('色调'), kind: 'color' }] },
  {
    title: tr('头发'),
    rows: [
      { key: 'hairStyle', label: tr('样式'), kind: 'style' },
      { key: 'hair', label: tr('颜色'), kind: 'color' },
    ],
  },
  { title: tr('胡须'), rows: [{ key: 'facialHair', label: tr('样式'), kind: 'style' }] },
  { title: tr('眼睛'), rows: [{ key: 'eyes', label: tr('颜色'), kind: 'color' }] },
  {
    title: tr('上装'),
    rows: [
      { key: 'topStyle', label: tr('样式'), kind: 'style' },
      { key: 'top', label: tr('颜色'), kind: 'color' },
      { key: 'topAccent', label: tr('细节'), kind: 'color' },
    ],
  },
  {
    title: tr('下装'),
    rows: [
      { key: 'bottomStyle', label: tr('样式'), kind: 'style' },
      { key: 'bottom', label: tr('颜色'), kind: 'color' },
    ],
  },
  { title: tr('鞋子'), rows: [{ key: 'shoes', label: tr('颜色'), kind: 'color' }] },
  {
    title: tr('配饰'),
    rows: [
      { key: 'accessory', label: tr('类型'), kind: 'style' },
      { key: 'accessoryColor', label: tr('颜色'), kind: 'color' },
    ],
  },
];

const STYLE_LABELS: Partial<Record<PartKey, Readonly<Record<string, string>>>> = {
  hairStyle: {
    short: tr('短发'), buzz: tr('寸头'), spiky: tr('刺猬头'), side_part: tr('偏分'), curly: tr('卷发'), afro: tr('爆炸头'),
    bob: tr('波波头'), long: tr('长发'), ponytail: tr('马尾'), bun: tr('丸子头'), pigtails: tr('双马尾'), mohawk: tr('莫西干头'),
    bald: tr('光头'), wavy: tr('波浪发'),
  },
  topStyle: {
    tshirt: tr('T 恤'), hoodie: tr('连帽衫'), shirt_tie: tr('衬衫领带'), sweater: tr('毛衣'), jacket: tr('夹克'),
    blouse: tr('女式上衣'), polo: tr('Polo 衫'),
  },
  bottomStyle: { pants: tr('长裤'), shorts: tr('短裤'), skirt: tr('裙子') },
  accessory: {
    none: tr('无'), glasses: tr('眼镜'), sunglasses: tr('墨镜'), headphones: tr('耳机'), cap: tr('鸭舌帽'), beanie: tr('毛线帽'),
    earrings: tr('耳环'), bow: tr('蝴蝶结'),
  },
  facialHair: { none: tr('无胡须'), stubble: tr('胡茬'), beard: tr('胡须'), mustache: tr('小胡子'), goatee: tr('山羊胡') },
};

/** 某个样式的界面标签（头发、衣服、配饰……）。 */
export function styleLabel(key: PartKey, value: string): string {
  return STYLE_LABELS[key]?.[value] ?? value;
}

/** 这一行是否以当前外观显示？（没有配饰时就没有配饰颜色可选） */
export function rowVisible(r: EditorRow, a: Pick<Appearance, 'accessory'>): boolean {
  return !(r.key === 'accessoryColor' && a.accessory === 'none');
}
