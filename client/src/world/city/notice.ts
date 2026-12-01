// 场景中世界服务器每条提示的文字（`notice {level, text}`）：`text` 是协议 NOTICE_IDS 的
// id，在这里翻译（服务器从不发送句子）。有些 id 会根据我在哪里表达不同内容：
// 在街上、等待 `enter` 的回应（在门口）或在楼宇内部（被请出去）。
import { tr } from '../../../../shared/i18n';
import type { NoticeId } from '../../../../shared/world/protocol';

/** 提示来自哪里：街上、某个 `enter` 之后（门口）或楼宇内部。 */
export type NoticePlace = 'street' | 'door' | 'inside';

/**
 * 某条 `notice` 的文字（`text` 是协议 NOTICE_IDS 的 id，在这里翻译；未知 id 变成通用
 * 提示）。null = 不显示（只对调试者有用的 id）。协议中新增的 id 如果没有对应的 `case`
 * 则无法编译。
 */
export function noticeText(raw: NoticeId | (string & {}), place: NoticePlace = 'street'): string | null {
  const id = raw as NoticeId;
  switch (id) {
    case 'ignored':
    case 'invalid':
    case 'view_required':
      return null;
    case 'rate_limited':
      return tr('慢一点，世界要求操作之间稍作等待。');
    case 'not_found':
      if (place === 'door') return tr('此建筑当前不在世界中。');
      if (place === 'inside') return tr('建筑已离开世界，你已返回街道。');
      return tr('那个人已不在附近。');
    case 'street_left':
      return tr('你站立太久，已离开街道，移动即可返回。');
    case 'chunk_full':
      return tr('区域已满，仅显示最近的玩家。');
    case 'afk':
      return tr('你已经站了一会儿了。');
    case 'server_restart':
      return tr('OfficeCrew World 正在重启，连接将断开后自动恢复。');
    case 'left':
      return tr('账号已离开世界，可在设置中点击“返回世界”恢复建筑。');
    case 'too_far':
      return tr('请靠近门口再进入。');
    case 'closed':
      return place === 'inside' ? tr('建筑已关闭访客访问，你已返回街道。') : tr('此建筑不接待访客。');
    case 'blocked':
      return place === 'inside' ? tr('你无法继续停留在此建筑，已返回街道。') : tr('你无法进入此建筑。');
    case 'full':
      return tr('建筑已满（20 位访客），请稍后再试。');
    // 阶段 5（轻社交）。确认类提示（reported、blocked_ok、stamped）大多已在当时由
    // social 说过（city/social.ts 和 visit-social.ts 会把它们从这里取走）；迟到的话就变成这条提示。
    case 'daily_limit':
      return tr('已达每日上限，明天再来。');
    case 'already_done':
      return tr('你今天已经做过了。');
    case 'reported':
      return tr('举报已发送，谢谢，管理员会进行查看。');
    case 'blocked_ok':
      return tr('已屏蔽，双方不再互相可见。');
    case 'stamped':
      return tr('已在前台留下印章。');
    default:
      void (id satisfies never);
      return tr('来自 OfficeCrew World 的通知。');
  }
}
