// 浏览器中的 OfficeCrew World：本地路由 /api/world/* 的客户端（OfficeCrew 本地服务器与
// 世界服务器通信；设备令牌永远不会到达浏览器），以及用于演示模式和测试的 FakeWorldApi
// （?mock=1&world=...）。错误以 `{error: {code}}` 形式到达；界面翻译该代码
// （ui/world/world-model.ts），绝不显示服务器的 `message`。
//
// 阶段 2（世界中的楼宇）：meta.world 与状态中的 `building`、GET /api/world/last-uplink（最后一次上报，用于
// “查看已发送的内容”）、POST /api/world/pause、/resume 和 /leave，以及 PUT /api/world/theme。楼宇的类型来自
// shared/world/api.ts（与本地服务器相同）。阶段 3：POST /api/world/join（“回到世界”）以及
// `meta.world.scene`（“世界”按钮）；场景通过 net/world-stream.ts 与本地服务器通信。阶段 5（轻社交）：
// 当天的点赞、敲门，以及楼宇中的“你离开期间”，状态里的已屏蔽用户，“有人敲门时通知”
// （`knocks`）出现在可见性设置中，以及 POST /api/world/summary/seen 和 /unblock。阶段 6：删除账号
// （POST /api/world/delete-account 和 /confirm）、下载数据（GET /api/world/export）、
// 可见性设置中的不活跃提醒、状态中的账号 id，以及楼宇的“未验证”标记。
import type { AppearanceParts } from '../../../shared/appearance';
import type { Locale } from '../../../shared/i18n';
import { toWorldLocale } from '../../../shared/world/locale';
import type { OfficeSnapshot } from '../../../shared/types';
import {
  isWorldThemeChoice,
  WORLD_KNOWN_ERROR_CODES,
  WORLD_THEME_CHOICES,
  type WorldBlockedPlayer,
  type WorldBuildingMeta,
  type WorldBuildingStatus,
  type WorldBuildingStop,
  type WorldKnownErrorCode,
  type WorldLastUplink,
  type WorldThemeChoice,
  type WorldUplinkAck,
} from '../../../shared/world/api';
import type { TraitId } from '../../../shared/world/traits';
import type { IntroId } from '../../../shared/world/intro';
import { parsePlayerName, playerNameKey } from '../../../shared/world/names-rules';
import { GOODBYE_REASONS, UPLINK_ACK_ERRORS, type AwaySummary, type UplinkAckError, type WorldUplink } from '../../../shared/world/protocol';
import { parseAwaySummary, summaryHasNews } from '../../../shared/world/scene';
import { seasonalThemeFor } from '../world/api';
import { emailLooksValid, passwordProblem, traitsValid, DEFAULT_VISIBILITY } from '../ui/world/world-model';

export type WorldServerState = 'off' | 'logged_out' | 'waiting' | 'approved';
export type WorldAccess = 'waiting' | 'approved';

// 楼宇的类型来自本地服务器（shared/world/api.ts）；界面从这里导入它们。
export { WORLD_THEME_CHOICES };
export type { WorldBlockedPlayer, WorldBuildingMeta, WorldBuildingStatus, WorldBuildingStop, WorldLastUplink, WorldThemeChoice, WorldUplinkAck } from '../../../shared/world/api';

/** OfficeSnapshot.meta.world：界面判断是否显示 World 所需的全部信息（阶段 2 还包括楼宇）。 */
export type WorldMeta = NonNullable<OfficeSnapshot['meta']['world']>;

export interface WorldVisibility {
  mode: 'live' | 'discreet';
  closed: boolean;
  hideCountry: boolean;
  tokensVisible: boolean;
  leaderboard: boolean;
  compactions: boolean;
  /** 因不活跃撤下楼宇前的邮件提醒；缺省 = 账号的默认设置（开启）。 */
  notifyInactivity?: boolean;
  /** 有人敲楼宇大门时通知（阶段 5，需主动开启）。 */
  knocks: boolean;
}

export interface WorldPlayer {
  name: string;
  look: 'f' | 'm';
  parts: AppearanceParts;
  traits: TraitId[];
  intro: IntroId;
  /** 服务器在最后一次连接时看到的 ISO-2；隐藏或未知时缺省。 */
  country?: string;
  visibility: WorldVisibility;
  updatedAt?: number | string;
  /** 审核强制改掉了名字（名字显示为“???”）：需要另选一个，无需等满 30 天即生效。 */
  mustRename?: true;
}

export interface WorldDevice {
  id: string;
  /** “设备 N”（服务器从不使用电脑的名称）。 */
  label: string;
  createdAt?: number | string;
  lastSeenAt?: number | string;
  current: boolean;
}

/** GET /api/world/status。 */
export interface WorldStatus {
  available: boolean;
  configured: boolean;
  state: WorldServerState;
  /**
   * `id`：世界中的账号 id，本地服务器已知时提供（用于邮件资源的主题）。
   * `reservedName`：注册时选择的玩家名，在角色存在之前保持预留。
   */
  account?: { emailMasked: string; access: WorldAccess; id?: string; reservedName?: string };
  player?: WorldPlayer;
  devices?: WorldDevice[];
  /** 与世界的连接最后一次出错（代码），如有。 */
  lastError?: string;
  /** 楼宇（账号已通过）：连接、暂停、计数、对最后一次上报的回应，以及为何停止。 */
  building?: WorldBuildingStatus;
  /** 为楼宇保存的主题（PUT /api/world/theme）；缺省 = 'auto'。 */
  theme?: WorldThemeChoice;
  /** 该账号屏蔽了谁（阶段 5）：设置 › OfficeCrew World › 已屏蔽。 */
  blocked?: WorldBlockedPlayer[];
}

export interface WorldCharacterInput {
  /** 注册时用预留名创建则缺省（服务器使用预留名），编辑时则保持原名。 */
  name?: string;
  look: 'f' | 'm';
  parts: AppearanceParts;
  traits: TraitId[];
  intro: IntroId;
}

/**
 * 界面会翻译的代码：世界服务器的代码和本地服务器（shared/world/）的代码，另有两个只属于界面的代码：
 * `offline`（本地 OfficeCrew 未响应）和 `forbidden`（403 且无代码：来源校验拒绝了该页面）。
 */
export const WORLD_UI_ERROR_CODES = [...WORLD_KNOWN_ERROR_CODES, 'offline', 'forbidden'] as const;
export type WorldErrorCode = WorldKnownErrorCode | 'offline' | 'forbidden';

export type WorldResult<T = null> = { ok: true; data: T } | { ok: false; code: WorldErrorCode; status: number };

export interface WorldClient {
  /** `refresh`：本地服务器在回答前重读 /v1/me（例如已屏蔽列表）。 */
  status(refresh?: boolean): Promise<WorldResult<WorldStatus>>;
  /** `name`：玩家名，在等待名单中预留（422 name_invalid | name_blocked，409 name_taken）。 */
  register(body: { email: string; password: string; name: string; locale: Locale }): Promise<WorldResult>;
  verify(body: { email: string; code: string }): Promise<WorldResult>;
  login(body: { email: string; password: string }): Promise<WorldResult>;
  logout(): Promise<WorldResult>;
  resend(body: { email: string }): Promise<WorldResult>;
  forgotPassword(body: { email: string }): Promise<WorldResult>;
  resetPassword(body: { email: string; code: string; password: string }): Promise<WorldResult>;
  saveCharacter(body: WorldCharacterInput): Promise<WorldResult>;
  saveVisibility(body: WorldVisibility): Promise<WorldResult>;
  devices(): Promise<WorldResult<WorldDevice[]>>;
  revokeDevice(id: string): Promise<WorldResult>;
  /** 最后一次上报；`null` = 这台电脑还没有发送过任何内容。 */
  lastUplink(): Promise<WorldResult<WorldLastUplink | null>>;
  /** 立即停止发送（在回应之前；连接只为打开的世界场景保留）：楼宇熄灭。 */
  pause(): Promise<WorldResult<{ paused: boolean }>>;
  /** 恢复发送：楼宇再次亮起。 */
  resume(): Promise<WorldResult<{ paused: boolean }>>;
  /** 退出后的“回到世界”：世界服务器接受回归，新的楼宇在另一个批次中诞生。 */
  join(): Promise<WorldResult>;
  /** “退出世界”：本地服务器停止发送，世界服务器在回应之前撤下楼宇。 */
  leave(): Promise<WorldResult>;
  /** 在“外观”中选择的主题同样适用于楼宇。 */
  setTheme(theme: WorldThemeChoice): Promise<WorldResult>;
  /** “删除账号”第一步：确认码会发到账号邮箱。 */
  requestAccountDeletion(): Promise<WorldResult>;
  /** 带确认码的“删除账号”：账号离开世界，这台电脑也退出该账号。 */
  confirmAccountDeletion(body: { code: string }): Promise<WorldResult>;
  /** “下载我的数据”：账号的 JSON，已格式化好可直接保存（每天一次）。 */
  exportData(): Promise<WorldResult<string>>;
  /** 账号主人已查看“你离开期间”的内容（阶段 5）。 */
  summarySeen(): Promise<WorldResult>;
  /** 解除屏蔽某位玩家（阶段 5；需要与世界连接）。 */
  unblock(playerId: string): Promise<WorldResult>;
}

// ------------------------------------------------------------------ 防御性读取

const STATES: readonly WorldServerState[] = ['off', 'logged_out', 'waiting', 'approved'];

/** 快照的 `meta.world`，已校验（旧服务器或畸形响应体：undefined = 没有任何 World 内容）。 */
export function readWorldMeta(snap: OfficeSnapshot | null | undefined): WorldMeta | undefined {
  const w = snap?.meta.world as Partial<WorldMeta> | undefined;
  if (!w || typeof w !== 'object' || typeof w.enabled !== 'boolean') return undefined;
  const state = STATES.includes(w.state as WorldServerState) ? (w.state as WorldServerState) : 'off';
  const out: WorldMeta = { enabled: w.enabled, configured: w.configured === true, state };
  const building = parseBuildingMeta(w.building);
  if (building) out.building = building;
  if (isObject(w.scene) && typeof w.scene.available === 'boolean') out.scene = { available: w.scene.available };
  return out;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function count(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

function epochMs(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
}

/** 已知的拒绝原因；来自更新版本服务器的代码会变成 `internal`（与本地服务器一致）。 */
function ackError(v: unknown): UplinkAckError {
  return typeof v === 'string' && (UPLINK_ACK_ERRORS as readonly string[]).includes(v) ? (v as UplinkAckError) : 'internal';
}

/** 状态的 `lastAck` 产生的 `{ok, error?}`。 */
function parseAckState(v: unknown): { ok: boolean; error?: UplinkAckError } | undefined {
  if (!isObject(v) || typeof v.ok !== 'boolean') return undefined;
  return v.ok ? { ok: true } : { ok: false, error: ackError(v.error) };
}

/** 最后一次上报的 `ack`：已接受（带有世界统计的字节数）或被拒绝；没有时间戳则格式不符。 */
function parseUplinkAck(v: unknown): WorldUplinkAck | undefined {
  const state = parseAckState(v);
  const at = isObject(v) ? epochMs(v.at) : undefined;
  if (!state || !at) return undefined;
  const ack: WorldUplinkAck = { ...state, at };
  if (state.ok && isObject(v) && typeof v.bytes === 'number' && Number.isFinite(v.bytes) && v.bytes >= 0) ack.bytes = Math.floor(v.bytes);
  return ack;
}

/** 楼宇停止的原因（`deploy` 只会重连，永远不会走到这里）。 */
const STOPS = GOODBYE_REASONS.filter((r): r is WorldBuildingStop => r !== 'deploy');

/** meta.world 的 `building`，已校验（畸形响应体：没有楼宇）。停止只以是/否表示。 */
export function parseBuildingMeta(v: unknown): WorldBuildingMeta | undefined {
  if (!isObject(v)) return undefined;
  const b: WorldBuildingMeta = { connected: v.connected === true, paused: v.paused === true, floors: count(v.floors), agents: count(v.agents) };
  const at = epochMs(v.lastUplinkAt);
  if (at) b.lastUplinkAt = at;
  if (v.left === true) b.left = true;
  if (v.stopped === true) b.stopped = true;
  if (typeof v.visitors === 'number' && Number.isInteger(v.visitors) && v.visitors >= 0) b.visitors = Math.min(v.visitors, 999);
  // 阶段 5：当天的点赞、自 OfficeCrew 打开以来的敲门次数，以及是否有未查看的摘要。
  if (typeof v.likesToday === 'number' && Number.isInteger(v.likesToday) && v.likesToday >= 0) b.likesToday = v.likesToday;
  if (count(v.knocks) > 0) b.knocks = count(v.knocks);
  if (v.awaySummary === true) b.awaySummary = true;
  return b;
}

/** 状态的 `building`，已校验（畸形响应体：没有楼宇）：带有对最后一次上报的回应和停止原因。 */
export function parseBuilding(v: unknown): WorldBuildingStatus | undefined {
  const meta = parseBuildingMeta(v);
  if (!meta || !isObject(v)) return undefined;
  const { stopped: _stopped, ...b } = meta;
  const st: WorldBuildingStatus = b;
  const ack = parseAckState(v.lastAck);
  if (ack) st.lastAck = ack;
  if ((STOPS as readonly unknown[]).includes(v.stopped)) st.stopped = v.stopped as WorldBuildingStop;
  if (v.unverified === true) st.unverified = true;
  const summary = parseAwaySummary(v.summary);
  if (summary && summaryHasNews(summary)) st.summary = summary;
  if (typeof v.code === 'string' && /^HB-[2-9A-HJKMNP-TV-Z]{4}$/.test(v.code)) st.code = v.code;
  return st;
}

/** 状态的 `blocked`：`[{id, name}]`（格式不对的会被排除）。 */
export function parseBlockedList(v: unknown): WorldBlockedPlayer[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.filter((p): p is WorldBlockedPlayer => isObject(p) && typeof p.id === 'string' && !!p.id && typeof p.name === 'string').map((p) => ({ id: p.id, name: p.name }));
}

/** 首个状态到达前卡片所用的快照楼宇（停止原因只出现在状态中）。 */
export function buildingFromMeta(m: WorldBuildingMeta | undefined): WorldBuildingStatus | undefined {
  if (!m) return undefined;
  const { stopped: _stopped, ...b } = m;
  return b;
}

/**
 * GET /api/world/last-uplink 的响应体：`{}`（还没有发送过任何内容）变成 null；格式不符则 undefined。`uplink`
 * 原样传递：界面显示的正是本地服务器保存的内容。
 */
export function parseLastUplink(v: unknown): WorldLastUplink | null | undefined {
  if (!isObject(v)) return undefined;
  if (v.at === undefined && v.uplink === undefined) return null;
  const at = epochMs(v.at);
  if (!at || typeof v.bytes !== 'number' || !Number.isFinite(v.bytes) || !isObject(v.uplink)) return undefined;
  const out: WorldLastUplink = { at, bytes: Math.max(0, Math.floor(v.bytes)), uplink: v.uplink as unknown as WorldUplink };
  const ack = parseUplinkAck(v.ack);
  if (ack) out.ack = ack;
  return out;
}

function parseDevices(v: unknown): WorldDevice[] | null {
  const list = Array.isArray(v) ? v : isObject(v) && Array.isArray(v.devices) ? v.devices : null;
  if (!list) return null;
  return list.filter((d): d is WorldDevice => isObject(d) && typeof d.id === 'string' && typeof d.label === 'string').map((d) => ({ ...d, current: d.current === true }));
}

/** 校验过的 GET /api/world/status 响应体；不是契约格式则返回 null。 */
export function parseWorldStatus(v: unknown): WorldStatus | null {
  if (!isObject(v) || !STATES.includes(v.state as WorldServerState)) return null;
  const out: WorldStatus = { available: v.available !== false, configured: v.configured === true, state: v.state as WorldServerState };
  const acc = v.account;
  if (isObject(acc) && typeof acc.emailMasked === 'string') {
    out.account = { emailMasked: acc.emailMasked, access: acc.access === 'approved' ? 'approved' : 'waiting' };
    if (typeof acc.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(acc.id)) out.account.id = acc.id;
    if (typeof acc.reservedName === 'string' && acc.reservedName && acc.reservedName.length <= 64) out.account.reservedName = acc.reservedName;
  }
  const p = v.player;
  if (isObject(p) && typeof p.name === 'string' && isObject(p.parts) && Array.isArray(p.traits)) {
    out.player = {
      ...(p as unknown as WorldPlayer),
      look: p.look === 'm' ? 'm' : 'f',
      visibility: { ...DEFAULT_VISIBILITY, ...(isObject(p.visibility) ? (p.visibility as Partial<WorldVisibility>) : {}) },
    };
    if (p.mustRename !== true) delete out.player.mustRename;
  }
  const devices = v.devices === undefined ? null : parseDevices(v.devices);
  if (devices) out.devices = devices;
  if (typeof v.lastError === 'string' && v.lastError) out.lastError = v.lastError;
  const building = parseBuilding(v.building);
  if (building) out.building = building;
  if (isWorldThemeChoice(v.theme)) out.theme = v.theme;
  const blocked = parseBlockedList(v.blocked);
  if (blocked) out.blocked = blocked;
  return out;
}

/** 错误代码：契约中的 `{error: {code}}`；否则按 HTTP 状态判断（来源校验、路由关闭……）。 */
export function worldErrorCode(status: number, body: unknown): WorldErrorCode {
  const err = isObject(body) ? body.error : undefined;
  const code = isObject(err) ? err.code : undefined;
  if (typeof code === 'string' && (WORLD_UI_ERROR_CODES as readonly string[]).includes(code)) return code as WorldErrorCode;
  if (status === 404) return 'not_configured';
  if (status === 429) return 'rate_limited';
  if (status === 403) return 'forbidden';
  return 'unknown';
}

// ------------------------------------------------------------------ HTTP 客户端

/** 每个请求的超时：注册需要解答反机器人挑战并计算密码哈希后才回应。 */
export const WORLD_TIMEOUT_MS = 45_000;

export class HttpWorldApi implements WorldClient {
  constructor(
    // 箭头函数：浏览器的 fetch 拒绝被当作其他对象的方法调用（“Illegal invocation”）。
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init),
    private readonly base = '/api/world',
  ) {}

  private async call<T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: object): Promise<WorldResult<T>> {
    const init: RequestInit = { method, credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(WORLD_TIMEOUT_MS) };
    // 服务器的来源校验只接受带 JSON 请求体（即使是空对象）的 POST/PUT。
    if (method !== 'GET') Object.assign(init, { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}${path}`, init);
    } catch {
      return { ok: false, code: 'offline', status: 0 };
    }
    let data: unknown = null;
    try {
      const text = await res.text();
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (res.ok) return { ok: true, data: data as T };
    return { ok: false, code: worldErrorCode(res.status, data), status: res.status };
  }

  private async done(p: Promise<WorldResult<unknown>>): Promise<WorldResult> {
    const r = await p;
    return r.ok ? { ok: true, data: null } : r;
  }

  async status(refresh = false): Promise<WorldResult<WorldStatus>> {
    const r = await this.call<unknown>('GET', refresh ? '/status?refresh=1' : '/status');
    if (!r.ok) return r;
    const s = parseWorldStatus(r.data);
    return s ? { ok: true, data: s } : { ok: false, code: 'unknown', status: 200 };
  }

  register(body: { email: string; password: string; name: string; locale: Locale }) {
    return this.done(this.call('POST', '/register', { ...body, locale: toWorldLocale(body.locale) }));
  }
  verify(body: { email: string; code: string }) {
    return this.done(this.call('POST', '/verify', body));
  }
  login(body: { email: string; password: string }) {
    return this.done(this.call('POST', '/login', body));
  }
  logout() {
    return this.done(this.call('POST', '/logout'));
  }
  resend(body: { email: string }) {
    return this.done(this.call('POST', '/resend', body));
  }
  forgotPassword(body: { email: string }) {
    return this.done(this.call('POST', '/password/forgot', body));
  }
  resetPassword(body: { email: string; code: string; password: string }) {
    return this.done(this.call('POST', '/password/reset', body));
  }
  saveCharacter(body: WorldCharacterInput) {
    return this.done(this.call('PUT', '/character', body));
  }
  saveVisibility(body: WorldVisibility) {
    return this.done(this.call('PUT', '/visibility', body));
  }
  async devices(): Promise<WorldResult<WorldDevice[]>> {
    const r = await this.call<unknown>('GET', '/devices');
    if (!r.ok) return r;
    const list = parseDevices(r.data);
    return list ? { ok: true, data: list } : { ok: false, code: 'unknown', status: 200 };
  }
  revokeDevice(id: string) {
    return this.done(this.call('POST', `/devices/${encodeURIComponent(id)}/revoke`));
  }
  async lastUplink(): Promise<WorldResult<WorldLastUplink | null>> {
    const r = await this.call<unknown>('GET', '/last-uplink');
    if (!r.ok) return r;
    const last = parseLastUplink(r.data);
    return last === undefined ? { ok: false, code: 'unknown', status: 200 } : { ok: true, data: last };
  }
  pause() {
    return this.paused('/pause', true);
  }
  resume() {
    return this.paused('/resume', false);
  }
  leave() {
    return this.done(this.call('POST', '/leave'));
  }
  join() {
    return this.done(this.call('POST', '/join'));
  }
  setTheme(theme: WorldThemeChoice) {
    return this.done(this.call('PUT', '/theme', { theme }));
  }
  requestAccountDeletion() {
    return this.done(this.call('POST', '/delete-account'));
  }
  confirmAccountDeletion(body: { code: string }) {
    return this.done(this.call('POST', '/delete-account/confirm', body));
  }
  async exportData(): Promise<WorldResult<string>> {
    const r = await this.call<unknown>('GET', '/export');
    if (!r.ok) return r;
    return isObject(r.data) ? { ok: true, data: `${JSON.stringify(r.data, null, 2)}\n` } : { ok: false, code: 'unknown', status: 200 };
  }
  summarySeen() {
    return this.done(this.call('POST', '/summary/seen'));
  }
  unblock(playerId: string) {
    return this.done(this.call('POST', '/unblock', { playerId }));
  }

  /** POST /pause 和 /resume → WorldStatus；以其中的 `building.paused` 为准（没有该字段：则按请求的内容）。 */
  private async paused(path: string, expected: boolean): Promise<WorldResult<{ paused: boolean }>> {
    const r = await this.call<unknown>('POST', path);
    if (!r.ok) return r;
    const b = isObject(r.data) ? r.data.building : undefined;
    return { ok: true, data: { paused: isObject(b) && typeof b.paused === 'boolean' ? b.paused : expected } };
  }
}

// ------------------------------------------------------------------ 假服务器（演示与测试）

export interface FakeWorldOptions {
  /** 初始状态：没有服务器（'off'：不显示任何 World 内容）、没有账号，或者有一个正在进入（等待中或已放行）的示例账号。 */
  state?: WorldServerState;
  /** 每个响应的等待时间，单位 ms（默认 450；测试中为 0）。 */
  delayMs?: number;
  now?: () => number;
}

interface FakeBuilding {
  connected: boolean;
  paused: boolean;
  /** 已退出世界（保持暂停直到恢复，恢复会带来一个“新”楼宇）。 */
  left?: true;
  /** “世界”让楼宇停止（goodbye），直到恢复。 */
  stopped?: WorldBuildingStop;
  /** “世界”将该账号的楼宇标记为“未验证”。 */
  unverified?: true;
  last: WorldLastUplink | null;
  /** 何时亮起（虚假访问在几秒后开始；当天的点赞每分钟增加 1）。 */
  since: number;
  /** 当前访客数，由 `setVisitors` 固定（否则：按时间演示访问）。 */
  visitors?: number;
  /** 轻社交（阶段 5）：代码、查看前的摘要，以及已屏蔽用户（虚构的名字）。 */
  code: string;
  summary?: AwaySummary;
  blocked: WorldBlockedPlayer[];
  /** “有人敲门时通知”何时开启（第一次敲门在 8 秒后到达，之后每 45 秒一次）。 */
  knocksOn?: number;
}

/** 演示楼宇的虚假访问：最初几秒无人，之后 1 人，再过一会儿 2 人。 */
export function fakeVisitorsAt(ms: number): number {
  return ms < 8_000 ? 0 : ms < 20_000 ? 1 : 2;
}

/** 假实现的“你离开期间”：访问、点赞和时间戳，不含具体是谁。 */
export const FAKE_SUMMARY: Readonly<AwaySummary> = {
  since: '2026-10-14',
  visits: 5,
  likes: 12,
  stamps: [
    { stampId: 'visited', count: 2 },
    { stampId: 'coffee', count: 1 },
    { stampId: 'rocket', count: 1 },
  ],
};

/** 假实现的已屏蔽用户（虚构的名字）。 */
const FAKE_BLOCKED: readonly WorldBlockedPlayer[] = [
  { id: 'p_spam', name: 'Spam Bot 3000' },
  { id: 'p_troll', name: 'Troll da Esquina' },
];

interface FakeAccount {
  email: string;
  password: string;
  verified: boolean;
  access: WorldAccess;
  player?: WorldPlayer;
  /** 注册的玩家名，在角色存在之前保持预留。 */
  reservedName?: string;
  devices: WorldDevice[];
  /** 楼宇：随账号通过审核并拥有角色而诞生。 */
  building?: FakeBuilding;
  /** 已请求“删除账号”（确认码为 FAKE_CODE）。 */
  deleteRequested?: boolean;
  /** 数据导出（第二次会像真实情况一样收到 429，每天一次）。 */
  exports?: number;
}

/**
 * 假实现的楼宇“发送”的内容：计划文档（docs/world/privacidade.md）3.3 节的示例，三个 agent 的部件
 * 都是完整的（计划文档里有两处用“...”省略）。主题在每次上报时替换为当前主题。
 */
export const FAKE_UPLINK: Readonly<WorldUplink> = {
  v: 1,
  version: '1.0.0',
  theme: 'halloween',
  floors: [
    {
      id: 'f_8c1e5f7a2b',
      agents: [
        {
          id: 'a_3f9d2c7e', kind: 'main', provider: 'claude', status: 'working', look: 'f', name: 'Marina',
          parts: {
            skin: '#e8b48c', hair: '#2b1d14', hairStyle: 'bob', eyes: '#3b5a7a', top: '#4a6fa5', topStyle: 'hoodie',
            bottom: '#2f3542', bottomStyle: 'pants', shoes: '#ffffff', accessory: 'glasses', accessoryColor: '#222222', facialHair: 'none',
          },
        },
        {
          id: 'a_71c0b5a9', kind: 'sub', parentId: 'a_3f9d2c7e', provider: 'claude', status: 'working', look: 'm', name: 'Caio',
          parts: {
            skin: '#c68642', hair: '#1c1c1c', hairStyle: 'short', eyes: '#4a3728', top: '#3d8b5f', topStyle: 'tshirt',
            bottom: '#2c2c35', bottomStyle: 'pants', shoes: '#3a2a20', accessory: 'headphones', accessoryColor: '#1f1f24', facialHair: 'stubble',
          },
        },
      ],
    },
    {
      id: 'f_02aa91c4de',
      agents: [
        {
          id: 'a_b2e74d10', kind: 'main', provider: 'codex', status: 'idle', look: 'm', name: 'Rafael',
          parts: {
            skin: '#8d5524', hair: '#0f0f0f', hairStyle: 'buzz', eyes: '#2b1d14', top: '#a5463d', topStyle: 'polo',
            bottom: '#4b5563', bottomStyle: 'shorts', shoes: '#f2f2f2', accessory: 'none', accessoryColor: '#222222', facialHair: 'beard',
          },
        },
      ],
    },
  ],
};

/** 数据包在网络上的大小（UTF-8 紧凑 JSON）。 */
export function uplinkBytes(uplink: WorldUplink): number {
  return new TextEncoder().encode(JSON.stringify(uplink)).length;
}

/** 状态 'waiting' 和 'approved' 的示例账号邮箱。 */
export const FAKE_EMAIL = 'voce@exemplo.com';
/** 示例账号的密码。 */
export const FAKE_PASSWORD = 'uma senha bem comprida';
/** FakeWorldApi 的“邮件”发出的验证码（演示模式下界面会显示）。 */
export const FAKE_CODE = '123456';

/** 假实现声称已被占用的名字（用于在演示中查看错误）。 */
const FAKE_TAKEN = ['marina', 'caio', 'rafael'];

function maskEmail(email: string): string {
  const [user, domain = ''] = email.split('@');
  return `${user.slice(0, 2)}***@${domain}`;
}

/**
 * 完全在内存中的假 World 服务器：用 FAKE_CODE 注册、等待名单、角色、
 * 可见性和设备。`failNext` 模拟下一次调用出错；`approve` 放行当前账号。
 */
export class FakeWorldApi implements WorldClient {
  private readonly accounts = new Map<string, FakeAccount>();
  private session: { email: string; deviceId: string } | null = null;
  private configured: boolean;
  private readonly delayMs: number;
  private readonly now: () => number;
  private readonly failures: WorldErrorCode[] = [];
  private readonly listeners = new Set<() => void>();
  private resends: number[] = [];
  private deviceSeq = 0;
  /** 楼宇的主题（真实服务器上的 world.json）。 */
  private theme: WorldThemeChoice = 'auto';
  /** “世界”拒绝上报所用的代码（null：接受）。 */
  private rejectCode: UplinkAckError | null = null;
  /** 状态的 lastError（账号被删除后会保持 `account_deleted` 直到重新登录）。 */
  private lastError: WorldErrorCode | null = null;

  constructor(opts: FakeWorldOptions = {}) {
    this.delayMs = opts.delayMs ?? 450;
    this.now = opts.now ?? Date.now;
    const state = opts.state ?? 'logged_out';
    this.configured = state !== 'off';
    if (state === 'waiting' || state === 'approved') {
      const now = this.now();
      const acc: FakeAccount = { email: FAKE_EMAIL, password: FAKE_PASSWORD, verified: true, access: state, devices: [], reservedName: 'Pixel Dev' };
      if (state === 'approved') {
        delete acc.reservedName;
        acc.player = {
          name: 'Pixel Dev',
          look: 'f',
          parts: {
            skin: '#d69f78', hair: '#2b2530', hairStyle: 'bob', eyes: '#2f5f9e', top: '#4a86d8', topAccent: '#f4f4f0',
            topStyle: 'hoodie', bottom: '#2c2c35', bottomStyle: 'pants', shoes: '#ececec', accessory: 'glasses',
            accessoryColor: '#2b2b33', facialHair: 'none',
          },
          traits: ['cafeina', 'games'],
          intro: 'night_owl',
          country: 'BR',
          visibility: { ...DEFAULT_VISIBILITY },
          updatedAt: now,
        };
        this.ensureBuilding(acc);
      }
      this.accounts.set(FAKE_EMAIL, acc);
      const current = this.addDevice(acc);
      acc.devices.unshift({ id: 'fake-old', label: 'Dispositivo 2', createdAt: now - 21 * 86_400_000, lastSeenAt: now - 3 * 86_400_000, current: false });
      this.session = { email: FAKE_EMAIL, deviceId: current.id };
    }
  }

  /** 快照在 `meta.world` 中会说的内容（没有服务器，与真实情况一致：关闭，什么都不显示）。 */
  meta(): WorldMeta {
    const meta: WorldMeta = { enabled: this.configured, configured: this.configured, state: this.state() };
    const b = this.buildingOf(this.current());
    if (b) {
      // 摘要和代码只在（本地）状态中，与真实情况一致：这里只表示是否存在未查看的摘要
      const { lastAck: _ack, stopped, summary, code: _code, ...building } = b;
      meta.building = stopped ? { ...building, stopped: true } : building;
      if (summary) meta.building.awaySummary = true;
    }
    // 演示模式的“世界”场景（FakeWorldStream）在账号放行且角色已创建后存在。
    if (b) meta.scene = { available: true };
    return meta;
  }

  /** 当前生效的楼宇主题（已选择的值，在解析自动之前）。 */
  worldTheme(): WorldThemeChoice {
    return this.theme;
  }

  /** 假楼宇中的访客数（测试与截图用）；null 则回到按时间的演示。 */
  setVisitors(n: number | null): void {
    const b = this.current()?.building;
    if (!b) return;
    if (n === null) delete b.visitors;
    else b.visitors = Math.max(0, Math.floor(n));
    this.changed();
  }

  /** “世界”开始用这个代码拒绝上报（null：恢复接受）；立即发送一次上报。 */
  rejectUplinks(code: UplinkAckError | null): void {
    this.rejectCode = code;
    const acc = this.current();
    if (acc?.building?.connected) this.sendUplink(acc);
    this.changed();
  }

  /** “世界”用 `goodbye` 停止楼宇（已更新、另一台电脑……），直到恢复。 */
  stopBuilding(reason: WorldBuildingStop): void {
    const b = this.current()?.building;
    if (!b || b.paused) return;
    b.connected = false;
    b.stopped = reason;
    this.changed();
  }

  /** “世界”把该账号的楼宇标记（或取消标记）为“未验证”。 */
  markUnverified(on: boolean): void {
    const b = this.current()?.building;
    if (!b) return;
    if (on) b.unverified = true;
    else delete b.unverified;
    this.changed();
  }

  /** “世界”进入（或退出）维护：状态带有 `maintenance`，结束前楼宇一直无连接。 */
  setMaintenance(on: boolean): void {
    const b = this.current()?.building;
    this.lastError = on ? 'maintenance' : null;
    if (b && !b.paused && !b.stopped) b.connected = !on;
    this.changed();
  }

  /** 与世界的连接断开（真实服务器会自动重试；这里要等到暂停再恢复）。 */
  dropConnection(): void {
    const b = this.current()?.building;
    if (!b || b.paused) return;
    b.connected = false;
    this.changed();
  }

  /** 状态变化时通知（界面会重绘，就像收到新快照一样）。 */
  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => void this.listeners.delete(cb);
  }

  /** 下一次调用以这个代码失败（测试与演示用）。 */
  failNext(code: WorldErrorCode): void {
    this.failures.push(code);
  }

  /** 审核强制更换正在进入的账号的角色名（在另选之前变成“???”）。 */
  forceRename(): void {
    const acc = this.current();
    if (!acc?.player) return;
    acc.player = { ...acc.player, name: '???', mustRename: true };
    this.changed();
  }

  /** 放行正在进入的账号脱离等待名单（服务器面板会按批次执行此操作）。 */
  approve(): void {
    const acc = this.current();
    if (!acc) return;
    acc.access = 'approved';
    this.ensureBuilding(acc);
    this.changed();
  }

  /** 点亮已通过审核且有角色的账号的楼宇，并发送第一次上报（真实的上报流程会这样做）。 */
  private ensureBuilding(acc: FakeAccount): void {
    if (acc.building || acc.access !== 'approved' || !acc.player) return;
    acc.building = { connected: true, paused: false, last: null, code: 'HB-4F2K', summary: structuredClone(FAKE_SUMMARY), blocked: [...FAKE_BLOCKED], since: this.now() };
    this.sendUplink(acc);
  }

  /** 一次上报：3.3 节的示例，主题按日期解析；“世界”的回应立即返回。 */
  private sendUplink(acc: FakeAccount): void {
    const b = acc.building;
    if (!b || b.paused) return;
    const at = this.now();
    const uplink: WorldUplink = { ...structuredClone(FAKE_UPLINK as WorldUplink), theme: seasonalThemeFor(this.theme, new Date(at)) };
    const bytes = uplinkBytes(uplink);
    const ack: WorldUplinkAck = this.rejectCode ? { ok: false, error: this.rejectCode, at } : { ok: true, at, bytes };
    b.last = { at, bytes, uplink, ack };
  }

  private buildingOf(acc: FakeAccount | undefined): WorldBuildingStatus | undefined {
    const b = acc?.building;
    if (!b) return undefined;
    const floors = b.last?.uplink.floors ?? [];
    const out: WorldBuildingStatus = { connected: b.connected, paused: b.paused, floors: floors.length, agents: floors.reduce((n, f) => n + f.agents.length, 0) };
    if (b.last) {
      out.lastUplinkAt = b.last.at;
      if (b.last.ack) out.lastAck = b.last.ack.ok ? { ok: true } : { ok: false, error: b.last.ack.error };
    }
    if (b.left) out.left = true;
    if (b.stopped) out.stopped = b.stopped;
    // 访客：仅在亮起且开放访问时才有（关闭时，世界连 0 都不发送）
    if (b.connected && !b.paused && !b.left && !acc?.player?.visibility.closed) out.visitors = b.visitors ?? fakeVisitorsAt(this.now() - b.since);
    if (b.unverified) out.unverified = true;
    // 阶段 5：今天 3 个点赞，之后每分钟一个；在“有人敲门时通知”开启时会有敲门。
    const now = this.now();
    out.likesToday = 3 + Math.floor(Math.max(0, now - b.since) / 60_000);
    if (b.knocksOn !== undefined && acc.player?.visibility.knocks && b.connected) {
      const knocks = Math.floor((now - b.knocksOn - 8_000) / 45_000) + 1;
      if (knocks > 0) out.knocks = knocks;
    }
    if (b.summary) out.summary = structuredClone(b.summary);
    out.code = b.code;
    return out;
  }

  private state(): WorldServerState {
    if (!this.configured) return 'off';
    const acc = this.current();
    return acc ? acc.access : 'logged_out';
  }

  private current(): FakeAccount | undefined {
    return this.session ? this.accounts.get(this.session.email) : undefined;
  }

  private changed(): void {
    this.listeners.forEach((cb) => cb());
  }

  private addDevice(acc: FakeAccount): WorldDevice {
    const now = this.now();
    acc.devices.forEach((d) => (d.current = false));
    const used = new Set(acc.devices.map((d) => d.label));
    let n = 1;
    while (used.has(`Dispositivo ${n}`)) n++;
    const device: WorldDevice = { id: `fake-${++this.deviceSeq}`, label: `Dispositivo ${n}`, createdAt: now, lastSeenAt: now, current: true };
    acc.devices.push(device);
    return device;
  }

  /**
   * 等待之后才回应；一个待处理的 `failNext` 会成为本次响应的错误。只有写操作（`write`）会通知
   * 监听者：如果读取也通知，界面会不停地重读状态。
   */
  private async reply<T>(run: () => WorldResult<T>, write = true): Promise<WorldResult<T>> {
    if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
    const fail = this.failures.shift();
    if (fail) return { ok: false, code: fail, status: fail === 'offline' ? 0 : 400 };
    if (!this.configured) return { ok: false, code: 'not_configured', status: 404 };
    const r = run();
    if (r.ok && write) this.changed();
    return r;
  }

  private static ok(): WorldResult {
    return { ok: true, data: null };
  }

  private static fail(code: WorldErrorCode, status = 400): WorldResult<never> {
    return { ok: false, code, status };
  }

  status(): Promise<WorldResult<WorldStatus>> {
    return this.reply(() => {
      const acc = this.current();
      const state = this.state();
      const status: WorldStatus = { available: true, configured: this.configured, state };
      if (acc) {
        status.account = { emailMasked: maskEmail(acc.email), access: acc.access };
        if (!acc.player && acc.reservedName) status.account.reservedName = acc.reservedName;
        if (acc.player) status.player = structuredClone(acc.player);
        status.devices = structuredClone(acc.devices);
        const building = this.buildingOf(acc);
        if (building) status.building = building;
        if (acc.building) status.blocked = structuredClone(acc.building.blocked);
      }
      if (this.theme !== 'auto') status.theme = this.theme;
      if (this.lastError) status.lastError = this.lastError;
      return { ok: true, data: status };
    }, false);
  }

  register(body: { email: string; password: string; name: string; locale: Locale }): Promise<WorldResult> {
    return this.reply(() => {
      // 与真实服务器一致：先校验名字再校验密码，并为账号保留该名字。
      const name = parsePlayerName(body.name);
      if (!name.ok) return FakeWorldApi.fail(name.code, 422);
      if (this.nameTaken(name.key, undefined)) return FakeWorldApi.fail('name_taken', 409);
      if (!emailLooksValid(body.email) || passwordProblem(body.password, body.email)) return FakeWorldApi.fail('invalid', 422);
      const email = body.email.trim().toLowerCase();
      // 已注册的邮箱会得到相同回应（绝不透露谁有账号）。
      if (!this.accounts.has(email)) this.accounts.set(email, { email, password: body.password, verified: false, access: 'waiting', devices: [], reservedName: name.name });
      return FakeWorldApi.ok();
    });
  }

  /** 该名字（按键）已属于另一个账号：FAKE_TAKEN 中的固定名、注册的预留名或某个角色。 */
  private nameTaken(key: string, self: FakeAccount | undefined): boolean {
    if (FAKE_TAKEN.includes(key)) return true;
    for (const o of this.accounts.values()) {
      if (o === self) continue;
      const other = o.player?.name ?? o.reservedName;
      if (other && playerNameKey(other) === key) return true;
    }
    return false;
  }

  verify(body: { email: string; code: string }): Promise<WorldResult> {
    return this.reply(() => {
      const acc = this.accounts.get(body.email.trim().toLowerCase());
      if (!acc || body.code !== FAKE_CODE) return FakeWorldApi.fail('invalid_code');
      acc.verified = true;
      this.session = { email: acc.email, deviceId: this.addDevice(acc).id };
      this.lastError = null;
      return FakeWorldApi.ok();
    });
  }

  login(body: { email: string; password: string }): Promise<WorldResult> {
    return this.reply(() => {
      const email = body.email.trim().toLowerCase();
      if (email.startsWith('banido@')) return FakeWorldApi.fail('banned', 403);
      const acc = this.accounts.get(email);
      if (!acc || acc.password !== body.password) return FakeWorldApi.fail('invalid_credentials', 401);
      if (!acc.verified) return FakeWorldApi.fail('email_not_verified', 403);
      this.session = { email, deviceId: this.addDevice(acc).id };
      this.lastError = null;
      return FakeWorldApi.ok();
    });
  }

  logout(): Promise<WorldResult> {
    return this.reply(() => {
      const acc = this.current();
      if (acc && this.session) {
        const id = this.session.deviceId;
        acc.devices = acc.devices.filter((d) => d.id !== id);
      }
      this.session = null;
      return FakeWorldApi.ok();
    });
  }

  resend(_body: { email: string }): Promise<WorldResult> {
    return this.reply(() => {
      const now = this.now();
      this.resends = this.resends.filter((t) => now - t < 3_600_000);
      if (this.resends.length >= 3) return FakeWorldApi.fail('rate_limited', 429);
      this.resends.push(now);
      return FakeWorldApi.ok();
    });
  }

  forgotPassword(_body: { email: string }): Promise<WorldResult> {
    return this.reply(() => FakeWorldApi.ok());
  }

  resetPassword(body: { email: string; code: string; password: string }): Promise<WorldResult> {
    return this.reply(() => {
      const acc = this.accounts.get(body.email.trim().toLowerCase());
      if (!acc || body.code !== FAKE_CODE) return FakeWorldApi.fail('invalid_code');
      if (passwordProblem(body.password, body.email)) return FakeWorldApi.fail('invalid', 422);
      acc.password = body.password;
      acc.verified = true;
      // 修改密码会断开所有设备（包括这一台）。
      acc.devices = [];
      if (this.session?.email === acc.email) this.session = null;
      return FakeWorldApi.ok();
    });
  }

  saveCharacter(body: WorldCharacterInput): Promise<WorldResult> {
    return this.reply(() => {
      const acc = this.current();
      if (!acc) return FakeWorldApi.fail('unknown', 401);
      // 用注册的预留名创建时，名字就是该预留名；编辑时没有 `name` 则保持不变。
      const raw = !acc.player && acc.reservedName ? acc.reservedName : body.name === undefined && acc.player ? acc.player.name : body.name;
      const name = parsePlayerName(raw);
      if (!name.ok) return FakeWorldApi.fail(name.code, 422);
      if (this.nameTaken(name.key, acc) && playerNameKey(acc.player?.name ?? '') !== name.key) return FakeWorldApi.fail('name_taken', 409);
      if (!traitsValid(body.traits)) return FakeWorldApi.fail('invalid', 422);
      delete acc.reservedName;
      acc.player = {
        name: name.name,
        look: body.look,
        parts: { ...body.parts },
        traits: [...body.traits],
        intro: body.intro,
        country: 'BR',
        visibility: acc.player?.visibility ?? { ...DEFAULT_VISIBILITY },
        updatedAt: this.now(),
      };
      this.ensureBuilding(acc);
      return FakeWorldApi.ok();
    });
  }

  saveVisibility(body: WorldVisibility): Promise<WorldResult> {
    return this.reply(() => {
      const acc = this.current();
      if (!acc?.player) return FakeWorldApi.fail('invalid', 422);
      const was = acc.player.visibility.knocks;
      acc.player.visibility = { ...body };
      if (body.hideCountry) delete acc.player.country;
      else acc.player.country = 'BR';
      if (acc.building && body.knocks && !was) acc.building.knocksOn = this.now();
      return FakeWorldApi.ok();
    });
  }

  devices(): Promise<WorldResult<WorldDevice[]>> {
    return this.reply(() => {
      const acc = this.current();
      if (!acc) return FakeWorldApi.fail('unknown', 401);
      return { ok: true, data: structuredClone(acc.devices) };
    }, false);
  }

  revokeDevice(id: string): Promise<WorldResult> {
    return this.reply(() => {
      const acc = this.current();
      if (!acc) return FakeWorldApi.fail('unknown', 401);
      if (!acc.devices.some((d) => d.id === id)) return FakeWorldApi.fail('invalid', 404);
      acc.devices = acc.devices.filter((d) => d.id !== id);
      if (this.session?.deviceId === id) this.session = null;
      return FakeWorldApi.ok();
    });
  }

  lastUplink(): Promise<WorldResult<WorldLastUplink | null>> {
    return this.reply(() => {
      const acc = this.current();
      if (!acc) return FakeWorldApi.fail('not_logged_in', 401);
      return { ok: true, data: acc.building?.last ? structuredClone(acc.building.last) : null };
    }, false);
  }

  pause(): Promise<WorldResult<{ paused: boolean }>> {
    return this.setPaused(true);
  }

  resume(): Promise<WorldResult<{ paused: boolean }>> {
    return this.setPaused(false);
  }

  private setPaused(paused: boolean): Promise<WorldResult<{ paused: boolean }>> {
    return this.reply(() => {
      const acc = this.current();
      if (!acc) return FakeWorldApi.fail('not_logged_in', 401);
      const b = acc.building;
      if (!b) return FakeWorldApi.fail('no_player', 409);
      b.paused = paused;
      // 与真实情况一致：暂停会撤下楼宇（标记不再显示“在世界中”）；恢复（包括退出世界
      // 或停止之后）会重新连接并发送整个数据包。
      b.connected = !paused;
      if (!paused) {
        delete b.left;
        delete b.stopped;
      }
      this.sendUplink(acc);
      return { ok: true, data: { paused } };
    });
  }

  /** “回到世界”：与恢复类似，但只有在退出之后才有意义（没退出过则什么都不变）。 */
  join(): Promise<WorldResult> {
    return this.reply(() => {
      const acc = this.current();
      if (!acc) return FakeWorldApi.fail('not_logged_in', 401);
      const b = acc.building;
      if (!b) return FakeWorldApi.fail('no_player', 409);
      if (b.left) {
        delete b.left;
        delete b.stopped;
        b.paused = false;
        b.connected = true;
        this.sendUplink(acc);
      }
      return FakeWorldApi.ok();
    });
  }

  leave(): Promise<WorldResult> {
    return this.reply(() => {
      const acc = this.current();
      if (!acc) return FakeWorldApi.fail('not_logged_in', 401);
      const b = acc.building;
      if (!b) return FakeWorldApi.fail('no_player', 409);
      b.paused = true;
      b.connected = false;
      b.left = true;
      delete b.stopped;
      return FakeWorldApi.ok();
    });
  }

  setTheme(theme: WorldThemeChoice): Promise<WorldResult> {
    return this.reply(() => {
      if (!WORLD_THEME_CHOICES.includes(theme)) return FakeWorldApi.fail('invalid', 422);
      this.theme = theme;
      const acc = this.current();
      if (acc?.building?.connected) this.sendUplink(acc);
      return FakeWorldApi.ok();
    });
  }

  requestAccountDeletion(): Promise<WorldResult> {
    return this.reply(() => {
      const acc = this.current();
      if (!acc) return FakeWorldApi.fail('not_logged_in', 401);
      acc.deleteRequested = true;
      return FakeWorldApi.ok();
    }, false);
  }

  /** 带确认码：账号消失（主题也随之消失，如同被删掉的 world.json），状态保持 `account_deleted`。 */
  confirmAccountDeletion(body: { code: string }): Promise<WorldResult> {
    return this.reply(() => {
      const acc = this.current();
      if (!acc) return FakeWorldApi.fail('not_logged_in', 401);
      if (!acc.deleteRequested || body.code !== FAKE_CODE) return FakeWorldApi.fail('invalid_code');
      this.accounts.delete(acc.email);
      this.session = null;
      this.theme = 'auto';
      this.lastError = 'account_deleted';
      return FakeWorldApi.ok();
    });
  }

  summarySeen(): Promise<WorldResult> {
    return this.reply(() => {
      const b = this.current()?.building;
      if (!b) return FakeWorldApi.fail('not_logged_in', 401);
      delete b.summary;
      return FakeWorldApi.ok();
    });
  }

  exportData(): Promise<WorldResult<string>> {
    return this.reply(() => {
      const acc = this.current();
      if (!acc) return FakeWorldApi.fail('not_logged_in', 401);
      acc.exports = (acc.exports ?? 0) + 1;
      if (acc.exports > 1) return FakeWorldApi.fail('rate_limited', 429);
      // WorldExport 的格式（protocol.ts），只含虚假数据。
      const data = {
        format: 'officecrew-world-export',
        version: 1,
        exportedAt: new Date(this.now()).toISOString(),
        account: { email: acc.email, access: acc.access, notifyInactivity: acc.player?.visibility.notifyInactivity !== false },
        player: acc.player ?? null,
        visibility: acc.player?.visibility ?? null,
        devices: acc.devices.map((d) => ({ label: d.label, createdAt: d.createdAt, lastSeenAt: d.lastSeenAt, revokedAt: null })),
        building: acc.building ? { floors: acc.building.last?.uplink.floors.length ?? 0, likes: 0 } : null,
        likesGiven: [],
        blocks: [],
        reportsMade: [],
        stampsReceived: [],
      };
      return { ok: true, data: `${JSON.stringify(data, null, 2)}\n` };
    }, false);
  }

  /** 与真实情况一致：`unblock` 通过与世界连接发出（处于暂停且城市未打开时无法执行）。 */
  unblock(playerId: string): Promise<WorldResult> {
    return this.reply(() => {
      const b = this.current()?.building;
      if (!b) return FakeWorldApi.fail('not_logged_in', 401);
      if (!b.connected) return FakeWorldApi.fail('not_connected', 409);
      b.blocked = b.blocked.filter((p) => p.id !== playerId);
      return FakeWorldApi.ok();
    });
  }
}

// ------------------------------------------------------------------ 数据来自何处

export interface WorldSource {
  /** null = 此页面没有任何 World 内容。 */
  readonly client: WorldClient | null;
  /** 演示模式：由 FakeWorldApi 回应（没有服务器，没有访问限制）。 */
  readonly fake: boolean;
  /** 当前生效的 `meta.world`。 */
  meta(): WorldMeta | undefined;
  /** 状态在快照之外发生变化时通知（仅假实现）。 */
  onChange?(cb: () => void): () => void;
}

/** 演示模式的 `?world=`：FakeWorldApi 的初始状态（没有该参数则不显示 World）。 */
export function fakeWorldStateFrom(search: string): WorldServerState | null {
  const params = new URLSearchParams(search);
  if (!params.has('world')) return null;
  const v = params.get('world') ?? '';
  return (STATES as readonly string[]).includes(v) ? (v as WorldServerState) : 'logged_out';
}

/**
 * 此页面的 World：在 ?mock=1 时，只有带 `&world=` 才用 FakeWorldApi（README 中演示模式的截图
 * 仍然没有任何 World 内容，因为默认是关闭的）；其余情况使用本地路由和实时快照的
 * `meta.world`。
 */
export function worldSource(store: { mock: boolean; readonly liveSnapshot: OfficeSnapshot | null }, search = typeof location === 'undefined' ? '' : location.search): WorldSource {
  if (store.mock) {
    const state = fakeWorldStateFrom(search);
    if (!state) return { client: null, fake: true, meta: () => undefined };
    const fake = new FakeWorldApi({ state });
    return { client: fake, fake: true, meta: () => fake.meta(), onChange: (cb) => fake.onChange(cb) };
  }
  return { client: new HttpWorldApi(), fake: false, meta: () => readWorldMeta(store.liveSnapshot) };
}
