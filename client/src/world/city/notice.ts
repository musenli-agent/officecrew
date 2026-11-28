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
      return tr('Devagar: o mundo pediu um tempo entre as ações.');
    case 'not_found':
      if (place === 'door') return tr('Este prédio não está no mundo agora.');
      if (place === 'inside') return tr('O prédio saiu do mundo: você voltou para a rua.');
      return tr('Essa pessoa não está mais por perto.');
    case 'street_left':
      return tr('Você ficou um bom tempo parado e saiu da rua: ande para voltar.');
    case 'chunk_full':
      return tr('A área está cheia: só os jogadores mais perto aparecem.');
    case 'afk':
      return tr('Você ficou um tempo parado.');
    case 'server_restart':
      return tr('O OfficeCrew World vai reiniciar: a conexão cai e volta sozinha.');
    case 'left':
      return tr('Sua conta saiu do mundo: o prédio volta com "Voltar ao mundo", em Configurações.');
    case 'too_far':
      return tr('Chegue mais perto da porta para entrar.');
    case 'closed':
      return place === 'inside' ? tr('O prédio fechou a visitas: você voltou para a rua.') : tr('Este prédio está fechado a visitas.');
    case 'blocked':
      return place === 'inside' ? tr('Você não pode mais ficar neste prédio: voltou para a rua.') : tr('Você não pode entrar neste prédio.');
    case 'full':
      return tr('O prédio está lotado (20 visitantes). Tente daqui a pouco.');
    // 阶段 5（轻社交）。确认类提示（reported、blocked_ok、stamped）大多已在当时由
    // social 说过（city/social.ts 和 visit-social.ts 会把它们从这里取走）；迟到的话就变成这条提示。
    case 'daily_limit':
      return tr('Limite do dia atingido: amanhã tem mais.');
    case 'already_done':
      return tr('Você já fez isso hoje.');
    case 'reported':
      return tr('Denúncia enviada. Obrigado: a moderação vai olhar.');
    case 'blocked_ok':
      return tr('Bloqueio feito: vocês deixam de se ver.');
    case 'stamped':
      return tr('Carimbo deixado na portaria.');
    default:
      void (id satisfies never);
      return tr('Aviso do OfficeCrew World.');
  }
}
