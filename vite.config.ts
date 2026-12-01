import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// OfficeCrew 客户端。在 `npm run dev` 时，服务端以 middleware 模式使用这份配置；
// `npm run dev:client` 只启动 Vite（用 ?mock=1 可在浏览器里使用模拟数据）。
export default defineConfig({
  root: r('./client'),
  // 浏览器里只加载当前语言的词典（client/src/main.ts），而不是三份：见 shared/locales/all.ts。
  resolve: { alias: [{ find: /^\.\/locales\/all$/, replacement: r('./shared/locales/none.ts') }] },
  publicDir: r('./client/public'),
  build: {
    outDir: r('./dist/client'),
    emptyOutDir: true,
    // 带 hash 的产物放到 /bundle/（服务端使用 immutable 缓存）；/assets/ 只留给
    // client/public（文件名固定，每次访问都会重新校验）。见 server/http/static.ts。
    assetsDir: 'bundle',
    assetsInlineLimit: 0,
    rollupOptions: { input: { main: r('./client/index.html') } },
  },
  server: {
    port: Number(process.env.VITE_PORT ?? 5173),
    proxy: {
      '/api': { target: `http://127.0.0.1:${process.env.OFFICECREW_PORT ?? 8181}` },
    },
  },
});
