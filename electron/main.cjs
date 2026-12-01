// OfficeCrew 桌面版主进程：用 Electron 自带的 Node（ELECTRON_RUN_AS_NODE）启动
// 内置服务器，再打开一个窗口加载 http://127.0.0.1:8181。服务器代码与前端产物放在
// extraResources（打包后）或项目 dist/（开发时）里，用户无需单独安装 Node。
const { app, BrowserWindow, dialog, utilityProcess } = require('electron');
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const fs = require('node:fs');
const { quitWhenLastWindowCloses } = require('./policy.cjs');

const HOST = '127.0.0.1';
const PORT = 8181;
const BASE_URL = `http://${HOST}:${PORT}`;

let serverProc = null;
let mainWindow = null;
let quitting = false;
const serverLog = [];

function desktopLogFile() {
  return path.join(os.homedir(), '.officecrew', 'desktop.log');
}

function appendLog(line) {
  const text = String(line).replace(/\s+$/, '');
  if (!text) return;
  const stamped = `[${new Date().toISOString()}] ${text}`;
  serverLog.push(stamped);
  if (serverLog.length > 400) serverLog.splice(0, serverLog.length - 400);
  try {
    const file = desktopLogFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${stamped}\n`);
  } catch {
    // 写日志失败不影响启动
  }
}

function pipeChildOutput(stream, prefix) {
  if (!stream) return;
  stream.on('data', (d) => {
    for (const line of d.toString().split(/\r?\n/)) {
      if (!line.trim()) continue;
      appendLog(`${prefix}${line}`);
      if (prefix.startsWith('err')) console.error(`[officecrew] ${line}`);
      else console.log(`[officecrew] ${line}`);
    }
  });
}

// 服务器入口：打包后位于 resources/officecrew/dist/server/index.js；
// 开发时位于项目根的 dist/server/index.js。
function serverEntry() {
  // 打包后服务器位于 resources/officecrew/...；开发时回退到项目 dist/。
  const packaged = path.join(process.resourcesPath, 'officecrew', 'dist', 'server', 'index.js');
  if (fs.existsSync(packaged)) return packaged;
  return path.join(__dirname, '..', 'dist', 'server', 'index.js');
}

// 只监听本机。会话历史等只读会话功能在服务端开启（界面「设置 › 显示会话历史」控制是否展示，
// 默认关闭）。仍关闭发消息、交互终端（node-pty 不在打包内）、World 和版本检查。
function serverEnv(asNode) {
  const env = {
    ...process.env,
    OFFICECREW_LANG: 'zh-CN',
    OFFICECREW_HOST: HOST,
    OFFICECREW_PORT: String(PORT),
    OFFICECREW_TERMINAL: '1',
    OFFICECREW_MENSAGENS: '0',
    OFFICECREW_PTY: '0',
    OFFICECREW_WORLD: '0',
    OFFICECREW_UPDATE_CHECK: '0',
    OFFICECREW_DEMO: '0',
  };
  // utilityProcess 自己带 --type=utility；若再设 ELECTRON_RUN_AS_NODE，子进程会把这些当 Node 参数并立刻退出。
  if (asNode) env.ELECTRON_RUN_AS_NODE = '1';
  else delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

function startServer() {
  const entry = serverEntry();
  appendLog(`服务器入口：${entry}`);
  if (!fs.existsSync(entry)) {
    appendLog(`找不到服务器文件：${entry}`);
    return;
  }
  const cwd = path.dirname(entry);
  if (utilityProcess && typeof utilityProcess.fork === 'function') {
    try {
      const child = utilityProcess.fork(entry, [], {
        cwd,
        env: serverEnv(false),
        stdio: ['ignore', 'pipe', 'pipe'],
        serviceName: 'officecrew-server',
      });
      pipeChildOutput(child.stdout, '');
      pipeChildOutput(child.stderr, 'err ');
      child.on('exit', (code) => {
        serverProc = null;
        if (!quitting) appendLog(`服务器已退出（code=${code}）`);
      });
      serverProc = {
        kill() {
          child.kill();
        },
      };
      return;
    } catch (err) {
      appendLog(`utilityProcess.fork 失败，改用 spawn：${err && err.message ? err.message : err}`);
    }
  }
  const child = spawn(process.execPath, [entry], {
    cwd,
    env: serverEnv(true),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  pipeChildOutput(child.stdout, '');
  pipeChildOutput(child.stderr, 'err ');
  child.on('error', (err) => {
    appendLog(`无法启动服务器进程：${err.message}`);
    dialog.showErrorBox('OfficeCrew 启动失败', `无法启动服务器进程：${err.message}`);
  });
  child.on('exit', (code, signal) => {
    serverProc = null;
    if (!quitting) appendLog(`服务器已退出（code=${code}${signal ? `, signal=${signal}` : ''}）`);
  });
  serverProc = child;
}

// 轮询 /api/health 直到服务器就绪。
function waitForServer(timeoutMs = 30000) {
  const start = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      if (Date.now() - start > timeoutMs) return resolve(false);
      const req = http.get(`${BASE_URL}/api/health`, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          try {
            if (res.statusCode === 200 && JSON.parse(body).ok === true) return resolve(true);
          } catch {
            // 未就绪：继续等待。
          }
          setTimeout(check, 250);
        });
      });
      req.on('error', () => setTimeout(check, 250));
      req.setTimeout(2000, () => req.destroy());
    };
    check();
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: 'OfficeCrew',
    backgroundColor: '#171722',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // 给界面一个明确标记（prefs 用它判断桌面版默认不显示会话历史）。
  // 不能只靠 UA 里的 Electron：别的 Electron 内嵌浏览器也会带上。
  const ua = mainWindow.webContents.getUserAgent();
  if (!/OfficeCrewDesktop\//.test(ua)) {
    mainWindow.webContents.setUserAgent(`${ua} OfficeCrewDesktop/${app.getVersion()}`);
  }

  mainWindow.loadURL(BASE_URL);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  startServer();
  const ok = await waitForServer();
  if (!ok) {
    const tail = serverLog.slice(-30).join('\n') || '（没有服务器输出）';
    dialog.showErrorBox(
      'OfficeCrew 启动失败',
      `内置服务器没有在预期时间内就绪。\n\n日志：${desktopLogFile()}\n\n${tail}`,
    );
    app.quit();
    return;
  }
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (quitWhenLastWindowCloses()) app.quit();
});

app.on('before-quit', () => {
  quitting = true;
  if (serverProc) {
    serverProc.kill('SIGTERM');
    serverProc = null;
  }
});
