// 演示模式的虚构权限请求（和提问）（可以不经真实会话、直接在办公室回答），
// 覆盖 Claude Code 与 Codex（只有批准，没有 "sempre permitir"）。
// 纯代码：服务器中的模拟器（OFFICECREW_DEMO=1）和浏览器（?mock=1）都使用它。
import type { PermissionRequestInfo } from '../types';
import { describeTool } from '../activity';
import { tr } from '../i18n';

export interface DemoPermissionSource {
  /** 虚构项目中的文件（相对项目根目录）。 */
  files: readonly string[];
  /** 虚构项目中的终端命令。 */
  commands: readonly string[];
}

/** 虚构的 "hook" 在把请求交回终端之前等待多久。 */
export const DEMO_PERMISSION_MS = 5 * 60_000;

/** 虚构 diff 的行，采用终端格式（"- 旧" / "+ 新"）。 */
const DEMO_DIFFS: readonly string[][] = [
  ['- const total = items.reduce((s, i) => s + i.price, 0);', '+ const total = items.reduce((s, i) => s + i.price * i.qty, 0);', '+ if (total < 0) throw new Error("total inválido");'],
  ['- export const TIMEOUT = 5_000;', '+ export const TIMEOUT = 15_000;'],
  ['- <button onClick={save}>Salvar</button>', '+ <button onClick={save} disabled={saving}>', '+   {saving ? "Salvando…" : "Salvar"}', '+ </button>'],
];

interface DemoQuestion {
  header: string;
  question: string;
  multiSelect?: boolean;
  options: Array<{ label: string; description?: string }>;
}

/** AskUserQuestion 的虚构问题：一个是单选，一个可以多选。 */
const DEMO_QUESTIONS: readonly DemoQuestion[][] = [
  [
    {
      header: 'Cache',
      question: tr('登录会话缓存应存储在哪里？'),
      options: [
        { label: 'Redis', description: tr('速度快，项目的 docker-compose 中已有运行实例') },
        { label: 'PostgreSQL', description: tr('在现有数据库中新增一张表') },
        { label: tr('内存'), description: tr('更简单，但服务器重启后数据会丢失') },
      ],
    },
    {
      header: tr('测试'),
      question: tr('提交前应该运行哪些测试？'),
      multiSelect: true,
      options: [
        { label: tr('单元测试'), description: tr('npm test，约 40 秒') },
        { label: tr('集成测试'), description: tr('在 Docker 中启动测试数据库') },
        { label: 'E2E', description: tr('浏览器中的 Playwright，约 5 分钟') },
      ],
    },
  ],
  [
    {
      header: tr('网络错误'),
      question: tr('结账时网络出错该如何处理？'),
      options: [
        { label: tr('重试'), description: tr('最多重试 3 次，间隔逐步增加') },
        { label: tr('通知客户'), description: tr('显示消息和重试按钮') },
        { label: tr('保存后稍后发送'), description: tr('在本地排队，等待网络恢复') },
      ],
    },
    {
      header: tr('页面'),
      question: tr('应将修改应用于哪些页面？'),
      multiSelect: true,
      options: [{ label: tr('购物车') }, { label: tr('付款') }, { label: tr('订单确认') }],
    },
  ],
];

/** 以文本形式给出这些问题，与终端显示 AskUserQuestion 参数的方式相同。 */
function questionsText(qs: readonly DemoQuestion[]): string {
  return qs.map((q) => [q.question, ...q.options.map((o) => `  - ${o.label}${o.description ? `: ${o.description}` : ''}`)].join('\n')).join('\n\n');
}

/** 虚构请求的类型：权限（命令、编辑、网页）或 AskUserQuestion 提问。 */
export type DemoPermissionKind = 'permission' | 'question';

/**
 * 一个虚构请求（终端命令、文件编辑、网页读取或 AskUserQuestion 提问），
 * 附带 Claude Code 通常为命令提供的 "sempre permitir" 建议。`kind` 可强制指定类型
 * （用于测试和截图）；不给则随机抽取。
 */
export function demoPermission(id: string, src: DemoPermissionSource, rng: () => number, now: number, kind?: DemoPermissionKind): PermissionRequestInfo {
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)];
  const roll = kind === 'question' ? 1 : kind === 'permission' ? rng() * 0.9 : rng();
  const base = { id, createdAt: now, expiresAt: now + DEMO_PERMISSION_MS };
  if (roll >= 0.9) {
    const qs = pick(DEMO_QUESTIONS);
    const d = describeTool('AskUserQuestion', { questions: qs });
    return { ...base, tool: 'AskUserQuestion', title: `AskUserQuestion(${qs[0].question})`, text: d.text, icon: d.icon, input: questionsText(qs), inputKind: 'text', questions: d.questions };
  }
  if (roll < 0.55 && src.commands.length) {
    const command = pick(src.commands);
    const d = describeTool('Bash', { command });
    const prefix = command.split(/\s+/).slice(0, 2).join(' ');
    return {
      ...base,
      tool: 'Bash',
      title: `Bash(${command})`,
      text: d.text,
      icon: d.icon,
      input: command,
      inputKind: 'command',
      suggestions: [{ index: 0, rules: [`Bash(${prefix}:*)`], destination: 'localSettings' }],
    };
  }
  if (roll < 0.8 && src.files.length) {
    const file = pick(src.files);
    const d = describeTool('Edit', { file_path: file });
    return { ...base, tool: 'Edit', title: `Edit(${file})`, text: d.text, icon: d.icon, input: pick(DEMO_DIFFS).join('\n'), inputKind: 'diff' };
  }
  const url = 'https://developer.mozilla.org/pt-BR/docs/Web/API/Fetch_API';
  const d = describeTool('WebFetch', { url });
  return {
    ...base,
    tool: 'WebFetch',
    title: `WebFetch(${url})`,
    text: d.text,
    icon: d.icon,
    input: tr('总结使用 fetch 处理网络错误的方法'),
    inputKind: 'text',
    suggestions: [{ index: 0, rules: ['WebFetch(domain:developer.mozilla.org)'], destination: 'localSettings' }],
  };
}

/**
 * Codex 的 "hook" 等待办公室做出决定多久（OFFICECREW_CODEX_PERMISSION_TIMEOUT，默认 25 秒）。超过之后
 * Codex 走正常流程，批准提示就出现在终端里。
 */
export const DEMO_CODEX_PERMISSION_MS = 25_000;

/** 虚构的网络目标（Codex 把网络访问请求当作带 "network-access <目标>" 描述的 Bash）。 */
const DEMO_NETWORK: ReadonlyArray<[host: string, command: string]> = [
  ['registry.npmjs.org', 'npm install'],
  ['pypi.org', 'pip install -r requirements.txt'],
  ['api.github.com', 'gh pr view --json title'],
];

/** apply_patch 的 diff，采用 Codex 的格式（Begin/End Patch，"-旧" 和 "+新" 行）。 */
export function demoPatchText(file: string, lines: readonly string[], add = false): string {
  const body = lines.map((l) => (l.startsWith('- ') ? `-${l.slice(2)}` : l.startsWith('+ ') ? `+${l.slice(2)}` : add ? `+${l}` : ` ${l}`));
  return ['*** Begin Patch', `*** ${add ? 'Add' : 'Update'} File: ${file}`, ...(add ? [] : ['@@']), ...body, '*** End Patch'].join('\n');
}

/**
 * Codex 的虚构批准请求（hook PermissionRequest）：终端命令、apply_patch 或
 * 网络访问。没有 "sempre permitir" 建议（Codex 不会通过 hook 接受这些），也绝不会是提问；期限较短。
 */
export function demoCodexPermission(id: string, src: DemoPermissionSource, rng: () => number, now: number): PermissionRequestInfo {
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)];
  const roll = rng();
  const base = { id, provider: 'codex' as const, createdAt: now, expiresAt: now + DEMO_CODEX_PERMISSION_MS };
  if (roll < 0.3 && src.files.length) {
    const file = pick(src.files);
    const d = describeTool('Edit', { file_path: file });
    return { ...base, tool: 'apply_patch', title: `apply_patch(${file})`, text: d.text, icon: d.icon, input: demoPatchText(file, pick(DEMO_DIFFS)), inputKind: 'diff' };
  }
  if (roll < 0.45) {
    const [host, command] = pick(DEMO_NETWORK);
    return { ...base, tool: 'Bash', title: `Bash(${command})`, text: tr('网络访问：{0}', [host]), icon: '🌐', input: command, inputKind: 'command' };
  }
  const command = src.commands.length ? pick(src.commands) : 'npm test';
  const d = describeTool('Bash', { command });
  return { ...base, tool: 'Bash', title: `Bash(${command})`, text: d.text, icon: d.icon, input: command, inputKind: 'command' };
}
