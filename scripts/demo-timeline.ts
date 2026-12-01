// 仅用虚构数据生成一条时间线，供 timelapse 使用（例如录制 README 的 GIF）。
// 离线运行演示模式的模拟器（shared/demo/simulator.ts），使用自己的时钟，模拟
// N 小时，并用与服务端相同的记录器（server/history/timeline.ts）写入
// <目录>/timeline/AAAA-MM-DD.jsonl。文件中不含任何真实数据。
//
//   npm run demo:timeline                                   # 昨天 9 点到 19 点，写到 <tmp>/officecrew-demo
//   npm run demo:timeline -- --date 2026-10-07 --start 8:30 --hours 11 --sessions 7
//
// 观看方式：OFFICECREW_DATA_DIR=<目录> OFFICECREW_TIMELINE=0 npm start（或 npm run dev），然后点顶部工具栏的
// Timelapse 按钮。一天当中会话数在上午上升、午休时下降、下午再
// 回升、结束时归零（sessionsAt），让 timelapse 看起来像一个工作日。
import { existsSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DemoSimulator } from '../shared/demo/simulator';
import { dayKey, isDayKey, shiftDay } from '../shared/timeline';
import { TIMELINE_DIR, TimelineRecorder } from '../server/history/timeline';

const HOUR = 3_600_000;

const USAGE = `Uso: npm run demo:timeline [-- opções]

Gera uma linha do tempo com dados fictícios (simulador do modo demonstração) para o timelapse.

Opções:
  --date AAAA-MM-DD   dia gravado (padrão: ontem, para não se misturar à gravação de hoje)
  --start H[:MM]      hora de início (padrão: 9)
  --hours N           horas simuladas (padrão: 10; máximo 24)
  --sessions N        sessões abertas no pico do dia (padrão: 6)
  --pace X            ritmo do simulador: 1 = o do modo demonstração ao vivo (turnos de 40 s a 4 min);
                      0.25 = 4× mais lento, o de um dia de trabalho (padrão: 0.25)
  --seed N            semente (padrão: 1; a mesma semente gera o mesmo dia)
  --data-dir PASTA    pasta de dados do OfficeCrew (padrão: <tmp>/officecrew-demo); o arquivo vai em PASTA/timeline/
  --force             sobrescreve o arquivo do dia, se existir
  -h, --help          mostra esta ajuda

Para assistir: OFFICECREW_DATA_DIR=PASTA OFFICECREW_TIMELINE=0 npm start e abra o Timelapse.`;

export interface DemoTimelineOptions {
  date: string;
  /** 自午夜起的分钟数。 */
  startMin: number;
  hours: number;
  sessions: number;
  pace: number;
  seed: number;
  dataDir: string;
  force: boolean;
  help: boolean;
}

// ---------------------------------------------------------------------------------------------
// 纯函数（在 server/test/demo-timeline.test.ts 中测试）
// ---------------------------------------------------------------------------------------------

export function parseArgs(argv: string[], now = Date.now()): DemoTimelineOptions {
  const o: DemoTimelineOptions = {
    date: shiftDay(dayKey(now), -1),
    startMin: 9 * 60,
    hours: 10,
    sessions: 6,
    pace: 0.25,
    seed: 1,
    dataDir: join(tmpdir(), 'officecrew-demo'),
    force: false,
    help: false,
  };
  const num = (flag: string, v: string | undefined, min: number, max: number): number => {
    const n = Number(v);
    if (v === undefined || v.trim() === '' || !Number.isFinite(n) || n < min || n > max) throw new Error(`${flag}: esperado um número entre ${min} e ${max}`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    switch (a) {
      case '--date': {
        const v = next();
        if (!isDayKey(v)) throw new Error('--date: use AAAA-MM-DD');
        o.date = v;
        break;
      }
      case '--start': {
        const m = /^(\d{1,2})(?::(\d{2}))?$/.exec(next() ?? '');
        if (!m || Number(m[1]) > 23 || Number(m[2] ?? 0) > 59) throw new Error('--start: use H ou H:MM (0 a 23:59)');
        o.startMin = Number(m[1]) * 60 + Number(m[2] ?? 0);
        break;
      }
      case '--hours':
        o.hours = num(a, next(), 0.1, 24);
        break;
      case '--sessions':
        o.sessions = Math.round(num(a, next(), 1, 20));
        break;
      case '--pace':
        o.pace = num(a, next(), 0.05, 10);
        break;
      case '--seed':
        o.seed = Math.round(num(a, next(), 0, 2 ** 31));
        break;
      case '--data-dir': {
        const v = next();
        if (!v) throw new Error('--data-dir: informe a pasta');
        o.dataDir = resolve(v);
        break;
      }
      case '--force':
        o.force = true;
        break;
      case '-h':
      case '--help':
        o.help = true;
        break;
      default:
        throw new Error(`opção desconhecida: ${a}`);
    }
  }
  return o;
}

/** 一天中会话峰值所占的比例（0 = 开始，1 = 结束）：上午、午餐、下午和下班。 */
const DAY_CURVE: readonly [number, number][] = [
  [0, 0.2],
  [0.08, 0.6],
  [0.2, 1],
  [0.36, 0.85],
  [0.44, 0.35],
  [0.54, 0.55],
  [0.68, 1],
  [0.84, 0.75],
  [0.94, 0.2],
  [1, 0],
];

/** 在模拟一天的 `p` 比例处应保持打开的会话数，峰值为 `peak`。 */
export function sessionsAt(p: number, peak: number): number {
  const x = Math.min(1, Math.max(0, p));
  for (let i = 1; i < DAY_CURVE.length; i++) {
    const [x1, y1] = DAY_CURVE[i];
    if (x > x1) continue;
    const [x0, y0] = DAY_CURVE[i - 1];
    const k = x1 === x0 ? 1 : (x - x0) / (x1 - x0);
    return Math.round(peak * (y0 + (y1 - y0) * k));
  }
  return 0;
}

export interface DemoTimelineResult {
  /** 写入的文件（若时间段跨越午夜则不止一个）。 */
  files: string[];
  from: number;
  to: number;
}

/** 一个时间段会占用的文件（每个本地日期一个）。 */
function filesFor(dir: string, from: number, to: number): string[] {
  const out: string[] = [];
  for (let day = dayKey(from); day <= dayKey(to); day = shiftDay(day, 1)) out.push(join(dir, `${day}.jsonl`));
  return out;
}

/** 模拟并写入。`stepMs` = 模拟时钟的步长（服务端每 250 毫秒推进一次 demo）。 */
export function generateDemoTimeline(o: Omit<DemoTimelineOptions, 'help'>, stepMs = 500): DemoTimelineResult {
  const [y, mo, d] = o.date.split('-').map(Number);
  const from = new Date(y, mo - 1, d, Math.floor(o.startMin / 60), o.startMin % 60).getTime();
  const to = from + o.hours * HOUR;
  const dir = join(o.dataDir, TIMELINE_DIR);
  const files = filesFor(dir, from, to);
  for (const f of files) {
    if (!existsSync(f)) continue;
    if (!o.force) throw new Error(`${f} já existe (use --force para sobrescrever)`);
    unlinkSync(f);
  }
  let now = from;
  // 从最多一个会话开始（整个上午办公室会通过电梯逐渐坐满）。
  const sim = new DemoSimulator({ seed: o.seed, speed: o.pace, sessions: 1 }, from);
  // 这里的一切都是虚构的：所有代理都标记为演示。
  const rec = new TimelineRecorder({ dir, now: () => now, isDemo: () => true, retentionDays: 0 });
  rec.ingest(sim.snapshot(now));
  for (; now <= to; now += stepMs) {
    sim.setSessions(sessionsAt((now - from) / (to - from), o.sessions));
    const r = sim.tick(now);
    if (r.changed) rec.ingest(sim.snapshot(now));
    else rec.tick();
  }
  now = to;
  rec.stop();
  return { files: files.filter((f) => existsSync(f)), from, to };
}

async function main(): Promise<void> {
  let opts: DemoTimelineOptions;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`${(err as Error).message}\n\n${USAGE}`);
    process.exit(2);
  }
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  const t0 = Date.now();
  const r = generateDemoTimeline(opts);
  const hhmm = (at: number) => new Date(at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  console.log(`Linha do tempo fictícia de ${opts.date}, ${hhmm(r.from)}–${hhmm(r.to)}, gerada em ${((Date.now() - t0) / 1000).toFixed(1)} s:`);
  for (const f of r.files) console.log(`  ${f}`);
  console.log(`\nPara assistir:\n  OFFICECREW_DATA_DIR=${opts.dataDir} OFFICECREW_TIMELINE=0 npm start\ne abra o Timelapse na barra superior.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
