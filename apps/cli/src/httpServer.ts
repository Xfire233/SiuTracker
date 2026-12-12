import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { AI_TOOL_DEFINITIONS, type AiToolExecutionResult } from '@siutracker/core';
import { runExternalTool, withSerializedExecution, type ExternalDatasource } from './datasource';

const MAX_JSON_BODY_BYTES = 1024 * 1024; // 1 MiB
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 3789;

export interface LocalHttpServerOptions {
  datasource: ExternalDatasource;
  allowWrite: boolean;
  host?: string;
  port?: number;
  token?: string;
  corsOrigin?: string;
}

export interface LocalHttpServerHandle {
  server: Server;
  url: string;
  host: string;
  port: number;
  token: string;
  tokenGenerated: boolean;
  close: () => Promise<void>;
}

class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function isLoopbackHost(rawHost: string): boolean {
  const normalized = rawHost.trim().replace(/^\[|\]$/g, '').toLowerCase();
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}

function verifyBearerToken(authHeader: string | undefined, expectedToken: string): boolean {
  if (typeof authHeader !== 'string') return false;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const presented = Buffer.from(match[1]!, 'utf8');
  const expected = Buffer.from(expectedToken, 'utf8');
  if (presented.length !== expected.length) return false;
  return timingSafeEqual(presented, expected);
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const { promise, resolve, reject } = Promise.withResolvers<unknown>();
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let settled = false;

  const fail = (err: Error) => {
    if (settled) return;
    settled = true;
    reject(err);
  };

  req.on('data', (chunk: Buffer | string) => {
    if (settled) return;
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    totalBytes += buf.length;
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      chunks.length = 0;
      req.resume();
      fail(new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 1 MiB limit.'));
      return;
    }
    chunks.push(buf);
  });

  req.on('end', () => {
    if (settled) return;
    settled = true;
    const raw = Buffer.concat(chunks, totalBytes).toString('utf8').trim();
    if (!raw) {
      resolve({});
      return;
    }
    try {
      resolve(JSON.parse(raw));
    } catch {
      reject(new HttpError(400, 'INVALID_JSON', 'Request body must be valid JSON.'));
    }
  });

  req.on('error', (err) => {
    fail(err instanceof Error ? err : new Error(String(err)));
  });

  return promise;
}

function parseQueryBool(sp: URLSearchParams, key: string): boolean | undefined {
  if (!sp.has(key)) return undefined;
  const raw = sp.get(key)!.trim().toLowerCase();
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  throw new HttpError(400, 'INVALID_ARGS', `Invalid boolean query parameter "${key}".`);
}

function parseQueryInt(sp: URLSearchParams, key: string): number | undefined {
  if (!sp.has(key)) return undefined;
  const raw = sp.get(key)!.trim();
  if (!/^-?\d+$/.test(raw)) {
    throw new HttpError(400, 'INVALID_ARGS', `Invalid integer query parameter "${key}".`);
  }
  return Number.parseInt(raw, 10);
}

function parseQueryCsv(sp: URLSearchParams, key: string): string[] | undefined {
  if (!sp.has(key)) return undefined;
  return sp
    .get(key)!
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function checkParsedQuery(sp: URLSearchParams, args: Record<string, unknown>): void {
  for (const key of sp.keys()) {
    if (!Object.hasOwn(args, key) || sp.getAll(key).length !== 1) {
      throw new HttpError(400, 'INVALID_ARGS', 'Unknown or repeated query parameter: ' + key);
    }
  }
}

function mapToolErrorStatus(code: Extract<AiToolExecutionResult, { ok: false }>['code']): number {
  switch (code) {
    case 'WRITE_DISABLED':
      return 403;
    case 'NOT_FOUND':
    case 'UNKNOWN_TOOL':
      return 404;
    case 'STALE':
      return 409;
    case 'INVALID_ARGS':
    case 'VALIDATION_FAILED':
      return 400;
  }
}

export async function startLocalHttpServer(options: LocalHttpServerOptions): Promise<LocalHttpServerHandle> {
  const rawHost = (options.host ?? DEFAULT_HOST).trim();
  if (!isLoopbackHost(rawHost)) {
    throw new Error(`Refusing to bind non-loopback host "${rawHost}". Only 127.0.0.1, localhost, or ::1 is allowed.`);
  }
  const listenHost = rawHost.toLowerCase() === 'localhost' ? DEFAULT_HOST : rawHost.replace(/^\[|\]$/g, '');
  const port = options.port ?? DEFAULT_PORT;

  let allowedCorsOrigin: string | null = null;
  if (options.corsOrigin !== undefined) {
    const trimmedCors = options.corsOrigin.trim();
    if (trimmedCors === '*') {
      throw new Error('Refusing wildcard CORS origin "*". Pass an explicit origin or omit corsOrigin.');
    }
    if (trimmedCors.length > 0) {
      const url = URL.canParse(trimmedCors) ? new URL(trimmedCors) : null;
      if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
          url.pathname !== '/' || /[?#\\\s]/.test(trimmedCors)) {
        throw new Error('Expected a single bare http(s) CORS origin.');
      }
      allowedCorsOrigin = url.origin;
    }
  }

  const trimmedToken = options.token?.trim() ?? '';
  if (/[^!-~]/.test(trimmedToken)) throw new Error('Bearer token must contain only visible ASCII without spaces.');
  const tokenGenerated = trimmedToken.length === 0;
  const token = tokenGenerated ? randomBytes(32).toString('hex') : trimmedToken;
  const enqueue = withSerializedExecution();

  const applyCors = (res: ServerResponse): void => {
    if (allowedCorsOrigin !== null) {
      res.setHeader('Access-Control-Allow-Origin', allowedCorsOrigin);
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Vary', 'Origin');
    }
  };

  const sendJson = (res: ServerResponse, status: number, payload: unknown): void => {
    if (res.writableEnded) return;
    applyCors(res);
    const body = JSON.stringify(payload);
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(body);
  };

  const runTool = async (
    toolName: string,
    args: unknown,
    serialize: boolean,
  ): Promise<{ status: number; body: unknown }> => {
    const exec = async () => {
      const result = await runExternalTool(options.datasource, toolName, args, options.allowWrite);
      if (!result.ok) {
        return {
          status: mapToolErrorStatus(result.code),
          body: {
            ok: false,
            code: result.code,
            message: result.message,
            ...(result.details ? { details: result.details } : {}),
          },
        };
      }
      return {
        status: 200,
        body: { ok: true, data: result.data },
      };
    };

    return serialize ? enqueue(exec) : exec();
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = (req.method ?? 'GET').toUpperCase();

    if (method === 'OPTIONS') {
      applyCors(res);
      res.statusCode = 204;
      res.end();
      return;
    }

    const target = req.url ?? '/';
    if (!target.startsWith('/') || target.startsWith('//') || target.includes('\\')) {
      throw new HttpError(400, 'INVALID_ARGS', 'Invalid request target.');
    }
    const parsedUrl = new URL(target, 'http://127.0.0.1');
    const pathname = parsedUrl.pathname;
    const sp = parsedUrl.searchParams;

    if (method === 'GET' && pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        mode: options.allowWrite ? 'read-write' : 'read-only',
      });
      return;
    }

    if (!verifyBearerToken(req.headers.authorization, token)) {
      sendJson(res, 401, {
        ok: false,
        code: 'UNAUTHORIZED',
        message: 'Missing or invalid Bearer token.',
      });
      return;
    }

    if (method === 'POST' && parsedUrl.search) {
      throw new HttpError(400, 'INVALID_ARGS', 'Pass tool options, including dryRun, in the JSON body, not the query string.');
    }

    if (method === 'GET' && pathname === '/v1/tools') {
      sendJson(res, 200, {
        ok: true,
        data: {
          allowWrite: options.allowWrite,
          tools: AI_TOOL_DEFINITIONS,
        },
      });
      return;
    }

    if (method === 'GET' && pathname === '/v1/tasks') {
      const rawParentId = sp.get('parentId');
      const args: Record<string, unknown> = {
        ...(sp.has('status') ? { status: sp.get('status') } : {}),
        ...(rawParentId !== null ? { parentId: rawParentId === 'null' ? null : rawParentId } : {}),
        ...(sp.has('tagId') ? { tagId: sp.get('tagId') } : {}),
        ...(sp.has('priority') ? { priority: sp.get('priority') } : {}),
        ...(sp.has('focusedOnly') ? { focusedOnly: parseQueryBool(sp, 'focusedOnly') } : {}),
        ...(sp.has('hasDue') ? { hasDue: parseQueryBool(sp, 'hasDue') } : {}),
        ...(sp.has('hasDate') ? { hasDate: parseQueryBool(sp, 'hasDate') } : {}),
        ...(sp.has('includeDeleted') ? { includeDeleted: parseQueryBool(sp, 'includeDeleted') } : {}),
        ...(sp.has('limit') ? { limit: parseQueryInt(sp, 'limit') } : {}),
      };
      checkParsedQuery(sp, args);
      const out = await runTool('list_tasks', args, false);
      sendJson(res, out.status, out.body);
      return;
    }

    if (method === 'GET' && pathname.startsWith('/v1/tasks/')) {
      const encodedId = pathname.slice('/v1/tasks/'.length);
      if (!encodedId || encodedId.includes('/')) {
        throw new HttpError(404, 'NOT_FOUND', `Route not found: ${method} ${pathname}`);
      }
      let taskId: string;
      try {
        taskId = decodeURIComponent(encodedId);
      } catch {
        throw new HttpError(400, 'INVALID_ARGS', 'Invalid task id encoding in URL.');
      }
      const out = await runTool('get_task', { taskId }, false);
      sendJson(res, out.status, out.body);
      return;
    }

    if (method === 'GET' && pathname === '/v1/tags') {
      const out = await runTool('list_tags', {}, false);
      sendJson(res, out.status, out.body);
      return;
    }

    if (method === 'GET' && pathname === '/v1/search') {
      const args: Record<string, unknown> = {
        ...(sp.has('query') ? { query: sp.get('query') } : {}),
        ...(sp.has('statuses') ? { statuses: parseQueryCsv(sp, 'statuses') } : {}),
        ...(sp.has('priorities') ? { priorities: parseQueryCsv(sp, 'priorities') } : {}),
        ...(sp.has('tagIds') ? { tagIds: parseQueryCsv(sp, 'tagIds') } : {}),
        ...(sp.has('tagMatch') ? { tagMatch: sp.get('tagMatch') } : {}),
        ...(sp.has('dueState') ? { dueState: sp.get('dueState') } : {}),
        ...(sp.has('dateState') ? { dateState: sp.get('dateState') } : {}),
        ...(sp.has('focusedOnly') ? { focusedOnly: parseQueryBool(sp, 'focusedOnly') } : {}),
        ...(sp.has('pinnedOnly') ? { pinnedOnly: parseQueryBool(sp, 'pinnedOnly') } : {}),
        ...(sp.has('limit') ? { limit: parseQueryInt(sp, 'limit') } : {}),
      };
      checkParsedQuery(sp, args);
      const out = await runTool('search_tasks', args, false);
      sendJson(res, out.status, out.body);
      return;
    }

    if (method === 'GET' && pathname === '/v1/focus-inbox') {
      const out = await runTool('get_focus_and_inbox', {}, false);
      sendJson(res, out.status, out.body);
      return;
    }

    if (method === 'GET' && pathname === '/v1/overdue-upcoming') {
      const args: Record<string, unknown> = {
        ...(sp.has('days') ? { days: parseQueryInt(sp, 'days') } : {}),
      };
      checkParsedQuery(sp, args);
      const out = await runTool('get_overdue_and_upcoming', args, false);
      sendJson(res, out.status, out.body);
      return;
    }

    if (method === 'POST' && pathname === '/v1/propose') {
      const body = await readJsonBody(req);
      const out = await runTool('propose_changes', body, false);
      sendJson(res, out.status, out.body);
      return;
    }

    if (method === 'POST' && pathname === '/v1/apply') {
      const body = await readJsonBody(req);
      const out = await runTool('apply_changes', body, true);
      sendJson(res, out.status, out.body);
      return;
    }

    if (method === 'POST' && pathname.startsWith('/v1/tools/')) {
      const encodedName = pathname.slice('/v1/tools/'.length);
      if (!encodedName || encodedName.includes('/')) {
        throw new HttpError(404, 'NOT_FOUND', `Route not found: ${method} ${pathname}`);
      }
      let toolName: string;
      try {
        toolName = decodeURIComponent(encodedName);
      } catch {
        throw new HttpError(400, 'INVALID_ARGS', 'Invalid tool name encoding in URL.');
      }
      const body = await readJsonBody(req);
      const out = await runTool(toolName, body, toolName === 'apply_changes');
      sendJson(res, out.status, out.body);
      return;
    }

    throw new HttpError(404, 'NOT_FOUND', `Route not found: ${method} ${pathname}`);
  };

  const server = createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      if (err instanceof HttpError) {
        if (err.status === 413 && !res.headersSent) {
          res.setHeader('Connection', 'close');
          res.once('finish', () => req.destroy());
        }
        sendJson(res, err.status, {
          ok: false,
          code: err.code,
          message: err.message,
        });
        return;
      }
      const message = err instanceof Error ? err.message : 'Internal server error.';
      sendJson(res, 500, {
        ok: false,
        code: 'INTERNAL_ERROR',
        message,
      });
    });
  });

  const { promise: listenPromise, resolve: resolveListen, reject: rejectListen } = Promise.withResolvers<void>();
  server.once('error', rejectListen);
  server.listen(port, listenHost, () => {
    server.off('error', rejectListen);
    resolveListen();
  });
  await listenPromise;

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Failed to resolve bound server port.');
  }

  const boundPort = addr.port;
  const formattedHost = listenHost.includes(':') ? `[${listenHost}]` : listenHost;
  const url = `http://${formattedHost}:${boundPort}`;

  return {
    server,
    url,
    host: listenHost,
    port: boundPort,
    token,
    tokenGenerated,
    close: () => {
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      server.close((err) => (err ? reject(err) : resolve()));
      server.closeAllConnections();
      return promise;
    },
  };
}
