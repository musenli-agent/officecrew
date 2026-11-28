// 客户端应用：store（数据）→ world（canvas）→ UI（面板）。由 main.ts 在加载当前语言的词典之后加载，
// 因为多个模块在加载时就会调用 tr()。
import { loadAccess } from './net/access';
import { OfficeStore } from './net/store';
import { createWorld, type WorldApi } from './world';
import { createUI } from './ui';
import type { CitySceneHost } from './ui/world/scene-switch';
import type { CityScene } from './world/city';
import { migrateLegacyKeys, safeLocalStorage } from './ui/prefs';
import { getLocale, tr } from '../../shared/i18n';

export function start(): void {
  // 首先要做的：world（钱包）和 UI（偏好设置）在创建时会读取 localStorage。
  migrateLegacyKeys(safeLocalStorage());

  // 所选语言（shared/i18n）：屏幕阅读器和浏览器翻译跟随 lang 属性。
  document.documentElement.lang = getLocale();
  document.querySelector('meta[name="description"]')?.setAttribute(
    'content',
    tr('Escritório virtual em pixel art que mostra, em tempo real, o que seus agentes do Claude Code estão fazendo.'),
  );

  const params = new URLSearchParams(location.search);
  const store = new OfficeStore({ mock: params.has('mock') });
  const worldCanvas = document.getElementById('world') as HTMLCanvasElement;
  const uiRoot = document.getElementById('ui') as HTMLElement;
  const world = createWorld(worldCanvas, store);
  const city = cityHost({ world, worldCanvas, uiRoot, mock: store.mock, params, version: () => store.liveSnapshot?.meta.version ?? '' });
  createUI(uiRoot, store, world, city);
  // 本页面能做什么（本地端口或需登录的远程端口）会在首个快照之前到达（或
  // 在几秒内放弃，沿用之前的规则）。
  if (store.mock) store.connect();
  else {
    void loadAccess().finally(() => store.connect());
    // 重新连接（服务器重启、手机从锁定中回来）：权限可能已变化，登录也可能
    // 已过期（loadAccess 会跳到登录界面）。
    let opened = false;
    store.on('connection', (state) => {
      if (state === 'open') {
        if (opened) void loadAccess();
        opened = true;
      } else if (state === 'closed' && opened) void loadAccess();
    });
  }

  // 方便通过浏览器控制台调试。
  Object.assign(window, { officecrew: { store, world, city } });
}

/**
   * OfficeCrew World 的城市场景（“世界”按钮）：覆盖在办公室之上的第二个 canvas，只在第一次打开时
   * 加载（不用 World 的人不会下载城市）。城市显示在屏幕上时，办公室停止绘制，键盘输入交给城市；
   * Esc 或“办公室”按钮返回。
   */
function cityHost(o: { world: WorldApi; worldCanvas: HTMLCanvasElement; uiRoot: HTMLElement; mock: boolean; params: URLSearchParams; version: () => string }): CitySceneHost & { scene(): CityScene | null } {
  let scene: CityScene | null = null;
  let loading: Promise<CityScene> | null = null;
  let open = false;
  const canvas = document.createElement('canvas');
  canvas.id = 'city';
  canvas.hidden = true;
  o.worldCanvas.after(canvas);
  const load = (): Promise<CityScene> =>
    (loading ??= Promise.all([import('./world/city'), import('./net/world-stream')]).then(([m, ws]) => {
      // 演示模式：假城市（`?perf=N` 填充 N 个地块，用于测量）。实时模式：本机服务器的 stream
      // （GET /api/world/stream 和 POST /api/world/cmd）。
      const perf = Number(o.params.get('perf'));
      const buildings = o.mock && Number.isFinite(perf) && perf > 0 ? { buildings: perf } : {};
      // 假城市会记住我在这页面的两次 stream 之间所在的位置（和服务器一样，按账号区分）
      const memory = {};
      scene = m.createCityScene({
        canvas,
        uiRoot: o.uiRoot,
        openStream: () => ws.createWorldStream({ mock: o.mock, ...buildings, memory }),
        options: () => o.world.getOptions(),
        topInset: () => o.uiRoot.querySelector('.ui-topbar')?.getBoundingClientRect().bottom ?? 64,
        version: () => o.version(),
      });
      return scene;
    }));
  return {
    get open() {
      return open;
    },
    async show() {
      const s = await load();
      open = true;
      o.world.setSuspended?.(true);
      o.worldCanvas.hidden = true;
      s.show();
    },
    hide() {
      open = false;
      scene?.hide();
      o.worldCanvas.hidden = false;
      o.world.setSuspended?.(false);
    },
    zoomBy: (f) => scene?.zoomBy(f),
    recenter: () => scene?.recenter(),
    escape: () => scene?.escape() ?? false,
    visitOwn: () => scene?.visitOwn(),
    scene: () => scene,
  };
}
