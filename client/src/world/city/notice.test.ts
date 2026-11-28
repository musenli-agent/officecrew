// 场景中世界的提示：NOTICE_IDS 的每个 id 都有自己的文字（或者为空，如果只对调试者有用），而
// 本版本不认识的 id 会变成通用提示。门的那些（阶段 4）说明我在哪里：在门口或被请出去。
import { describe, expect, it } from 'vitest';
import { NOTICE_IDS } from '../../../../shared/world/protocol';
import { noticeText } from './notice';

describe('noticeText', () => {
  it('cada id do protocolo tem um texto próprio ou nenhum; um id desconhecido leva o genérico', () => {
    const generic = noticeText('id_novo');
    expect(generic).toBeTruthy();
    const texts = NOTICE_IDS.map((id) => noticeText(id));
    // 没有文字：`ignored`、`invalid` 和 `view_required`（只供调试）。
    expect(texts.filter((t) => t === null)).toHaveLength(3);
    const shown = texts.filter((t): t is string => t !== null);
    expect(new Set([...shown, generic]).size).toBe(shown.length + 1);
  });

  it('a porta (Fase 4): not_found fala do prédio na porta e dentro; closed e blocked dizem que você voltou para a rua', () => {
    expect(noticeText('not_found')).not.toBe(noticeText('not_found', 'door'));
    expect(noticeText('not_found', 'door')).not.toBe(noticeText('not_found', 'inside'));
    for (const id of ['too_far', 'closed', 'blocked', 'full'] as const) expect(noticeText(id, 'door'), id).toBeTruthy();
    expect(noticeText('closed', 'inside')).not.toBe(noticeText('closed', 'door'));
    expect(noticeText('blocked', 'inside')).not.toBe(noticeText('blocked', 'door'));
  });
});
