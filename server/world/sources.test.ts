// OfficeCrew World 服务器作为精确副本保存的文件（protocol.ts 和 city.ts，其中 SHA-256 在那
// 校验）不导入任何模块，也不使用 Node 或 DOM：逐字节复制后可在对面编译通过。放在这里（而不是
// shared/ 中它们旁边），因为需要读取磁盘。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(join(import.meta.dirname, '..', '..', 'shared', 'world', file), 'utf8');

describe('arquivos copiados para o servidor do mundo', () => {
  for (const file of ['protocol.ts', 'city.ts']) {
    it(`${file}: sem imports, sem Node nem DOM, com o aviso no topo`, () => {
      const src = read(file);
      expect(src).not.toMatch(/^\s*import\s/m);
      expect(src).not.toMatch(/\brequire\(|\bprocess\.|\bwindow\.|\bdocument\./);
      expect(src.startsWith('// AVISO')).toBe(true);
    });
  }
});
