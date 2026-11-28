// docs/world/privacidade.md 是离开本机的内容清单：建筑数据包（schema.json）以及连接的第一条消息
// （`hello`）中的每个字段都必须在那里以反引号形式列出。新增字段却没有更新该文档
// 会让此测试失败（shared/world/README.md 的第 3 条规则）。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HelloMessage } from '../../shared/world/protocol';
import schemaJson from '../../shared/world/schema.json';
import { schemaKeyPaths } from '../../shared/world/schema-validator';

const DOC = readFileSync(join(import.meta.dirname, '..', '..', 'docs', 'world', 'privacidade.md'), 'utf8');
const cited = (field: string) => DOC.includes(`\`${field}\``);

describe('docs/world/privacidade.md', () => {
  it('cita cada campo do schema.json', () => {
    const paths = [...schemaKeyPaths(schemaJson as unknown as { [k: string]: unknown })];
    const fields = new Set(paths.map((p) => p.split('.').pop()!.replace(/\[\]$/, '')));
    expect(fields.size).toBeGreaterThanOrEqual(30);
    for (const f of fields) expect(cited(f), `campo \`${f}\` do schema.json sem citação em docs/world/privacidade.md`).toBe(true);
  });

  it('cita cada campo do hello (e o build por dentro)', () => {
    const hello: Record<keyof Omit<HelloMessage, 't' | 'v'>, true> = { version: true, build: true, locale: true, token: true };
    for (const f of [...Object.keys(hello), 'commit', 'dirty']) expect(cited(f), f).toBe(true);
  });

  it('a conferência não passa à toa: um campo inventado não está lá', () => {
    expect(cited('costUSD')).toBe(false);
    expect(cited('gitBranch')).toBe(false);
  });
});
