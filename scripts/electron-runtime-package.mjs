// 打包时生成内置服务器识别项目根目录所需的 package.json（只保留版本与仓库）。
// 不能把根 package.json 直接放进 extraResources：electron-builder 会把同时出现在
// extraResources 里的 package.json 从 app.asar 中排除，Electron 启动时会报
// "package.json was not found in this archive"。换成不同源文件后就两者都保留。
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
// type 必须一起带过去：服务端 bundle 是 ESM，否则 Node 会重新解析并打印警告。
const runtime = { name: pkg.name, version: pkg.version, type: pkg.type, repository: pkg.repository };

writeFileSync(join(root, 'electron', 'runtime-package.json'), `${JSON.stringify(runtime, null, 2)}\n`);
