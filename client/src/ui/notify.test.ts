import { describe, expect, it } from 'vitest';
import { shouldShowSystemNotification } from './notify';

describe('shouldShowSystemNotification', () => {
  const on = { level: 'alert', enabled: true, permission: 'granted' as const, hidden: false, focused: true };

  it('窗口没有焦点时发系统通知', () => {
    expect(shouldShowSystemNotification({ ...on, focused: false })).toBe(true);
    expect(shouldShowSystemNotification({ ...on, hidden: true })).toBe(true);
  });

  it('人正在看办公室时不发', () => {
    expect(shouldShowSystemNotification(on)).toBe(false);
    expect(shouldShowSystemNotification({ ...on, level: 'success', focused: false })).toBe(false);
    expect(shouldShowSystemNotification({ ...on, enabled: false, focused: false })).toBe(false);
    expect(shouldShowSystemNotification({ ...on, permission: 'denied', focused: false })).toBe(false);
  });
});
