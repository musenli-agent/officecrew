// OfficeCrew World 的本地路由（/api/world/*，server/world/http.ts）：OfficeCrew 页面向本地
// 服务器请求的内容，由本地服务器代为与世界服务器通信。只在本机端口、本机 Host 上提供（绝不通过手机端口），
// 并且所有以账号身份执行的操作都需要终端锁（本机绑定）。设备 token 永远不会到达这里。
//
//   GET  /api/world/status[?refresh=1]       → WorldStatus
//   POST /api/world/register                 {email, password, name, locale?, invite?} → 202 {} (name：玩家名，
//                                                在等待列表中预留；422 name_invalid | name_blocked，409 name_taken)
//   POST /api/world/verify                   {email, code} → 200 WorldStatus (进入：把 token 保存到本机)
//   POST /api/world/login                    {email, password} → 200 WorldStatus
//   POST /api/world/logout                   {} → 200 WorldStatus (删除本机的 token 并在服务器上撤销)
//   POST /api/world/resend                   {email} → 202 {}
//   POST /api/world/password/forgot          {email} → 202 {}
//   POST /api/world/password/reset           {email, code, password} → 204
//   PUT  /api/world/character                PlayerInput → 200 Player (注册时已预留名字的话，创建时不带 `name`)
//   PUT  /api/world/visibility               Visibility → 200 Visibility
//   GET  /api/world/devices                  → {devices: DeviceInfo[]}
//   POST /api/world/devices/:id/revoke       {} → 204 (本设备：在这里也会退出)
//   PUT  /api/world/theme                    {theme: WorldThemeChoice} → 200 {theme} (无论有无账号：保存在 world.json)
//   POST /api/world/pause                    {} → 200 WorldStatus (先停止发送数据包再响应；连接会
//                                                关闭，或只为打开的 Mundo 场景保留，不带 `uplink`；
//                                                通知 POST /v1/me/building/pause，见 protocol.ts 中的说明)
//   POST /api/world/resume                   {} → 200 WorldStatus (通知 POST /v1/me/building/resume 并重开 uplink；
//                                                世界服务器没有响应时，以递增间隔重试)
//   POST /api/world/leave                    {} → 200 WorldStatus（"离开世界"：像暂停那样停止上传，调用
//                                                DELETE /v1/me/building，然后才响应；账号和角色
//                                                保留）
//   POST /api/world/join                     {} → 200 WorldStatus（"回到世界"：POST /v1/me/building/join，
//                                                收到响应后清除离开和暂停状态并重开 uplink；下一个
//                                                数据包会在另一个地块创建新楼房；若未离开过，等同于
//                                                resume）
//   GET  /api/world/last-uplink              → WorldLastUplink | {} (最后一次发送的确切内容)
//
// 账号与数据（第 6 阶段）：
//   POST /api/world/delete-account           {} → 202 {} ("删除账号"：POST /v1/me/delete 会把验证码发到邮箱)
//   POST /api/world/delete-account/confirm   {code} → 200 WorldStatus (POST /v1/me/delete/confirm; 响应成功后，
//                                                关闭楼房的连接并删除整个 world.json：会话
//                                                从这里消失，状态回到无账号，并带上 lastError
//                                                `account_deleted`)
//   GET  /api/world/export                   → 200 WorldExport (账号 JSON，与 GET /v1/me/export 返回的一致)，附件
//                                                (officecrew-world-dados.json)；每天一次 (429 rate_limited)；只能
//                                                通过自己的页面，像 stream 一样 (会消耗当天的配额)
//   PUT  /api/world/visibility               也接受 `notifyInactivity` (可选)：因不活跃而移除楼房之前
//                                                发送的邮件提醒
// 轻量社交（第 5 阶段；server/world/social.ts），通过楼房的连接，无论 Mundo 场景是否打开：
//   POST /api/world/summary/seen             {} → 204 (发送 ↑ `summary.seen`：主人已看过"当你不在时"；
//                                                409 not_connected 表示没有与世界的连接)
//   POST /api/world/unblock                  {playerId} → 204 (发送 ↑ `unblock`；立刻从这里的屏蔽列表中移除
//                                                并重新读取 /v1/me；409 not_connected 表示没有连接)
// 楼房代码（"Ir para HB-XXXX"）直接在场景的 ↑ `teleport {code}` 中发送：协议中的
// GET /v1/buildings/:code 路由（BuildingCodeResponse）页面并不使用。
//
// Mundo 场景（第 3 阶段；server/world/viewer.ts），同样的限制，且不提供手机端口：
//   GET  /api/world/stream                   → text/event-stream：连接时发送 `world.snapshot` (WorldSceneSnapshot)，
//                                                每次重新开始时也发送（与世界连接打开或断开、`view` 重新
//                                                设置），`world` (WorldSceneMessage) 原样携带城市中的每条消息，
//                                                已按顺序且不会跳过 `rev`，并每 15 秒发送 `: ping`。最多
//                                                4 个同时打开 (429 too_many_streams)。打开第一个时向世界服务器
//                                                发送 `view`；关闭最后一个时发送 `view.off`
//   POST /api/world/cmd                      {stream, cmds: WorldSceneCommand[]} → 202 {sent} (每个 stream 每秒最多 5 批，
//                                                每批 20 条命令；每批只有最后一个 `move` 会被发送)
//
// 错误：{error: {code, message?, retryAfter?}}，来自世界服务器时使用它的状态码（错误码见
// 协议中的 WORLD_ERROR_CODES；不认识的错误码原样传递）或使用下面的本地错误码。界面按 `code`
// 翻译；`message` 只给看日志或使用 curl 的人。
import {
  WORLD_ERROR_CODES,
  type AfkMessage,
  type AppearanceParts,
  type AreaMessage,
  type AreaPatchMessage,
  type AwaySummary,
  type AwaySummaryMessage,
  type CityFireworksMessage,
  type CityStatusMessage,
  type KnockedMessage,
  type KnockMessage,
  type LikesTodayMessage,
  type StampMessage,
  type SummarySeenMessage,
  type TeleportMessage,
  type BlockMessage,
  type BuildingMessage,
  type BuildingPatchMessage,
  type DeviceInfo,
  type EnterMessage,
  type GoodbyeReason,
  type GreetingMessage,
  type GreetMessage,
  type IntroId,
  type LeaveMessage,
  type LikeMessage,
  type LikeUpdateMessage,
  type MinimapMessage,
  type MoveMessage,
  type NoticeMessage,
  type Player,
  type PlayerJoinMessage,
  type PlayerLeaveMessage,
  type PlayersMessage,
  type PosMessage,
  type ProfileMessage,
  type ProfileRequestMessage,
  type ReportMessage,
  type ResyncMessage,
  type TraitId,
  type ViewMessage,
  type ViewOffMessage,
  type VisitorsMessage,
  type WorldBuildingDetail,
  type WorldAccess,
  type WorldBuildingPublic,
  type WorldErrorCode,
  type UplinkAckError,
  type WorldPlayerPublic,
  type WorldPosition,
  type WorldTheme,
  type WorldUplink,
} from './protocol';

/**
 * 在 设置 › 外观 中选择的主题，保存在 world.json 中 (PUT /api/world/theme)。数据包携带已解析的
 * 主题：自动会变成当天的日历主题 (server/world/theme.ts)。
 */
export const WORLD_THEME_CHOICES = ['auto', 'none', 'halloween', 'christmas', 'mid_autumn', 'national_day', 'spring_festival'] as const;
export type WorldThemeChoice = 'auto' | WorldTheme;

export function isWorldThemeChoice(v: unknown): v is WorldThemeChoice {
  return typeof v === 'string' && (WORLD_THEME_CHOICES as readonly string[]).includes(v);
}

/** 本机上的账号状态。 */
export type WorldState = 'off' | 'logged_out' | 'waiting' | 'approved';

/** 楼房为什么停止上传：世界服务器 `goodbye` 中的原因（`deploy` 只会重连）。 */
export type WorldBuildingStop = Exclude<GoodbyeReason, 'deploy'>;

/**
 * 世界服务器对上传 (`uplink.ack`) 的响应：接受（`at` 和 `bytes` 由它统计）或因某个
 * 原因被拒绝（`error`，只有 UPLINK_ACK_ERRORS 中的错误码；此版本不认识的错误码会变成 `internal`；`at` 是
 * 拒绝到达这里的时刻）。
 */
export interface WorldUplinkAck {
  ok: boolean;
  error?: UplinkAckError;
  /** 时间（毫秒）。 */
  at: number;
  bytes?: number;
}

/**
 * 本机楼房在世界中的情况：GET /api/world/status → `building`，仅在账号已通过且角色已创建时存在。
 * `floors` 和 `agents` 是最后一次上传的（在此之前是服务器在 `welcome` 中下发的；没有则为 0）。
 */
export interface WorldBuildingStatus {
  /**
   * WebSocket 已打开并被接受 (`welcome`)，楼房正在上传。暂停或离开世界时始终为 false：Mundo 场景
   * 为在城市中行走而打开的连接不携带楼房。
   */
  connected: boolean;
  /** 被主人暂停 (POST /api/world/pause)。 */
  paused: boolean;
  floors: number;
  agents: number;
  /** 最后一次上传（毫秒）。 */
  lastUplinkAt?: number;
  /** 对最后一次上传的响应（未到达前不存在）。 */
  lastAck?: { ok: boolean; error?: UplinkAckError };
  /**
   * 世界服务器关闭了连接且楼房已停止：`banned`/`suspended`（账号）、`update`（旧版本：请更新）、
   * `other-device`（账号在其他地方连接了；通过"恢复"或重新打开 OfficeCrew 回来）、`waiting`、
   * `no_player`、`unauthorized`（账号在另一端发生变化；这里的状态已更新）。
   */
  stopped?: WorldBuildingStop;
  /** 已离开世界 (POST /api/world/leave)：楼房已被移除，直到 join 之前不会发出任何数据包（新楼房、新地块）。 */
  left?: true;
  /** 当前在楼房内的访客（见 WorldBuildingMeta.visitors）。 */
  visitors?: number;
  /**
   * 世界将楼房标记为"未验证" (WorldBuildingPublic.unverified，来自 `welcome` 或城市)：数据
   * 似乎不合理，正在审核中；楼房不会出现在排行榜和推荐中。可以申诉。
   */
  unverified?: true;
  /** 今天收到的赞（见 WorldBuildingMeta.likesToday）。 */
  likesToday?: number;
  /** 从这个 OfficeCrew 打开以来敲门的次数（见 WorldBuildingMeta.knocks）。 */
  knocks?: number;
  /** "当你不在时"尚未查看（↓ `away.summary` 或 /v1/me）：访问、赞和印章，不含具体是谁。 */
  summary?: AwaySummary;
  /** 楼房代码（"HB-4F2K"，来自 /v1/me），可以发给朋友。 */
  code?: string;
}

/** OfficeSnapshot.meta.world.building：楼房摘要（不含账号），供界面无需请求状态即可显示。 */
export interface WorldBuildingMeta {
  connected: boolean;
  paused: boolean;
  floors: number;
  agents: number;
  lastUplinkAt?: number;
  /** 已离开世界（见 WorldBuildingStatus.left）。 */
  left?: true;
  /** 世界服务器停止了楼房（`goodbye`）；原因只在 status 中，不会传到手机端。 */
  stopped?: true;
  /**
   * 当前在楼房内的访客（楼房连接上的 ↓ `visitors {count}`，第 4 阶段）：在第一次计数之前、
   * 没有连接时以及楼房对访客关闭时不存在（关闭时服务器连 0 都不发）。
   */
  visitors?: number;
  /** 今天收到的赞（↓ `likes.today` 或 /v1/me；第 5 阶段）：工具栏上的 "❤️ 3 hoje" 徽章。 */
  likesToday?: number;
  /**
   * 从这个 OfficeCrew 打开以来敲门的次数（↓ `knock {}`，不带名字；仅在可见性中开启了 `knocks` 时）：
   * 数字上升时页面会显示提示。
   */
  knocks?: number;
  /** 有一个尚未查看的"当你不在时"（摘要本身只在 status 中，不会传到手机端）。 */
  awaySummary?: true;
}

/** GET /api/world/last-uplink（"查看发送了什么"）：最后一次上传的确切数据包、字节数和响应。 */
export interface WorldLastUplink {
  at: number;
  /** 数据包 JSON 的字节数（UTF-8），与世界服务器的测量方式一致。 */
  bytes: number;
  uplink: WorldUplink;
  ack?: WorldUplinkAck;
}

/**
 * OfficeSnapshot.meta.world：只包含界面判断是否显示该区域所需的内容（snapshot 也会发送到
 * 手机端和时间线：这里没有任何账号信息）。
 */
export interface WorldMeta {
  /**
   * 是否显示该区域：OFFICECREW_WORLD 不是 0，且世界服务器被接受（默认的 server.officecrew.com，或一个
   * 有效的 OFFICECREW_WORLD_URL）。URL 被拒绝时该功能关闭，界面中不显示任何 World 内容。
   */
  enabled: boolean;
  /** 世界服务器已被接受（默认的或有效的 OFFICECREW_WORLD_URL）。 */
  configured: boolean;
  state: WorldState;
  /** 世界中的楼房（仅在账号已通过且角色已创建时）。 */
  building?: WorldBuildingMeta;
  /**
   * Mundo 场景（第 3 阶段），仅在配置了 World、账号已通过且角色已创建时存在；`available` 还要求
   * 终端锁（场景路由需要）且没有封禁、暂停、版本被拒或其他计算机等停止状态（连接不会自己
   * 恢复）。暂停或离开世界时仍然有效（可以在楼房熄灯的情况下行走）。工具栏
   * 根据 `available` 显示 Mundo 按钮。
   */
  scene?: WorldSceneMeta;
}

export interface WorldSceneMeta {
  available: boolean;
}

// ------------------------------------------------------------------------------------------- Mundo 场景（第 3 阶段）

/** 浏览器可以在 POST /api/world/cmd 中发送的命令（与楼房无关：hello、uplink 和 ping 从不允许）。 */
export const WORLD_SCENE_COMMANDS = [
  'move', 'profile', 'resync', 'view', 'view.off', 'enter', 'leave', 'like', 'unlike', 'greet', 'block', 'unblock', 'report',
  'stamp', 'teleport', 'knock', 'summary.seen',
] as const;
export type WorldSceneCommand =
  | MoveMessage
  | ProfileRequestMessage
  | ResyncMessage
  | ViewMessage
  | ViewOffMessage
  | EnterMessage
  | LeaveMessage
  | LikeMessage
  | GreetMessage
  | BlockMessage
  | ReportMessage
  | StampMessage
  | TeleportMessage
  | KnockMessage
  | SummarySeenMessage;

/** 每批的命令数（POST /api/world/cmd）以及每个 stream 每秒的批数。 */
export const WORLD_SCENE_LIMITS = { cmdsPerBatch: 20, batchesPerSec: 5, streams: 4 } as const;

/**
 * stream 转发的城市消息（事件 `world`），与世界服务器发来的完全一致。本地服务器
 * 已经校验过 patch 的 `rev`（跳跃会变成 `resync`，该 patch 不会被转发），并丢弃不属于该场景的内容。
 */
export type WorldSceneMessage =
  | AreaMessage
  | AreaPatchMessage
  | PlayersMessage
  | PlayerJoinMessage
  | PlayerLeaveMessage
  | PosMessage
  | MinimapMessage
  | AfkMessage
  | ProfileMessage
  | NoticeMessage
  | LikeUpdateMessage
  | GreetingMessage
  | BuildingMessage
  | BuildingPatchMessage
  | VisitorsMessage
  | CityStatusMessage
  | CityFireworksMessage
  | LikesTodayMessage
  | AwaySummaryMessage
  | KnockedMessage;

export const WORLD_SCENE_MESSAGES = [
  'area', 'area.patch', 'players', 'player.join', 'player.leave', 'pos', 'minimap', 'afk', 'profile', 'notice', 'like.update',
  'greeting', 'building', 'building.patch', 'visitors',
  'city', 'city.fireworks', 'likes.today', 'away.summary', 'knock',
] as const satisfies readonly WorldSceneMessage['t'][];

/**
 * 在某栋楼房内部（第 4 阶段，Visita 场景）：世界服务器在 `building` 中下发的内部数据（进入时或
 * `resync {building}` 时），每个 `building.patch` 都已应用，以及当前所在楼房的 `rev`。
 */
export interface WorldSceneInside {
  /** 楼房 id（主人的 id）。 */
  id: string;
  rev: number;
  detail: WorldBuildingDetail;
}

/** 城市（↓ `city`，第 5 阶段）：亮灯的楼房、本周目标和 token 区间（后两者仅在 10 栋楼及以上时）。 */
export type WorldSceneCity = Omit<CityStatusMessage, 't'>;

/** 场景中的我：本账号的玩家（来自 `welcome`），不含可见性选项。 */
export interface WorldSceneMe {
  id: string;
  name: string;
  look: 'f' | 'm';
  parts: AppearanceParts;
  traits: TraitId[];
  intro?: IntroId;
  country?: string;
  /** 本账号的楼房（楼房 id 就是主人的 id），如果它在世界中有一栋。 */
  buildingId?: string;
}

/** 某个 chunk 中的楼房，以及它们所在的 `rev`。 */
export interface WorldSceneChunk {
  chunk: string;
  rev: number;
  buildings: WorldBuildingPublic[];
}

/** 本地服务器保存的城市状态（事件 `world.snapshot`）：浏览器用它整体替换自己的状态。 */
export interface WorldSceneSnapshot {
  /** 此 stream 的 id：在 POST /api/world/cmd 中发送。 */
  stream: string;
  /**
   * 与世界服务器的连接已打开 (`welcome`)。没有它（断开、正在重连、被服务器停止），
   * 不会有任何数据下发。暂停或离开世界时，仅在场景打开时才连接，且不携带楼房数据包。
   */
  connected: boolean;
  /** 已发送 `view`：世界服务器正在下发该区域和玩家。 */
  viewing: boolean;
  /** chunk id 的街区（`<街区>:<cx>,<cy>`），来自 `welcome`。 */
  district?: string;
  me?: WorldSceneMe;
  /** 我的位置：服务器最后一次 `pos` 的位置（或某个 `players` 中我的 id）或最后发送的 `move` 位置。 */
  pos?: WorldPosition;
  /** 服务器下发了 `afk`，且还没有真正的命令（行走、转向、`view`、`profile`）。 */
  afk: boolean;
  /** 已订阅的 chunk（只有我所在位置周围的 3×3）。 */
  chunks: WorldSceneChunk[];
  /** 其他可见的玩家（绝不包括我），附带最新位置。 */
  players: WorldPlayerPublic[];
  /** 小地图（每个街区的亮灯楼房），或在第一次下发之前为 null。 */
  minimap: MinimapMessage['blocks'] | null;
  /** 在某栋楼房内：内部数据（直到给出"回到街上"的 `pos`）。在街上时不存在。 */
  inside?: WorldSceneInside;
  /** 最后一个 `city`（第 5 阶段）：世界服务器在打开场景时下发一个，之后每分钟一个。 */
  city?: WorldSceneCity;
  /** 我的楼房今天收到的赞（本连接最后一个 ↓ `likes.today`）。 */
  likesToday?: number;
  /** 本连接最后一个"当你不在时"，直到 `summary.seen`。 */
  summary?: AwaySummary;
}

/** GET /api/world/status（以及 verify、login 和 logout 的响应）。 */
export interface WorldStatus {
  /** 可以在这个 OfficeCrew 中以账号身份操作（终端锁已开启：只能通过本机访问）。 */
  available: boolean;
  configured: boolean;
  state: WorldState;
  /**
   * `id`：已知时（来自楼房连接的 `welcome`）的世界账号 id；用于资源主题。
   * `reservedName`：注册时选择的玩家名，在还没有角色时处于预留状态（来自 `GET /v1/me`）。
   */
  account?: { emailMasked: string; access: WorldAccess; id?: string; reservedName?: string };
  player?: Player;
  devices?: DeviceInfo[];
  /** 最后一个问题的代码（worldLastError：只有已知错误码），当数据可能过期时出现。 */
  lastError?: WorldKnownErrorCode;
  /** 世界中的楼房（仅在账号已通过且角色已创建时）。 */
  building?: WorldBuildingStatus;
  /** 为楼房保存的主题 (PUT /api/world/theme)；不存在 = 'auto'。 */
  theme?: WorldThemeChoice;
  /** 本账号屏蔽的人 (/v1/me；第 5 阶段)：设置 › OfficeCrew World › 已屏蔽。 */
  blocked?: WorldBlockedPlayer[];
}

/** 一个被屏蔽的玩家（只有世界给的 id 和名字）。 */
export interface WorldBlockedPlayer {
  id: string;
  name: string;
}

export interface WorldErrorResponse {
  error: { code: string; message?: string; retryAfter?: number };
}

/**
 * 由本地服务器自身给出的错误码。它也以相同含义使用 WORLD_ERROR_CODES（世界
 * 服务器）中的一些：invalid、invalid_code、password_invalid、name_invalid、name_blocked、invalid_json、too_large、
 * unsupported_media_type、method_not_allowed、not_found 和 internal（500：本地服务器自身的错误）。
 */
export const WORLD_LOCAL_ERROR_CODES = [
  'not_configured', // 409：没有已接受的世界服务器（OFFICECREW_WORLD_URL 被拒绝）
  'local_only', // 403：通过手机端口或非本机 Host 访问
  'terminal_off', // 403：终端锁已关闭（端口暴露在网络上或 OFFICECREW_TERMINAL=0）
  'not_logged_in', // 401：未登录却执行账号操作
  'session_expired', // 出现在 lastError：世界服务器拒绝了 token（已撤销或过期），会话已被删除
  'invalid_email', // 400
  'altcha_failed', // 502：世界服务器的防机器人挑战未能完成
  'world_unreachable', // 502：无法连接世界服务器
  'world_timeout', // 504
  'world_bad_response', // 502：响应格式不对
  'world_error', // 世界服务器的错误，没有可读的错误码（状态码相同）
  'storage_failed', // 出现在 lastError：无法写入 world.json（会话只在重启前有效）
  'too_many_streams', // 429：Mundo 场景已在 4 个标签页中打开
  'no_stream', // 409：命令来自未打开的 stream（场景已关闭或服务器已重启）
  'not_connected', // 409：命令发出时没有打开与世界服务器的连接
  'account_deleted', // 出现在 lastError：账号已被删除（在这里或另一台计算机上），world.json 也已删除
  'network', // 出现在 lastError：无法连接世界服务器或未按时响应
  'unknown', // 出现在 lastError：其他问题（响应格式不对、此版本不认识的错误码）
] as const;
export type WorldLocalErrorCode = (typeof WORLD_LOCAL_ERROR_CODES)[number];

/** 所有已知的错误码：世界服务器的和本地服务器的，不重复。 */
export const WORLD_KNOWN_ERROR_CODES: readonly (WorldErrorCode | WorldLocalErrorCode)[] = [...new Set([...WORLD_ERROR_CODES, ...WORLD_LOCAL_ERROR_CODES])];
export type WorldKnownErrorCode = WorldErrorCode | WorldLocalErrorCode;

export function isWorldKnownErrorCode(v: unknown): v is WorldKnownErrorCode {
  return typeof v === 'string' && (WORLD_KNOWN_ERROR_CODES as readonly string[]).includes(v);
}

/**
 * 写入 WorldStatus.lastError 的错误码：只有列表中的；没有连接或没有按时响应会变成 `network`，
 * 其余情况（响应格式不对、错误没有代码、此版本不认识的错误码）会变成 `unknown`。
 */
export function worldLastError(code: string): WorldKnownErrorCode {
  if (code === 'world_unreachable' || code === 'world_timeout') return 'network';
  if (code === 'world_bad_response' || code === 'world_error') return 'unknown';
  return isWorldKnownErrorCode(code) ? code : 'unknown';
}
