// 人物的短台词（气泡）——纯数据。`{nome}` = 一位同事，`{sala}` = 一个项目，
// `{v}` = 赌注金额，`{a}`/`{b}` = 比分。这里没有依赖说话者性别的内容。
import type { TraitId } from './persona';
import { tr } from '../../../../shared/i18n';

export type Pool = readonly string[];

export const INVITE = {
  tv: [tr('看电视吗？📺'), tr('来点爆米花？🍿'), tr('节目要开始了！'), tr('一起看会儿电视？')],
  futebol: [tr('比赛快开始了！⚽'), tr('一起看球吗？'), tr('德比大战开场了！⚽')],
  novela: [tr('电视剧开播了！📺'), tr('看今天这集吗？')],
  desenho: [tr('动画片开播了！😄'), tr('一起看动画？')],
  videogame: [tr('来局游戏？🎮'), tr('赌你赢不了我 🎮'), tr('游戏，三局两胜！')],
  arcade: [tr('玩街机吗？👾'), tr('我要打破你的纪录 👾'), tr('去玩街机？')],
  pingpong: [tr('乒乓球？🏓'), tr('快速来一局？🏓'), tr('来打乒乓球！')],
  pingpongRival: [tr('乒乓球等你来挑战 😏'), tr('乒乓球再战一局？🏓')],
  kitchen: [tr('喝杯咖啡？☕'), tr('咖啡时间？☕'), tr('去厨房歇会儿？')],
  kitchenGossip: [tr('我有八卦…👀'), tr('厨房集合，有新消息 👀')],
  talk: [tr('嘿，还好吗？'), tr('嘿，{nome}！'), tr('聊会儿？'), tr('嘿，{nome}！最近怎样？')],
  rps: [tr('石头剪刀布，押 🪙{v}？'), tr('我押 🪙{v} 玩石头剪刀布！'), tr('石头剪刀布？🪙{v}！')],
  rpsHonor: [tr('石头剪刀布？只争荣誉 😅'), tr('不押钱玩石头剪刀布？')],
  mirror: [tr('该补个妆了？💄'), tr('照照镜子，整理一下 ✨')],
} satisfies Record<string, Pool>;

export const ACCEPT: Pool = [tr('走吧！'), tr('出发！'), 'Fechado! 🤝', tr('马上来！'), tr('好呀！'), tr('当然！'), tr('没问题！')];
export const ACCEPT_BET: Pool = ['Fechado! 🤝', tr('准备好钱包 💰'), tr('你输定了！'), tr('成交！')];
export const ACCEPT_BROKE: Pool = [tr('没钱了 😅 只争荣誉！'), tr('没有 🪙…不押钱玩？')];
export const ACCEPT_SLEEPY: Pool = [tr('啊？哦…好吧 😴'), tr('醒了！走吧。'), tr('再睡五分钟…算了，走吧。')];
export const ACCEPT_SHELL: Pool = [tr('构建还在跑…走吧！⏳'), tr('命令还在运行，有时间 ⏳'), tr('反正也在等终端…')];
export const ACCEPT_STINGY: Pool = [tr('押注？小玩一下 💰'), tr('少押一点，好吗？')];

export const TV = {
  futebol: {
    goal: ['GOOOL! ⚽', tr('进球啦！！'), tr('好球！⚽'), tr('世界波！')],
    miss: ['Uuuuh! 😱', tr('打中门柱了！'), tr('就差一点！'), tr('这都没进？！')],
    against: [tr('糟了！对方进球了 😩'), tr('太难了…'), tr('后防醒醒！'), tr('不敢相信…')],
    talk: [tr('裁判太黑了！😤'), tr('这配合绝了！'), tr('这门将太强了'), tr('加油！'), tr('那是点球！'), tr('踢得真好！')],
  },
  novela: {
    twist: [tr('不会吧！😱'), tr('我就知道！'), tr('神反转！'), tr('不可能！！')],
    love: [tr('这两个人！😍'), 'Finalmente! 😍', tr('好浪漫…')],
    talk: [tr('嘘，要开始了！'), tr('别哭…😭'), tr('这个反派真坏'), tr('明天大结局！')],
  },
  desenho: {
    funny: ['KKKKK 😂', tr('哈哈哈！'), tr('笑死了 😂'), tr('这动画太棒了！')],
    talk: [tr('我小时候看过！'), tr('经典！'), tr('看他的表情 😂')],
  },
  end: [tr('太好看了！'), tr('明天继续看 📺'), tr('这集太精彩了！'), tr('这次休息值了！')],
} as const;

export const GAME = {
  trash: [tr('我要超车啦！🏎️'), tr('怎么这么卡？！'), 'Combo! 💥', tr('这不算！'), tr('太轻松了 😎'), tr('刚热身而已…'), tr('谁也挡不住我！'), tr('看好了！')],
  round: [tr('这局我赢了！🏆'), tr('一比零！'), tr('接招！')],
  cheer: [tr('加油，{nome}！'), tr('哇哦！'), tr('这配合绝了！'), tr('快按按钮！')],
};

export const PINGPONG = {
  point: [tr('得分！🏓'), tr('接招！'), tr('擦边球！'), tr('扣杀！'), tr('这球你接得住吗！')],
  cheer: [tr('漂亮！'), tr('加油，{nome}！'), tr('哇哦！'), tr('好球！')],
  final: ['{a} a {b}! 🏆', tr('我以 {a} 比 {b} 赢了！🏆')],
};

export const RPS = {
  count: [tr('石头…'), tr('剪刀…'), tr('布！')],
  tie: [tr('平局！再来！'), tr('英雄所见略同 😂'), tr('再来！')],
  win: [tr('我赢啦！💰'), tr('今天是我的幸运日！'), tr('把 🪙 交出来！'), tr('轻轻松松 😎'), tr('早就知道了！')],
  winHonor: [tr('我赢啦！😎'), tr('早就知道了！'), tr('今天是我的幸运日！')],
  lose: [tr('那局不算！'), tr('你运气真好…'), tr('我的钱…😭'), tr('好好好…'), tr('我明明想出石头！')],
  rematch: [tr('再来一局！'), tr('三局两胜！'), tr('再来，这次认真了！')],
  stalemate: [tr('算了算了 😅'), tr('那就平局吧。')],
  watch: ['KKKKK', tr('哇！'), tr('糟糕！'), tr('付钱！')],
};

export const MIRROR = {
  solo: ['Arrasei ✨', tr('今天状态火热 😎'), tr('发型完美 ✅'), tr('造型通过 ✨'), tr('头发真不听话…'), tr('下场会议准备就绪 ✨')],
  lipstick: [tr('口红完美 💄'), tr('这才对嘛 💋')],
  duo: [tr('借下梳子？'), tr('真好看！'), tr('我看起来怎么样？'), tr('太惊艳了！')],
};

export const CHAT = {
  fofoca: [tr('看到 {nome} 的提交了吗？👀'), tr('听说 {sala} 今天要上线…'), tr('{nome} 被同一个 bug 卡了好几个小时 🤫'), tr('听说有披萨 🍕'), tr('你知道 {nome} 玩石头剪刀布总爱梭哈吗？')],
  work: [tr('我的构建一次就过了 😎'), tr('{sala} 这个 bug 太难了'), tr('周五部署？😈'), tr('谁动了 package-lock？！'), tr('测试全绿 ✅'), tr('还在等审查…'), tr('写了 300 行，删了 400 行'), tr('今天把 {sala} 全重构了')],
  cafeina: [tr('这咖啡够劲！'), tr('已经第五杯咖啡了 ☕'), tr('没咖啡就没法编译 ☕')],
  piadas: [tr('在我电脑上能跑！😂'), tr('程序员为什么看医生？bug 太多了 🐛'), tr('世界上有 10 种人…😏'), tr('提交：“最后微调（这次是真的）”'), tr('我的代码没有 bug，只有惊喜功能')],
  esporte: [tr('昨天球赛看了吗？⚽'), tr('周末一起跑步？')],
  series: [tr('有人看最新一集了吗？📺'), tr('求别剧透！')],
  games: [tr('昨天把游戏通关了 🎮'), tr('今晚联机吗？')],
  leitura: [tr('正在看一本好书 📚'), tr('那本书看完了！')],
  calma: [tr('深呼吸…总会编译成功的 🧘'), tr('一步一步来。')],
  apostas: [tr('一会儿谁来玩石头剪刀布？🎲'), tr('今天运气不错 🍀')],
  economia: [tr('攒 🪙 去度假'), tr('免费咖啡最好喝')],
  generic: [tr('周末有安排吗？'), tr('我需要放个假 🏖️'), tr('今天真不容易啊'), tr('今天忙疯了')],
  react: ['KKKKK', tr('真的假的？！'), tr('不敢相信 😮'), tr('确实！'), tr('哈哈哈'), tr('可不是嘛…'), '👀', tr('对呀'), tr('不会吧！'), tr('拜托！')],
  laugh: ['KKKKK', tr('哈哈哈！'), '😂😂😂'],
};

/** 因为工作被叫回而离开圈子。 */
export const CALLED: Pool = [tr('哎呀，叫我了！🏃'), tr('得走了，来活儿了'), tr('马上回来！'), tr('哎呀，得走了！')];
export const SHELL_DONE: Pool = [tr('我的命令跑完了！🏃'), tr('构建好了，得走了！')];

/** 每个特质倾向的闲聊话题。 */
export const TRAIT_TOPICS: Partial<Record<TraitId, keyof typeof CHAT>> = {
  fofoca: 'fofoca',
  cafeina: 'cafeina',
  piadas: 'piadas',
  esporte: 'esporte',
  series: 'series',
  games: 'games',
  leitura: 'leitura',
  calma: 'calma',
  apostas: 'apostas',
  economia: 'economia',
};

/** 与本地日期/时间相关的台词（如有）：周五、周一、早上、午饭、晚上。 */
export function timeLine(d: Date): string | null {
  const day = d.getDay();
  const h = d.getHours();
  if (day === 5 && h >= 12) return tr('终于周五了！🎉');
  if (day === 1 && h < 12) return tr('又是周一啊…');
  if (h >= 6 && h < 10) return tr('早上好！☀️');
  if (h >= 11 && h < 14) return tr('好饿…吃午饭？🍽️');
  if (h >= 20 || h < 5) return tr('这么晚了还在？🌙');
  return null;
}

export interface LineVars {
  nome?: string;
  sala?: string;
  v?: number | string;
  a?: number | string;
  b?: number | string;
}

/** 填充台词中的字段。某字段没有值就丢弃该台词（返回 null）。 */
export function fill(line: string, vars: LineVars): string | null {
  let ok = true;
  const out = line.replace(/\{(nome|sala|v|a|b)\}/g, (_, k: keyof LineVars) => {
    const v = vars[k];
    if (v === undefined || v === '') {
      ok = false;
      return '';
    }
    return String(v);
  });
  return ok ? out : null;
}

/** 从集合中随机挑一句台词（避开 `avoid` 和无法填充的）。 */
export function pick(pool: Pool, rng: () => number, vars: LineVars = {}, avoid?: string | null): string {
  const n = pool.length;
  const start = Math.floor(rng() * n);
  let fallback: string | null = null;
  for (let i = 0; i < n; i++) {
    const s = fill(pool[(start + i) % n], vars);
    if (s === null) continue;
    if (s !== avoid) return s;
    fallback ??= s;
  }
  return fallback ?? pool.find((l) => !/\{\w+\}/.test(l)) ?? '…';
}
