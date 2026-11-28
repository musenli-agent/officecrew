// OfficeCrew World 章节在演示模式下的截图（?mock=1&world=approved：只有 FakeWorldApi 的虚构数据，
// 不含真实办公室的任何内容）：“你的楼”（docs/screenshots/world-predio.png）、“查看发送了什么”窗口
// （docs/screenshots/world-enviado.png）、傍晚时分那个假城市（&scene=city：只有 FakeWorldStream 的
// 虚构建筑和玩家，client/src/net/world-stream.ts）（world-cidade.png）、
// 某一栋楼的卡片（world-cartao.png），以及拜访邻居的楼（shared/world/visit-sample.ts 中的示例内部）： 
// 办公室内部（world-visita.png）和带某个代理卡片的侧栏
//（world-visita-painel.png）。拜访期间，页面不会发出任何 /api 请求（演示模式没有
// 服务端；在线时该场景只与 /api/world/* 通信）。轻量社交（阶段 5）：带气泡的打招呼转盘
//（world-social.png）和带目标温度计的夜晚广场与烟花（world-praca.png，通过测试按钮
// &fireworks=1）。它会自行启动 Vite（或用 --url 指向已在运行的 OfficeCrew），并用 Playwright 的
// headless Chromium 截图，不触碰运行者的浏览器。
//
// 用法：npm run shots:world [-- --url http://localhost:4747] [--out docs/screenshots] [--chromium /caminho/do/chrome]
// 若没有与项目 playwright-core 版本匹配的 headless Chromium：npx playwright-core install chromium-headless-shell，
// 或用 --chromium（或 OFFICECREW_CHROMIUM）指定另一个可执行文件的路径。
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const out = resolve(root, opt('out') ?? 'docs/screenshots');
const executablePath = opt('chromium') ?? process.env.OFFICECREW_CHROMIUM;

let base = opt('url');
let vite;
if (!base) {
  const { createServer } = await import('vite');
  vite = await createServer({ configFile: join(root, 'vite.config.ts'), server: { port: 0, strictPort: false }, logLevel: 'error' });
  await vite.listen();
  base = vite.resolvedUrls.local[0].replace(/\/$/, '');
}

const problems = [];
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2, locale: 'pt-BR' });
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') problems.push(`[console.${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
  // 葡萄牙语（原始语言），即使浏览器是其他语言。
  await page.addInitScript(() => localStorage.setItem('officecrew:locale', 'pt-BR'));
  await page.goto(`${base}/?mock=1&world=approved`, { waitUntil: 'load', timeout: 60_000 });

  // 顶部栏的“在世界中”标签会打开“设置 › OfficeCrew World”。
  await page.locator('.ui-world-chip').click({ timeout: 20_000 });
  const card = page.locator('.ui-world__building.is-connected');
  await card.waitFor({ timeout: 10_000 });
  await page.waitForTimeout(600);
  mkdirSync(out, { recursive: true });
  await page.locator('#ui-world').screenshot({ path: join(out, 'world-predio.png'), animations: 'disabled' });
  console.log('salvo:', join(out, 'world-predio.png'));

  await card.getByRole('button', { name: 'Ver o que foi enviado' }).click();
  await page.locator('.ui-world-sent__json').waitFor({ timeout: 10_000 });
  await page.waitForTimeout(500);
  await page.locator('.ui-world-sent').screenshot({ path: join(out, 'world-enviado.png'), animations: 'disabled' });
  console.log('salvo:', join(out, 'world-enviado.png'));

  // 城市（Mundo 按钮）：固定时间，相机停在广场和我的楼之间，不带办公室的提示。
  const city = async (hora, extra = '') => {
    await page.goto(`${base}/?mock=1&world=approved&scene=city&hora=${hora}${extra}`, { waitUntil: 'load', timeout: 60_000 });
    await page.waitForFunction(() => window.officecrew?.city?.scene()?.me(), null, { timeout: 20_000 });
    await page.addStyleTag({ content: '.ui-toasts { display: none !important; }' });
    await page.mouse.move(2, 400);
  };
  await city('19:10');
  await page.evaluate(() => window.officecrew.city.scene().lookAt(47, 20.5, 1.5));
  await page.waitForTimeout(2500);
  await page.screenshot({ path: join(out, 'world-cidade.png') });
  console.log('salvo:', join(out, 'world-cidade.png'));

  // 鼠标悬停时邻居楼的卡片（地块 4,1：正面外墙，门在南侧人行道上）。
  await city('14');
  await page.evaluate(() => window.officecrew.city.scene().lookAt(70, 17, 2));
  await page.waitForTimeout(900);
  const lot = await page.evaluate(() => {
    const s = window.officecrew.city.scene();
    return { a: s.toScreen(65.5, 12), b: s.toScreen(78.5, 25), c: s.toScreen(72, 17) };
  });
  await page.mouse.move(lot.c.x, lot.c.y);
  const hover = page.locator('.ui-city-card');
  await hover.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(500);
  const box = await hover.boundingBox();
  const x0 = Math.max(0, Math.min(lot.a.x, box.x) - 16);
  const y0 = Math.max(0, Math.min(lot.a.y, box.y) - 16);
  const x1 = Math.min(1400, Math.max(lot.b.x, box.x + box.width) + 16);
  const y1 = Math.min(900, Math.max(lot.b.y, box.y + box.height) + 16);
  await page.screenshot({ path: join(out, 'world-cartao.png'), clip: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } });
  console.log('salvo:', join(out, 'world-cartao.png'));

  // 拜访（阶段 4）：走到邻居家的门（地块 4,1，灯亮着）并按 E。
  await city('14');
  const neighbor = await page.evaluate(() => {
    const s = window.officecrew.city.scene();
    const b = [...s.state.buildings.values()].find((x) => x.lot.x === 4 && x.lot.y === 1);
    return b ? { id: b.id, door: s.doorOf(b.id) } : null;
  });
  if (!neighbor?.door) throw new Error('sem o prédio do vizinho no lote (4,1)');
  await page.evaluate((d) => window.officecrew.city.scene().walkTo(d.x, d.y + 0.3), neighbor.door);
  await page.waitForFunction((d) => {
    const m = window.officecrew.city.scene().me();
    return m && !m.moving && Math.hypot(m.x - d.x, m.y - d.y) < 1.2;
  }, neighbor.door, { timeout: 20_000 });
  const apiDuringVisit = [];
  const onRequest = (r) => {
    if (new URL(r.url()).pathname.startsWith('/api/')) apiDuringVisit.push(r.url());
  };
  page.on('request', onRequest);
  await page.keyboard.press('e');
  await page.waitForFunction(() => !!window.officecrew.city.scene().visit(), null, { timeout: 10_000 });
  // 楼里的社交（阶段 5）：在门厅盖一个印章（会进入前台墙板），但不让提示出现在照片里
  await page.addStyleTag({ content: '.ui-city-toast { display: none !important; }' });
  await page.locator('.ui-visit-social__stamp').click();
  await page.locator('.ui-visit-social__choice[data-stamp="rocket"]').click();
  await page.mouse.move(700, 880);
  await page.waitForTimeout(2600);
  await page.screenshot({ path: join(out, 'world-visita.png') });
  console.log('salvo:', join(out, 'world-visita.png'));
  // 侧栏：正在等待主人的那个人的卡片
  await page.locator('.ui-visit-agent', { hasText: 'Beatriz' }).click();
  await page.waitForTimeout(900);
  await page.locator('.ui-visit-panel').screenshot({ path: join(out, 'world-visita-painel.png') });
  console.log('salvo:', join(out, 'world-visita-painel.png'));
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.officecrew.city.scene().visit(), null, { timeout: 10_000 });
  page.off('request', onRequest);
  const outside = apiDuringVisit.filter((u) => !new URL(u).pathname.startsWith('/api/world/'));
  if (outside.length) problems.push(`[visita] rotas fora de /api/world/: ${outside.join(', ')}`);

  // 打招呼转盘（G）：当某个 bot 经过我家门附近时，配上互相打招呼的气泡。
  await city('15:30');
  await page.waitForFunction(
    () => {
      const s = window.officecrew.city.scene();
      const me = s.me();
      return [...s.state.players.values()].some((p) => Math.abs(p.info.pos.y - me.y) < 2 && Math.abs(p.info.pos.x - me.x - 5) < 1.5);
    },
    null,
    { timeout: 60_000, polling: 50 },
  );
  await page.keyboard.press('g');
  await page.locator('.ui-city-wheel').waitFor({ state: 'visible', timeout: 5_000 });
  await page.waitForTimeout(700);
  const wheel = await page.evaluate(() => {
    const el = document.querySelector('.ui-city-wheel');
    return { x: parseFloat(el.style.getPropertyValue('--cx')), y: parseFloat(el.style.getPropertyValue('--cy')) };
  });
  await page.screenshot({ path: join(out, 'world-social.png'), clip: { x: Math.max(0, wheel.x - 380), y: Math.max(0, wheel.y - 230), width: 760, height: 420 } });
  console.log('salvo:', join(out, 'world-social.png'));

  // 夜晚的广场：本周目标的温度计（烟花期间是满的）、市政厅、彩旗和烟花。
  await city('20:40', '&fireworks=1');
  await page.evaluate(() => window.officecrew.city.scene().lookAt(21, 6, 2));
  await page.locator('.ui-city-testfw').click();
  await page.addStyleTag({ content: '.ui-city-testfw, .ui-city-toast { display: none !important; }' });
  await page.waitForTimeout(1250);
  await page.screenshot({ path: join(out, 'world-praca.png'), clip: { x: 260, y: 130, width: 880, height: 640 } });
  console.log('salvo:', join(out, 'world-praca.png'));
} finally {
  await browser.close();
  await vite?.close();
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
