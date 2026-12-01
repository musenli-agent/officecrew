// 用于演示和开发的办公室模拟器。
// 纯代码（无 Node/DOM）：在服务器（OFFICECREW_DEMO=1）和浏览器（?mock=1）中运行。
//
// 生成带真实循环的虚构会话：prompt -> 工作 -> （权限或提问，附带
// 可在办公室回答的虚构请求）-> （子 agent）
// -> （长时间的前台命令）-> 回合结束 -> （等待后台 shell）->
// 暂停 -> ... 并时不时结束会话，以检验到达、
// 离开、"关灯"和房间消失的动画。
//
// 部分会话属于 Codex（独立账号、gpt-*-codex 模型、使用量"从 Codex 的文件中"读取、批准请求
// 不带 "sempre permitir"，以及进入会话队列的消息）。开场总有一个房间同时
// 有 Claude Code 和 Codex。谁属于 Codex 以及其使用量来自独立的随机抽取（会话 id 的哈希和
// `codexRng`），不会在主随机数上多消耗；但每个种子的办公室仍与
// 没有 Codex 的版本不同（第 2 个会话换了房间，且 Codex 的 agent 不抽取费用）。始终适用：相同
// 种子生成相同的办公室。
import type { AccountInfo, AccountUsage, Activity, AgentInfo, FeedItem, Notice, OfficeSnapshot, PermissionDecision, RoomInfo, ShellJob, TaskItem } from '../types';
import { describePrompt, describeShellJob, describeTool, SHELL_DONE_TOOL, SHELL_WAIT_TOOL, SPECIAL, type ActivityDescription, type ShellOutcome } from '../activity';
import { answerSummary, ASK_TOOL, checkAnswers } from '../answers';
import { describeGitHubEvent, GITHUB_TOOL, RoomEffects } from '../github';
import { hash32, mulberry32 } from '../hash';
import { describeMessage, MESSAGE_TOOL } from '../messages';
import { pickName } from '../names';
import { defaultClaudeAccountName } from '../account-name';
import { demoGitHubEvent } from './github';
import { demoCodexPermission, demoPermission, type DemoPermissionKind } from './permission';
import { tr } from '../i18n';

interface DemoProject {
  name: string;
  files: string[];
  prompts: string[];
  tasks: string[];
  queries: string[];
  commands: string[];
  greps: string[];
}

const ROOT = '/Users/dev/projects';

const PROJECTS: DemoProject[] = [
  {
    name: '商城',
    files: ['src/pages/Checkout.tsx', 'src/components/Cart.tsx', 'src/api/orders.ts', 'src/hooks/useCart.ts', 'src/styles/theme.css', 'tests/cart.test.ts', 'package.json'],
    prompts: [tr('构建含订单摘要的结账页'), tr('移除商品后购物车总价未更新'), tr('在结账中添加优惠券'), tr('改善店铺的移动端布局')],
    tasks: [tr('创建结账页'), tr('校验地址表单'), tr('接入运费计算'), tr('编写购物车测试'), tr('调整移动端布局')],
    queries: ['react checkout form validation', tr('邮政运费 API')],
    commands: ['npm test', 'npm run build', 'git status', 'git diff', 'npm run lint', 'git commit -m "feat: checkout"'],
    greps: ['useCart', 'calculateTotal', 'TODO'],
  },
  {
    name: '支付',
    files: ['src/routes/payments.ts', 'src/services/alipay.ts', 'src/db/migrations/004_refunds.sql', 'src/middleware/auth.ts', 'tests/alipay.test.ts', 'docker-compose.yml'],
    prompts: [tr('实现即时支付退款'), tr('Webhook 导致重复扣款，请排查'), tr('为公开路由添加限流')],
    tasks: [tr('梳理退款流程'), tr('创建退款数据库迁移'), tr('实现 POST /refunds 路由'), tr('Webhook 幂等性'), tr('补充测试覆盖')],
    queries: [tr('即时支付退款 API'), 'idempotency key webhook best practices'],
    commands: ['npm test', 'docker compose up -d db', 'psql -c "select count(*) from payments"', 'git status', 'curl -s http://localhost:3000/health'],
    greps: ['webhook', 'idempotencyKey', 'refund'],
  },
  {
    name: '员工端',
    files: ['app/screens/Home.tsx', 'app/screens/Profile.tsx', 'app/navigation/index.tsx', 'app/services/api.ts', 'app.json'],
    prompts: [tr('构建含头像和编辑功能的个人资料页'), tr('从详情页返回时导航卡死'), tr('为应用添加深色模式')],
    tasks: [tr('创建个人资料页'), tr('上传头像'), tr('修复导航'), tr('深色主题')],
    queries: ['react native navigation goBack freeze', 'expo image picker permissions'],
    commands: ['npx expo start', 'npm test', 'git status', 'npm install react-native-reanimated'],
    greps: ['navigation.goBack', 'useTheme'],
  },
  {
    name: '数仓',
    files: ['pipelines/ingest.py', 'pipelines/transform.py', 'dags/daily_report.py', 'requirements.txt', 'tests/test_transform.py'],
    prompts: [tr('每日报告中的日期不正确'), tr('为数据接入添加去重'), tr('优化缓慢的数据转换')],
    tasks: [tr('排查时区'), tr('修复日期解析'), tr('事件去重'), tr('回归测试')],
    queries: ['pandas tz_convert daylight saving', 'airflow dag catchup false'],
    commands: ['pytest -q', 'python pipelines/ingest.py --dry-run', 'pip install -r requirements.txt', 'git status'],
    greps: ['tz_localize', 'drop_duplicates'],
  },
  {
    name: '官网',
    files: ['src/pages/index.astro', 'src/components/Hero.astro', 'src/content/blog/launch.md', 'astro.config.mjs', 'public/robots.txt'],
    prompts: [tr('构建首页客户评价区域'), tr('改善博客页面的 SEO'), tr('添加联系表单')],
    tasks: [tr('客户评价区域'), tr('博客元标签'), 'Sitemap', tr('联系表单')],
    queries: ['astro sitemap integration', 'schema.org organization json-ld'],
    commands: ['npm run build', 'npm run dev', 'git status', 'npx lighthouse http://localhost:4321'],
    greps: ['<meta', 'description'],
  },
  {
    name: '客服',
    files: ['bot/handlers/faq.ts', 'bot/llm/prompt.ts', 'bot/integrations/zendesk.ts', 'bot/index.ts', 'tests/faq.test.ts'],
    prompts: [tr('机器人没有转接人工'), tr('添加 Zendesk 集成'), tr('优化提示，使回复更简短')],
    tasks: [tr('升级处理规则'), tr('Zendesk 客户端'), tr('微调提示'), tr('对话测试')],
    queries: ['zendesk tickets api create', 'llm handoff to human patterns'],
    commands: ['npm test', 'npm run dev', 'git status', 'git push'],
    greps: ['handoff', 'escalate'],
  },
];

/** demo 的项目（"Meu dia" 的虚构历史会用到全部项目，而不只是当前打开的房间）。 */
export const DEMO_PROJECT_NAMES: readonly string[] = PROJECTS.map((p) => p.name);

const SUB_TYPES = ['Explore', 'general-purpose', 'Plan', 'code-reviewer', 'test-runner'];
const SUB_TASKS = [
  tr('梳理受影响的文件'),
  tr('审阅现有代码'),
  tr('查阅文档'),
  tr('运行测试套件'),
  tr('查找 bug 根因'),
  tr('提出实现计划'),
  tr('检查测试覆盖率'),
  tr('分析错误日志'),
];
const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-1'];
/** Codex 会话使用的模型。 */
const CODEX_MODELS = ['gpt-5.3-codex', 'gpt-5.2-codex', 'gpt-5.1-codex-mini'];
/** Codex 子 agent 的角色（Codex 启动它们时的 `agent_role`）。 */
const CODEX_SUB_ROLES = ['explorer', 'worker', 'reviewer'];
/** 新会话中在 Codex 上打开的比例（由会话 id 的哈希决定）。 */
const CODEX_SHARE = 30;

/** agent 留在后台运行（并在等待它们时结束回合）的命令。 */
const BACKGROUND_JOBS: Array<{ description: string; command: string }> = [
  { description: tr('运行测试套件｜Rodar a suíte de testes'), command: 'npm test -- --runInBand' },
  { description: tr('生产构建'), command: 'npm run build -- --mode production' },
  { description: tr('数据库迁移'), command: 'npm run db:migrate && npm run db:seed' },
  { description: tr('运行集成测试'), command: 'pytest -q tests/integration' },
  { description: tr('生成完整报告'), command: 'python pipelines/report.py --full' },
  { description: tr('启动容器'), command: 'docker compose up --build --wait' },
  { description: tr('端到端测试'), command: 'npx playwright test' },
  { description: tr('性能审计'), command: 'npx lighthouse http://localhost:4321 --quiet' },
];
/** 耗时较长的前台命令（agent 停在那里等结果）。 */
const FOREGROUND_JOBS: Array<{ description: string; command: string }> = [
  { description: tr('安装依赖｜Instalar as dependências'), command: 'npm ci' },
  { description: tr('运行模块测试'), command: 'npm test -- src/api' },
  { description: tr('编译项目'), command: 'npm run build' },
  { description: tr('拉取数据库镜像'), command: 'docker pull postgres:17' },
];
/** 回合结束时留下一个后台 shell 在运行的概率。 */
const SHELL_CHANCE = 0.35;
/** 每个动作运行一次长时间前台命令的概率（每回合最多一次）。 */
const FOREGROUND_CHANCE = 0.07;
/** 后台 shell 失败的概率。 */
const SHELL_FAIL_CHANCE = 0.15;

type DemoAccount = Omit<AccountInfo, 'sessions' | 'usage' | 'usageStatus'>;

// 在 ?mock=1 时账号模仿真实场景（Claude Code 的 C 和 D，外加一个 Codex）。在服务器上与真实数据
// 混在一起时（idPrefix），Claude/Codex 用独立的 Demo P / Demo Y / Demo Codex，字母避开本机常见的 C/X。
// WorkBuddy / TRAE / 豆包 / DeepSeek 若本机已有同工具账号，合并时会丢掉这份演示号（见 shared/demo/merge.ts）。
const DEMO_ACCOUNTS: DemoAccount[] = [
  { id: '.claude', short: 'C', name: defaultClaudeAccountName('C', 2), email: 'dev@empresa.example', organization: tr('公司'), plan: 'Max', color: '#f08a3c', configDir: '~/.claude' },
  { id: '.claude-conta2', short: 'D', name: defaultClaudeAccountName('D', 2), email: 'dev@pessoal.example', plan: 'Max', color: '#4aa8e8', configDir: '~/.claude-conta2' },
];
/** Codex 账号（一个 CODEX_HOME）：没有邮箱（OfficeCrew 不读取凭据），方案取自 `rate_limits`。 */
const DEMO_CODEX_ACCOUNT: DemoAccount = { id: '.codex', provider: 'codex', short: 'X', name: 'Codex', plan: 'Team', color: '#a77bf3', configDir: '~/.codex' };
const DEMO_DESKTOP_ACCOUNTS: DemoAccount[] = [
  { id: '.workbuddy', provider: 'workbuddy', short: 'W', name: 'WorkBuddy', color: '#5cc97b', configDir: '~/.workbuddy' },
  { id: '.trae-cn', provider: 'trae', short: 'T', name: 'TRAE CN', color: '#a77bf3', configDir: '~/.trae-cn' },
  { id: 'doubao', provider: 'doubao', short: 'B', name: '豆包工作', color: '#f06fa0', configDir: '~/Library/Application Support/DoubaoWork' },
  { id: '.dsh', provider: 'deepseek', short: 'S', name: 'DeepSeek', color: '#4d8cff', configDir: '~/.dsh' },
  { id: '.cursor', provider: 'cursor', short: 'R', name: 'Cursor', color: '#7c8cff', configDir: '~/.cursor' },
];
const DESKTOP_PROVIDERS = ['workbuddy', 'trae', 'doubao', 'deepseek', 'cursor'] as const;
/** 非 Codex、非开场会话里，桌面工具大约占四分之一（按 session id 哈希，不消耗随机数）。 */
const DESKTOP_SHARE = 24;
const MERGED_ACCOUNTS: Array<Pick<DemoAccount, 'short' | 'name' | 'color'>> = [
  { short: 'P', name: 'Demo P', color: '#5cc97b' },
  { short: 'Y', name: 'Demo Y', color: '#a77bf3' },
];
const MERGED_CODEX_ACCOUNT: Pick<DemoAccount, 'short' | 'name' | 'color'> = { short: 'Z', name: 'Demo Codex', color: '#f06fa0' };
const HOUR = 3_600_000;
const MINUTE = 60_000;
/** 超过 30 分钟的 Codex 使用量（没有会话在运行）显示为过期，与服务器一致。 */
const CODEX_STALE_MS = 30 * MINUTE;
/** 发给 Codex 空闲会话的消息：其主人每约 10 秒查询一次队列（在 demo 中 2 到 8 秒内进入）。 */
const CODEX_QUEUE_MIN_MS = 2_000;
const CODEX_QUEUE_SPREAD_MS = 6_000;

type Phase = 'working' | 'waiting' | 'idle' | 'delegating' | 'shell' | 'leaving';

interface SimAgent {
  info: AgentInfo;
  project: DemoProject;
  rng: () => number;
  phase: Phase;
  phaseUntil: number;
  nextActionAt: number;
  actionsLeft: number;
  children: string[];
  closeAt: number;
  removeAt?: number;
  taskCursor: number;
  /** 每个运行中的后台 shell 的结束时间（与结果），按 job 的 id。 */
  shellEnds: Map<string, { at: number; outcome: ShellOutcome }>;
  /** 前台命令运行到这一时刻为止。 */
  foregroundUntil?: number;
  /** 本回合已经触发过 shell（后台）或长时间命令（前台）。 */
  shelledThisTurn: boolean;
  foregroundThisTurn: boolean;
  /** Codex：会话队列中的消息（在会话空闲时进入）以及它们进入的起始时间。 */
  inbox?: string[];
  inboxAt?: number;
}

export interface DemoTickResult {
  changed: boolean;
  feed: FeedItem[];
  notices: Notice[];
}

export interface DemoOptions {
  seed?: number;
  /** 速度倍数（2 = 一切都快 2 倍发生）。 */
  speed?: number;
  /** 保持打开的主会话数量（约）。 */
  sessions?: number;
  /** id 前缀（服务器使用 "demo:" 以避免与真实数据冲突）。 */
  idPrefix?: string;
  /** Codex 账号始终"无额度"（用于截图和测试）；不启用时，它只是偶尔没有额度。 */
  codexNoQuota?: boolean;
}

const SLOT_COOLDOWN_MS = 30_000;
const OFFLINE_GRACE_MS = 20_000;
const DONE_GRACE_MS = 25_000;

export class DemoSimulator {
  private rng: () => number;
  private speed: number;
  private target: number;
  private prefix: string;
  /** 本实例的标记：重新启动 demo 时 agent/活动/提示的 id 不会重复。 */
  private tag: string;
  private accounts: DemoAccount[];
  private agents = new Map<string, SimAgent>();
  private rooms = new Map<string, RoomInfo>();
  private slotFreedAt = new Map<number, number>();
  private rev = 0;
  private dirty = true;
  private seq = 0;
  private nextSpawnAt = 0;
  private startedAt: number;
  private pendingFeed: FeedItem[] = [];
  private pendingNotices: Notice[] = [];
  private usage = new Map<string, { five: number; week: number; fiveReset: number; weekReset: number }>();
  /** 虚构的 GitHub 事件（房间的庆祝/警报）：独立抽取，不影响其余部分。 */
  private ghRng: () => number;
  private effects = new RoomEffects();
  private nextGitHubAt: number;
  private prSeq: number;
  /** Codex 账号（在快照中排在 Claude Code 的账号之后）。 */
  private codexAccount: DemoAccount;
  /** WorkBuddy / TRAE / 豆包 / DeepSeek：开场不占用，后续会话按哈希分配。 */
  private desktopAccounts: DemoAccount[];
  /** Codex 自己的随机数（使用量、"无额度"）：不影响其余部分的序列。 */
  private codexRng: () => number;
  /** 上一次"读取" Codex 使用量数字的时间：某个 Codex 会话的最后一条活动。 */
  private codexFetchedAt: number;
  /** Codex 的"无额度"：始终（选项）或时不时出现的几分钟窗口。 */
  private codexNoQuotaAlways: boolean;
  private noQuotaFrom: number;
  private noQuotaUntil: number;
  /** 上一次读取 Codex 使用量时返回的是"无额度"。 */
  private codexReadNoQuota: boolean;
  /** 目前已打开的主会话（开场第 2 个是 Codex，与第 1 个共用房间）。 */
  private mainsSpawned = 0;

  constructor(opts: DemoOptions = {}, now = Date.now()) {
    this.rng = mulberry32(opts.seed ?? hash32(String(now)));
    this.speed = opts.speed ?? 1;
    // 第一个 GitHub 事件很快就来（为了截图），之后每 35–80 秒一次
    this.ghRng = mulberry32(((opts.seed ?? hash32(String(now))) ^ 0x6a09e667) >>> 0);
    this.nextGitHubAt = now + (10_000 + this.ghRng() * 10_000) / this.speed;
    this.prSeq = 12 + Math.floor(this.ghRng() * 80);
    this.codexRng = mulberry32(((opts.seed ?? hash32(String(now))) ^ 0x3c6ef372) >>> 0);
    this.target = opts.sessions ?? 4;
    this.prefix = opts.idPrefix ?? '';
    this.tag = now.toString(36);
    this.accounts = this.prefix
      ? DEMO_ACCOUNTS.map((acc, i) => ({ ...acc, ...MERGED_ACCOUNTS[i], id: `${this.prefix}${acc.id}`, configDir: tr('（演示）') }))
      : DEMO_ACCOUNTS;
    this.codexAccount = this.prefix
      ? { ...DEMO_CODEX_ACCOUNT, ...MERGED_CODEX_ACCOUNT, id: `${this.prefix}${DEMO_CODEX_ACCOUNT.id}`, configDir: tr('（演示）') }
      : DEMO_CODEX_ACCOUNT;
    this.desktopAccounts = DEMO_DESKTOP_ACCOUNTS.map((acc) =>
      this.prefix ? { ...acc, id: `${this.prefix}${acc.id}`, configDir: tr('（演示）') } : acc,
    );
    this.startedAt = now;
    this.accounts.forEach((acc, i) =>
      this.usage.set(acc.id, {
        five: 12 + this.rng() * 30,
        week: 20 + this.rng() * 35,
        fiveReset: now + (1.5 + i * 1.7) * HOUR,
        weekReset: now + (2 + i * 2.5) * 24 * HOUR,
      }),
    );
    // Codex：办公室开门之前的数字（最后一个会话是几分钟前跑的）。
    this.usage.set(this.codexAccount.id, {
      five: 30 + this.codexRng() * 40,
      week: 25 + this.codexRng() * 45,
      fiveReset: now + (0.8 + this.codexRng() * 3) * HOUR,
      weekReset: now + (1 + this.codexRng() * 5) * 24 * HOUR,
    });
    this.codexFetchedAt = now - (4 + this.codexRng() * 20) * MINUTE;
    this.codexNoQuotaAlways = !!opts.codexNoQuota;
    this.noQuotaFrom = now + (6 + this.codexRng() * 6) * MINUTE / this.speed;
    this.noQuotaUntil = this.noQuotaFrom + (2 + this.codexRng() * 2) * MINUTE / this.speed;
    this.codexReadNoQuota = this.codexNoQuotaAlways;
    // 一开始办公室就很热闹——并且已经有人在等一个 shell（等待要几分钟；
    // 否则第一个只会在完整的第一个回合之后才出现）。
    for (let i = 0; i < this.target - 1; i++) this.spawnSession(now, true);
    const first = [...this.agents.values()].find((a) => a.info.kind === 'main');
    if (first) this.startBackgroundShells(first, now, true);
    this.nextSpawnAt = now + this.ms(20_000, 40_000);
    // 丢弃开场产生的 feed/提示。
    this.pendingFeed = [];
    this.pendingNotices = [];
  }

  /** 更改保持打开的主会话数量（延时摄影生成器在一天中会变动这个值）。 */
  setSessions(n: number): void {
    this.target = Math.max(0, Math.floor(n));
  }

  /**
   * 从办公室发给某个主 agent 的消息（虚构：不会发到真实会话）：生成
   * "Mensagem pelo OfficeCrew" 活动，若它正空闲，则下一个回合立刻开始，就像在回复一样。
   * false = agent 未知、是子 agent 或已经离开。
   */
  receiveMessage(agentId: string, text: string, now = Date.now()): boolean {
    const a = this.agents.get(agentId);
    if (!a || a.info.kind !== 'main' || a.removeAt !== undefined || a.phase === 'leaving') return false;
    if (a.info.provider === 'codex') {
      // Codex（`codex queue`）：消息进入会话队列，等它空闲时才变成 prompt。
      (a.inbox ??= []).push(text);
      a.inboxAt = Math.max(a.inboxAt ?? 0, now + (CODEX_QUEUE_MIN_MS + (hash32(`${agentId}:${text}:${now}`) % CODEX_QUEUE_SPREAD_MS)) / this.speed);
      return true;
    }
    this.activity(a, now, describeMessage(text));
    if (a.phase === 'idle') a.phaseUntil = Math.min(a.phaseUntil, now + this.ms(1_500, 3_000));
    return true;
  }

  /** 把模拟推进到 `now`。 */
  tick(now: number): DemoTickResult {
    if (now >= this.nextSpawnAt) {
      const open = [...this.agents.values()].filter((a) => a.info.kind === 'main' && a.phase !== 'leaving').length;
      if (open < this.target) this.spawnSession(now, false);
      this.nextSpawnAt = now + this.ms(25_000, 70_000);
    }
    for (const a of [...this.agents.values()]) this.step(a, now);
    if (now >= this.nextGitHubAt) {
      this.nextGitHubAt = now + (35_000 + this.ghRng() * 45_000) / this.speed;
      this.gitHubEvent(now);
    }
    if (this.effects.prune(now)) this.dirty = true;
    this.gc(now);
    const changed = this.dirty;
    if (changed) this.rev++;
    this.dirty = false;
    const feed = this.pendingFeed;
    const notices = this.pendingNotices;
    this.pendingFeed = [];
    this.pendingNotices = [];
    return { changed, feed, notices };
  }

  snapshot(now = Date.now()): OfficeSnapshot {
    return {
      rev: this.rev,
      serverTime: now,
      rooms: [...this.rooms.values()].map((r) => {
        const effect = this.effects.get(r.id, now);
        return effect ? { ...r, effect: { ...effect } } : { ...r };
      }),
      agents: [...this.agents.values()].map((a) => structuredCloneAgent(a.info)),
      accounts: [
        ...this.accounts.map((acc) => {
          const u = this.usage.get(acc.id)!;
          return {
            ...acc,
            sessions: this.sessionsOf(acc.id),
            usage: {
              fiveHour: { utilization: Math.round(u.five), resetsAt: u.fiveReset },
              sevenDay: { utilization: Math.round(u.week), resetsAt: u.weekReset },
              source: 'statusline' as const,
              fetchedAt: now,
            },
            usageStatus: 'ok' as const,
          };
        }),
        this.codexAccountInfo(now),
        ...this.desktopAccounts.map((acc) => ({
          ...acc,
          sessions: this.sessionsOf(acc.id),
          usageStatus: 'disabled' as const,
        })),
      ],
      meta: { demo: true, sources: [], startedAt: this.startedAt, version: 'demo' },
    };
  }

  private sessionsOf(accountId: string): number {
    return [...this.agents.values()].filter((a) => a.info.kind === 'main' && a.info.account === accountId && a.info.status !== 'offline').length;
  }

  /**
   * Codex 账号：使用量"来自 Codex 的文件"，在其某个会话的最后一条活动时读取（没有会话
   * 在运行时，数字会变旧）；"无额度" = 没有窗口，永远不会是 0%。
   */
  private codexAccountInfo(now: number): AccountInfo {
    const acc = this.codexAccount;
    const u = this.usage.get(acc.id)!;
    const fetchedAt = this.codexFetchedAt;
    const usage: AccountUsage = this.codexReadNoQuota
      ? { source: 'codex', noQuota: true, fetchedAt }
      : {
          fiveHour: { utilization: Math.round(u.five), resetsAt: u.fiveReset },
          sevenDay: { utilization: Math.round(u.week), resetsAt: u.weekReset },
          source: 'codex',
          fetchedAt,
        };
    return { ...acc, sessions: this.sessionsOf(acc.id), usage, usageStatus: now - fetchedAt > CODEX_STALE_MS ? 'stale' : 'ok' };
  }

  /** 现在没有额度：始终（选项），或在一个重复出现的几分钟窗口内。 */
  private codexNoQuota(now: number): boolean {
    if (now >= this.noQuotaUntil) {
      this.noQuotaFrom = now + ((12 + this.codexRng() * 8) * MINUTE) / this.speed;
      this.noQuotaUntil = this.noQuotaFrom + ((2 + this.codexRng() * 2) * MINUTE) / this.speed;
    }
    return this.codexNoQuotaAlways || now >= this.noQuotaFrom;
  }

  // ---------------------------------------------------------------- 权限请求（虚构）

  /**
   * 在办公室回复一个虚构请求：批准、拒绝或回答问题会立刻恢复
   * 工作；"responder no terminal" 只是把请求从办公室移除（agent 还会再等
   * 一会儿）。false = 请求未知（已回复或来自其他实例）或回复无效
   * （提问只能用回答来回复，校验方式与服务器相同）。
   */
  decidePermission(requestId: string, d: PermissionDecision, now = Date.now()): boolean {
    const a = [...this.agents.values()].find((x) => x.info.permission?.id === requestId);
    if (!a || a.phase !== 'waiting') return false;
    const p = a.info.permission!;
    // Codex（与服务器一致）：没有回答，没有 "sempre permitir"，也不能中断，且拒绝必须带原因。
    if (p.provider === 'codex' && (d.behavior === 'answer' || d.suggestion !== undefined || d.interrupt || (d.behavior === 'deny' && !d.message?.trim()))) return false;
    const ask = p.tool === ASK_TOOL;
    const answers = d.behavior === 'answer' && ask ? checkAnswers(p.questions ?? [], d.answers) : undefined;
    if ((d.behavior === 'answer' && !answers) || (d.behavior === 'allow' && ask)) return false;
    const title = p.title;
    delete a.info.permission;
    this.dirty = true;
    if (d.behavior === 'terminal') {
      a.phaseUntil = Math.min(a.phaseUntil, now + this.ms(3_000, 8_000));
      return true;
    }
    if (answers) {
      this.activity(a, now, { kind: 'other', icon: '💬', text: tr('已在 OfficeCrew 中回答'), detail: answerSummary(p.questions ?? [], answers), tool: 'PermissionRequest' });
    } else if (d.behavior === 'allow') {
      this.activity(a, now, { kind: 'other', icon: '✅', text: d.suggestion !== undefined ? tr('已在 OfficeCrew 中批准（始终允许）') : tr('已在 OfficeCrew 中批准'), detail: title, tool: 'PermissionRequest' });
    } else {
      this.activity(a, now, { kind: 'wait', icon: '🚫', text: tr('已在 OfficeCrew 中拒绝'), detail: d.message ? `${title} — ${d.message}` : title, tool: 'PermissionRequest' });
    }
    this.resumeFromWaiting(a, now);
    return true;
  }

  /**
   * 让一个正在工作的主 agent（若没有，则让一个空闲或正在等待 shell 的）立刻请求权限
   * （`kind` 可强制为权限或许 AskUserQuestion 提问；不给则随机抽取）。用于测试
   * 和截图；返回 agent 的 id。`provider` 选择 agent 使用的工具（默认：Claude Code）；
   * 在 Codex 上请求始终是批准（它不会通过办公室提问）。
   */
  forcePermission(now = Date.now(), kind?: DemoPermissionKind, provider: 'claude' | 'codex' = 'claude'): string | undefined {
    const mains = [...this.agents.values()].filter((a) => a.info.kind === 'main' && a.removeAt === undefined && (a.info.provider ?? 'claude') === provider);
    const a = mains.find((x) => x.phase === 'working') ?? mains.find((x) => x.phase === 'idle') ?? mains.find((x) => x.phase === 'shell');
    if (!a) return undefined;
    if (a.phase !== 'working') {
      a.phase = 'working';
      a.actionsLeft = 3;
      this.setStatus(a, 'working', now);
    }
    this.askPermission(a, now, kind);
    return a.info.id;
  }

  /** 在回合中途停下，请求权限或提问（附带可在办公室回答的虚构请求）。 */
  private askPermission(a: SimAgent, now: number, kind?: DemoPermissionKind): void {
    a.phase = 'waiting';
    // 有回答卡片时，等待时间更长（留出点击的时间）。
    a.phaseUntil = now + this.ms(25_000, 50_000);
    const id = `${this.prefix}perm-${this.tag}-${++this.seq}`;
    const codex = a.info.provider === 'codex';
    a.info.permission = codex ? demoCodexPermission(id, a.project, a.rng, now) : demoPermission(id, a.project, a.rng, now, kind);
    const reason = codex ? tr('批准命令') : a.info.permission.tool === ASK_TOOL ? tr('回答问题') : tr('批准权限');
    a.info.waitingFor = reason;
    this.setStatus(a, 'waiting', now);
    this.activity(a, now, SPECIAL.waiting(reason));
    this.notice(now, 'alert', tr('✋ {0} 在 {1} 需要你处理：{2}', [a.info.name, a.project.name, reason]), a.info.id, a.info.roomId);
  }

  private resumeFromWaiting(a: SimAgent, now: number): void {
    a.phase = 'working';
    a.info.waitingFor = undefined;
    delete a.info.permission;
    this.setStatus(a, 'working', now);
    a.nextActionAt = now + this.ms(800, 1_500);
    this.dirty = true;
  }

  // ---------------------------------------------------------------- 内部实现

  private ms(min: number, max: number): number {
    return (min + this.rng() * (max - min)) / this.speed;
  }

  private pick<T>(arr: readonly T[], rng = this.rng): T {
    return arr[Math.floor(rng() * arr.length)];
  }

  private usedNames(): Set<string> {
    return new Set([...this.agents.values()].map((a) => a.info.name));
  }

  private ensureRoom(project: DemoProject, now: number): RoomInfo {
    const id = `${this.prefix}${ROOT}/${project.name}`;
    const existing = this.rooms.get(id);
    if (existing) return existing;
    const used = new Set([...this.rooms.values()].map((r) => r.slot));
    let slot = 0;
    while (used.has(slot) || now - (this.slotFreedAt.get(slot) ?? -Infinity) < SLOT_COOLDOWN_MS) slot++;
    const room: RoomInfo = { id, name: project.name, path: `${ROOT}/${project.name}`, slot, seed: hash32(id), createdAt: now };
    this.rooms.set(id, room);
    this.notice(now, 'info', tr('🏗️ 新房间：{0}', [project.name]), undefined, id);
    this.dirty = true;
    return room;
  }

  private spawnSession(now: number, warm: boolean): void {
    const k = this.mainsSpawned++;
    const activeRooms = new Set([...this.rooms.values()].map((r) => r.name));
    // 35% 的概率复用已有房间（同一项目上有 2 个会话）。
    const reuse = activeRooms.size > 0 && this.rng() < 0.35;
    const candidates = PROJECTS.filter((p) => (reuse ? activeRooms.has(p.name) : !activeRooms.has(p.name)));
    let project = this.pick(candidates.length ? candidates : PROJECTS);
    // 开场：第 2 个会话属于 Codex，并进入第 1 个的房间（Claude Code 和 Codex 共用房间）。房间的抽取
    // 照常进行（其他会话的序列不变）；只是结果被替换。
    const host = warm && k === 1 ? [...this.agents.values()].find((x) => x.info.kind === 'main') : undefined;
    if (host) project = host.project;
    const room = this.ensureRoom(project, now);
    const n = ++this.seq;
    const sessionId = `${this.prefix}sess-${this.tag}-${n}-${Math.floor(this.rng() * 1e9).toString(36)}`;
    const id = `${this.prefix || 'demo:'}${this.tag}-${n}`;
    // Codex：开场时只有第 2 个；之后约 30% 的新会话（按 id 的哈希决定，不消耗随机数）。
    const codex = !!host || (!warm && hash32(`codex:${sessionId}`) % 100 < CODEX_SHARE);
    const person = pickName(sessionId, this.usedNames());
    const rng = mulberry32(hash32(sessionId));
    const tasks: TaskItem[] = project.tasks
      .slice(0, 3 + Math.floor(rng() * 2))
      .map((title, i) => ({ id: String(i + 1), title, status: 'pending' }));
    const claudeAccount = this.rng() < 0.6 ? this.accounts[0].id : this.accounts[1].id;
    const desktop = !codex && !warm && hash32(`desktop:${sessionId}`) % 100 < DESKTOP_SHARE
      ? DESKTOP_PROVIDERS[hash32(`deskkind:${sessionId}`) % DESKTOP_PROVIDERS.length]
      : undefined;
    const account = codex
      ? this.codexAccount.id
      : desktop
        ? this.desktopAccounts.find((a) => a.provider === desktop)!.id
        : claudeAccount;
    const info: AgentInfo = {
      id,
      kind: 'main',
      roomId: room.id,
      name: person.name,
      look: person.look,
      role: tr('主智能体｜Agente principal'),
      title: this.pick(project.prompts, rng),
      sessionId,
      account,
      status: 'idle',
      recent: [],
      tasks,
      model: this.pick(codex ? CODEX_MODELS : MODELS, rng),
      gitBranch: this.pick(['main', 'develop', 'feat/checkout', 'fix/webhooks'], rng),
      // Codex：用批准策略（approval_policy）代替 Claude Code 的权限模式。
      permissionMode: codex ? 'on-request' : 'default',
      startedAt: now,
      lastEventAt: now,
      statusSince: now,
      // Codex 与桌面工具不记录费用：只有 token。
      stats: codex || desktop
        ? { toolCalls: 0, tokensIn: 0, tokensOut: 0, linesAdded: 0, linesRemoved: 0, subagents: 0 }
        : { toolCalls: 0, tokensIn: 0, tokensOut: 0, costUSD: 0, linesAdded: 0, linesRemoved: 0, subagents: 0 },
      seed: hash32(id),
      // 虚构的"带消息插件"的会话（在 Codex 中是"带投递器"）：可以通过
      // 办公室发消息（receiveMessage）。桌面工具在演示里只观察、不投递。
      canMessage: !desktop,
    };
    if (codex) info.provider = 'codex';
    else if (desktop) info.provider = desktop;
    const a: SimAgent = {
      info,
      project,
      rng,
      phase: 'idle',
      phaseUntil: now + (warm ? this.ms(0, 8_000) : this.ms(2_000, 5_000)),
      nextActionAt: now,
      actionsLeft: 0,
      children: [],
      closeAt: now + this.ms(150_000, 420_000),
      taskCursor: 0,
      shellEnds: new Map(),
      shelledThisTurn: false,
      foregroundThisTurn: false,
    };
    this.agents.set(id, a);
    const acc = this.accounts.find((x) => x.id === info.account);
    if (!warm) this.notice(now, 'info', tr('👋 {0} 来到 {1}{2}', [info.name, project.name, acc ? ` (${acc.name})` : '']), id, room.id);
    this.dirty = true;
  }

  private spawnSub(parent: SimAgent, now: number): void {
    const n = ++this.seq;
    const agentId = `a${Math.floor(this.rng() * 1e12).toString(16)}`;
    const id = `${parent.info.sessionId}:${agentId}`;
    const person = pickName(id, this.usedNames());
    const rng = mulberry32(hash32(id));
    const desc = this.pick(SUB_TASKS, rng);
    const info: AgentInfo = {
      id,
      kind: 'sub',
      parentId: parent.info.id,
      roomId: parent.info.roomId,
      name: person.name,
      look: person.look,
      role: this.pick(parent.info.provider === 'codex' ? CODEX_SUB_ROLES : SUB_TYPES, rng),
      title: desc,
      sessionId: parent.info.sessionId,
      account: parent.info.account,
      status: 'working',
      recent: [],
      tasks: [],
      model: parent.info.model,
      gitBranch: parent.info.gitBranch,
      startedAt: now,
      lastEventAt: now,
      statusSince: now,
      stats: { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 },
      seed: hash32(id),
      background: rng() < 0.3,
    };
    if (parent.info.provider) info.provider = parent.info.provider;
    const sub: SimAgent = {
      info,
      project: parent.project,
      rng,
      phase: 'working',
      phaseUntil: now + this.ms(18_000, 55_000),
      nextActionAt: now + this.ms(1_500, 3_000),
      actionsLeft: 99,
      children: [],
      closeAt: Infinity,
      taskCursor: n,
      shellEnds: new Map(),
      shelledThisTurn: true,
      foregroundThisTurn: true,
    };
    this.agents.set(id, sub);
    parent.children.push(id);
    parent.info.stats.subagents++;
    this.activity(sub, now, { kind: 'prompt', icon: '📨', text: tr('新任务：“{0}”', [desc]), detail: desc });
    this.dirty = true;
  }

  private step(a: SimAgent, now: number): void {
    if (a.removeAt !== undefined) return;
    if (a.info.kind === 'sub') return this.stepSub(a, now);
    // Codex：队列里的消息在会话空闲时进入（随后它马上开始一个回合）。
    if (a.inbox?.length && a.phase === 'idle' && now >= (a.inboxAt ?? 0)) {
      for (const text of a.inbox.splice(0)) this.activity(a, now, describeMessage(text));
      a.phaseUntil = Math.min(a.phaseUntil, now + 1_500 / this.speed);
      a.closeAt = Math.max(a.closeAt, now + 30_000 / this.speed);
    }

    // 会话关闭（只在空闲时，就像用户关掉终端）。
    if (now >= a.closeAt && a.phase === 'idle') {
      a.phase = 'leaving';
      this.setStatus(a, 'offline', now);
      delete a.info.canMessage;
      a.removeAt = now + OFFLINE_GRACE_MS;
      this.notice(now, 'info', tr('🚪 {0} 结束了会话', [a.info.name]), a.info.id, a.info.roomId);
      return;
    }

    switch (a.phase) {
      case 'idle':
        if (now >= a.phaseUntil) {
          const prompt = this.pick(a.project.prompts, a.rng);
          a.info.title = prompt;
          a.phase = 'working';
          a.shelledThisTurn = false;
          a.foregroundThisTurn = false;
          a.actionsLeft = 5 + Math.floor(a.rng() * 9);
          a.nextActionAt = now + this.ms(1_200, 2_500);
          this.setStatus(a, 'working', now);
          this.activity(a, now, describePrompt(prompt));
          this.advanceTask(a, 'in_progress');
        }
        break;
      case 'waiting':
        // "hook" 放弃等待（在 Codex 中是几秒）：请求离开办公室，改由终端处理。
        if (a.info.permission && now >= a.info.permission.expiresAt) {
          delete a.info.permission;
          this.dirty = true;
        }
        if (now >= a.phaseUntil) {
          // 已在"终端"中回答：请求从办公室消失。
          this.resumeFromWaiting(a, now);
        }
        break;
      case 'delegating': {
        const pending = a.children.filter((c) => this.agents.get(c)?.info.status === 'working');
        if (pending.length === 0) {
          a.phase = 'working';
          a.children = [];
          this.activity(a, now, { kind: 'think', icon: '📥', text: tr('汇总团队结果') });
          a.nextActionAt = now + this.ms(2_000, 4_000);
        }
        break;
      }
      case 'shell': {
        // shell 结束：通知唤醒 agent，它读取结果并再工作一会儿。
        const due = [...a.shellEnds].filter(([, e]) => e.at <= now).map(([id]) => id);
        if (!due.length) break;
        for (const id of due) this.finishShell(a, id, now);
        a.phase = 'working';
        a.actionsLeft = 1 + Math.floor(a.rng() * 3);
        a.nextActionAt = now + this.ms(2_000, 3_500);
        this.setStatus(a, 'working', now);
        break;
      }
      case 'working':
        if (now < a.nextActionAt) break;
        if (a.foregroundUntil !== undefined) this.endForeground(a);
        // 回合中途后台 shell 结束：通知到达，agent 继续工作。
        for (const [id, end] of [...a.shellEnds]) {
          if (end.at > now) continue;
          this.finishShell(a, id, now);
          a.actionsLeft = Math.max(a.actionsLeft, 1);
          a.nextActionAt = now + this.ms(2_000, 3_500);
        }
        if (now < a.nextActionAt) break;
        if (a.actionsLeft <= 0) {
          // 仍有后台 shell 在运行（之前已经请求过）：回去等它。
          if (a.shellEnds.size) {
            this.waitForShells(a, now, false);
            break;
          }
          if (!a.shelledThisTurn && a.rng() < SHELL_CHANCE) {
            this.startBackgroundShells(a, now, false);
            break;
          }
          a.phase = 'idle';
          a.phaseUntil = now + this.ms(20_000, 75_000);
          this.advanceTask(a, 'completed');
          this.activity(a, now, SPECIAL.turnDone(this.ms(40_000, 240_000) * this.speed));
          this.setStatus(a, 'idle', now);
          this.notice(now, 'success', tr('✅ {0} 用时 {1} 完成', [a.info.name, a.project.name]), a.info.id, a.info.roomId);
          break;
        }
        a.actionsLeft--;
        {
          const roll = a.rng();
          const canAsk = a.info.provider === 'codex' || a.info.provider === undefined;
          if (roll < 0.1 && canAsk) {
            this.askPermission(a, now);
          } else if (roll < 0.1) {
            this.activity(a, now, this.randomTool(a));
            a.nextActionAt = now + this.ms(1_800, 5_500);
          } else if (roll < 0.2 && a.children.length === 0) {
            const count = 2 + Math.floor(a.rng() * 3);
            this.activity(a, now, describeTool('Agent', { description: tr('{0} 条工作线并行', [count]), subagent_type: 'general-purpose' }));
            for (let i = 0; i < count; i++) this.spawnSub(a, now);
            a.phase = 'delegating';
          } else if (roll < 0.2 + FOREGROUND_CHANCE && !a.foregroundThisTurn && a.actionsLeft > 0) {
            this.startForeground(a, now);
          } else {
            this.activity(a, now, this.randomTool(a));
            a.nextActionAt = now + this.ms(1_800, 5_500);
          }
        }
        break;
      case 'leaving':
        break;
    }
  }

  private stepSub(a: SimAgent, now: number): void {
    if (a.info.status !== 'working') return;
    if (now >= a.phaseUntil) {
      this.activity(a, now, SPECIAL.turnDone(now - a.info.startedAt));
      this.setStatus(a, 'done', now);
      a.removeAt = now + DONE_GRACE_MS;
      const parent = a.info.parentId ? this.agents.get(a.info.parentId) : undefined;
      this.notice(now, 'success', tr('📦 {0} 向 {2} 交付了“{1}”', [a.info.name, a.info.title, parent?.info.name ?? tr('智能体')]), a.info.id, a.info.roomId);
      return;
    }
    if (now >= a.nextActionAt) {
      this.activity(a, now, this.randomTool(a));
      a.nextActionAt = now + this.ms(1_500, 4_500);
    }
  }

  // ---------------------------------------------------------------- shell

  /**
   * 让 1（或 2）个命令在后台运行，并结束回合并等待它们（状态为 'shell'）。
   * `warm` = 办公室开场：shell 已经运行了一段时间，且不发提示。
   */
  private startBackgroundShells(a: SimAgent, now: number, warm: boolean): void {
    const count = a.rng() < 0.25 ? 2 : 1;
    const specs = BACKGROUND_JOBS.slice();
    const jobs: ShellJob[] = [];
    if (warm) {
      a.info.title = this.pick(a.project.prompts, a.rng);
      this.activity(a, now, describePrompt(a.info.title));
    }
    const base = warm ? now - this.ms(20_000, 150_000) : now;
    for (let i = 0; i < count; i++) {
      const spec = specs.splice(Math.floor(a.rng() * specs.length), 1)[0];
      const d = describeShellJob('Bash', spec);
      const id = `b${Math.floor(this.rng() * 2 ** 40).toString(36)}`;
      // 一个 tool_use 接一个：第一个最早（正是它给出等待的时长）。
      const job: ShellJob = { id, label: d.label, startedAt: base - (count - 1 - i) * 1_200, background: true, kind: 'shell' };
      if (d.command) job.command = d.command;
      jobs.push(job);
      a.shellEnds.set(id, { at: now + this.ms(40_000, 150_000), outcome: a.rng() < SHELL_FAIL_CHANCE ? 'failed' : 'ok' });
      this.activity(a, now, describeTool('Bash', { ...spec, run_in_background: true }));
    }
    a.info.shells = [...(a.info.shells ?? []), ...jobs].sort(byStart);
    a.shelledThisTurn = true;
    if (!warm) this.advanceTask(a, 'completed');
    this.waitForShells(a, now, !warm);
  }

  /** 回合结束时后台 shell 在运行：留在桌边等待。 */
  private waitForShells(a: SimAgent, now: number, notify: boolean): void {
    const jobs = (a.info.shells ?? []).filter((j) => j.background);
    const main = jobs[0];
    a.phase = 'shell';
    this.setStatus(a, 'shell', now);
    this.activity(a, now, SPECIAL.waitingShell(main?.label, jobs.length, main?.command));
    if (notify && main) this.notice(now, 'info', tr('⏳ {0} 正在 {1} 等待命令：{2}', [a.info.name, a.project.name, main.label]), a.info.id, a.info.roomId);
  }

  /** 一个后台 shell 结束了：生成 'ShellDone' 活动（世界会为此庆祝或惋惜）并发出提示。 */
  private finishShell(a: SimAgent, id: string, now: number): void {
    const end = a.shellEnds.get(id);
    a.shellEnds.delete(id);
    const job = a.info.shells?.find((j) => j.id === id);
    this.setShells(a, (a.info.shells ?? []).filter((j) => j.id !== id));
    if (!job || !end) return;
    this.activity(a, now, SPECIAL.shellDone(job.label, end.outcome, now - job.startedAt, job.command));
    if (end.outcome === 'ok') this.notice(now, 'success', tr('✅ {0}：{1} 中的命令已完成 — {2}', [a.info.name, a.project.name, job.label]), a.info.id, a.info.roomId);
    else this.notice(now, 'warn', tr('❌ {0}：{1} 中的命令失败 — {2}', [a.info.name, a.project.name, job.label]), a.info.id, a.info.roomId);
  }

  /**
   * 在一个正在工作或空闲的主 agent 上发生虚构的 GitHub 事件（PR 打开/合入、CI、release）：
   * 生成活动、提示和房间的庆祝/警报。有警报的房间往往会看到 CI 重新通过。
   */
  private gitHubEvent(now: number): void {
    const mains = [...this.agents.values()].filter((a) => a.info.kind === 'main' && (a.phase === 'working' || a.phase === 'idle'));
    if (!mains.length) return;
    const alarmed = mains.filter((a) => this.effects.get(a.info.roomId, now)?.kind === 'alarm');
    const pool = alarmed.length && this.ghRng() < 0.6 ? alarmed : mains;
    const a = pool[Math.floor(this.ghRng() * pool.length)];
    const alarm = this.effects.get(a.info.roomId, now)?.kind === 'alarm';
    const ev = demoGitHubEvent(this.ghRng, { branch: a.info.gitBranch, alarm, pr: this.prSeq });
    if (ev.kind === 'pr_opened') this.prSeq++;
    const d = describeGitHubEvent(ev, a.info.name, a.project.name);
    this.activity(a, now, d.activity);
    this.notice(now, d.level, d.notice, a.info.id, a.info.roomId);
    if (this.effects.apply(a.info.roomId, ev, now, a.info.id)) this.dirty = true;
  }

  /** 耗时的前台命令：agent 停在那里等结果（状态仍是 'working'）。 */
  private startForeground(a: SimAgent, now: number): void {
    const spec = this.pick(FOREGROUND_JOBS, a.rng);
    const d = describeShellJob('Bash', spec);
    const job: ShellJob = { id: `toolu_demo_${this.tag}_${++this.seq}`, label: d.label, startedAt: now, background: false, kind: 'shell' };
    if (d.command) job.command = d.command;
    this.setShells(a, [...(a.info.shells ?? []), job]);
    a.foregroundThisTurn = true;
    a.foregroundUntil = now + this.ms(15_000, 40_000);
    a.nextActionAt = a.foregroundUntil;
    this.activity(a, now, describeTool('Bash', spec));
  }

  /** 前台命令返回了结果。 */
  private endForeground(a: SimAgent): void {
    a.foregroundUntil = undefined;
    this.setShells(a, (a.info.shells ?? []).filter((j) => j.background));
  }

  private setShells(a: SimAgent, jobs: ShellJob[]): void {
    if (jobs.length) a.info.shells = jobs.sort(byStart);
    else delete a.info.shells;
    this.dirty = true;
  }

  private randomTool(a: SimAgent): ActivityDescription {
    const p = a.project;
    const r = a.rng();
    const file = this.pick(p.files, a.rng);
    if (r < 0.26) return describeTool('Read', { file_path: `${ROOT}/${p.name}/${file}` });
    if (r < 0.44) return describeTool('Edit', { file_path: `${ROOT}/${p.name}/${file}` });
    if (r < 0.5) return describeTool('Write', { file_path: `${ROOT}/${p.name}/${file}` });
    if (r < 0.62) return describeTool('Grep', { pattern: this.pick(p.greps, a.rng) });
    if (r < 0.66) return describeTool('Glob', { pattern: '**/*.ts' });
    if (r < 0.82) return describeTool('Bash', { command: this.pick(p.commands, a.rng) });
    if (r < 0.88) return describeTool('WebSearch', { query: this.pick(p.queries, a.rng) });
    if (r < 0.91) return describeTool('WebFetch', { url: 'https://developer.mozilla.org/pt-BR/docs/Web' });
    if (r < 0.95) return SPECIAL.think();
    return describeTool('TodoWrite', { todos: a.info.tasks.map((t) => ({ status: t.status })) });
  }

  private advanceTask(a: SimAgent, status: 'in_progress' | 'completed'): void {
    const tasks = a.info.tasks;
    if (!tasks.length) return;
    if (status === 'in_progress') {
      const next = tasks.find((t) => t.status === 'pending');
      if (next && !tasks.some((t) => t.status === 'in_progress')) next.status = 'in_progress';
    } else {
      const cur = tasks.find((t) => t.status === 'in_progress');
      if (cur) cur.status = 'completed';
    }
    this.dirty = true;
  }

  private setStatus(a: SimAgent, status: AgentInfo['status'], now: number): void {
    if (a.info.status !== status) {
      a.info.status = status;
      a.info.statusSince = now;
      this.dirty = true;
    }
  }

  private activity(a: SimAgent, now: number, d: ActivityDescription & { tool?: string; error?: boolean }): void {
    const act: Activity = { id: `${this.prefix}${this.tag}-a${++this.seq}`, at: now, ...d };
    a.info.activity = act;
    a.info.recent = [...a.info.recent, act].slice(-30);
    a.info.lastEventAt = now;
    const synthetic = d.tool === SHELL_DONE_TOOL || d.tool === SHELL_WAIT_TOOL || d.tool === GITHUB_TOOL || d.tool === MESSAGE_TOOL;
    if (!synthetic && d.kind !== 'prompt' && d.kind !== 'done' && d.kind !== 'wait' && d.kind !== 'think') {
      a.info.stats.toolCalls++;
    }
    // Codex：它会话的每条活动都会刷新使用量的读取（此时文件里才会有 rate_limits）。
    if (a.info.provider === 'codex') {
      this.codexFetchedAt = now;
      this.codexReadNoQuota = this.codexNoQuota(now);
    }
    const u = this.usage.get(a.info.account);
    if (u) {
      if (now > u.fiveReset) Object.assign(u, { five: 0, fiveReset: now + 5 * HOUR });
      u.five = Math.min(100, u.five + 0.01 + a.rng() * 0.02);
      u.week = Math.min(100, u.week + 0.001 + a.rng() * 0.002);
    }
    a.info.stats.tokensIn += Math.floor(2_000 + a.rng() * 12_000);
    a.info.stats.tokensOut += Math.floor(80 + a.rng() * 900);
    if (a.info.stats.costUSD !== undefined) a.info.stats.costUSD = +(a.info.stats.costUSD + a.rng() * 0.04).toFixed(4);
    if (d.kind === 'edit' || d.kind === 'write') {
      a.info.stats.linesAdded = (a.info.stats.linesAdded ?? 0) + Math.floor(a.rng() * 40);
      a.info.stats.linesRemoved = (a.info.stats.linesRemoved ?? 0) + Math.floor(a.rng() * 15);
    }
    const room = this.rooms.get(a.info.roomId);
    this.pendingFeed.push({
      id: act.id,
      agentId: a.info.id,
      roomId: a.info.roomId,
      agentName: a.info.name,
      roomName: room?.name ?? '',
      account: a.info.account,
      activity: act,
    });
    this.dirty = true;
  }

  private notice(now: number, level: Notice['level'], text: string, agentId?: string, roomId?: string): void {
    const n: Notice = { id: `${this.prefix}${this.tag}-n${++this.seq}`, level, text, at: now };
    if (agentId) n.agentId = agentId;
    if (roomId) n.roomId = roomId;
    this.pendingNotices.push(n);
  }

  private gc(now: number): void {
    for (const [id, a] of this.agents) {
      if (a.removeAt !== undefined && now >= a.removeAt) {
        this.agents.delete(id);
        this.dirty = true;
      }
    }
    const occupied = new Set([...this.agents.values()].map((a) => a.info.roomId));
    for (const [id, room] of this.rooms) {
      if (!occupied.has(id)) {
        this.rooms.delete(id);
        this.slotFreedAt.set(room.slot, now);
        this.dirty = true;
      }
    }
  }
}

const byStart = (x: ShellJob, y: ShellJob) => x.startedAt - y.startedAt || x.id.localeCompare(y.id);

function structuredCloneAgent(a: AgentInfo): AgentInfo {
  const c: AgentInfo = {
    ...a,
    recent: a.recent.slice(),
    tasks: a.tasks.map((t) => ({ ...t })),
    stats: { ...a.stats },
    activity: a.activity ? { ...a.activity } : undefined,
  };
  if (a.shells) c.shells = a.shells.map((j) => ({ ...j }));
  if (a.permission) {
    c.permission = { ...a.permission, suggestions: a.permission.suggestions?.map((s) => ({ ...s, rules: s.rules.slice() })) };
    if (a.permission.questions) c.permission.questions = a.permission.questions.map((q) => ({ ...q, options: q.options.map((o) => ({ ...o })) }));
  }
  return c;
}
