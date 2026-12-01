'use strict';

/** macOS 关掉最后一个窗口后应用继续活着；其他系统退出。桌面主进程用 electron/policy.cjs（asar 只带 electron/）。 */
function quitWhenLastWindowCloses(platform = process.platform) {
  return platform !== 'darwin';
}

module.exports = { quitWhenLastWindowCloses };
