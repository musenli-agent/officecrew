// 通知（可选开启）：标签页隐藏时用浏览器 Notification 提醒，播放提示音
//（"需要你"的铃声、完成时的轻响，走界面音效台），并在有 agent 等待你时把计数写进标签页标题。
import type { Notice } from '../../../shared/types';
import type { SoundBoard } from '../audio/board';
import type { UiComponent, UiContext } from './context';
import { computeCounters } from './model';
import { tr } from '../../../shared/i18n';

const BASE_TITLE = 'OfficeCrew';

export type NotificationState = 'unsupported' | 'default' | 'granted' | 'denied';

export function notificationState(): NotificationState {
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission;
}

/** 系统通知只在窗口不在前台时发：标签页被挡住，或窗口没有焦点。人正在看办公室时只留页面内提示。 */
export function shouldShowSystemNotification(opts: {
  level: string;
  enabled: boolean;
  permission: NotificationState;
  hidden: boolean;
  focused: boolean;
}): boolean {
  return opts.level === 'alert' && opts.enabled && opts.permission === 'granted' && (opts.hidden || !opts.focused);
}

export class Notifier implements UiComponent {
  private lastTitle = '';

  constructor(
    private ctx: UiContext,
    private sounds: SoundBoard,
  ) {
    ctx.store.on('notice', (n) => this.onNotice(n));
  }

  /** 开启选项时请求通知权限。返回最终状态。 */
  async enableBrowserNotifications(): Promise<NotificationState> {
    const state = notificationState();
    if (state === 'unsupported' || state === 'denied' || state === 'granted') return state;
    try {
      return await Notification.requestPermission();
    } catch {
      return notificationState();
    }
  }

  render(): void {
    // 实时状态，timelapse 期间也一样：标签页标题提示现在谁需要你。
    const waiting = computeCounters(this.ctx.store.liveSnapshot).waiting;
    const title = waiting > 0 ? `(${waiting}) ${BASE_TITLE}` : BASE_TITLE;
    if (title !== this.lastTitle) {
      this.lastTitle = title;
      document.title = title;
    }
  }

  private onNotice(n: Notice): void {
    const prefs = this.ctx.prefs;
    // 铃声即使标签页隐藏也会响（正是它把你叫回来）；轻响只在标签页可见时播放
    if (n.level === 'alert') this.sounds.play('chime');
    else if (n.level === 'success') this.sounds.play('pop');
    if (
      shouldShowSystemNotification({
        level: n.level,
        enabled: prefs.browserNotifications,
        permission: notificationState(),
        hidden: document.hidden,
        focused: document.hasFocus(),
      })
    ) {
      try {
        const notification = new Notification(tr('OfficeCrew — 需要你处理'), {
          body: n.text,
          tag: n.agentId ?? n.id,
          icon: '/assets/brand/favicon-32.png',
        });
        notification.onclick = () => {
          window.focus();
          if (n.agentId && this.ctx.agent(n.agentId)) this.ctx.select({ type: 'agent', id: n.agentId }, { focus: true });
          notification.close();
        };
      } catch {
        // 有些浏览器只允许通过 service worker 发通知；toast 仍会显示。
      }
    }
  }
}
