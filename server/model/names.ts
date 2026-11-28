// 角色名，按会话/子 agent 持久化到 <dataDir>/names.json，让每个角色在服务端重启后仍保留名字；
// 以及编辑器里为每个项目（房间）选定的角色（见 Office.setCharacter），
// 连同拥有它的会话，这样重启后不会把它分配给另一个打开的会话。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseAppearanceParts, parseCharacterName, parseSeed, type AppearanceParts } from '../../shared/appearance';
import { pickName, type PersonName } from '../../shared/names';
import { errMsg, log } from '../log';
import { tr } from '../../shared/i18n';

interface StoredName {
  name: string;
  look: 'f' | 'm';
  at: number;
}

/**
 * 为某个房间选定的角色（键：规范化的 cwd）。`owner` = 正在使用它的会话的 sessionId；
 * `at` = 最后一次使用的时间，用于过期。
 */
export interface StoredCharacter {
  name: string;
  look: 'f' | 'm';
  seed: number;
  parts?: AppearanceParts;
  owner?: string;
  at: number;
}

const MAX_OWNER_LENGTH = 200;

interface NamesFile {
  version: 1;
  names: Record<string, StoredName>;
  rooms?: Record<string, StoredCharacter>;
}

/** 从文件读到的 `rooms` 条目，格式不对时为 null。 */
function parseStoredCharacter(raw: unknown): StoredCharacter | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  const name = parseCharacterName(v.name);
  const seed = parseSeed(v.seed);
  const parts = v.parts === undefined ? {} : parseAppearanceParts(v.parts);
  if (!name || seed === null || (v.look !== 'f' && v.look !== 'm') || !parts) return null;
  const c: StoredCharacter = { name, look: v.look, seed, at: typeof v.at === 'number' ? v.at : 0 };
  if (Object.keys(parts).length) c.parts = parts;
  // 所有者格式不对不会让该条目失效：它会重新对先到的人生效。
  if (typeof v.owner === 'string' && v.owner && v.owner.length <= MAX_OWNER_LENGTH) c.owner = v.owner;
  return c;
}

function copyCharacter(c: StoredCharacter): StoredCharacter {
  return c.parts ? { ...c, parts: { ...c.parts } } : { ...c };
}

const MAX_ENTRIES = 4000;
const MAX_AGE_MS = 60 * 24 * 3_600_000;

export class NameStore {
  private names = new Map<string, StoredName>();
  private rooms = new Map<string, StoredCharacter>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly now: () => number;

  /** `file` 为 null = 仅内存（测试，或数据目录不可用）。 */
  constructor(
    private readonly file: string | null,
    opts: { now?: () => number } = {},
  ) {
    this.now = opts.now ?? Date.now;
  }

  load(): void {
    if (!this.file) return;
    try {
      const j = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<NamesFile>;
      for (const [key, v] of Object.entries(j.names ?? {})) {
        if (v && typeof v.name === 'string' && (v.look === 'f' || v.look === 'm')) {
          this.names.set(key, { name: v.name, look: v.look, at: typeof v.at === 'number' ? v.at : 0 });
        }
      }
      const rooms = j.rooms && typeof j.rooms === 'object' && !Array.isArray(j.rooms) ? j.rooms : {};
      for (const [roomId, v] of Object.entries(rooms)) {
        const c = parseStoredCharacter(v);
        if (c) this.rooms.set(roomId, c);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warn(tr('names.json ilegível ({0}); começando do zero.', [errMsg(err)]));
    }
  }

  /** `key` 的名字：已持久化的那个，前提是不与 `used` 冲突；否则从名字池里取一个新的。 */
  assign(key: string, used: ReadonlySet<string>): PersonName {
    const stored = this.names.get(key);
    if (stored && !used.has(stored.name)) {
      stored.at = this.now();
      this.scheduleFlush();
      return { name: stored.name, look: stored.look };
    }
    const person = pickName(key, used);
    this.remember(key, person);
    return person;
  }

  /** 把 `person` 再关联到一个键（例如 /clear 之后的新会话）。 */
  remember(key: string, person: PersonName): void {
    this.names.set(key, { name: person.name, look: person.look, at: this.now() });
    this.scheduleFlush();
  }

  get(key: string): PersonName | undefined {
    const s = this.names.get(key);
    return s ? { name: s.name, look: s.look } : undefined;
  }

  // ---------------------------------------------------------------- 每个房间（项目）的角色

  character(roomId: string): StoredCharacter | undefined {
    const c = this.rooms.get(roomId);
    return c ? copyCharacter(c) : undefined;
  }

  /** 会话 `sessionId` 开始使用该房间的角色：成为所有者并刷新过期时间。 */
  claimCharacter(roomId: string, sessionId: string): void {
    const c = this.rooms.get(roomId);
    if (!c) return;
    c.at = this.now();
    c.owner = sessionId;
    this.scheduleFlush();
  }

  setCharacter(roomId: string, c: Omit<StoredCharacter, 'at'>): void {
    this.rooms.set(roomId, copyCharacter({ ...c, at: this.now() }));
    this.scheduleFlush();
  }

  clearCharacter(roomId: string): void {
    if (this.rooms.delete(roomId)) this.scheduleFlush();
  }

  /** 各房间选定的名字（名字 -> 房间），不含 `exceptRoom`。 */
  reservedNames(exceptRoom?: string): Map<string, string> {
    const out = new Map<string, string>();
    for (const [roomId, c] of this.rooms) if (roomId !== exceptRoom) out.set(c.name, roomId);
    return out;
  }

  private scheduleFlush(): void {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, 2_000);
    this.timer.unref?.();
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.file) return;
    const now = this.now();
    const fresh = <T extends { at: number }>(m: Map<string, T>): [string, T][] =>
      [...m]
        .filter(([, v]) => now - v.at < MAX_AGE_MS)
        .sort((a, b) => b[1].at - a[1].at)
        .slice(0, MAX_ENTRIES);
    const kept = fresh(this.names);
    const rooms = fresh(this.rooms);
    this.names = new Map(kept);
    this.rooms = new Map(rooms);
    const data: NamesFile = { version: 1, names: Object.fromEntries(kept) };
    if (rooms.length) data.rooms = Object.fromEntries(rooms);
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(data));
      renameSync(tmp, this.file);
      log.clearOnce('names-write');
    } catch (err) {
      log.warnOnce('names-write', tr('Não foi possível gravar {0} ({1}); os nomes valem só nesta execução.', [this.file, errMsg(err)]));
    }
  }
}
