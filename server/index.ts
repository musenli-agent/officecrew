// OfficeCrew 服务端：观察所有账号下打开的 Claude Code 会话，
// 维护办公室模型并通过 SSE 推送。无运行时依赖。
//   npm run dev    -> tsx server/index.ts --dev（Vite 以 middleware 模式运行，HMR 走同一服务器）
//   npm start      -> node dist/server/index.js（提供 dist/client）
import http from 'node:http';
import { join } from 'node:path';
import { codexDirsRefused, isDefaultDir } from './accounts/detect';
import { AccountsService } from './accounts/service';
import { isTruthy, loadConfig, messagesOffReason, terminalOffReason, worldSocketUrl } from './config';
import { createApiHandler, sendJson } from './http/app';
import { createRequestGuard, isLoopbackHost } from './http/guard';
import { createRemoteGate, isRemoteRequest, loadSecret, RemoteSessions, startRemoteListener, type RemoteListener } from './http/remote';
import { Hub } from './http/sse';
import { createStaticHandler } from './http/static';
import { TerminalStreams } from './http/terminal';
import { createTimelineHandler } from './http/timeline';
import { TIMELINE_DIR, TimelineRecorder } from './history/timeline';
import { DayStatsService } from './history/daystats';
import { describeStateMigration, legacyEnvWarning, migrateLegacyStateDir } from './legacy';
import { errMsg, log } from './log';
import { NameStore } from './model/names';
import { Office } from './model/office';
import { RoomAliases } from './model/room-aliases';
import { createPtyRoutes } from './http/pty';
import { claudeBinFrom, isExecutableFile, loadPty, PtyManager, type ScreenFactory, type SpawnPty } from './pty/manager';
import { loadHeadlessScreen } from './pty/screen';
import { openMainAgent, SessionHistory } from './sources/history';
import { HistorySet, SourceSet } from './sources/source';
import { createPermissionRoutes } from './permissions/http';
import { PermissionRegistry } from './permissions/registry';
import { codexAccountOf } from './codex/http';
import { createCodexQueueRunner, findCodexBin } from './messages/codex';
import { createMessageRoutes } from './messages/http';
import { MessageRegistry } from './messages/registry';
import type { CodexLive } from './sources/codex/live';
import { ClaudeWatcher } from './sources/watcher';
import { discoverCodexDirs } from './sources/codex/accounts';
import { CodexHistory } from './sources/codex/history';
import { LOCAL_ACCOUNTS, LocalDesktopSource } from './sources/local-desktop';
import { currentHost } from './host/host';
import { discoverDesktopDirs } from './sources/desktop-dirs';
import { CLI_ACCOUNTS, discoverDesktopCliDir } from './sources/desktop-cli';
import { CursorHistory } from './sources/cursor-history';
import { CursorSource, discoverCursorDir } from './sources/cursor-source';
import { discoverDeepseekDir, discoverWorkbuddyDir, inspectToolPaths, writeToolPathFile } from './sources/tool-paths';
import { pathKey, slash } from './path-key';
import { CodexSource } from './sources/codex/source';
import { createBuildReader, readBuildInfo } from './build';
import { UpdateChecker } from './updates/checker';
import { getLocale, tr } from '../shared/i18n';
import { toWorldLocale } from '../shared/world/locale';
import { createCliRunner, createOpener, SpawnService } from './spawn/spawn';
import { runnableClaudeBin } from './claude-bin';
import { AttachmentStore } from './spawn/attachments';
import { recentFolders } from './spawn/folders';
import { isDemoId } from '../shared/timeline';
import { DictationService } from './dictation/dictation';
import { createWhisperTranscriber, findWhisper } from './dictation/whisper';
import { DeliveryIndex } from './deliveries/deliveries';
import { FileFetcher } from './deliveries/fetcher';
import { WorldClient } from './world/client';
import { createWorldRoutes } from './world/http';
import { WorldService } from './world/service';
import { WorldSettingsStore } from './world/settings';
import { OwnerSocial } from './world/social';
import { BuildingTokens } from './world/tokens';
import { BuildingUplink } from './world/uplink';
import { WorldViewer } from './world/viewer';

const config = loadConfig();
const startedAt = Date.now();

// 旧名（截至 1.0.0）：在读取任何状态之前把旧目录搬到 ~/.officecrew，并提示
// 已不再生效的 HABBLAUD_* 变量。在 Docker 中由 docker:up 负责迁移。
if (!config.inDocker) {
  const r = migrateLegacyStateDir(config.home);
  const msg = describeStateMigration(r);
  if (msg) (r.error ? log.warn : log.info)(msg);
}
const legacyEnv = legacyEnvWarning(Object.keys(process.env));
if (legacyEnv) log.warn(legacyEnv);

const names = new NameStore(join(config.dataDir, 'names.json'));
names.load();
// 用户选择的房间名（右键 > 重命名）。
const roomAliases = new RoomAliases(join(config.dataDir, 'rooms.json'));
roomAliases.load();

// Office、账号和 agent 数据源相互引用（变更通知 / 数据源）：延迟绑定。
const late: { office?: Office; agents?: SourceSet; permissions?: PermissionRegistry; messages?: MessageRegistry; ptys?: PtyManager; ptyOff?: string } = {};
// 新版本：每 6 小时查询一次 GitHub 上的最新 release（OFFICECREW_UPDATE_CHECK=0 关闭）。
const updates = new UpdateChecker({
  current: config.version,
  repo: config.repo,
  enabled: config.updateCheck,
  file: join(config.dataDir, 'updates.json'),
  onChange: () => late.office?.markDirty(),
});
updates.load();
// OfficeCrew World（server/world/）：本机上的账号与角色。默认开启（server.officecrew.com，或
// OFFICECREW_WORLD_URL）；在用户创建账号并登录之前，不会有任何数据离开本机。OFFICECREW_WORLD=0 会隐藏全部内容
// （路由返回 404，界面上也不显示）；OFFICECREW_WORLD_URL 被拒绝时该功能保持关闭。
const worldStore = new WorldSettingsStore(join(config.dataDir, 'world.json'));
if (config.world.enabled && config.world.url) worldStore.load();
// 主人的轻量社交（world/social.ts）：当天的赞、“你不在时发生的事”、敲门，以及被拉黑的人。
const worldSocial = config.world.enabled ? new OwnerSocial({ session: () => worldStore.get()?.deviceId, onChange: () => late.office?.markDirty() }) : undefined;
const world = config.world.enabled
  ? new WorldService({
      config: config.world,
      terminal: config.terminal,
      store: worldStore,
      client: config.world.url ? new WorldClient({ baseUrl: config.world.url, version: config.version }) : undefined,
      onChange: () => late.office?.markDirty(),
      social: worldSocial,
    })
  : undefined;
const accounts = new AccountsService({
  dirs: config.claudeDirs,
  home: config.home,
  env: config.toolEnv,
  usageDir: config.usageDir,
  onChange: () => late.office?.markDirty(),
});
const office = new Office({
  names,
  roomAlias: (path) => roomAliases.get(path),
  version: config.version,
  // dev 模式下 Vite 直接从源码提供客户端：没有可比较的 build。
  build: config.dev ? undefined : createBuildReader(config.rootDir),
  startedAt,
  accounts: (sessions) => accounts.list(sessions),
  sources: () => late.agents?.sources() ?? [],
  accountName: (id) => accounts.find(id)?.detected.name,
  terminal: config.terminal,
  permissions: () => late.permissions?.snapshot() ?? new Map(),
  messages: config.messages ? () => late.messages?.reachable() ?? new Set() : undefined,
  ptys: () => (late.ptys ? { status: late.ptys.status(), list: late.ptys.list() } : { status: { enabled: false, reason: late.ptyOff ?? tr('已关闭') }, list: [] }),
  updates: () => updates.status(),
  world: () => world?.meta() ?? { enabled: false, configured: false, state: 'off' },
});
// agent 数据源，每个工具一个（sources/source.ts）：Claude Code 的，以及排在它之后的 Codex 的（存在 Codex
// 目录时；OFFICECREW_CODEX=0 关闭），它的历史记录放在下面的 HistorySet 里，账号由它自己
// 注册（accounts.setProviderAccounts）。`codex` 还接收 Codex hooks 的事件（CodexLive）。
const claude = new ClaudeWatcher({ accounts, office, inDocker: config.inDocker });
const agents = new SourceSet([claude]);
const codexDirs = config.codex ? discoverCodexDirs(config.toolEnv, config.home) : [];
const codex = codexDirs.length ? new CodexSource({ accounts, office, dirs: codexDirs, env: config.toolEnv, home: config.home }) : undefined;
if (codex) agents.add(codex);
const addLocalDesktop = (
  provider: 'workbuddy' | 'trae' | 'doubao',
  desktopDir: string | undefined,
  cliDir: string | undefined,
  workspaceStorage?: string,
  traeEvents?: string,
) => {
  if (!desktopDir && !cliDir) return;
  if (desktopDir && cliDir) {
    const inputs = [
      { dir: desktopDir, detected: { ...LOCAL_ACCOUNTS[provider], configDir: desktopDir } },
      { dir: cliDir, detected: { ...CLI_ACCOUNTS[provider], configDir: cliDir } },
    ];
    const entries = accounts.setProviderAccounts(provider, inputs);
    const meta = (i: number) => ({
      id: entries[i].id,
      name: entries[i].detected.name,
      short: entries[i].detected.short,
      color: entries[i].detected.color,
    });
    agents.add(new LocalDesktopSource(provider, desktopDir, accounts, office, workspaceStorage, traeEvents, { skipRegister: true, account: meta(0) }));
    agents.add(new LocalDesktopSource(provider, cliDir, accounts, office, undefined, undefined, { skipRegister: true, account: meta(1) }));
    return;
  }
  if (desktopDir) {
    agents.add(new LocalDesktopSource(provider, desktopDir, accounts, office, workspaceStorage, traeEvents));
    return;
  }
  agents.add(new LocalDesktopSource(provider, cliDir!, accounts, office, undefined, undefined, { account: CLI_ACCOUNTS[provider] }));
};
const workbuddyDir = !config.inDocker ? discoverWorkbuddyDir(config.toolEnv, config.home) : undefined;
const workbuddyCliDir = !config.inDocker ? discoverDesktopCliDir('workbuddy', config.toolEnv, config.home, workbuddyDir) : undefined;
addLocalDesktop('workbuddy', workbuddyDir, workbuddyCliDir);
const desktopDirs = discoverDesktopDirs(config.toolEnv, currentHost().id, config.home, process.cwd(), config.dataDir);
const traeCliDir = !config.inDocker ? discoverDesktopCliDir('trae', config.toolEnv, config.home, desktopDirs.trae) : undefined;
if (!config.inDocker) addLocalDesktop('trae', desktopDirs.trae, traeCliDir, desktopDirs.traeWorkspaces, desktopDirs.traeEvents);
const doubaoCliDir = !config.inDocker ? discoverDesktopCliDir('doubao', config.toolEnv, config.home, desktopDirs.doubao) : undefined;
if (!config.inDocker) addLocalDesktop('doubao', desktopDirs.doubao, doubaoCliDir);
const deepseekDir = !config.inDocker ? discoverDeepseekDir(config.toolEnv, config.home) : undefined;
if (deepseekDir) {
  agents.add(new LocalDesktopSource('deepseek', deepseekDir, accounts, office));
}
const cursorDir = !config.inDocker ? discoverCursorDir(config.toolEnv, config.home) : undefined;
const cursor = cursorDir ? new CursorSource(cursorDir, accounts, office, config.home) : undefined;
if (cursor) agents.add(cursor);
// Codex hooks 的事件（POST /api/codex/events，mod/officecrew-codex/hook.mjs）：送入实时的 Codex 数据源
// （CodexLive）；没有它时（没有 Codex 目录或 OFFICECREW_CODEX=0），该路由返回 {ok: false}。
const codexLive: CodexLive | undefined = codex;
late.office = office;
late.agents = agents;
// 可以代表办公室作答的页面：本机 Host 在本地端口上；远程端口上，仅在 permissions 放开时。
const hub = new Hub(office, {
  canAnswer: (req) => (isRemoteRequest(req) ? !!config.remote?.allow.has('permissions') : isLoopbackHost(req.headers.host)),
});
// “我的一天”：每秒采样一次办公室并持久化到 <dataDir>/stats/（见 history/daystats.ts）。
const stats = new DayStatsService({ dir: join(config.dataDir, 'stats'), snapshot: () => hub.current() });
stats.load();
// OfficeCrew World 里的楼（world/uplink.ts）：仅在已接受世界服务器时存在。已批准的账号、已创建的角色、
// 终端开关都满足且未暂停时自动连接；数据包只来自投影（shared/world/projection.ts）。
const worldTokens = new BuildingTokens({ stats });
const worldUplink =
  world && config.world.url
    ? new BuildingUplink({
        url: worldSocketUrl(config.world.url),
        version: config.version,
        build: () => {
          const b = readBuildInfo(config.rootDir);
          return { commit: b.commit, dirty: b.dirty };
        },
        locale: () => toWorldLocale(getLocale()),
        store: worldStore,
        canAct: () => config.terminal,
        agents: () => office.list(),
        subscribe: (cb) => office.onChange(cb),
        booting: () => office.isBooting(),
        tokens: () => worldTokens.read(),
        lastFile: join(config.dataDir, 'world-last-uplink.json'),
        onGoodbye: (reason) => world.goodbye(reason),
        onLeft: () => world.leftElsewhere(),
        onChange: () => office.markDirty(),
      })
    : undefined;
if (world && worldUplink) world.attachUplink(worldUplink);
// 世界场景（world/viewer.ts）：经同一条连接拿到城市数据，仅在浏览器打开该场景时启用。
const worldViewer = worldUplink ? new WorldViewer() : undefined;
if (worldUplink && worldViewer) {
  worldViewer.attach(worldUplink);
  worldUplink.attachCity(worldViewer);
}
if (worldUplink && worldSocial) {
  worldSocial.attach(worldUplink);
  worldUplink.attachOwner(worldSocial);
}
// 终端：仅在本地绑定时存在（见 config.ts 里的 terminalOffReason）。
// 每个 agent 使用其工具自己的解析器（默认是 Claude Code 的）。
const terminals = config.terminal
  ? new TerminalStreams({
      office,
      transcriptPathOf: (id) => agents.transcriptPathOf(id),
      parserFor: (id) => agents.parserFor(id),
      entriesOf: (id) => agents.entriesOf(id),
    })
  : undefined;
// 终端历史（最近会话，打开或已结束的，涵盖所有工具）：同样的开关。
const history = config.terminal
  ? new HistorySet([new SessionHistory({ accounts: () => accounts.entries(), openAgentOf: (acc, sid) => openMainAgent(office.list(), acc, sid) })])
  : undefined;
if (history && codex) history.add(new CodexHistory({ accounts: () => accounts.entriesOf('codex'), openAgentOf: (acc, sid) => openMainAgent(office.list(), acc, sid) }));
if (history && cursorDir) {
  history.add(
    new CursorHistory({
      root: cursorDir,
      account: () => accounts.entriesOf('cursor')[0]?.id ?? '.cursor',
      openAgentOf: (acc, sid) => openMainAgent(office.list(), acc, sid),
      home: config.home,
    }),
  );
}
// 交付物：每个请求结束时的产物，从历史 transcript 中读取（与终端同样的开关）。交付的文件
// 在这里读取（Node，或 Docker 里挂载的账号目录），或者由 host 辅助程序读取。
const deliveries = history
  ? new DeliveryIndex({
      sessions: () => history.list(),
      resolve: (account, sessionId) => {
        const r = history.resolve(account, sessionId);
        return 'path' in r ? r : undefined;
      },
      isBusy: (id) => {
        const st = office.list().find((a) => a.id === id)?.status;
        return st === 'working' || st === 'waiting' || st === 'shell';
      },
      agentName: (id) => office.list().find((a) => a.id === id)?.name,
    })
  : undefined;
const deliveryFiles = deliveries
  ? new FileFetcher({
      direct: !config.inDocker,
      mapHostPath: (p) => {
        for (const e of accounts.entries()) {
          const host = pathKey(e.detected.configDir);
          const normalized = slash(p);
          if (host && normalized.startsWith(host + '/')) return `${pathKey(e.dir)}${normalized.slice(host.length)}`;
        }
        return undefined;
      },
    })
  : undefined;
// 延时摄影的时间线：把每个新快照写入 <dataDir>/timeline（带节流）。
const timelineDir = join(config.dataDir, TIMELINE_DIR);
const timeline = config.timeline ? new TimelineRecorder({ dir: timelineDir }) : undefined;
if (timeline) hub.onSnapshot((snap) => timeline.ingest(snap));
// 代表办公室作答（hook PermissionRequest）：会作用于会话，因此遵循同样的开关。
const permissions = config.terminal
  ? new PermissionRegistry({
      office,
      viewers: () => hub.localSize,
      answerLater: () => !!config.remote?.allow.has('permissions'),
      // 仅 Claude Code：在终端里查找答案时读的是它的 transcript 格式。
      transcriptPathOf: (id) => claude.transcriptPathOf(id),
      // Codex hook 的请求：用它发来的 CODEX_HOME 目录确定账号。
      codexAccount: (account, codexHome) => codexAccountOf(accounts.entriesOf('codex'), account, codexHome),
      demoDecide: (id, d) => office.decideDemoPermission(id, d),
      demoDetail: (id) => office.demoPermission(id),
    })
  : undefined;
late.permissions = permissions;
// 通过办公室发消息（plugin officecrew-mensagens）：像你自己输入的一样进入会话，因此
// 遵循同样的开关（OFFICECREW_MENSAGENS=0 只关掉它们）。发给 Codex 的走 `codex queue`（messages/codex.ts）：
// 在 Docker 之外由服务端自己执行命令（OFFICECREW_CODEX_BIN 或 PATH 里的 `codex`）；在 Docker 里由
// host 辅助程序执行（npm run codex:bridge）。
const codexBin = config.messages && !config.inDocker ? findCodexBin(process.env) : undefined;
// 交互式终端和新建 agent：两者都在本机运行 Claude Code，所以需要同一个开关，
// OFFICECREW_PTY=1（接受与 OFFICECREW_TERMINAL 相同的取值）。
const ptyFlag = process.env.OFFICECREW_PTY?.trim();
const ptyOptIn = isTruthy(ptyFlag);
// 通过办公室新建 agent（后台的 Claude Code 会话，或填好的 Claude 应用界面）：上面的开关
// 再加上消息功能的开关。在 Docker 中由 host 辅助程序执行（npm run codex:bridge）。
const spawnOn = config.messages && ptyOptIn;
const attachments = spawnOn ? new AttachmentStore() : undefined;
const spawnBin = config.inDocker ? undefined : runnableClaudeBin(process.env);
const spawn = spawnOn
  ? new SpawnService(config.inDocker ? { attachments } : { opener: createOpener(), cli: spawnBin ? createCliRunner(spawnBin) : undefined, attachments })
  : undefined;
// 听写：在 Docker 里由 host 辅助程序转写；在 Node 里由服务端转写，前提是找到本地 Whisper。
const whisper = config.messages && !config.inDocker ? findWhisper() : undefined;
const dictation = config.messages
  ? new DictationService(whisper && !('missing' in whisper) ? { transcriber: createWhisperTranscriber(whisper) } : {})
  : undefined;
const messages = config.messages
  ? new MessageRegistry({
      office,
      demoAgent: (id) => office.demoAgent(id),
      demoDeliver: (id, text) => office.deliverDemoMessage(id, text),
      codex: {
        run: codexBin ? createCodexQueueRunner(codexBin) : undefined,
        homeOf: (account) => accounts.entriesOf('codex').find((e) => e.id === account)?.detected.configDir,
      },
    })
  : undefined;
late.messages = messages;

// 交互式终端（打开/接管会话并结束 agent）：用 OFFICECREW_PTY=1 显式开启，仅限本地绑定、
// Docker 之外，且需要 node-pty 与 PATH 里的 claude 可执行文件。
const claudeBinSetting = process.env.OFFICECREW_CLAUDE_BIN?.trim();
const claudeBin = claudeBinFrom();
let spawnPty: SpawnPty | null = null;
let ptyScreen: ScreenFactory | undefined;
let ptyOff: string | undefined;
if (!ptyOptIn) ptyOff = ptyFlag ? tr('已通过 OFFICECREW_PTY={0} 关闭', [ptyFlag]) : tr('已关闭（设置 OFFICECREW_PTY=1 可开启）');
else if (config.inDocker) ptyOff = tr('Docker 中不可用（请使用 npm start 运行）');
else if (!config.terminal) ptyOff = tr('与终端相同的访问限制（{0}）', [terminalOffReason(process.env, config.host, config.inDocker)]);
else if (!claudeBin) ptyOff = claudeBinSetting ? tr('PATH 中未找到 OFFICECREW_CLAUDE_BIN（{0}）', [claudeBinSetting]) : tr('PATH 中未找到 "claude" 可执行文件（请设置 OFFICECREW_CLAUDE_BIN）');
else if (!isExecutableFile(claudeBin)) ptyOff = tr('Claude Code 可执行文件无法运行：{0}（请检查 OFFICECREW_CLAUDE_BIN）', [claudeBin]);
else {
  const loaded = await loadPty();
  spawnPty = loaded.spawn;
  ptyOff = loaded.reason;
  if (spawnPty) {
    const screen = await loadHeadlessScreen();
    ptyScreen = screen.create ?? undefined;
    if (screen.reason) log.warn(tr('交互式终端无法恢复完整屏幕（{0}）：重连时可能丢失括号粘贴等模式。', [screen.reason]));
  }
}
const ptys = spawnPty
  ? new PtyManager({
      spawn: spawnPty,
      claudeBin: claudeBin ?? 'claude',
      accounts: () => accounts.entries().map((a) => ({ id: a.id, dir: a.dir, isDefault: isDefaultDir(a.dir, config.home) })),
      agent: (id) => {
        const a = office.get(id);
        return a && { id: a.id, kind: a.kind, account: a.account, sessionId: a.sessionId, cwd: office.roomPath(a.roomId) };
      },
      onChange: () => office.markDirty(),
      createScreen: ptyScreen,
    })
  : undefined;
late.ptys = ptys;
late.ptyOff = ptyOff;

if (config.demo) office.setDemo(true);
// 同步的数据源（Claude Code 的那个）在这里完成启动，之后 hub 才开始推送。
void agents.start();
accounts.start();
hub.start();
if (timeline) {
  timeline.start();
  timeline.ingest(hub.current());
}
permissions?.start();
messages?.start();
stats.start();
updates.start();
worldUplink?.start();
const ticker = setInterval(() => {
  try {
    office.tick();
  } catch (err) {
    log.warnOnce(`tick:${errMsg(err)}`, tr('办公室时钟出错：{0}', [errMsg(err)]));
  }
}, 250);

const api = createApiHandler({
  renameRoom: (id, name) => {
    const path = office.roomPath(id);
    if (!path) return undefined;
    roomAliases.set(path, name);
    office.refreshRoomNames();
    return office.roomName(id);
  },
  office,
  hub,
  accounts,
  sources: () => agents.sources(),
  version: config.version,
  inDocker: config.inDocker,
  terminal: config.terminal,
  terminals,
  sessions: history,
  timeline: createTimelineHandler({ dir: timelineDir, recording: !!timeline }),
  permissions: permissions ? createPermissionRoutes(permissions) : undefined,
  messages: messages ? createMessageRoutes(messages) : undefined,
  pty: ptys ? createPtyRoutes(ptys) : undefined,
  spawn,
  attachments,
  dictation,
  deliveries,
  files: deliveryFiles,
  spawnFolders: async () => {
    const snap = hub.current();
    const last = new Map<string, number>();
    for (const a of snap.agents) last.set(a.roomId, Math.max(last.get(a.roomId) ?? 0, a.lastEventAt ?? 0));
    const rooms = snap.rooms.filter((r) => !isDemoId(r.id)).map((r) => ({ path: r.path, lastAt: last.get(r.id) ?? 0 }));
    return recentFolders(history ? await history.list().catch(() => []) : [], rooms);
  },
  codexLive,
  stats,
  updates,
  remote: config.remote ? { is: isRemoteRequest, allows: (f) => config.remote!.allow.has(f) } : undefined,
  world: world ? createWorldRoutes(world, worldViewer, worldSocial) : undefined,
  paths: {
    inspect: () =>
      inspectToolPaths({
        env: process.env,
        home: config.home,
        dataDir: config.dataDir,
        platform: currentHost().id,
        cwd: process.cwd(),
      }),
    save: (file) => {
      writeToolPathFile(config.dataDir, file);
      return inspectToolPaths({
        env: process.env,
        home: config.home,
        dataDir: config.dataDir,
        platform: currentHost().id,
        cwd: process.cwd(),
      });
    },
  },
});

const server = http.createServer();
let closeVite: (() => Promise<void>) | undefined;

function parseUrl(req: http.IncomingMessage): URL {
  try {
    return new URL(req.url ?? '/', 'http://localhost');
  } catch {
    return new URL('/', 'http://localhost');
  }
}

/** 处理非 /api 请求的那一方：Vite（dev）或 dist/client 里的文件（生产）。 */
let fallback: (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => void;
if (config.dev) {
  // 动态 import：生产 bundle 永远不会加载 Vite。
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: join(config.rootDir, 'vite.config.ts'),
    server: { middlewareMode: true, ws: { server } },
    appType: 'spa',
  });
  closeVite = () => vite.close();
  fallback = (req, res) => vite.middlewares(req, res);
} else {
  const serveStatic = createStaticHandler(join(config.rootDir, 'dist', 'client'));
  fallback = (req, res, url) => serveStatic(req, res, url.pathname);
}

// Host/Origin/Content-Type：在任何路由（包括 Vite）之前拦住 DNS rebinding 和 CSRF。
const guard = createRequestGuard({ allowedHosts: config.allowedHosts });

server.on('request', (req, res) => {
  const url = parseUrl(req);
  try {
    if (guard(req, res)) return;
    if (!api(req, res, url)) fallback(req, res, url);
  } catch (err) {
    log.warn(tr('响应 {0} {1} 时出错：{2}', [req.method, url.pathname, errMsg(err)]));
    if (!res.headersSent) sendJson(res, 500, { error: tr('内部错误') });
    else res.destroy();
  }
});

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') log.error(tr('端口 {0} 已被占用（可设置 OFFICECREW_PORT 使用其他端口）。', [config.port]));
  else log.error(tr('HTTP 服务器错误：{0}', [errMsg(err)]));
  process.exit(1);
});

/**
 * 远程端口（局域网里的手机）：同一个应用，但每个请求都要先经过登录（http/remote.ts）才到
 * API。主端口仍然只服务本机；区分两者的是连接进来的那个端口。
 */
let remoteListener: RemoteListener | undefined;
if (config.remote) {
  const remote = config.remote;
  const gate = createRemoteGate({
    config: remote,
    sessions: new RemoteSessions(loadSecret(join(config.dataDir, 'remote-secret')), remote, Date.now, join(config.dataDir, 'remote-revoked.json')),
    secure: !!remote.tls,
    caFile: remote.tls?.caFile,
  });
  remoteListener = startRemoteListener(
    remote,
    (req, res) => {
      const url = parseUrl(req);
      try {
        if (guard(req, res)) return;
        if (gate(req, res, url)) return;
        if (!api(req, res, url)) fallback(req, res, url);
      } catch (err) {
        log.warn(tr('远程响应 {0} {1} 时出错：{2}', [req.method, url.pathname, errMsg(err)]));
        if (!res.headersSent) sendJson(res, 500, { error: tr('内部错误') });
        else res.destroy();
      }
    },
    log,
    config.allowedHosts,
  );
  remoteListener.server.once('listening', () => {
    const allow = [...remote.allow].join(', ') || tr('仅查看');
    const where = config.inDocker ? tr('通过 OFFICECREW_REMOTE_BIND 发布') : remote.host;
    const scheme = remote.tls ? 'HTTPS' : tr('未加密 HTTP（OFFICECREW_REMOTE_INSECURE_HTTP）');
    log.info(tr('   远程访问：已在端口 {0} 开启（{1}），{2}，需登录；允许：{3}。', [remote.port, where, scheme, allow]));
    if (remote.allow.has('spawn') && !spawn) log.warn(tr('   远程访问：允许 "spawn"，但新建智能体已关闭（设置 OFFICECREW_PTY=1 可开启）。'));
  });
} else if (config.remoteWarning) {
  log.warn(`   ${config.remoteWarning}.`);
}

server.listen(config.port, config.host, () => {
  const host = config.host === '0.0.0.0' || config.host === '::' ? 'localhost' : config.host;
  log.info(tr('🏢 OfficeCrew {0}{1}{2} 正在 http://{3}:{4} 运行', [config.version, config.dev ? ' (dev)' : '', config.inDocker ? ' (docker)' : '', host, config.port]));
  const list = accounts.entries();
  if (!list.length) log.warn(tr('未找到 Claude Code 文件夹（请设置 OFFICECREW_CLAUDE_DIRS）。'));
  for (const dir of codexDirsRefused(config.toolEnv, config.home)) {
    log.warn(tr('{0} 是 Codex 文件夹，不是 Claude Code 文件夹，已排除在 Claude Code 账号之外。', [dir]));
  }
  for (const a of list) {
    const src = agents.sources().find((s) => s.label === a.id);
    const usage = accounts.usageView(a.id).status;
    log.info(tr('   账号 {0}（{1}）：{2} 个打开的会话 · 用量：{3} · {4}', [a.detected.name || a.detected.short, a.id, src?.sessions ?? 0, usage, a.dir]));
  }
  if (codex) {
    const codexAccounts = codex.accountEntries();
    const open = codex.sources().reduce((n, s) => n + s.sessions, 0);
    log.info(tr('   Codex：{0} 个账号，{1} 个打开的会话。', [codexAccounts.length, open]));
    for (const a of codexAccounts) {
      log.info(tr('   Codex 账号 {0}（{1}）：用量：{2} · {3}', [a.detected.name || a.detected.short, a.id, accounts.usageView(a.id).status, a.detected.configDir]));
    }
  } else {
    log.info(tr('   Codex：{0}。', [config.codex ? tr('未找到 Codex 文件夹（请设置 OFFICECREW_CODEX_DIRS）') : tr('已关闭（OFFICECREW_CODEX=0）')]));
  }
  if (office.isDemo()) log.info(tr('   演示模式已开启（模拟智能体与真实智能体同时显示）。'));
  if (config.terminal) log.info(tr('   终端：已开启（仅限本地访问）。'));
  else log.info(tr('   终端：已关闭（{0}）。', [terminalOffReason(process.env, config.host, config.inDocker)]));
  log.info(ptys ? tr('   交互式终端：已开启（{0}）。', [claudeBin]) : tr('   交互式终端：{0}。', [ptyOff ?? tr('已关闭')]));
  log.info(
    !spawn
      ? tr('   新建智能体：已关闭（{0}）。', [!ptyOptIn ? tr('设置 OFFICECREW_PTY=1 可开启') : tr('与消息相同的访问限制')])
      : config.inDocker
        ? tr('   新建智能体：已开启，通过主机辅助程序（请在电脑上持续运行 npm run codex:bridge）。')
        : spawnBin
          ? tr('   新建智能体：已开启（{0} --bg；尚未信任的文件夹会在 Claude 应用中打开）。', [spawnBin])
          : tr('   新建智能体：已开启，仅通过 Claude 应用（PATH 中未找到 claude）。'),
  );
  log.info(timeline ? tr('   时间线（回放）：录制到 {0}。', [timelineDir]) : tr('   时间线（回放）：录制已关闭（OFFICECREW_TIMELINE）。'));
  log.info(tr('   在办公室回复：{0}。', [config.terminal ? tr('已开启（需安装 mod：npm run mod:install；或旧版 hook：npm run hooks:install）') : tr('已关闭（与终端相同的访问限制）')]));
  log.info(
    config.messages
      ? tr('   办公室消息：已开启（需 officecrew-mensagens 插件：npm run mod:install）。')
      : tr('   办公室消息：已关闭（{0}）。', [messagesOffReason(process.env, config.host, config.inDocker)]),
  );
  if (config.messages) {
    log.info(
      codexBin
        ? tr('   发送至 Codex：通过 codex queue（{0}）。', [codexBin])
        : config.inDocker
          ? tr('   发送至 Codex：通过主机辅助程序（请在 Mac 上持续运行 npm run codex:bridge）。')
          : tr('   发送至 Codex：未找到 Codex 二进制文件（PATH 中的 codex 或 OFFICECREW_CODEX_BIN）；也可使用 npm run codex:bridge 辅助程序。'),
    );
  }
  if (config.world.warning) log.warn(`   ${config.world.warning}.`);
  log.info(
    !world
      ? tr('   OfficeCrew World：已关闭（设置 OFFICECREW_WORLD=1 和 OFFICECREW_WORLD_URL 才开启）。')
      : !config.world.url
        ? tr('   OfficeCrew World：已关闭（OFFICECREW_WORLD_URL 被拒绝）。')
        : tr('   OfficeCrew World：{0}，本机账号：{1}{2}。', [
            config.world.url,
            world.state(),
            config.terminal ? '' : tr('（只读：终端访问已关闭）'),
          ]),
  );
  log.info(
    updates.enabled
      ? tr('   新版本：每 6 小时检查 github.com/{0} 的发布版本。', [config.repo])
      : tr('   新版本：检查已关闭（{0}）。', [config.repo ? 'OFFICECREW_UPDATE_CHECK' : tr('package.json 中没有 GitHub 仓库')]),
  );
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(tr('正在关闭（{0}）…', [signal]));
  clearInterval(ticker);
  stats.stop();
  agents.stop();
  accounts.stop();
  hub.stop();
  terminals?.stop();
  timeline?.stop();
  permissions?.stop();
  messages?.stop();
  ptys?.stopAll();
  updates.stop();
  worldViewer?.stop();
  worldUplink?.stop();
  world?.stop();
  names.flush();
  void closeVite?.();
  remoteListener?.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1_500).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
