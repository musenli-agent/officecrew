// Windows 路径在跨平台工具里的行为：把反斜杠统一成正斜杠后再做比较/正则/分段。
import { describe, expect, it } from 'vitest';
import { hasTraversal, insideDir, isAbsolutePath, pathKey, relativePath, segments, slash } from './path-key';
import { normalizeCwd, roomDisplayNames } from './model/rooms';

describe('path-key（Windows 路径）', () => {
  it('slash 把反斜杠和盘符转成 POSIX 形式', () => {
    expect(slash('C:\\Users\\u\\proj')).toBe('C:/Users/u/proj');
    expect(slash('\\\\server\\share\\x')).toBe('//server/share/x');
  });

  it('pathKey 归一化 Windows 路径（去末尾反斜杠、统一分隔符）', () => {
    expect(pathKey('C:\\Users\\u\\proj\\')).toBe('C:/Users/u/proj');
    expect(pathKey('  C:\\Users\\u\\proj  ')).toBe('C:/Users/u/proj');
  });

  it('isAbsolutePath 同时接受盘符、UNC 和 POSIX', () => {
    expect(isAbsolutePath('C:\\Users\\u\\proj')).toBe(true);
    expect(isAbsolutePath('\\\\server\\share')).toBe(true);
    expect(isAbsolutePath('/home/u/proj')).toBe(true);
    expect(isAbsolutePath('relative\\path')).toBe(false);
  });

  it('hasTraversal 识别反斜杠形式的目录穿越', () => {
    expect(hasTraversal('C:\\Users\\u\\..\\secret.png')).toBe(true);
    expect(hasTraversal('C:\\Users\\u\\safe\\x.png')).toBe(false);
  });

  it('insideDir 用 Windows 路径也能正确判断', () => {
    expect(insideDir('C:\\Users\\u\\projects\\app\\a.png', 'C:\\Users\\u\\projects')).toBe(true);
    expect(insideDir('C:\\Users\\u\\other\\a.png', 'C:\\Users\\u\\projects')).toBe(false);
  });

  it('relativePath 处理 Windows 路径', () => {
    expect(relativePath('C:\\Users\\u\\proj\\src\\a.ts', 'C:\\Users\\u\\proj')).toBe('src/a.ts');
    expect(relativePath('C:\\Users\\u\\proj', 'C:\\Users\\u\\proj')).toBe('.');
    expect(relativePath('D:\\other\\a.ts', 'C:\\Users\\u\\proj')).toBe('D:\\other\\a.ts');
  });

  it('segments 拆分 Windows 路径', () => {
    expect(segments('C:\\Users\\u\\proj')).toEqual(['C:', 'Users', 'u', 'proj']);
  });

  it('normalizeCwd 统一 Windows 房间 id', () => {
    expect(normalizeCwd('C:\\Users\\u\\proj')).toBe('C:/Users/u/proj');
    expect(normalizeCwd('C:\\Users\\u\\proj\\')).toBe('C:/Users/u/proj');
    expect(normalizeCwd('C:\\Users\\u\\proj')).toBe(normalizeCwd('C:/Users/u/proj'));
  });

  it('roomDisplayNames 从 Windows 路径取正确的项目名', () => {
    const rooms = new Map([
      ['C:/Users/u/proj/app', 'C:\\Users\\u\\proj\\app'],
      ['C:/Users/u/other/app', 'C:\\Users\\u\\other\\app'],
    ]);
    const names = roomDisplayNames(rooms);
    expect(names.get('C:/Users/u/proj/app')).toBe('proj/app');
    expect(names.get('C:/Users/u/other/app')).toBe('other/app');
  });
});
