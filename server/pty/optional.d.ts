// 交互式终端的可选依赖（optionalDependencies）：用动态 import() 加载，只供本地
// 类型使用（manager.ts、screen.ts）。在此声明，好让 typecheck 不依赖它们已安装。
declare module 'node-pty';
declare module '@xterm/headless';
declare module '@xterm/addon-serialize';
