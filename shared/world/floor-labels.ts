// 虚构项目名的翻译标签（shared/world/floor-names.ts）：世界里一栋楼的每个楼层
// 从列表中取得一个 id，由服务器根据楼层的随机 id 抽取，访问者看到 "Projeto Ipê"
// （"Project Ipê"、"Proyecto Ipê"、"Projet Ipê"）。标签随楼层 id 一起变化（24 小时 ± 6 小时）。
import { tr } from '../i18n';
import { FLOOR_NAME_IDS, type FloorNameId } from './floor-names';

const LABELS: Record<FloorNameId, () => string> = {
  // 树
  ipe: () => tr('风铃木项目'),
  jacaranda: () => tr('蓝花楹项目'),
  jatoba: () => tr('孪叶苏木项目'),
  peroba: () => tr('佩罗巴木项目'),
  cedro: () => tr('雪松项目'),
  aroeira: () => tr('胡椒木项目'),
  araucaria: () => tr('南洋杉项目'),
  buriti: () => tr('布里蒂棕项目'),
  carnauba: () => tr('巴西棕项目'),
  figueira: () => tr('无花果项目'),
  oliveira: () => tr('橄榄项目'),
  carvalho: () => tr('橡树项目'),
  salgueiro: () => tr('柳树项目'),
  sequoia: () => tr('红杉项目'),
  baoba: () => tr('猴面包树项目'),
  acacia: () => tr('金合欢项目'),
  magnolia: () => tr('木兰项目'),
  cerejeira: () => tr('樱花项目'),
  pinheiro: () => tr('松树项目'),
  palmeira: () => tr('棕榈项目'),
  // 石头
  jade: () => tr('翡翠项目'),
  ambar: () => tr('琥珀项目'),
  ametista: () => tr('紫水晶项目'),
  quartzo: () => tr('石英项目'),
  topazio: () => tr('黄玉项目'),
  turmalina: () => tr('碧玺项目'),
  agata: () => tr('玛瑙项目'),
  onix: () => tr('缟玛瑙项目'),
  opala: () => tr('蛋白石项目'),
  safira: () => tr('蓝宝石项目'),
  rubi: () => tr('红宝石项目'),
  esmeralda: () => tr('祖母绿项目'),
  granada: () => tr('石榴石项目'),
  jaspe: () => tr('碧玉项目'),
  malaquita: () => tr('孔雀石项目'),
  obsidiana: () => tr('黑曜石项目'),
  turquesa: () => tr('绿松石项目'),
  citrino: () => tr('黄水晶项目'),
  peridoto: () => tr('橄榄石项目'),
  lapislazuli: () => tr('青金石项目'),
  // 星座（以及极光）
  aurora: () => tr('极光项目'),
  orion: () => tr('猎户座项目'),
  lyra: () => tr('天琴座项目'),
  cygnus: () => tr('天鹅座项目'),
  draco: () => tr('天龙座项目'),
  andromeda: () => tr('仙女座项目'),
  cassiopeia: () => tr('仙后座项目'),
  perseus: () => tr('英仙座项目'),
  phoenix: () => tr('凤凰座项目'),
  hydra: () => tr('长蛇座项目'),
  aquila: () => tr('天鹰座项目'),
  carina: () => tr('船底座项目'),
  vela: () => tr('船帆座项目'),
  centaurus: () => tr('半人马座项目'),
  crux: () => tr('南十字座项目'),
  pavo: () => tr('孔雀座项目'),
  columba: () => tr('天鸽座项目'),
  auriga: () => tr('御夫座项目'),
  lupus: () => tr('豺狼座项目'),
  tucana: () => tr('杜鹃座项目'),
};

export function isFloorNameId(v: unknown): v is FloorNameId {
  return typeof v === 'string' && (FLOOR_NAME_IDS as readonly string[]).includes(v);
}

/** 当前语言的 "Projeto Ipê"；此版本不认识的 id 只会变成 "Projeto"。 */
export function floorLabel(id: string): string {
  return isFloorNameId(id) ? LABELS[id]() : tr('项目');
}
