// 只出现在回合快照中的 TRAE 会话不说明它在哪个文件夹工作：房间来自它执行过命令的文件夹
// （`command-execution`），绝不是用工具名编造出来的房间。
import { createHash } from 'node:crypto';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import { recentTraeWorkdirs } from './trae-workdirs';

const hash = (session: string) => createHash('sha256').update(session).digest('hex');

/** 一条已执行命令的 `execution.json`：谁执行的（会话的 hash）、在哪里、何时。 */
function execution(agent: string, id: string, session: string, cwd: string, at = Date.now()): void {
  const dir = join(agent, 'command-execution', id);
  const file = join(dir, 'execution.json');
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify({ ownerHash: hash(session), cwd, target: 'sandbox' }));
  utimesSync(file, at / 1000, at / 1000);
}

describe('recentTraeWorkdirs', () => {
  it('devolve a pasta onde a sessão mais rodou comandos e ignora o que não é projeto', async () => {
    const tmp = tempDir();
    try {
      const agent = join(tmp.dir, 'ai-agent');
      const projeto = join(tmp.dir, 'officecrew');
      const outro = join(tmp.dir, 'habblaud');
      mkdirSync(projeto, { recursive: true });
      mkdirSync(outro, { recursive: true });
      execution(agent, '1', 'sess-a', projeto);
      execution(agent, '2', 'sess-a', projeto);
      execution(agent, '3', 'sess-a', outro);
      // TRAE 数据目录内（snapshot/内部命令）不是房间。
      execution(agent, '4', 'sess-a', join(agent, 'snapshot'));
      // 已不存在的文件夹（项目被重命名）也不算。
      execution(agent, '5', 'sess-a', join(tmp.dir, 'apagado'));
      // 未知会话被排除。
      execution(agent, '6', 'sess-z', outro);

      const dirs = await recentTraeWorkdirs(join(agent, 'command-execution'), ['sess-a'], Date.now() - 60_000, agent);
      expect([...dirs]).toEqual([['sess-a', projeto]]);
    } finally {
      tmp.cleanup();
    }
  });

  it('empata pela pasta usada por último e ignora comandos fora da janela recente', async () => {
    const tmp = tempDir();
    try {
      const agent = join(tmp.dir, 'ai-agent');
      const projeto = join(tmp.dir, 'officecrew');
      const outro = join(tmp.dir, 'habblaud');
      mkdirSync(projeto, { recursive: true });
      mkdirSync(outro, { recursive: true });
      const agora = Date.now();
      execution(agent, '1', 'sess-a', projeto, agora - 2_000);
      execution(agent, '2', 'sess-a', outro, agora - 1_000);

      const dirs = await recentTraeWorkdirs(join(agent, 'command-execution'), ['sess-a'], agora - 60_000, agent);
      expect(dirs.get('sess-a')).toBe(outro);

      // 最近窗口：之后什么都没写过，所以不会得出任何房间。
      expect((await recentTraeWorkdirs(join(agent, 'command-execution'), ['sess-a'], agora + 60_000, agent)).size).toBe(0);
      // 命令文件夹缺失：空映射，该来源继续没有房间。
      expect((await recentTraeWorkdirs(join(tmp.dir, 'nao-existe'), ['sess-a'], agora - 60_000, agent)).size).toBe(0);
    } finally {
      tmp.cleanup();
    }
  });
});
