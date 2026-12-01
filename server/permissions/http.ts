// /api/permissions 的路由（通过办公室应答）。开关（本地 bind + 本地 Host）已在
// http/app.ts 校验；guard（http/guard.ts）已要求 POST 带 JSON 和本地 Origin（防 CSRF）。
//
//   POST /api/permissions                 (hook)    注册请求: 201 {id, expiresAt} 或 200 {skip}
//                                                   （Codex 的 hook 还会发送 provider: "codex"、account 和 codexHome）
//   GET  /api/permissions/:id/wait        (hook)    long-poll: {status: pending | decided | released}
//   GET  /api/permissions/:id             (页面)    含参数的详情（命令、diff……）
//   POST /api/permissions/:id/decision    (页面)    {behavior: allow | deny | terminal | answer, message?, answers?, ...}
import type { IncomingMessage, ServerResponse } from 'node:http';
import { HttpError, readJson, sendJson } from '../http/app';
import { InvalidRequest, parseDecision, WAIT_MAX_MS, type PermissionRegistry } from './registry';
import { tr } from '../../shared/i18n';

const ITEM = /^\/api\/permissions\/([^/]+)(?:\/(wait|decision))?$/;

function methodNotAllowed(res: ServerResponse, allow: string): void {
  res.setHeader('Allow', allow);
  sendJson(res, 405, { error: tr('不允许此方法') });
}

function fail(res: ServerResponse, err: unknown): void {
  if (res.headersSent) return void res.destroy();
  if (err instanceof HttpError) sendJson(res, err.status, { error: err.message });
  else if (err instanceof InvalidRequest) sendJson(res, 400, { error: err.message });
  else sendJson(res, 500, { error: tr('内部错误') });
}

/** 由 `?timeout=`（秒）指定的等待时长，上限为 WAIT_MAX_MS。 */
export function waitMs(url: URL): number {
  const raw = Number(url.searchParams.get('timeout'));
  if (!Number.isFinite(raw) || raw <= 0) return WAIT_MAX_MS;
  return Math.min(WAIT_MAX_MS, Math.max(50, raw * 1_000));
}

export function createPermissionRoutes(registry: PermissionRegistry): (req: IncomingMessage, res: ServerResponse, path: string) => void {
  const register = async (req: IncomingMessage, res: ServerResponse) => {
    const body = await readJson(req);
    const r = registry.register(body);
    if ('skip' in r) sendJson(res, 200, { skip: r.skip });
    else sendJson(res, 201, r);
  };

  const wait = (req: IncomingMessage, res: ServerResponse, id: string) => {
    const w = registry.wait(id, waitMs(new URL(req.url ?? '/', 'http://localhost')));
    if (!w) return sendJson(res, 404, { error: tr('未知请求') });
    req.socket.setTimeout(0);
    // 响应之前连接已关闭（hook 已死或放弃）：结束等待。
    res.on('close', () => {
      if (!res.writableEnded) w.cancel();
    });
    w.result.then(
      (result) => {
        if (!res.destroyed && !res.writableEnded) sendJson(res, 200, result);
      },
      (err) => fail(res, err),
    );
  };

  const decide = async (req: IncomingMessage, res: ServerResponse, id: string) => {
    const d = parseDecision(await readJson(req));
    if (!d) {
      throw new HttpError(400, 'esperado {behavior: "allow" | "deny" | "terminal", message?, interrupt?, suggestion?} ou {behavior: "answer", answers: [{question, options?, other?}]}');
    }
    switch (registry.decide(id, d)) {
      case 'ok':
        return sendJson(res, 200, { ok: true });
      case 'not-found':
        return sendJson(res, 404, { error: tr('未知请求：已回答、已过期或已在终端回答') });
      case 'conflict':
        return sendJson(res, 409, { error: tr('此请求已处理') });
      case 'invalid':
        return sendJson(res, 400, { error: tr('此请求的规则建议未知') });
      case 'invalid-answer':
        return sendJson(res, 400, { error: tr('回答不适用于此请求：问题需使用 "answer"（每题一次，使用其选项）；其他请求使用 "allow" 或 "deny"') });
      case 'unsupported':
        return sendJson(res, 400, { error: tr('Codex 不接受 OfficeCrew 的中断或“始终允许”：请批准、拒绝（可填写原因）或在终端回答') });
    }
  };

  return (req, res, path) => {
    const method = req.method ?? 'GET';
    if (path === '/api/permissions') {
      if (method !== 'POST') return methodNotAllowed(res, 'POST');
      register(req, res).catch((err) => fail(res, err));
      return;
    }
    const m = ITEM.exec(path);
    if (!m) return sendJson(res, 404, { error: tr('未知路由') });
    let id: string;
    try {
      id = decodeURIComponent(m[1]);
    } catch {
      return sendJson(res, 400, { error: tr('ID 无效') });
    }
    if (m[2] === 'wait') {
      if (method !== 'GET') return methodNotAllowed(res, 'GET');
      return wait(req, res, id);
    }
    if (m[2] === 'decision') {
      if (method !== 'POST') return methodNotAllowed(res, 'POST');
      decide(req, res, id).catch((err) => fail(res, err));
      return;
    }
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(res, 'GET');
    const detail = registry.detail(id);
    if (detail) sendJson(res, 200, detail);
    else sendJson(res, 404, { error: tr('未知请求') });
  };
}
