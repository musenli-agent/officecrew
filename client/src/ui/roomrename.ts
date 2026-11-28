// 重命名房间（在侧边列表或办公区中右键房间）：在点击处附近出现一个浮动输入框。
// 名称保存在服务器（POST /api/rooms/rename，model/room-aliases.ts），对所有标签页生效；留空则恢复
// 文件夹名。Enter 保存，Esc 取消，点击外部也保存。房间抽屉里名字旁边也有一个铅笔图标。
import { isDemoId } from '../../../shared/timeline';
import type { UiContext } from './context';
import { h, setText } from './dom';
import { access } from '../net/access';
import { tr } from '../../../shared/i18n';

const NAME_MAX = 40;

/**
 * 能否从这里重命名这个房间？服务器会拒绝演示房间、不是通过本机打开 OfficeCrew 的请求，
 * 以及暴露在网络上（没有终端锁）的 OfficeCrew；mock 模式和 timelapse 中没有服务器可写。
 */
export function canRenameRoom(ctx: UiContext, roomId: string): boolean {
  return (
    !!ctx.renameRoom &&
    !isDemoId(roomId) &&
    !ctx.store.mock &&
    !ctx.store.replaying &&
    !!ctx.store.snapshot?.meta.terminal &&
    access().local
  );
}

async function renameRequest(id: string, name: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch('/api/rooms/rename', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, name }) });
  } catch {
    throw new Error(tr('o OfficeCrew não respondeu'));
  }
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? tr('erro {0}', [res.status]));
}

export class RoomRenamer {
  readonly el: HTMLElement;
  private input: HTMLInputElement;
  private hint: HTMLElement;
  private roomId: string | null = null;
  private original = '';
  private onDocDown = (e: PointerEvent) => {
    if (!this.el.contains(e.target as Node)) void this.commit();
  };

  constructor(private ctx: UiContext) {
    this.input = h('input', { class: 'ui-rename__input', type: 'text', attrs: { maxlength: NAME_MAX, 'aria-label': tr('Nome da sala'), spellcheck: 'false' } });
    this.hint = h('p', { class: 'ui-rename__hint' });
    this.el = h('div', { class: 'ui-rename', role: 'dialog', hidden: true, attrs: { 'aria-label': tr('Renomear sala') } }, h('label', { class: 'ui-rename__label', text: tr('Renomear sala') }), this.input, this.hint);
    this.input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.commit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      }
    });
    this.input.addEventListener('keyup', (e) => e.stopPropagation());
  }

  /** 为房间打开输入框，位于点附近（窗口像素坐标）。 */
  open(roomId: string, at: { x: number; y: number }): void {
    const room = this.ctx.store.room(roomId);
    if (!room) return;
    this.roomId = roomId;
    this.original = room.name;
    this.input.value = room.name;
    setText(this.hint, tr('Enter salva · Esc cancela · vazio volta a “{0}”', [room.path.split(/[\\/]/).filter(Boolean).pop() ?? room.path]));
    this.hint.classList.remove('is-error');
    this.el.hidden = false;
    const w = this.el.offsetWidth || 260;
    const hgt = this.el.offsetHeight || 80;
    this.el.style.left = `${Math.max(8, Math.min(at.x, innerWidth - w - 8))}px`;
    this.el.style.top = `${Math.max(8, Math.min(at.y, innerHeight - hgt - 8))}px`;
    this.input.focus();
    this.input.select();
    document.addEventListener('pointerdown', this.onDocDown, true);
  }

  close(): void {
    this.el.hidden = true;
    this.roomId = null;
    document.removeEventListener('pointerdown', this.onDocDown, true);
  }

  private async commit(): Promise<void> {
    const id = this.roomId;
    const name = this.input.value.trim();
    if (!id || name === this.original) return this.close();
    try {
      await renameRequest(id, name);
      if (this.roomId === id) this.close();
      this.ctx.announce(name ? tr('Sala renomeada para {0}.', [name]) : tr('A sala voltou ao nome da pasta.'));
    } catch (err) {
      // 保持打开并显示原因（例如演示房间、通过其他地址打开的 OfficeCrew）
      setText(this.hint, tr('Não deu: {0}', [(err as Error).message]));
      this.hint.classList.add('is-error');
    }
  }
}
