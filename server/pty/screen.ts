// 服务器上每个交互式终端的屏幕（@xterm/headless + @xterm/addon-serialize，与 node-pty 一样是可选
// 依赖）。之后才连接、重连或切换标签的人会收到已经构建好的当前屏幕，包含 Claude Code 启动时
// 开启的模式（括号粘贴、应用光标键、鼠标、备用屏幕）。没有它们，重放原始输出会丢失这些模式：
// 粘贴多行会变成多次 prompt。
import { errMsg } from '../log';
import type { PtyScreen, ScreenFactory } from './manager';
import { tr } from '../../shared/i18n';

/** 每个终端保存的回滚行数。 */
const SCROLLBACK = 5_000;

interface HeadlessTerminal {
  write(data: string, cb?: () => void): void;
  resize(cols: number, rows: number): void;
  loadAddon(addon: unknown): void;
  dispose(): void;
}

interface SerializeAddon {
  serialize(opts?: { scrollback?: number }): string;
}

/** 加载 @xterm/headless 与序列化 addon。加载失败时返回 null 和原因。 */
export async function loadHeadlessScreen(): Promise<{ create: ScreenFactory | null; reason?: string }> {
  try {
    const headless = (await import('@xterm/headless')) as unknown as { Terminal?: unknown; default?: { Terminal?: unknown } };
    const serialize = (await import('@xterm/addon-serialize')) as unknown as { SerializeAddon?: unknown; default?: { SerializeAddon?: unknown } };
    const Terminal = (headless.Terminal ?? headless.default?.Terminal) as (new (o: Record<string, unknown>) => HeadlessTerminal) | undefined;
    const Serialize = (serialize.SerializeAddon ?? serialize.default?.SerializeAddon) as (new () => SerializeAddon) | undefined;
    if (!Terminal || !Serialize) return { create: null, reason: tr('@xterm/headless sem Terminal ou SerializeAddon') };
    return {
      create: (cols, rows): PtyScreen => {
        const term = new Terminal({ cols, rows, scrollback: SCROLLBACK, allowProposedApi: true });
        const ser = new Serialize();
        term.loadAddon(ser);
        return {
          write: (data, done) => term.write(data, done),
          resize: (c, r) => term.resize(c, r),
          serialize: () => ser.serialize({ scrollback: SCROLLBACK }),
          dispose: () => term.dispose(),
        };
      },
    };
  } catch (err) {
    return { create: null, reason: tr('@xterm/headless não instalado ({0})', [errMsg(err)]) };
  }
}
