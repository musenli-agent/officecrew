// 豆包工作：每次对话是一个明文目录（.sessions/<id>/agents/<agent>/system/trajectory.jsonl），标题在 IndexedDB 的
// WAL 里（conversation_id 后跟着 UTF-16LE 的 name）。这里用临时目录伪造这两个来源，验证解析和兜底。
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import { doubaoIndex, doubaoLastWrite, doubaoSessions } from './doubao-sessions';

const ID = '38457280025816578';
const OUTRA = '38457280159114242';
const MESSAGES = [
  { role: 'assistant', content: '你好！有什么可以帮你的吗？' },
  { role: 'user', content: '你好，当前为会话验证' },
  { role: 'assistant', content: '你好，验证收到。' },
];

/** 会话目录：.sessions/<id>/agents/<agent>/system/trajectory.jsonl */
async function writeSession(root: string, profile: string, id: string, lines: { role: string; content: string }[]): Promise<void> {
  const system = join(root, profile, '.doubaowork', 'agent_mode', 'workspace', '.sessions', id, 'agents', 'm_1', 'system');
  await mkdir(system, { recursive: true });
  await writeFile(join(system, 'trajectory.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

/** WAL 里的一条会话记录（只有 id 和 UTF-16LE 的 name，其余字段从略）。 */
async function writeWal(root: string, profile: string, id: string, title: string): Promise<void> {
  const dir = join(root, profile, 'IndexedDB', 'chrome_doubaowork-chat_0.indexeddb.leveldb');
  await mkdir(dir, { recursive: true });
  const wal = Buffer.concat([
    Buffer.from('conversation_id"\x11', 'latin1'),
    Buffer.from(id, 'latin1'),
    Buffer.from('"\x04name\x00c', 'latin1'),
    Buffer.from([title.length * 2]),
    Buffer.from(title, 'utf16le'),
  ]);
  await writeFile(join(dir, '000004.log'), wal);
}

/** WAL 里的一条项目记录（projectId + UTF-16LE 的项目名 + 名下的会话）。 */
async function writeProject(root: string, profile: string, projectId: string, project: string, ids: string[]): Promise<void> {
  const dir = join(root, profile, 'IndexedDB', 'chrome_doubaowork-chat_0.indexeddb.leveldb');
  await mkdir(dir, { recursive: true });
  const wal = Buffer.concat([
    Buffer.from('conversation-list-data-project-v4"datao"projects', 'latin1'),
    Buffer.from('projectId"\x11', 'latin1'),
    Buffer.from(projectId, 'latin1'),
    Buffer.from('"\x04name\x00c', 'latin1'),
    Buffer.from([project.length * 2]),
    Buffer.from(project, 'utf16le'),
    Buffer.from('"\rconversations', 'latin1'),
    ...ids.map((id) => Buffer.concat([Buffer.from('conversation_id"\x11', 'latin1'), Buffer.from(id, 'latin1')])),
  ]);
  await writeFile(join(dir, `${projectId}.log`), wal);
}

describe('doubao-sessions', () => {
  it('lê a conversa do diretório da sessão e o título do WAL', async () => {
    const tmp = tempDir();
    try {
      await writeSession(tmp.dir, 'Profile 2', ID, MESSAGES);
      await writeWal(tmp.dir, 'Profile 2', ID, '问候');
      expect((await doubaoIndex(tmp.dir)).titles.get(ID)).toBe('问候');
      const sessions = await doubaoSessions(tmp.dir, Date.now() - 60_000);
      expect(sessions.size).toBe(1);
      const session = sessions.get(ID)!;
      expect(session.title).toBe('问候');
      expect(session.messages).toEqual(MESSAGES.map((m) => ({ role: m.role, text: m.content })));
      expect(session.updatedAt).toBeGreaterThan(Date.now() - 60_000);
    } finally {
      tmp.cleanup();
    }
  });

  it('cada conversa fica no projeto dela (a sala sai do nome do projeto)', async () => {
    const tmp = tempDir();
    try {
      await writeSession(tmp.dir, 'Profile 2', ID, MESSAGES);
      await writeSession(tmp.dir, 'Profile 2', OUTRA, MESSAGES);
      await writeProject(tmp.dir, 'Profile 2', '38437360558218498', '豆包工作日常', [ID]);
      await writeProject(tmp.dir, 'Profile 2', '38437360558218499', '豆包工作任务验证', [OUTRA]);
      const sessions = await doubaoSessions(tmp.dir, Date.now() - 60_000);
      expect(sessions.get(ID)!.project).toBe('豆包工作日常');
      expect(sessions.get(OUTRA)!.project).toBe('豆包工作任务验证');
    } finally {
      tmp.cleanup();
    }
  });

  it('sem título no WAL, usa a primeira mensagem do usuário; sessão sem trajectory fica de fora', async () => {
    const tmp = tempDir();
    try {
      await writeSession(tmp.dir, 'Default', ID, MESSAGES);
      await mkdir(join(tmp.dir, 'Default', '.doubaowork', 'agent_mode', 'workspace', '.sessions', '38457280025816834'), { recursive: true });
      const sessions = await doubaoSessions(tmp.dir, Date.now() - 60_000);
      expect([...sessions.keys()]).toEqual([ID]);
      expect(sessions.get(ID)!.title).toBe('你好，当前为会话验证');
      // 没有 trajectory 的目录不算会话。
      expect((await doubaoSessions(tmp.dir, Date.now() - 60_000)).size).toBe(1);
    } finally {
      tmp.cleanup();
    }
  });

  it('sessão sai depois da janela sem atividade e quando o diretório some', async () => {
    const tmp = tempDir();
    try {
      await writeSession(tmp.dir, 'Profile 2', ID, MESSAGES);
      // 在窗口内：存在。
      expect((await doubaoSessions(tmp.dir, Date.now() - 60_000)).size).toBe(1);
      // 在窗口外（cutoff 在未来）：自动消失，不删除文件。
      expect((await doubaoSessions(tmp.dir, Date.now() + 60_000)).size).toBe(0);
      // 删除任务 = 目录消失。
      await rm(join(tmp.dir, 'Profile 2', '.doubaowork', 'agent_mode', 'workspace', '.sessions', ID), { recursive: true, force: true });
      expect((await doubaoSessions(tmp.dir, Date.now() - 60_000)).size).toBe(0);
    } finally {
      tmp.cleanup();
    }
  });

  it('título e projeto ASCII no WAL não viram lixo UTF-16', async () => {
    const tmp = tempDir();
    try {
      // 名字字段后面是引号 + 单字节长度 + ASCII（`"\x0abupps-epcc`），UTF-16 错位会解出乱码。
      const dir = join(tmp.dir, 'Profile 2', 'IndexedDB', 'chrome_doubaowork-chat_0.indexeddb.leveldb');
      await mkdir(dir, { recursive: true });
      const wal = Buffer.concat([
        Buffer.from('conversation-list-data-project-v4', 'latin1'),
        Buffer.from('projectId"\x11', 'latin1'),
        Buffer.from('38437360558218498', 'latin1'),
        Buffer.from('"\x04name"\x0a', 'latin1'),
        Buffer.from('bupps-epcc', 'latin1'),
        Buffer.from('conversation_id"\x11', 'latin1'),
        Buffer.from(ID, 'latin1'),
      ]);
      await writeFile(join(dir, '000005.log'), wal);
      const sessions = await doubaoIndex(tmp.dir);
      expect([...sessions.projects.values()]).toEqual(['bupps-epcc']);
    } finally {
      tmp.cleanup();
    }
  });

  it('doubaoLastWrite devolve a escrita mais recente da biblioteca de chat', async () => {
    const tmp = tempDir();
    try {
      expect(await doubaoLastWrite(tmp.dir)).toBe(0);
      await writeWal(tmp.dir, 'Profile 3', ID, '问候');
      expect(await doubaoLastWrite(tmp.dir)).toBeGreaterThan(0);
    } finally {
      tmp.cleanup();
    }
  });
});
