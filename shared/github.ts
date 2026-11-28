// 办公室里的 GitHub：PR 打开或合并、push、CI 和 release 都会变成通知与项目房间的效果
// （庆祝或警报）。纯代码，供服务器使用（事件从 transcript 中识别，见
// server/sources/github.ts）以及演示模拟器使用。
import { maskSecrets, truncate, type MarkedDescription } from './activity';
import type { NoticeLevel, RoomEffect } from './types';
import { tr } from './i18n';

export type GitHubEventKind = 'pr_opened' | 'pr_merged' | 'push' | 'ci_failed' | 'ci_passed' | 'release';

/** 在 transcript 中看到的 GitHub 事件（或由演示模式编造）。 */
export interface GitHubEvent {
  kind: GitHubEventKind;
  /** PR 编号（打开、合并或其检查运行过）。 */
  number?: number;
  /** "owner/repo"，出现在 URL 或参数里时。 */
  repo?: string;
  /** push 或 CI 的分支。 */
  branch?: string;
  /** release 的 tag。 */
  tag?: string;
  /** CI 的 workflow 或检查名（如 "CI"、"build-test"）。 */
  workflow?: string;
  url?: string;
}

/** 由 GitHub 事件合成的活动所用的标记（Activity.tool）。 */
export const GITHUB_TOOL = 'GitHub';
/** 庆祝持续时间（PR、合并、release）。 */
export const PARTY_MS = 12_000;
/** CI 红色警报会在房间里出现 CI 通过后结束，或在这段时间后结束。 */
export const ALARM_MS = 600_000;

const MAX_TEXT = 46;
const MAX_BANNER = 30;

function clean(s: string, max: number): string {
  return truncate(maskSecrets(s.slice(0, max * 4)), max);
}

/** CI 在哪里跑的，用于文案：分支、PR 或 workflow。 */
function ciWhere(ev: GitHubEvent): string | undefined {
  if (ev.branch) return clean(ev.branch, 28);
  if (ev.number !== undefined) return `PR #${ev.number}`;
  return ev.workflow ? clean(ev.workflow, 28) : undefined;
}

/** 跑的是什么，用于活动：workflow（如果不只是 "CI"），否则是位置。 */
function ciWhat(ev: GitHubEvent): string | undefined {
  return ev.workflow && !/^ci$/i.test(ev.workflow.trim()) ? ev.workflow : ciWhere(ev);
}

/** 房间里庆祝/警报的短横幅（undefined = 该事件不影响房间，例如 push）。 */
export function bannerOf(ev: GitHubEvent): string | undefined {
  const pr = ev.number !== undefined ? `PR #${ev.number}` : 'PR';
  switch (ev.kind) {
    case 'pr_opened':
      return tr('{0} aberto!', [pr]);
    case 'pr_merged':
      return tr('{0} mergeado!', [pr]);
    case 'release':
      return ev.tag ? clean(tr('Release {0} no ar!', [ev.tag]), MAX_BANNER) : tr('Release no ar!');
    case 'ci_failed': {
      const where = ciWhere(ev);
      return clean(where ? tr('CI falhou ({0})', [where]) : tr('CI falhou'), MAX_BANNER);
    }
    case 'ci_passed':
      return tr('CI verde de novo!');
    default:
      return undefined;
  }
}

/** 通知的去重键（同一个 PR/分支被两条相邻命令看到）。 */
export function githubEventKey(ev: GitHubEvent): string {
  return `${ev.kind}:${ev.number ?? ''}:${ev.branch ?? ''}:${ev.tag ?? ''}`;
}

export interface GitHubEventText {
  /** 通知（toast）。例如："🎉 Danilo abriu o PR #12 em officecrew"。 */
  notice: string;
  level: NoticeLevel;
  /** agent 的活动（信息流和时间线），带 GITHUB_TOOL 标记。 */
  activity: MarkedDescription;
}

/** 一个事件的 PT-BR 文案：通知和活动。 */
export function describeGitHubEvent(ev: GitHubEvent, agentName: string, roomName: string): GitHubEventText {
  const pr = ev.number !== undefined ? tr('o PR #{0}', [ev.number]) : tr('um PR');
  const act = (icon: string, text: string, detail?: string, error = false): MarkedDescription => {
    const d: MarkedDescription = { kind: 'git', icon, text: clean(text, MAX_TEXT), tool: GITHUB_TOOL };
    const det = detail ?? ev.url ?? ev.repo;
    if (det) d.detail = clean(det, 300);
    if (error) d.error = true;
    return d;
  };
  switch (ev.kind) {
    case 'pr_opened':
      return { notice: tr('🎉 {0} abriu {1} em {2}', [agentName, pr, roomName]), level: 'success', activity: act('🎉', tr('Abriu {0}', [pr])) };
    case 'pr_merged':
      return { notice: tr('🎉 {0} mergeou {1} em {2}', [agentName, pr, roomName]), level: 'success', activity: act('🎉', tr('Mergeou {0}', [pr])) };
    case 'release': {
      const tag = ev.tag ? clean(ev.tag, 24) : undefined;
      return {
        notice: tr('🎉 {0} publicou {1} em {2}', [agentName, tag ? tr('a release {0}', [tag]) : tr('uma release'), roomName]),
        level: 'success',
        activity: act('🎉', tag ? tr('Publicou a release {0}', [tag]) : tr('Publicou uma release')),
      };
    }
    case 'push': {
      const branch = ev.branch ? clean(ev.branch, 28) : undefined;
      return {
        notice: tr('🚀 {0} enviou commits {1}em {2}', [agentName, branch ? tr('para {0} ', [branch]) : '', roomName]),
        level: 'info',
        activity: act('🚀', branch ? tr('Enviou commits para {0}', [branch]) : tr('Enviou commits ao GitHub')),
      };
    }
    case 'ci_failed': {
      const where = ciWhere(ev);
      const what = ciWhat(ev);
      return {
        notice: tr('🚨 CI falhou em {0}{1}', [roomName, where ? ` (${where})` : '']),
        level: 'warn',
        activity: act('🚨', what ? tr('CI falhou: {0}', [what]) : tr('CI falhou'), [ev.workflow, ev.branch, ev.url].filter(Boolean).join(' — ') || undefined, true),
      };
    }
    case 'ci_passed': {
      const where = ciWhere(ev);
      const what = ciWhat(ev);
      return {
        notice: tr('✅ CI passou em {0}{1}', [roomName, where ? ` (${where})` : '']),
        level: 'success',
        activity: act('✅', what ? tr('CI passou: {0}', [what]) : tr('CI passou'), [ev.workflow, ev.branch, ev.url].filter(Boolean).join(' — ') || undefined),
      };
    }
  }
}

// ------------------------------------------------------------------ 房间效果

interface RoomSlots {
  party?: RoomEffect;
  alarm?: RoomEffect;
}

/**
 * 房间效果的生命周期：庆祝（PR 打开/合并、release；以及清除警报的 CI 通过）持续 PARTY_MS；
 * 警报（CI 失败）持续到房间出现 CI 通过或 ALARM_MS。庆祝在持续期间盖在警报前面
 * （警报在下面依然有效）；新的 CI 失败会结束庆祝。房间离开后又在警报到期前回来，
 * 警报也跟着回来（CI 还是红的）。
 */
export class RoomEffects {
  private rooms = new Map<string, RoomSlots>();

  /** 把一个事件应用到房间；可见效果有变化时返回 true。 */
  apply(roomId: string, ev: GitHubEvent, now: number, agentId?: string): boolean {
    const slots = this.rooms.get(roomId) ?? {};
    const make = (kind: RoomEffect['kind'], text: string, ms: number): RoomEffect => {
      const fx: RoomEffect = { kind, text, at: now, until: now + ms };
      if (agentId) fx.agentId = agentId;
      return fx;
    };
    switch (ev.kind) {
      case 'pr_opened':
      case 'pr_merged':
      case 'release':
        slots.party = make('party', bannerOf(ev)!, PARTY_MS);
        break;
      case 'ci_failed':
        // 最新的失败立即生效（结束正在进行的庆祝）
        slots.alarm = make('alarm', bannerOf(ev)!, ALARM_MS);
        delete slots.party;
        break;
      case 'ci_passed':
        // CI 通过只有在清除警报时才会改变房间（此时变成庆祝）。
        if (!slots.alarm || slots.alarm.until <= now) return false;
        delete slots.alarm;
        slots.party = make('party', bannerOf(ev)!, PARTY_MS);
        break;
      default:
        return false;
    }
    this.rooms.set(roomId, slots);
    return true;
  }

  /** 房间此刻的可见效果（庆祝在警报前面），或 undefined。 */
  get(roomId: string, now: number): RoomEffect | undefined {
    const slots = this.rooms.get(roomId);
    if (!slots) return undefined;
    if (slots.party && slots.party.until > now) return slots.party;
    if (slots.alarm && slots.alarm.until > now) return slots.alarm;
    return undefined;
  }

  /** 忘掉已过期的效果；有任一被清除时返回 true（需要重新生成 snapshot）。 */
  prune(now: number): boolean {
    let changed = false;
    for (const [id, slots] of this.rooms) {
      if (slots.party && slots.party.until <= now) {
        delete slots.party;
        changed = true;
      }
      if (slots.alarm && slots.alarm.until <= now) {
        delete slots.alarm;
        changed = true;
      }
      if (!slots.party && !slots.alarm) this.rooms.delete(id);
    }
    return changed;
  }
}
