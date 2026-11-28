// WorkBuddy 只在数据库中删除对话（`sessions.deleted_at`），把 transcript 留在磁盘上：过滤器读取
// 数据库，以便 agent 立刻离开房间。没有数据库（或没有 `node:sqlite`）时，不做任何过滤。
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import { deletedWorkBuddySessions, workBuddySpaceRooms } from './workbuddy-sessions';

const sqlite = await import('node:sqlite').catch(() => undefined);

describe.skipIf(!sqlite)('deletedWorkBuddySessions', () => {
  it('devolve só as conversas apagadas e ignora banco ausente ou ilegível', async () => {
    const tmp = tempDir();
    try {
      const dbPath = join(tmp.dir, 'workbuddy.db');
      const db = new sqlite!.DatabaseSync(dbPath);
      db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, deleted_at INTEGER)');
      db.exec("INSERT INTO sessions (id, deleted_at) VALUES ('apagada', 1795876979036), ('aberta', NULL)");
      db.close();
      expect([...await deletedWorkBuddySessions(dbPath)]).toEqual(['apagada']);
      expect((await deletedWorkBuddySessions(join(tmp.dir, 'nao-existe.db'))).size).toBe(0);
      expect((await deletedWorkBuddySessions(tmp.dir)).size).toBe(0);
    } finally {
      tmp.cleanup();
    }
  });
});

describe.skipIf(!sqlite)('workBuddySpaceRooms', () => {
  it('leva a conversa da pasta do espaço para a pasta do projeto (ou para o nome do espaço)', async () => {
    const tmp = tempDir();
    try {
      const dbPath = join(tmp.dir, 'workbuddy.db');
      const db = new sqlite!.DatabaseSync(dbPath);
      db.exec('CREATE TABLE spaces (name TEXT, primary_folder_path TEXT, create_folder_path TEXT, deleted_at INTEGER)');
      db.exec(`INSERT INTO spaces VALUES
        ('upay', '/Users/ana/Coding/upay/upay', '/Users/ana/WorkBuddy/spaces/2026_11_18_09-04-14', -1),
        ('WorkBuddy任务测试', NULL, '/Users/ana/WorkBuddy/spaces/2026_11_29_00-15-19', -1),
        ('apagado', NULL, '/Users/ana/WorkBuddy/spaces/2026_01_01_00-00-00', 1795876979036)`);
      db.close();
      const rooms = await workBuddySpaceRooms(dbPath);
      // 有主文件夹：房间就是真正的项目。
      expect(rooms.get('/Users/ana/WorkBuddy/spaces/2026_11_18_09-04-14')).toBe('/Users/ana/Coding/upay/upay');
      // 没有主文件夹：用空间文件夹加上它的名字（这是用户在工作Buddy里看到的名字）。
      expect(rooms.get('/Users/ana/WorkBuddy/spaces/2026_11_29_00-15-19')).toBe('/Users/ana/WorkBuddy/spaces/WorkBuddy任务测试');
      // 已删除的空间被排除；缺失数据库返回空映射。
      expect(rooms.has('/Users/ana/WorkBuddy/spaces/2026_01_01_00-00-00')).toBe(false);
      expect((await workBuddySpaceRooms(join(tmp.dir, 'nao-existe.db'))).size).toBe(0);
    } finally {
      tmp.cleanup();
    }
  });
});
