// 帮助（"?"）：状态与图标说明、操作方式、办公区展示的内容、账号与用量，以及 Codex。
import type { AgentStatus } from '../../../shared/types';
import type { HelpSection } from './context';
import { h, iconButton, prefersReducedMotion } from './dom';
import { ICONS } from './icons';
import { SHELL_STAGES, STATUS_LABEL } from './model';
import { CODEX_LIVE_HINT } from './provider';
import { createUsageSetup, richText } from './usage';
import { createAccountChip, updateAccountChip } from './widgets';
import { defaultClaudeAccountName } from '../../../shared/account-name';
import { tr } from '../../../shared/i18n';

const STATUS_HELP: [AgentStatus, string][] = [
  ['working', tr('坐在工位打字：正在处理请求。')],
  ['waiting', tr('举手：等待你在终端回答（权限审批、提问或选择）。')],
  ['shell', tr('头顶沙漏：已结束本轮，留在工位等待命令完成。')],
  ['idle', tr('已结束本轮，在办公室走动，等待下一条指令。')],
  ['done', tr('子智能体已完成：交付结果后离开。')],
  ['offline', tr('会话已关闭，或连续 8 小时没有新聊天或任务：角色走进电梯后离开。之后再聊或再跑任务会回来。')],
];

const ICON_HELP: [string, string][] = [
  ['📨', tr('收到请求')],
  ['💭', tr('思考中')],
  ['📖', tr('读取文件')],
  ['🔎', tr('搜索代码')],
  ['✏️', tr('编辑中')],
  ['📝', tr('写入文件')],
  ['💻', tr('终端命令')],
  ['⏳', tr('等待命令')],
  ['🧪', tr('运行测试')],
  ['🌐', tr('搜索网页')],
  ['🗒️', tr('整理任务')],
  ['👥', tr('调用子智能体')],
  ['✋', tr('需要你处理')],
  ['✅', tr('已完成｜Concluiu')],
  ['❌', tr('命令失败')],
  ['🛑', tr('命令已中断')],
  ['⚠️', tr('出错了')],
];

/** 社交圈（闲着的人会凑到同事那里）。 */
const SOCIAL_HELP: [string, string][] = [
  ['📺', tr('休息室电视：看足球（跟着屏幕一起庆祝进球）、肥皂剧或动画片，边看边吃爆米花。')],
  ['🎮', tr('在沙发上玩三局两胜的游戏，或在街机上对决，还有同事围观助威。')],
  ['🏓', tr('乒乓球先得 5 分者获胜，配有记分牌和桌后的啦啦队。')],
  ['☕', tr('厨房闲聊：拿杯咖啡坐下来，聊八卦、讲笑话、交流工作。')],
  ['✊', tr('用金币玩石头剪刀布：出招、揭晓，赢家拿走 🪙（输家要求再来一局）。')],
  ['💄', tr('洗手间镜子：补妆、梳头，玻璃中还会映出角色。')],
  ['🪙', tr('钱包：入职时获得 🪙100（子智能体 🪙30），每完成任务得 🪙10、处理请求得 🪙5、子智能体交付得 🪙15。')],
];

/** 会话中实时看到的 GitHub 事件（gh、git push、GitHub MCP）。 */
const GITHUB_HELP: [string, string][] = [
  ['🎉', tr('庆祝：创建或合并 PR、发布版本（或报警后 CI 恢复通过）。房间飘落彩纸，大家欢庆，横幅说明原因（约 12 秒）。')],
  ['🚨', tr('警报：CI 失败。房间角落警灯闪烁、地板泛红，发现失败的角色头顶冒出“!”，直到 CI 通过（或 10 分钟后）。')],
  ['🚀', tr('推送：仅显示通知和动态，房间不发生变化。')],
];

/** 办公区中的 Codex：与 Claude Code 的不同之处（`这样` 的片段渲染为代码）。 */
const CODEX_HELP: string[] = [
  tr('在终端或应用中打开 Codex 项目，该项目就会成为一个房间；与同文件夹的 Claude Code 会话共用房间。'),
  tr('Codex 智能体的账号标识为空心（边框使用账号颜色），标签和详情中带有 CODEX 徽标。'),
  tr('{0} 未安装 hooks 时，办公室读取 Codex 会话文件：每个步骤会在完成后显示。', [CODEX_LIVE_HINT]),
  tr('在办公室审批：你在此回答或等待时间耗尽后，Codex 才会在终端显示审批请求。不支持“不再询问”和“中断”，拒绝时必须填写原因。'),
  tr('消息会加入会话队列，在 Codex 完成当前工作后作为下一条提示（最多约 10 秒）。Docker 模式需持续运行 `npm run codex:bridge`；Node 模式可直接使用。'),
  tr('Codex 的提问需在 Codex 中回答。'),
  tr('用量来自 Codex 会话文件，无需安装额外组件，仅在会话运行时更新，所以卡片会显示数据时间（如“12 分钟前”）。“无额度”表示目前没有可用额度或余额。'),
  tr('我的一天：Codex 统计 Token，但不记录费用。'),
];

/** 等待结束（服务器用一条 ✅ 或 ❌ 活动标记）。 */
const SHELL_END_HELP: [string, string][] = [
  ['🎉', tr('顺利完成：站起身庆祝，头顶出现星星和彩纸。')],
  ['🌧️', tr('失败或中断：头顶出现小雨云，垂头丧气。')],
];

const INTRO =
  tr('在 Claude Code 或 Codex 中打开的项目都会成为一个房间（同一项目共用房间），每个会话都是一个有独立名字的角色。') +
  tr('子智能体像新同事一样到来，在同一个房间工作，完成后离开。') +
  tr('房间的最后一个会话关闭时，离开的角色会关灯，房间随后拆除。') +
  tr('员工连续 8 小时没有新聊天或任务就会离开；之后再聊或再跑任务，同一个人会回来。');

const SHORTCUTS: [string[], string][] = [
  [['/'], tr('搜索智能体、项目或账号')],
  [['F'], tr('跟随所选智能体')],
  [['T'], tr('打开或关闭所选智能体的终端')],
  [['Ctrl+F'], tr('终端获得焦点时：搜索对话（Mac 使用 ⌘F）；Enter 和 Shift+Enter 切换结果')],
  [['L'], tr('打开或关闭当日回放')],
  [['P'], tr('跳转到下一个可在办公室处理的权限请求或问题')],
  [['M'], tr('我的一天：时间都去哪儿了（工作、等待你处理等）')],
  [['O', '0'], tr('建筑全景')],
  [['Esc'], tr('先关闭终端搜索，再关闭终端，然后关闭详情面板并取消选择')],
  [['['], tr('显示或隐藏侧栏')],
  [[']'], tr('显示或隐藏活动动态')],
  [['?'], tr('打开此帮助')],
  [['←', '↑', '→', '↓'], tr('移动镜头（也可使用 W A S D）')],
  [['+', '−'], tr('放大和缩小')],
];

function keys(list: string[]): HTMLElement {
  return h('span', { class: 'ui-keys' }, ...list.map((k) => h('kbd', { class: 'ui-kbd', text: k })));
}

export class HelpDialog {
  readonly el: HTMLDialogElement;
  private sections = new Map<HelpSection, HTMLElement>();

  constructor() {
    const close = iconButton(ICONS.close, tr('关闭帮助'), () => this.el.close(), 'ui-icon-btn--sm');
    const statusList = h(
      'ul',
      { class: 'ui-legend' },
      ...STATUS_HELP.map(([s, text]) =>
        h('li', {}, h('span', { class: `ui-status-dot is-${s}`, attrs: { 'aria-hidden': 'true' } }), h('strong', { text: STATUS_LABEL[s] }), h('span', { text })),
      ),
    );
    const iconList = h(
      'ul',
      { class: 'ui-icon-legend' },
      ...ICON_HELP.map(([icon, text]) => h('li', {}, h('span', { class: 'ui-icon-legend__icon', text: icon, attrs: { 'aria-hidden': 'true' } }), h('span', { text }))),
    );
    const shortcuts = h('dl', { class: 'ui-shortcuts' }, ...SHORTCUTS.flatMap(([k, text]) => [h('dt', {}, keys(k)), h('dd', { text })]));

    this.el = h(
      'dialog',
      { class: 'ui-dialog ui-help', attrs: { 'aria-labelledby': 'ui-help-title' } },
      h('div', { class: 'ui-dialog__head' }, h('h2', { text: tr('如何查看办公室'), attrs: { id: 'ui-help-title' } }), close),
      h(
        'div',
        { class: 'ui-dialog__body' },
        h('section', { class: 'ui-help__intro' }, h('p', { text: INTRO })),
        h('section', {}, h('h3', { text: 'Status' }), statusList),
        h('section', {}, h('h3', { text: tr('活动｜Atividades') }), iconList),
        this.shellSection(),
        this.socialSection(),
        this.githubSection(),
        h(
          'section',
          {},
          h('h3', { text: tr('操作') }),
          h(
            'ul',
            { class: 'ui-help__list' },
            h('li', { text: tr('拖动办公室可移动镜头，滚动鼠标滚轮（或双指捏合）可缩放。') }),
            h('li', { text: tr('点击角色或房间查看详情，双击可拉近镜头。详情底部可直接发消息；不能发送时会说明原因。') }),
            h('li', { text: tr('将鼠标悬停在角色上，可查看其当前活动。') }),
            h('li', { text: tr('需要你处理时，点顶栏举手数字打开名单，再选要处理的智能体。P 键逐个跳转可在此回答的请求。') }),
            h('li', {
              text: tr('在智能体详情中，点击“打开终端”可查看会话对话（需本地访问）。Claude Code 和 Codex 是实时的；WorkBuddy、TRAE CN、豆包工作、DeepSeek、Cursor 只能只读查看。'),
            }),
            h('li', {
              text: tr('安装 officecrew-mensagens 插件（npm run mod:install）后，可从 Claude Code 主智能体详情或终端底部输入框发送消息。Codex 用 npm run codex:install。WorkBuddy、TRAE CN、豆包工作、DeepSeek、Cursor 只能查看，请到各自工具里继续对话。'),
            }),
            h('li', {
              text: tr('终端支持搜索（放大镜或 Ctrl/⌘+F）、“全部 / 仅提示 / 隐藏工具”筛选，以及逐条复制。顶部日历可按日期打开会话历史（默认最近 7 天），包括已结束会话。'),
            }),
            h('li', {
              text: tr('安装 OfficeCrew mod（npm run mod:install，含权限插件）后，权限请求会在详情中显示命令或修改，以及“批准”“拒绝”“在终端回答”按钮；提问会显示可选答案及“其他”输入项。终端对话框仍然打开，以最先收到的回答为准。'),
            }),
          ),
          shortcuts,
        ),
        this.usageSection(),
        this.codexSection(),
      ),
    );
    // 点击背景（内容之外）关闭。
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.el.close();
    });
  }

  open(section?: HelpSection): void {
    if (!this.el.open) this.el.showModal();
    const target = section ? this.sections.get(section) : undefined;
    if (!target) return;
    // 滚动到请求的区块并短暂高亮。
    requestAnimationFrame(() => {
      target.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      target.classList.remove('is-highlight');
      void target.offsetWidth;
      target.classList.add('is-highlight');
      const heading = target.querySelector<HTMLElement>('h3');
      heading?.focus({ preventScroll: true });
    });
  }

  /** 等待 shell 的说明：随着 shell 耗时变长，角色的「喜剧式升级」。 */
  private shellSection(): HTMLElement {
    const item = (emoji: string, text: string) =>
      h('li', {}, h('span', { class: 'ui-icon-legend__icon', text: emoji, attrs: { 'aria-hidden': 'true' } }), h('span', { text }));
    return h(
      'section',
      { class: 'ui-help__shell' },
      h('h3', { text: tr('等待命令完成') }),
      h('p', {
        class: 'ui-help__lead',
        text:
          tr('智能体结束本轮时若仍有后台命令运行（或停留在某条命令上超过 10 秒），就不会去闲逛：') +
          tr('它会留在工位，头顶沙漏旋转，显示器展示进度，气泡显示等待的命令和时长。等得越久…'),
      }),
      h('ul', { class: 'ui-shell-legend' }, ...SHELL_STAGES.map((s) => item(s.emoji, s.help)), ...SHELL_END_HELP.map(([e, t]) => item(e, t))),
    );
  }

  /** 社交生活的说明：闲人的圈子、个性和硬币。 */
  private socialSection(): HTMLElement {
    const item = (emoji: string, text: string) =>
      h('li', {}, h('span', { class: 'ui-icon-legend__icon', text: emoji, attrs: { 'aria-hidden': 'true' } }), h('span', { text }));
    return h(
      'section',
      { class: 'ui-help__shell' },
      h('h3', { text: tr('社交生活') }),
      h('p', {
        class: 'ui-help__lead',
        text:
          tr('两个或更多智能体无事可做时（空闲，或等待命令超过 40 秒），就会聚在一起。每个角色都有 2 到 3 种性格特征，') +
          tr('比如好胜、八卦、爱美、爱打盹，还有友谊和竞争关系；这些决定了它想做什么、和谁一起，以及聊什么。') +
          tr('智能体详情中可查看性格、钱包和收支记录；比赛和押注会显示在动态中。'),
      }),
      h('ul', { class: 'ui-shell-legend' }, ...SOCIAL_HELP.map(([e, t]) => item(e, t))),
    );
  }

  /** 办公区中 GitHub 的说明：房间里的庆祝和警报。 */
  private githubSection(): HTMLElement {
    const item = (emoji: string, text: string) =>
      h('li', {}, h('span', { class: 'ui-icon-legend__icon', text: emoji, attrs: { 'aria-hidden': 'true' } }), h('span', { text }));
    return h(
      'section',
      { class: 'ui-help__shell' },
      h('h3', { text: tr('办公室中的 GitHub') }),
      h('p', {
        class: 'ui-help__lead',
        text:
          tr('智能体的 GitHub 操作（gh pr create/merge、git push、gh run watch、gh pr checks、gh release create 及 GitHub MCP）会生成通知，') +
          tr('记录到动态中，并为项目房间增添特效。仅对实时活动生效；OfficeCrew 启动前已有的会话内容只会进入历史记录。'),
      }),
      h('ul', { class: 'ui-shell-legend' }, ...GITHUB_HELP.map(([e, t]) => item(e, t))),
    );
  }

  private usageSection(): HTMLElement {
    const el = h(
      'section',
      { class: 'ui-help__usage', attrs: { 'aria-labelledby': 'ui-help-usage' } },
      h('h3', { text: tr('账号与用量'), tabIndex: -1, attrs: { id: 'ui-help-usage' } }),
      h(
        'ul',
        { class: 'ui-help__list' },
        h('li', { text: tr('带字母（C、D 等）的彩色标识表示智能体所属的 Claude Code 账号：不同终端快捷命令使用不同配置文件夹。') }),
        h('li', {}, accountSample('C', '#f08a3c'), tr('Claude Code 账号 ·'), accountSample('X', '#a77bf3', true), tr('Codex 账号（空心标识，空间足够时显示 CODEX 徽标）。')),
        h('li', {
          text: tr('顶部各账号显示 5 小时窗口和每周用量。↻ 表示各限额的重置时间（不足一天时显示倒计时）。低于 50% 为绿色，80% 以下为琥珀色，超过则为红色。'),
        }),
        h('li', { text: tr('旧数据会变灰，并显示读取时间（如“3 小时前”）；读取后已重置的窗口显示“—”和“已重置”。') }),
      ),
      h('p', { class: 'ui-help__lead', text: tr('若账号显示“暂无用量数据”，可按以下优先顺序配置：') }),
      createUsageSetup(),
    );
    this.sections.set('usage', el);
    return el;
  }

  /** 办公区中的 Codex（Codex 账号用量卡片上的「如何运作」会打开这里）。 */
  private codexSection(): HTMLElement {
    const el = h(
      'section',
      { class: 'ui-help__usage', attrs: { 'aria-labelledby': 'ui-help-codex' } },
      h('h3', { text: 'Codex', tabIndex: -1, attrs: { id: 'ui-help-codex' } }),
      h('ul', { class: 'ui-help__list' }, ...CODEX_HELP.map((text) => h('li', {}, ...richText(text)))),
    );
    this.sections.set('codex', el);
    return el;
  }

  get isOpen(): boolean {
    return this.el.open;
  }
}

/** 示例账号的 chip（说明）。 */
function accountSample(short: string, color: string, codex = false): HTMLElement {
  const chip = createAccountChip('sm');
  updateAccountChip(chip, { id: short, short, name: codex ? 'Codex' : defaultClaudeAccountName(short, 1), color, configDir: '', sessions: 0, usageStatus: 'disabled', ...(codex ? { provider: 'codex' as const } : {}) });
  chip.setAttribute('aria-hidden', 'true');
  return chip;
}
