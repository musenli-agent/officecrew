// Codex 的 hook 事件（Codex 来源的“实时”部分）：hook 脚本把事件的 stdin 发送到
// POST /api/codex/events，路由再转到这里。Codex 来源（sources/codex/source.ts）实现它。

export interface CodexLive {
  /**
   * 把一个 Codex hook 事件（它的 stdin：`hook_event_name`、`session_id`、`agent_id`、`cwd`、
   * `tool_name`、`tool_use_id`、`tool_input`、`transcript_path`……）应用到办公室。`account` = 发送者的
   * Codex 账号（账号 id 或 CODEX_HOME 目录；缺失 = 从 `transcript_path` 或 thread 推断）。未知事件或
   * 与任何 Codex 账号都不匹配的会话返回 false。
   */
  applyHookEvent(account: string | undefined, input: Record<string, unknown>): boolean;
}
