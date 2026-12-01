// WorkBuddy / TRAE / 豆包 JSONL 以及 DeepSeek projcache 转成终端对话。
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import { createDesktopTerminalParser, deepseekTerminalEntries, traeTerminalEntries } from './desktop-terminal';

const SID = 'session-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

function texts(kind: 'workbuddy' | 'trae' | 'doubao' | 'cursor', lines: unknown[]): string[] {
  const p = createDesktopTerminalParser(kind);
  return lines.flatMap((row) => p.push(JSON.stringify(row))).map((e) => `${e.kind}:${'text' in e ? e.text : ''}`);
}

describe('createDesktopTerminalParser', () => {
  it('WorkBuddy: 只取 type=message 的用户和助手正文', () => {
    expect(
      texts('workbuddy', [
        { type: 'session-meta', timestamp: 1 },
        { type: 'message', role: 'user', id: 'u1', timestamp: 2, content: [{ type: 'input_text', text: '<user_query>你好</user_query>' }] },
        { type: 'file-history-snapshot', timestamp: 3 },
        { type: 'message', role: 'assistant', id: 'a1', timestamp: 4, content: [{ type: 'output_text', text: '收到' }] },
        {
          type: 'message',
          role: 'user',
          id: 'u2',
          timestamp: 5,
          content: [{ type: 'input_text', text: '<system-reminder data-role="user-context">内部</system-reminder>' }],
        },
        { type: 'message', role: 'system', content: [{ type: 'input_text', text: '忽略' }] },
      ]),
    ).toEqual(['user:你好', 'assistant:收到']);
  });

  it('豆包: role + content 一行一条', () => {
    expect(
      texts('doubao', [
        { role: 'user', content: '当前为会话验证', id: '1' },
        { role: 'assistant', content: '验证收到。', id: '2' },
        { role: 'tool', content: '不显示' },
      ]),
    ).toEqual(['user:当前为会话验证', 'assistant:验证收到。']);
  });

  it('TRAE: intent 当用户、outcome 当助手；空行跳过', () => {
    expect(
      texts('trae', [
        { message_id: 'm1', intent: '改登录页', outcome: '已改完', message_summary_time: '2026-11-19T10:00:00Z' },
        { message_id: 'm2' },
      ]),
    ).toEqual(['user:改登录页', 'assistant:已改完']);
  });

  it('Cursor: role + message.content 文本块', () => {
    expect(
      texts('cursor', [
        { role: 'user', message: { content: [{ type: 'text', text: '<user_query>把办公室改亮一点</user_query>' }] } },
        { role: 'assistant', message: { content: [{ type: 'text', text: '好的' }] } },
      ]),
    ).toEqual(['user:把办公室改亮一点', 'assistant:好的']);
  });
});

describe('traeTerminalEntries', () => {
  it('有 session_memory JSONL 时用 intent/outcome；没有时读 topics.md', () => {
    const tmp = tempDir();
    try {
      const day = join(tmp.dir, 'memory', 'projects', 'officecrew--p2-abc', '20261130');
      mkdirSync(day, { recursive: true });
      writeFileSync(
        join(day, 'topics.md'),
        '[session_id: aabbccddeeff001122334455 | topic_summary_time: 2026-11-30 22:13:06]用户询问能否打包成客户端，已完成 Electron 主进程。\n',
      );
      const fromTopic = traeTerminalEntries(tmp.dir, 'aabbccddeeff001122334455');
      expect(fromTopic.map((e) => `${e.kind}:${'text' in e ? e.text : ''}`)).toEqual([
        'assistant:用户询问能否打包成客户端，已完成 Electron 主进程。',
      ]);

      writeFileSync(
        join(day, 'session_memory_aabbccddeeff001122334455.jsonl'),
        `${JSON.stringify({ message_id: 'm1', intent: '打包桌面应用', outcome: '已写好 Electron 主进程' })}\n`,
      );
      expect(traeTerminalEntries(tmp.dir, 'aabbccddeeff001122334455', join(tmp.dir, 'missing-agent')).map((e) => `${e.kind}:${'text' in e ? e.text : ''}`)).toEqual([
        'user:打包桌面应用',
        'assistant:已写好 Electron 主进程',
      ]);
      expect(traeTerminalEntries(tmp.dir, '000000000000000000000000')).toEqual([]);
    } finally {
      tmp.cleanup();
    }
  });

  it('没有 JSONL 时把 command-execution 输出接在 topics.md 后面', () => {
    const tmp = tempDir();
    try {
      const sid = 'aabbccddeeff001122334455';
      const day = join(tmp.dir, 'memory', 'projects', 'officecrew--p2-abc', '20261130');
      mkdirSync(day, { recursive: true });
      writeFileSync(
        join(day, 'topics.md'),
        `[session_id: ${sid} | topic_summary_time: 2026-11-30 22:13:06]用户询问能否打包成客户端。\n`,
      );
      const exec = join(tmp.dir, 'ai-agent', 'command-execution', 'deadbeef');
      mkdirSync(exec, { recursive: true });
      writeFileSync(
        join(exec, 'execution.json'),
        JSON.stringify({
          executionId: 'deadbeef',
          ownerHash: createHash('sha256').update(sid).digest('hex'),
          createdAtMs: Date.parse('2026-11-30T22:15:00'),
          finishedAtMs: Date.parse('2026-11-30T22:15:02'),
          exitCode: 0,
        }),
      );
      writeFileSync(join(exec, 'output.log'), '=== 占用 8181 的进程 ===\nnode 123 127.0.0.1:8181\n');
      const other = join(tmp.dir, 'ai-agent', 'command-execution', 'other');
      mkdirSync(other, { recursive: true });
      writeFileSync(
        join(other, 'execution.json'),
        JSON.stringify({
          executionId: 'other',
          ownerHash: createHash('sha256').update('someone-else').digest('hex'),
          createdAtMs: Date.parse('2026-11-30T22:16:00'),
          exitCode: 0,
        }),
      );
      writeFileSync(join(other, 'output.log'), '别人的命令\n');

      const entries = traeTerminalEntries(tmp.dir, sid, join(tmp.dir, 'ai-agent'));
      expect(entries.map((e) => {
        if (e.kind === 'tool') return `${e.kind}:${e.title}`;
        if (e.kind === 'result') return `${e.kind}:${e.text}${e.error ? ':err' : ''}`;
        return `${e.kind}:${'text' in e ? e.text : ''}`;
      })).toEqual([
        'assistant:用户询问能否打包成客户端。',
        'tool:Bash(占用 8181 的进程)',
        'result:=== 占用 8181 的进程 ===\nnode 123 127.0.0.1:8181',
      ]);
    } finally {
      tmp.cleanup();
    }
  });
});

describe('deepseekTerminalEntries', () => {
  function writeCache(root: string, sessionId: string, body: unknown): void {
    const dir = join(root, 'storages', 'session_projcache', 'sessions');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${sessionId}.json`), JSON.stringify(body));
  }

  it('读 turnOutline 的 prompt / response；没有回合时用标题', () => {
    const tmp = tempDir();
    try {
      writeCache(tmp.dir, SID, {
        record: {
          rows: {
            title: { val: '问候' },
            turnOutline: {
              val: {
                turns: [
                  { turn: 1, prompt: '你好', response: '' },
                  { turn: 2, prompt: '继续', response: '好的' },
                ],
              },
            },
          },
        },
      });
      const entries = deepseekTerminalEntries(tmp.dir, SID);
      expect(entries.map((e) => `${e.kind}:${'text' in e ? e.text : ''}`)).toEqual(['user:你好', 'user:继续', 'assistant:好的']);

      writeCache(tmp.dir, SID, { record: { rows: { title: { val: '只有标题' } } } });
      expect(deepseekTerminalEntries(tmp.dir, SID).map((e) => `${e.kind}:${'text' in e ? e.text : ''}`)).toEqual(['user:只有标题']);
    } finally {
      tmp.cleanup();
    }
  });

  it('没有缓存或文件过大时返回空列表', () => {
    const tmp = tempDir();
    try {
      expect(deepseekTerminalEntries(tmp.dir, SID)).toEqual([]);
      writeCache(tmp.dir, SID, { not: 'json-object-with-turns' });
      expect(deepseekTerminalEntries(tmp.dir, SID)).toEqual([]);
    } finally {
      tmp.cleanup();
    }
  });
});
