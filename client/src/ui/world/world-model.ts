// 界面中的 OfficeCrew World，纯逻辑部分（不碰 DOM）：World 窗口和发布弹窗何时出现、
// 区块的状态机、密码 / 玩家名 / 特征的规则，以及每种错误的文案。这些都是事先的
// 检查，以便即时反馈：真正决定的是服务器（例如名字还要经过只有它才有的
// 屏蔽词列表）。还有「你的大楼」卡片（阶段 2）：状态、计数、上报被拒的原因、
// 顶栏 chip 以及主题何时发送到世界。阶段 6：「账号与数据」界面（不活跃
// 提醒、下载数据、删除账号）、邮件申诉（账号被暂停或封禁、大楼「未验证」）
// 以及世界维护。界面分别在 settings-world.ts、building.ts、world-chip.ts 和
// world-popups.ts。
import { PART_KEYS, type AppearanceParts } from '../../../../shared/appearance';
import type { Appearance } from '../../art/api';
import { appearanceFromSeed } from '../../art/character/appearance';
import { PLAYER_TRAITS } from '../../../../shared/world/protocol';
import { parsePlayerTraits, traitsClash, type TraitId } from '../../../../shared/world/traits';
import type { WorldBuildingStatus, WorldBuildingStop, WorldErrorCode, WorldLastUplink, WorldMeta, WorldServerState, WorldVisibility } from '../../net/world';
import { UPLINK_ACK_ERRORS, type WorldUplink } from '../../../../shared/world/protocol';
import { formatInt, relativeTime } from '../format';
import { isWorldKnownErrorCode } from '../../../../shared/world/api';
import { isIntroId } from '../../../../shared/world/intro';
import { parsePlayerName, type PlayerNameProblem } from '../../../../shared/world/names-rules';
import { tr } from '../../../../shared/i18n';

// ------------------------------------------------------------------ 何时出现

/**
 * - hidden：完全没有 World（没有 `meta.world`、`enabled: false`、未配置 World 服务器——这是默认情况：
 *   功能关闭，什么都不显示；或通过远程端口的手机页面）；
 * - local_only：通过其他地址打开，或没有终端锁：账号相关的路由返回 403；
 * - active：可以创建账号、登录、编辑角色……
 */
export type WorldSectionMode = 'hidden' | 'local_only' | 'active';

export interface WorldGate {
  /** 手机页面（带登录的远程端口）。 */
  remote: boolean;
  /** 由本机打开的页面（本地 Host）。 */
  local: boolean;
  /** meta.terminal：OfficeCrew 只能从本机访问（账号操作的锁）。 */
  terminal: boolean;
  /** 使用 FakeWorldApi 的演示模式：没有服务器，所有锁都不生效。 */
  fake: boolean;
}

export function worldSectionMode(meta: WorldMeta | undefined, gate: WorldGate): WorldSectionMode {
  if (!meta?.enabled || !meta.configured || meta.state === 'off' || gate.remote) return 'hidden';
  if (!gate.fake && (!gate.local || !gate.terminal)) return 'local_only';
  return 'active';
}

// ------------------------------------------------------------------ 发布弹窗（world-popups.ts）

/**
 * 角色已经创建了吗？本地服务器只有在账号已放行且角色已创建时才把 `scene`（和 `building`）
 * 放进 meta.world（server/world/service.ts: `hasBuilding`）；演示模式同样如此。在此之前 meta
 * 完全不提角色（snapshot 也会发到手机和时间轴），这里这样判断就够了。
 */
export function hasCharacter(meta: WorldMeta | undefined): boolean {
  return !!meta && (meta.scene !== undefined || meta.building !== undefined);
}

/** 旧邀请卡片的键（0.11 及之前）：只有 `never`（「不再显示」）的值仍然有效。 */
export const INVITE_SEEN_KEY = 'officecrew:world-invite-seen';
/** 发布弹窗：JSON `{shown, last}`（显示了几次以及最后一次的时间，ms）或 `never`。 */
export const LAUNCH_KEY = 'officecrew:world-launch';
/** 「你在等候名单中」弹窗：显示之后写 `1`。 */
export const WAITLIST_SEEN_KEY = 'officecrew:world-waitlist-seen';
/** 「访问已放行！」弹窗：显示之后写 `1`。 */
export const APPROVED_SEEN_KEY = 'officecrew:world-approved-seen';

/** 「以后再说」：发布弹窗 3 天后再次出现…… */
export const LAUNCH_RETURN_MS = 3 * 24 * 60 * 60 * 1000;
/** ……且总共最多显示 3 次（第一次加两次提醒）。 */
export const LAUNCH_MAX_SHOWS = 3;

export type WorldPopupKind = 'launch' | 'waitlist' | 'approved';

/** 这个浏览器已经看过哪些弹窗（localStorage；没有存储时只对当前页面有效）。 */
export interface WorldPopupMemory {
  /** 发布弹窗：显示了几次及最后一次的时间；`never` = 「不再显示」或已创建账号。 */
  launch: { shown: number; last: number } | 'never' | null;
  waitlistSeen: boolean;
  approvedSeen: boolean;
}

export interface WorldPopupDecision {
  show: WorldPopupKind | null;
  /** 本次读取之后要保存的记忆（已计入这次显示），没有变化时为 null。 */
  memory: WorldPopupMemory | null;
}

export const EMPTY_POPUP_MEMORY: WorldPopupMemory = { launch: null, waitlistSeen: false, approvedSeen: false };

/** 从原始键值读取弹窗记忆（旧的 `never` 视为「永不」；`shown` 不阻止新的发布弹窗）。 */
export function parsePopupMemory(raw: { launch: string | null; legacy: string | null; waitlist: string | null; approved: string | null }): WorldPopupMemory {
  let launch: WorldPopupMemory['launch'] = null;
  if (raw.launch === 'never' || raw.legacy === 'never') launch = 'never';
  else if (raw.launch) {
    try {
      const v = JSON.parse(raw.launch) as { shown?: unknown; last?: unknown };
      if (v && typeof v === 'object' && typeof v.shown === 'number' && typeof v.last === 'number' && Number.isFinite(v.shown) && Number.isFinite(v.last)) {
        launch = { shown: Math.max(0, Math.floor(v.shown)), last: Math.max(0, v.last) };
      }
    } catch {
      // 值格式不对：当作从未出现过
    }
  }
  return { launch, waitlistSeen: raw.waitlist !== null, approvedSeen: raw.approved !== null };
}

/** 每个键要写入的值（null = 删除）。 */
export function serializePopupMemory(m: WorldPopupMemory): { launch: string | null; waitlist: string | null; approved: string | null } {
  return {
    launch: m.launch === 'never' ? 'never' : m.launch ? JSON.stringify(m.launch) : null,
    waitlist: m.waitlistSeen ? '1' : null,
    approved: m.approvedSeen ? '1' : null,
  };
}

/**
 * 现在该显示哪个 OfficeCrew World 弹窗（按账号状态一次只显示一个），以及要写入记忆的内容：
 * - launch：没有账号（「新功能：OfficeCrew World」）；每 3 天一次、最多 3 次，点击
 *  「不再显示」或创建了账号（任何非 `logged_out` 的状态都会写入 `never`）之后永不再现；
 * - waitlist：在等候名单中，每个浏览器一次（注册之后很快，或打开页面时已在等待）；
 * - approved：访问已放行但角色还未创建，每个浏览器一次。
 * 仅在配置了 World 服务器且由本机打开时；绝不在 timelapse、演示模式或手机端口中
 * 出现。记忆在弹窗显示时写入（弹窗打开时关闭页面也算一次）。
 */
export function nextWorldPopup(meta: WorldMeta | undefined, gate: WorldGate & { replaying: boolean }, memory: WorldPopupMemory, now: number): WorldPopupDecision {
  if (gate.fake || gate.replaying || worldSectionMode(meta, gate) !== 'active' || !meta) return { show: null, memory: null };
  if (meta.state === 'logged_out') {
    const l = memory.launch;
    if (l === 'never') return { show: null, memory: null };
    if (l && (l.shown >= LAUNCH_MAX_SHOWS || now - l.last < LAUNCH_RETURN_MS)) return { show: null, memory: null };
    return { show: 'launch', memory: { ...memory, launch: { shown: (l?.shown ?? 0) + 1, last: now } } };
  }
  // 有账号（等待中或已放行）时，发布弹窗永不再现。
  const base: WorldPopupMemory = memory.launch === 'never' ? memory : { ...memory, launch: 'never' };
  const changed = base !== memory;
  if (meta.state === 'waiting' && !memory.waitlistSeen) return { show: 'waitlist', memory: { ...base, waitlistSeen: true } };
  if (meta.state === 'approved' && !memory.approvedSeen && !hasCharacter(meta)) return { show: 'approved', memory: { ...base, approvedSeen: true } };
  return { show: null, memory: changed ? base : null };
}

// ------------------------------------------------------------------ 区块状态机

export type WorldScreen =
  // 没有账号（state 'logged_out'）
  | 'welcome'
  | 'register'
  | 'login'
  | 'verify'
  | 'forgot'
  | 'reset'
  // 有账号（'waiting' 或 'approved'）
  | 'home'
  | 'character'
  | 'visibility'
  | 'devices'
  // 「账号与数据」（阶段 6）：不活跃提醒、下载数据和删除账号
  | 'account'
  // 已屏蔽（阶段 5）：你屏蔽了谁，用于解除屏蔽
  | 'blocked';

/** 操作后区块顶部的短提示（下次导航时消失）。 */
export type WorldFlash = 'code_sent' | 'code_resent' | 'password_changed' | 'signed_out' | 'character_saved' | 'device_revoked';

export interface WorldUi {
  /** 按最后一次 GET /api/world/status 得到的账号状态（在此之前用 snapshot 的）。 */
  server: WorldServerState | null;
  screen: WorldScreen;
  /** 输入的邮箱：从注册带到验证码，从「忘记密码」带到新密码和登录。 */
  email: string;
  /** 注册时输入的玩家名：从验证码界面返回时仍然填好。 */
  name: string;
  flash: WorldFlash | null;
}

export type WorldUiEvent =
  | { type: 'server'; state: WorldServerState }
  | { type: 'go'; screen: WorldScreen }
  /** 注册已接受（玩家名已预留）或邮箱登录尚未确认：验证码已发到邮箱。 */
  | { type: 'code_sent'; email: string; name?: string }
  /** 「忘记密码」：新密码的验证码已发到邮箱。 */
  | { type: 'reset_code_sent'; email: string }
  | { type: 'password_changed' }
  /** 已登录（验证码确认或登录完成）：登录界面的提示不再适用。 */
  | { type: 'signed_in' }
  | { type: 'flash'; flash: WorldFlash };

const SIGNED_OUT: readonly WorldScreen[] = ['welcome', 'register', 'login', 'verify', 'forgot', 'reset'];
const SIGNED_IN: readonly WorldScreen[] = ['home', 'character', 'visibility', 'devices', 'account', 'blocked'];

/** 每种账号状态下可用的界面（第一个是登录界面）。 */
export function screensFor(state: WorldServerState): readonly WorldScreen[] {
  if (state === 'waiting' || state === 'approved') return SIGNED_IN;
  if (state === 'logged_out') return SIGNED_OUT;
  return [];
}

export function initialWorldUi(): WorldUi {
  return { server: null, screen: 'welcome', email: '', name: '', flash: null };
}

/** 该界面在当前账号状态下仍然有效吗？否则回到登录界面（例如退出账号 → 欢迎页）。 */
function fit(s: WorldUi): WorldUi {
  if (!s.server) return s;
  const allowed = screensFor(s.server);
  if (!allowed.length || allowed.includes(s.screen)) return s;
  return { ...s, screen: allowed[0] };
}

export function worldReduce(s: WorldUi, e: WorldUiEvent): WorldUi {
  switch (e.type) {
    case 'server':
      return fit({ ...s, server: e.state });
    case 'go':
      return fit({ ...s, screen: e.screen, flash: null });
    case 'code_sent':
      return fit({ ...s, screen: 'verify', email: e.email, name: e.name ?? s.name, flash: 'code_sent' });
    case 'reset_code_sent':
      return fit({ ...s, screen: 'reset', email: e.email, flash: 'code_sent' });
    case 'password_changed':
      return fit({ ...s, screen: 'login', flash: 'password_changed' });
    case 'signed_in':
      return { ...s, flash: null };
    case 'flash':
      return { ...s, flash: e.flash };
  }
}

// ------------------------------------------------------------------ 邮箱、验证码与密码

export function normalizeEmail(raw: string): string {
  return raw.normalize('NFC').trim();
}

export function emailLooksValid(raw: string): boolean {
  const e = normalizeEmail(raw);
  return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
}

/** 邮件验证码：只取输入或粘贴内容中的数字（"123 456" 有效）。 */
export function normalizeCode(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 6);
}

export function codeLooksValid(raw: string): boolean {
  return /^\d{6}$/.test(normalizeCode(raw));
}

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

export type PasswordProblem = 'short' | 'long' | 'email' | 'repeated';

/**
 * 无需服务器即可检查的密码规则：12 到 128 个字符（NFC 形式）、不同于邮箱，且
 * 不能只是重复（"aaaaaaaaaaaa"、"abcabcabcabc"）。泄漏密码列表由服务器检查。
 */
export function passwordProblem(password: string, email = ''): PasswordProblem | null {
  const p = password.normalize('NFC');
  const n = [...p].length;
  if (n < PASSWORD_MIN) return 'short';
  if (n > PASSWORD_MAX) return 'long';
  const mail = normalizeEmail(email).toLowerCase();
  const lower = p.toLowerCase();
  if (mail && (lower === mail || lower === mail.split('@')[0])) return 'email';
  if (/^(.+?)\1+$/su.test(p)) return 'repeated';
  return null;
}

export function passwordProblemText(p: PasswordProblem): string {
  switch (p) {
    case 'short':
      return tr('A senha precisa ter pelo menos 12 caracteres.');
    case 'long':
      return tr('A senha pode ter no máximo 128 caracteres.');
    case 'email':
      return tr('A senha não pode ser o seu e-mail.');
    case 'repeated':
      return tr('A senha não pode ser só uma repetição (como "aaaaaaaaaaaa").');
  }
}

// ------------------------------------------------------------------ 玩家名

// 规则与唯一性键：shared/world/names-rules.ts（与世界服务器相同，只是没有只有它才有的
// 屏蔽词列表）。这里只有每种原因的文案。

export function nameProblemText(p: PlayerNameProblem): string {
  switch (p) {
    case 'type':
    case 'length':
      return tr('O nome precisa ter de 3 a 20 caracteres.');
    case 'invisible':
      return tr('Tire do nome os caracteres invisíveis e os espaços especiais.');
    case 'chars':
      return tr('Use só letras, números, espaço, _ - e . no nome.');
    case 'scripts':
      return tr('Use letras de um só alfabeto no nome.');
    case 'no_letter':
      return tr('O nome precisa ter pelo menos uma letra.');
    case 'reserved':
      return tr('Este nome é reservado. Escolha outro.');
  }
}

// ------------------------------------------------------------------ 特征

// id、标签、互斥的组合以及选择的校验：shared/world/traits.ts（与服务器相同）。

/**
 * 在当前已选的基础上能否再勾选特征 `t`？已选的总是可以（用于取消勾选）；其他的在已选满 3 个
 * 或与其中之一互斥时不行（`with` 指出是哪个）。
 */
export function traitBlock(selected: readonly TraitId[], t: TraitId): { reason: 'full' } | { reason: 'clash'; with: TraitId } | null {
  if (selected.includes(t)) return null;
  const clash = selected.find((s) => traitsClash(s, t));
  if (clash) return { reason: 'clash', with: clash };
  if (selected.length >= PLAYER_TRAITS.max) return { reason: 'full' };
  return null;
}

/** 勾选或取消勾选（特征被禁用时无效果）。 */
export function toggleTrait(selected: readonly TraitId[], t: TraitId): TraitId[] {
  if (selected.includes(t)) return selected.filter((s) => s !== t);
  return traitBlock(selected, t) ? [...selected] : [...selected, t];
}

/** 2 或 3 个已知特征，不重复且没有互斥组合（parsePlayerTraits，与服务器规则一致）。 */
export function traitsValid(traits: readonly unknown[]): traits is TraitId[] {
  return parsePlayerTraits(traits) !== null;
}

// ------------------------------------------------------------------ 角色

/** 草稿的固定种子：玩家没有种子（以完整的 `parts` 为准），所以它只提供起点。 */
export const PLAYER_DRAFT_SEED = 0x5eed;

/**
 * 外观的全部部件（PART_KEYS 中的 13 个）。世界中的角色不带种子：部分 `parts` 会在每个
 * 绘制它的地方以不同方式补齐。
 */
export function fullParts(a: Appearance): AppearanceParts {
  const full: Record<string, string> = {};
  for (const k of PART_KEYS) {
    const v = k === 'facialHair' ? (a.facialHair ?? 'none') : k === 'bottomStyle' ? (a.bottomStyle ?? 'pants') : a[k];
    full[k] = v;
  }
  return full as AppearanceParts;
}

/** 编辑器的初始外观：已保存角色的（部件覆盖在固定种子之上）或随机生成。 */
export function draftAppearance(look: 'f' | 'm', parts?: AppearanceParts, seed = PLAYER_DRAFT_SEED): Appearance {
  return appearanceFromSeed(seed, { look, parts });
}

export type CharacterProblem = { field: 'name'; problem: PlayerNameProblem } | { field: 'traits' } | { field: 'intro' };

/** 保存角色还缺什么（第一个问题），没有则为 null。 */
export function characterProblem(d: { name: string; traits: readonly TraitId[]; intro: string | null }): CharacterProblem | null {
  const name = parsePlayerName(d.name);
  if (!name.ok) return { field: 'name', problem: name.problem };
  if (!traitsValid(d.traits)) return { field: 'traits' };
  if (!d.intro || !isIntroId(d.intro)) return { field: 'intro' };
  return null;
}

// ------------------------------------------------------------------ 可见性

export const DEFAULT_VISIBILITY: Readonly<WorldVisibility> = {
  mode: 'live',
  closed: false,
  hideCountry: false,
  tokensVisible: true,
  leaderboard: false,
  compactions: false,
  knocks: false,
};

/** 可见性界面的开关（不活跃提醒在「账号与数据」中）。 */
export type VisibilitySwitch = Exclude<keyof WorldVisibility, 'mode' | 'notifyInactivity'>;

/** 开关在界面上的顺序。 */
export const VISIBILITY_SWITCHES: readonly VisibilitySwitch[] = ['closed', 'hideCountry', 'tokensVisible', 'leaderboard', 'compactions', 'knocks'];

// ------------------------------------------------------------------ 账号与数据（阶段 6）

/** 是否开启因不活跃而撤下大楼之前的邮件提醒？没有相关信息时按账号默认：开启。 */
export function notifyInactivityOn(v: Pick<WorldVisibility, 'notifyInactivity'> | undefined): boolean {
  return v?.notifyInactivity !== false;
}

/** 「下载我的数据」的文件名（与 GET /api/world/export 的附件相同）。 */
export const EXPORT_FILENAME = 'officecrew-world-dados.json';

/** 申诉（账号被暂停或封禁、大楼「未验证」）以及关于数据的请求发往哪里。 */
export const APPEAL_EMAIL = 'privacidade@officecrew.com';

/** 申诉的固定主题（用葡萄牙语：这是受理方信箱的过滤条件），知道账号 id 时一并附上。 */
export const APPEAL_SUBJECT = 'Recurso OfficeCrew World';

/** 「通过邮件申诉」链接：指向 APPEAL_EMAIL 的 mailto，带主题以及（若有）账号 id。 */
export function appealMailto(accountId?: string): string {
  const id = accountId && /^[A-Za-z0-9_-]{1,64}$/.test(accountId) ? accountId : '';
  return `mailto:${APPEAL_EMAIL}?subject=${encodeURIComponent(id ? `${APPEAL_SUBJECT} ${id}` : APPEAL_SUBJECT)}`;
}

/** 被标记为「未验证」的大楼徽标（WorldBuildingPublic.unverified），用于城市中的卡片。 */
export function unverifiedLabel(): string {
  return tr('Não verificado');
}

/** 该徽标的含义，给在城市里看到大楼的人（卡片上徽标的提示）。 */
export function unverifiedHint(): string {
  return tr('Os números deste prédio pareceram fora do normal e estão em revisão; enquanto isso, ele fica fora de placares e destaques.');
}

// ------------------------------------------------------------------ 错误

/** 界面当时在做什么：同一个代码（"invalid"）在不同操作中含义不同。 */
export type WorldAction =
  | 'status'
  | 'register'
  | 'verify'
  | 'login'
  | 'logout'
  | 'resend'
  | 'forgot'
  | 'reset'
  | 'character'
  | 'visibility'
  | 'devices'
  | 'revoke'
  | 'pause'
  | 'resume'
  | 'join'
  | 'leave'
  | 'sent'
  | 'theme'
  /** 世界场景的一条命令（POST /api/world/cmd）被本地服务器拒绝。 */
  | 'scene'
  /** 「下载我的数据」（GET /api/world/export）。 */
  | 'export'
  /** 「删除账号」（请求验证码或确认）。 */
  | 'delete'
  /** 不活跃提醒（PUT /api/world/visibility）。 */
  | 'inactivity'
  /** 阶段 5：「离开期间发生了什么」已查看，以及解除屏蔽。 */
  | 'summary'
  | 'unblock';

/**
 * 错误的文案（服务器返回的英文 `message` 从不显示）。switch 覆盖所有 WorldErrorCode（
 * 编译器会要求为每个新代码提供文案）；这个版本不认识的代码使用通用文案。
 */
export function worldErrorText(raw: WorldErrorCode | string, action: WorldAction): string {
  const code: WorldErrorCode = isWorldKnownErrorCode(raw) || raw === 'offline' || raw === 'forbidden' ? raw : 'unknown';
  switch (code) {
    case 'invalid_code':
      return tr('Código errado ou vencido. Confira o e-mail ou peça outro código.');
    case 'invalid_credentials':
      return tr('E-mail ou senha não conferem.');
    case 'email_not_verified':
      return tr('Falta confirmar o e-mail: mandamos um código novo.');
    case 'banned':
      return tr('Esta conta foi banida do OfficeCrew World. Para recorrer, responda ao e-mail do banimento.');
    case 'suspended':
      return tr('Esta conta está suspensa no OfficeCrew World por enquanto.');
    case 'unauthorized':
    case 'not_logged_in':
    case 'session_expired':
      return tr('A sessão do OfficeCrew World neste computador terminou. Entre de novo.');
    case 'name_taken':
      return tr('Este nome já está em uso no mundo. Escolha outro.');
    case 'name_invalid':
      return tr('Nome inválido: de 3 a 20 caracteres, com letras de um só alfabeto, números, espaço, _ - e .');
    case 'name_blocked':
      return tr('Este nome não é permitido. Escolha outro.');
    case 'name_cooldown':
      return tr('O nome só pode ser trocado uma vez a cada 30 dias.');
    case 'password_invalid':
      return tr('A senha precisa ter de 12 a 128 caracteres.');
    case 'password_weak':
      return tr('Senha fraca: não use o e-mail, o nome de jogador nem só repetição.');
    case 'password_pwned':
      return tr('Esta senha aparece em vazamentos de dados conhecidos. Escolha outra.');
    case 'invalid_email':
      return tr('E-mail inválido. Confira o endereço.');
    case 'altcha_required':
    case 'altcha_invalid':
    case 'altcha_failed':
      return tr('A verificação anti-robô não passou. Tente de novo em instantes.');
    case 'device_limit':
      return tr('Esta conta já tem 3 computadores; revogue um em Dispositivos.');
    case 'no_player':
      return tr('Crie o personagem primeiro.');
    case 'unavailable':
      return tr('O OfficeCrew World está em manutenção. Tente de novo mais tarde.');
    case 'maintenance':
      return tr('O mundo está em manutenção; tentamos de novo em instantes.');
    case 'not_found':
      return action === 'revoke' ? tr('Este dispositivo não está mais na conta.') : tr('O servidor do OfficeCrew World não encontrou o que foi pedido.');
    case 'invalid_json':
    case 'too_large':
    case 'unsupported_media_type':
    case 'method_not_allowed':
      return tr('O pedido saiu num formato que o servidor não aceita. Atualize o OfficeCrew e tente de novo.');
    case 'not_configured':
      return tr('O OfficeCrew World não está ligado neste OfficeCrew (OFFICECREW_WORLD_URL recusada; veja o log do servidor).');
    case 'rate_limited':
      return action === 'export'
        ? tr('Dá para baixar os dados uma vez por dia. Tente de novo amanhã.')
        : tr('Muitas tentativas seguidas. Espere alguns minutos e tente de novo.');
    case 'network':
    case 'world_unreachable':
    case 'world_timeout':
      return tr('O servidor do OfficeCrew World não respondeu. Tente de novo em instantes.');
    case 'world_bad_response':
      return tr('O servidor do OfficeCrew World respondeu algo inesperado. Tente de novo em instantes.');
    case 'account_deleted':
      return tr('A conta do OfficeCrew World foi excluída. O prédio e o perfil saíram do mundo na hora; o resto é apagado do banco em 7 dias e dos backups em até 30.');
    case 'storage_failed':
      return tr('Não deu para gravar a sessão neste computador: ela vale só até o OfficeCrew reiniciar.');
    case 'too_many_streams':
      return tr('A cidade já está aberta em outras abas do OfficeCrew. Feche uma delas para abrir aqui.');
    case 'no_stream':
      return tr('A cena Mundo perdeu a conexão com o OfficeCrew. Abra a cidade de novo.');
    case 'not_connected':
      if (action === 'unblock') return tr('Sem conexão com o OfficeCrew World agora: desbloquear precisa do prédio aceso ou da cidade aberta.');
      return tr('Sem conexão com o OfficeCrew World agora; o OfficeCrew tenta de novo sozinho.');
    case 'offline':
      return tr('Sem conexão com o OfficeCrew.');
    case 'forbidden':
    case 'local_only':
      return tr('A conta do World só pode ser mexida pelo próprio computador, com o OfficeCrew aberto em localhost.');
    case 'terminal_off':
      return tr('A conta do World só pode ser mexida com o OfficeCrew acessível apenas pelo próprio computador (acesso local, bind 127.0.0.1).');
    case 'invalid':
      switch (action) {
        case 'register':
        case 'reset':
          return tr('O servidor recusou o e-mail ou a senha. A senha precisa ter de 12 a 128 caracteres e não pode estar numa lista de senhas vazadas.');
        case 'character':
          return tr('O servidor recusou o personagem. Confira o nome, os traços (2 ou 3) e a frase de apresentação.');
        case 'visibility':
        case 'inactivity':
          return tr('O servidor recusou as opções de visibilidade.');
        default:
          return tr('O servidor recusou o pedido. Confira os dados e tente de novo.');
      }
    case 'internal':
      return tr('O servidor do mundo teve um erro; tente de novo.');
    case 'world_error':
    case 'unknown':
      return tr('Algo deu errado. Tente de novo em instantes.');
  }
}

// ------------------------------------------------------------------ 世界中的大楼（阶段 2）

/**
 * 「你的大楼」卡片的状态（账号已通过）。没有角色时大楼不进入世界；「不在世界里」（
 * 「退出世界」）和暂停优先于连接状态（两者都不上报任何数据包）；其次是世界服务器要求的
 * 停止（`stopped`，带原因）；连接未建立时，OfficeCrew 正在连接或重试。
 */
export type BuildingState = 'connected' | 'reconnecting' | 'paused' | 'stopped' | 'left' | 'no_player';

export function buildingState(b: WorldBuildingStatus | undefined, hasPlayer: boolean): BuildingState {
  if (!hasPlayer) return 'no_player';
  if (b?.left) return 'left';
  if (b?.paused) return 'paused';
  if (b?.stopped) return 'stopped';
  return b?.connected ? 'connected' : 'reconnecting';
}

/** 世界服务器停下大楼时（`goodbye`）卡片按原因显示的文案。 */
export function buildingStopView(reason: WorldBuildingStop): { label: string; desc: string; toggle: BuildingView['toggle'] } {
  switch (reason) {
    case 'update':
      return { label: tr('Atualize o OfficeCrew'), desc: tr('Esta versão do OfficeCrew não entra mais no mundo. Atualize para o prédio voltar a acender.'), toggle: null };
    case 'other-device':
      return {
        label: tr('Conectado em outro computador'),
        desc: tr('A sua conta conectou o prédio em outro computador, e este parou de enviar.'),
        toggle: { action: 'resume', text: tr('Trazer para este computador'), hint: tr('O prédio volta a subir daqui, e o outro computador para de enviar.') },
      };
    case 'banned':
      return { label: tr('Conta banida'), desc: tr('O OfficeCrew World baniu esta conta: o prédio saiu do mundo e nada mais sai deste computador.'), toggle: null };
    case 'suspended':
      return {
        label: tr('Conta suspensa'),
        desc: tr('Esta conta está suspensa no OfficeCrew World: o prédio fica apagado e nada sai deste computador.'),
        toggle: { action: 'resume', text: tr('Tentar de novo'), hint: tr('Se a suspensão já acabou, o prédio volta a acender.') },
      };
    case 'waiting':
      return { label: tr('Na lista de espera'), desc: tr('A conta voltou para a lista de espera: o prédio sai do mundo até o acesso ser liberado de novo.'), toggle: null };
    case 'no_player':
      return { label: tr('Sem personagem'), desc: tr('O mundo não encontrou o seu personagem: crie de novo para o prédio voltar.'), toggle: null };
    case 'unauthorized':
      return { label: tr('Entre de novo'), desc: tr('O servidor do mundo não reconheceu este computador: entre de novo na conta.'), toggle: null };
    case 'deleted':
      return { label: tr('Conta excluída'), desc: tr('A conta do OfficeCrew World foi excluída: o prédio e o perfil saíram do mundo e nada mais sai deste computador.'), toggle: null };
  }
}

/**
 * 世界服务器拒绝上报的原因（`uplink.ack {error}`，协议中的 UPLINK_ACK_ERRORS）；这个
 * 版本不认识的代码会以 `internal` 到达（net/world.ts），列表之外的则变成通用原因。
 */
export const UPLINK_REJECT_CODES = UPLINK_ACK_ERRORS;

/** 世界为何拒绝这次上报，用一句话说明。 */
export function uplinkRejectText(code: string | undefined): string {
  switch (code) {
    case 'schema':
      return tr('O pacote saiu fora do formato do protocolo. Atualize o OfficeCrew.');
    case 'limits':
      return tr('O escritório passou dos limites do mundo (64 andares, 64 agentes por andar, 256 agentes ou 64 KB).');
    case 'name_pool':
      return tr('Um nome de personagem não está na lista de nomes do mundo.');
    case 'parts':
      return tr('Uma peça de aparência está fora das paletas do editor.');
    case 'ids':
      return tr('Um código de andar ou de agente está fora do formato.');
    case 'rate':
      return tr('Remessas demais em pouco tempo (o limite é 12 por minuto). A próxima vai normalmente.');
    case 'internal':
      return tr('Um erro no servidor do mundo. A próxima remessa tenta de novo.');
    case 'left':
      return tr('A conta saiu do mundo (por este ou por outro computador): nada mais sai até você voltar ao mundo.');
    case 'implausible':
      return tr('O pacote contradiz o anterior de um jeito que o OfficeCrew não produz: o mundo o descartou, e o prédio fica com o último aceito. As próximas remessas vão normalmente.');
    default:
      return tr('Um motivo que esta versão do OfficeCrew não conhece.');
  }
}

export interface BuildingView {
  state: BuildingState;
  /** 状态的徽标（「已连接」「已暂停」……）。 */
  label: string;
  /** 该状态的含义，一到两句话。 */
  desc: string;
  /** "2 andares"、"3 agentes"、"Última remessa: há 12 s"（没有角色时为空）。 */
  stats: string[];
  /** 上次上报被拒的原因（null：已接受或还没有响应）。 */
  rejected: string | null;
  /** 暂停按钮的文本及其说明（null：没有按钮）。 */
  toggle: { action: 'pause' | 'resume' | 'join'; text: string; hint: string } | null;
  /** 是否显示「退出世界」（世界中有大楼可以撤出）。 */
  leave: boolean;
  /** 大楼被标记为「未验证」（给主人的含义说明），或 null。 */
  unverified: string | null;
  /** 「通过邮件申诉」（账号被暂停或封禁）或「通过邮件提出异议」（未验证），或 null。 */
  appeal: { text: string; hint: string } | null;
}

/** 卡片除大楼之外还知道的事：世界维护（最后一次 /v1/me 返回 503 `maintenance`）。 */
export interface BuildingViewOptions {
  maintenance?: boolean;
}

/** 「通过邮件申诉」，旁边带说明。 */
function appealFor(kind: 'appeal' | 'contest'): { text: string; hint: string } {
  return kind === 'appeal'
    ? { text: tr('Recorrer por e-mail'), hint: tr('Abre um e-mail para {0}: conte o que aconteceu, e uma pessoa revê o caso.', [APPEAL_EMAIL]) }
    : { text: tr('Contestar por e-mail'), hint: tr('Abre um e-mail para {0}: se for engano, uma pessoa revê os números e tira o selo.', [APPEAL_EMAIL]) };
}

/** 葡语文案示例："1 byte"（1 字节）、"1.174 bytes"（1174 字节）。 */
export function bytesText(n: number): string {
  return n === 1 ? tr('1 byte') : tr('{0} bytes', [formatInt(n)]);
}

/** 葡语文案示例："1 andar"（1 层）、"3 andares"（3 层）。 */
export function floorsText(n: number): string {
  return n === 1 ? tr('1 andar') : tr('{0} andares', [formatInt(n)]);
}

/** 葡语文案示例："1 agente"（1 个智能体）、"3 agentes"（3 个智能体）。 */
export function agentsText(n: number): string {
  return n === 1 ? tr('1 agente') : tr('{0} agentes', [formatInt(n)]);
}

/** 葡语文案示例："1 visitante agora"（当前 1 位访客）、"3 visitantes agora"（当前 3 位访客）。 */
export function visitorsText(n: number): string {
  return n === 1 ? tr('1 visitante agora') : tr('{0} visitantes agora', [formatInt(n)]);
}

/**
 * 「有人进入了你的大楼」提示：每次连接一次，当访客计数（meta.world.building
 * .visitors）从零变为非零时。没有计数时（连接断开、已关闭来访），提示重新置位。这个页面
 * 看到的第一个计数不提示（那次访问在打开页面之前就已存在）。
 */
export interface VisitorAlertState {
  /** 这个页面已经看到过一次计数（或没有计数）。 */
  started: boolean;
  /** 最后一次计数（undefined：没有计数）。 */
  last: number | undefined;
  /** 本次连接中已经提示过。 */
  notified: boolean;
}

export const VISITOR_ALERT_START: VisitorAlertState = { started: false, last: undefined, notified: false };

export function nextVisitorAlert(s: VisitorAlertState, visitors: number | undefined, enabled: boolean): { state: VisitorAlertState; notify: boolean } {
  const n = typeof visitors === 'number' && visitors > 0 ? visitors : visitors === 0 ? 0 : undefined;
  if (!s.started) return { state: { started: true, last: n, notified: n !== undefined && n > 0 }, notify: false };
  if (n === undefined) return { state: { started: true, last: undefined, notified: false }, notify: false };
  const arrived = n > 0 && (s.last ?? 0) === 0;
  const notify = arrived && !s.notified && enabled;
  return { state: { started: true, last: n, notified: s.notified || arrived }, notify };
}

/** 「你的大楼」卡片显示的全部内容，不含 DOM。 */
export function buildingView(b: WorldBuildingStatus | undefined, hasPlayer: boolean, now: number, opts: BuildingViewOptions = {}): BuildingView {
  const v = buildingViewBase(b, hasPlayer, now, opts);
  // 被暂停或封禁：邮件申诉。未验证（且大楼仍在世界中）：徽标和异议入口。
  if (v.state === 'stopped' && (b?.stopped === 'banned' || b?.stopped === 'suspended')) return { ...v, appeal: appealFor('appeal') };
  if (b?.unverified && v.state !== 'stopped' && v.state !== 'left' && v.state !== 'no_player') {
    return {
      ...v,
      unverified: tr('O mundo marcou o seu prédio como "não verificado": os números pareceram fora do normal e estão em revisão. Ele continua no mundo, mas fora de placares e destaques.'),
      appeal: appealFor('contest'),
    };
  }
  return v;
}

function buildingViewBase(b: WorldBuildingStatus | undefined, hasPlayer: boolean, now: number, opts: BuildingViewOptions): BuildingView {
  const state = buildingState(b, hasPlayer);
  const extra = { unverified: null, appeal: null };
  const floors = b?.floors ?? 0;
  const agents = b?.agents ?? 0;
  const stats =
    state === 'no_player' || state === 'left'
      ? []
      : [
          floorsText(floors),
          agentsText(agents),
          b?.lastUplinkAt ? tr('Última remessa: {0}', [relativeTime(b.lastUplinkAt, now)]) : tr('Nenhuma remessa ainda'),
          ...(b?.visitors ? [`👀 ${visitorsText(b.visitors)}`] : []),
        ];
  const live = state === 'connected' || state === 'reconnecting' || state === 'paused';
  const rejected = live && b?.lastAck?.ok === false ? uplinkRejectText(b.lastAck.error) : null;
  const later = tr('Pausado por 30 dias, o prédio some do mapa e, 30 dias depois, é retirado; retomar antes disso traz de volta, no mesmo lote.');
  switch (state) {
    case 'no_player':
      return { state, label: tr('Sem personagem'), desc: tr('Crie o seu personagem: o prédio entra no mundo junto com ele.'), stats, rejected, toggle: null, leave: false, ...extra };
    case 'left':
      return {
        state,
        label: tr('Fora do mundo'),
        desc: tr('Você saiu do mundo: o prédio foi retirado e o lote, liberado. Dá para andar pela cidade; nada do escritório sai deste computador.'),
        stats,
        rejected: null,
        toggle: { action: 'join', text: tr('Voltar ao mundo'), hint: tr('Voltar cria um prédio novo, em outro lote; a conta e o personagem são os mesmos.') },
        leave: false,
        ...extra,
      };
    case 'stopped': {
      const reason = b!.stopped!;
      const v = buildingStopView(reason);
      return { state, ...v, stats, rejected, leave: reason === 'update' || reason === 'other-device' || reason === 'suspended', ...extra };
    }
    case 'paused':
      return {
        state,
        label: tr('Pausado'),
        desc: tr('Pausado: seu prédio está apagado, mas você pode andar pela cidade. Nada do escritório sai deste computador.'),
        stats,
        rejected,
        toggle: { action: 'resume', text: tr('Retomar'), hint: `${tr('Retomar volta a enviar e acende o prédio.')} ${later}` },
        leave: true,
        ...extra,
      };
    case 'connected':
    case 'reconnecting': {
      const connected = state === 'connected';
      const first = !b?.lastUplinkAt;
      // 无连接且世界在维护（503 `maintenance`）：OfficeCrew 会等待后重试。
      const maintenance = !connected && !!opts.maintenance;
      return {
        state,
        label: connected ? tr('Conectado') : maintenance ? tr('Em manutenção') : first ? tr('Conectando…') : tr('Reconectando…'),
        desc: connected
          ? tr('Aceso no mundo: um andar por sala aberta e cada personagem no status de agora. Os tokens, se você deixar, aparecem só em faixas, no medidor da fachada.')
          : maintenance
            ? tr('O mundo está em manutenção; tentamos de novo em instantes.')
            : first
              ? tr('O prédio acende com a primeira remessa.')
              : tr('Sem conexão com o mundo agora: o OfficeCrew tenta de novo sozinho. Com 2 minutos sem notícias, o prédio apaga.'),
        stats,
        rejected,
        toggle: { action: 'pause', text: tr('Pausar'), hint: `${tr('Pausar interrompe o envio na hora e apaga o prédio no mundo.')} ${later}` },
        leave: true,
        ...extra,
      };
    }
  }
}

/** 暂停与退出世界的区别（PLANO.md 第 2.6 节），显示在「退出世界」按钮旁。 */
export function leaveHint(): string {
  return tr(
    'Pausar apaga o prédio e guarda o lote: retomar traz de volta, no mesmo lugar. Sair do mundo retira o prédio na hora e libera o lote; a conta e o personagem continuam, e voltar depois cria um prédio novo, em outro lote.',
  );
}

export type AckKind = 'accepted' | 'rejected' | 'pending';

/**
 * 世界对一次上报的响应，用于「查看已发送内容」窗口。接受时带上世界计数的字节数（数据包
 * 完整到达时等于发送的 `sentBytes`）。
 */
export function ackView(ack: WorldLastUplink['ack'], sentBytes?: number): { kind: AckKind; label: string; reason: string | null } {
  if (!ack) return { kind: 'pending', label: tr('Sem resposta do mundo ainda.'), reason: null };
  if (ack.ok) {
    const reason =
      ack.bytes === undefined ? null : ack.bytes === sentBytes ? tr('O mundo recebeu os mesmos {0}.', [bytesText(ack.bytes)]) : tr('O mundo contou {0}.', [bytesText(ack.bytes)]);
    return { kind: 'accepted', label: tr('Aceita pelo mundo.'), reason };
  }
  return { kind: 'rejected', label: tr('Recusada pelo mundo.'), reason: uplinkRejectText(ack.error) };
}

/** 窗口显示的数据包：与发到网络上的同一对象，只加了缩进（2 个空格）。 */
export function prettyUplink(uplink: WorldUplink): string {
  return JSON.stringify(uplink, null, 2);
}

/**
 * 「外观 › 办公区主题」的选择是否也发送到大楼（PUT /api/world/theme）？仅在 World 开启、
 * 账号已通过，且页面所在环境可以操作账号时（该路由仅限本地）。
 */
export function themeGoesToWorld(meta: WorldMeta | undefined, gate: WorldGate): boolean {
  return worldSectionMode(meta, gate) === 'active' && meta?.state === 'approved';
}

export type WorldChipState = 'live' | 'paused' | 'reconnecting' | 'stopped';

/**
 * 顶栏 chip（「🏙️ 在世界里」/「⏸ 已暂停」/「⚠️ 已停止」）：仅在 `meta.world.building`（账号已通过）时显示，
 * 且绝不通过手机端口。不在世界里时不显示。被世界服务器停下时显示「已停止」（原因在卡片里）。
 * 无连接时，只有大楼已上报过某些内容才显示（在此之前它不在世界里）。
 */
export function worldChipState(meta: WorldMeta | undefined, gate: WorldGate): WorldChipState | null {
  const b = meta?.building;
  if (!b || b.left || meta.state !== 'approved' || worldSectionMode(meta, gate) === 'hidden') return null;
  if (b.paused) return 'paused';
  if (b.stopped) return 'stopped';
  if (b.connected) return 'live';
  return b.lastUplinkAt ? 'reconnecting' : null;
}
