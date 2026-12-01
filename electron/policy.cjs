'use strict';

/** macOS 关掉最后一个窗口后应用继续活着；其他系统退出。必须放在 electron/ 里：安装包的 asar 只带这一目录。 */
function quitWhenLastWindowCloses(platform = process.platform) {
  return platform !== 'darwin';
}

module.exports = { quitWhenLastWindowCloses };
