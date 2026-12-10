import { AI_TOOL_DEFINITIONS, executeAiTool, isPlainObject } from '@siutracker/core';
import {
  createToolContext,
  parseDatasourceFlags,
  requireDatasource,
  withSerializedExecution,
  type ExternalDatasource,
} from '../../cli/src/datasource';

type FramingMode = 'ndjson' | 'content-length';

const HELP_TEXT = `SiuTracker MCP stdio server (read-only by default)

Usage:
  siutracker-mcp [options]

Datasource options:
  --file <path>                JSON backup file (env: SIUTRACKER_FILE)
  --webdav-url <url>           WebDAV vault base URL (env: SIUTRACKER_WEBDAV_URL)
  --webdav-user <user>         WebDAV username (env: SIUTRACKER_WEBDAV_USER)
  --webdav-pass <pass>         WebDAV password (env: SIUTRACKER_WEBDAV_PASS)
  --webdav-passphrase <pass>   WebDAV E2EE passphrase (env: SIUTRACKER_WEBDAV_PASSPHRASE)
  --webdav-device-id <id>      Device id for WebDAV snapshots (env: SIUTRACKER_WEBDAV_DEVICE_ID)
  --allow-write                Explicitly permit mutations (default: false)
  --help, -h                   Show this usage message on stderr and exit
`;

function sendJsonRpc(payload: unknown, framing: FramingMode): void {
  const json = JSON.stringify(payload);
  if (framing === 'content-length') {
    const byteLen = Buffer.byteLength(json, 'utf8');
    process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

function makeToolDefinitions() {
  return AI_TOOL_DEFINITIONS.map((def) => ({
    name: def.name,
    description: def.description,
    inputSchema: def.inputSchema,
    annotations: {
      readOnlyHint: def.mode === 'read',
      destructiveHint: false,
      idempotentHint: def.mode === 'read',
    },
  }));
}

async function handleRpcMessage(
  rawJson: string,
  framing: FramingMode,
  datasource: ExternalDatasource,
  allowWrite: boolean,
  enqueue: <T>(fn: () => Promise<T>) => Promise<T>,
): Promise<void> {
  let msg: unknown;
  try {
    msg = JSON.parse(rawJson);
  } catch {
    sendJsonRpc(
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      },
      framing,
    );
    return;
  }

  if (!isPlainObject(msg) || typeof msg.method !== 'string') {
    if (isPlainObject(msg) && 'id' in msg && msg.id !== undefined) {
      sendJsonRpc(
        {
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32600, message: 'Invalid Request' },
        },
        framing,
      );
    } else if (!isPlainObject(msg)) {
      sendJsonRpc(
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid Request' },
        },
        framing,
      );
    }
    return;
  }

  const hasId = 'id' in msg && msg.id !== undefined;
  const id = msg.id;
  const method = msg.method;
  const params = msg.params;

  if (method === 'notifications/initialized' || (!hasId && method.startsWith('notifications/'))) {
    return;
  }

  if (method === 'initialize') {
    if (!hasId) return;
    const requestedVersion =
      isPlainObject(params) && typeof params.protocolVersion === 'string' && params.protocolVersion.trim()
        ? params.protocolVersion.trim()
        : '2025-03-26';
    sendJsonRpc(
      {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: requestedVersion,
          capabilities: {
            tools: {
              listChanged: false,
            },
          },
          serverInfo: {
            name: 'siutracker-mcp',
            version: '0.1.0',
          },
        },
      },
      framing,
    );
    return;
  }

  if (method === 'ping') {
    if (!hasId) return;
    sendJsonRpc({ jsonrpc: '2.0', id, result: {} }, framing);
    return;
  }

  if (method === 'tools/list') {
    if (!hasId) return;
    sendJsonRpc(
      {
        jsonrpc: '2.0',
        id,
        result: {
          tools: makeToolDefinitions(),
        },
      },
      framing,
    );
    return;
  }

  if (method === 'tools/call') {
    if (!isPlainObject(params) || typeof params.name !== 'string' || !params.name.trim()) {
      if (hasId) {
        sendJsonRpc(
          {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: 'Invalid params: "name" must be a non-empty string.' },
          },
          framing,
        );
      }
      return;
    }
    const toolName = params.name.trim();
    const rawArgs = params.arguments;

    const toolResult = await enqueue(async () => {
      try {
        const ctx = createToolContext(allowWrite);
        const loaded = await datasource.load();
        const res = executeAiTool(loaded.state, toolName, rawArgs, ctx);
        if (res.ok && res.mutated && res.nextState) {
          await datasource.save(res.nextState, loaded, ctx.nowIso);
        }
        const payload = res.ok
          ? { ok: true, data: res.data }
          : {
              ok: false,
              code: res.code,
              message: res.message,
              ...(res.details ? { details: res.details } : {}),
            };
        return {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
          isError: !res.ok,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: false,
                code: 'DATASOURCE_ERROR',
                message,
              }),
            },
          ],
          isError: true,
        };
      }
    });

    if (hasId) {
      sendJsonRpc(
        {
          jsonrpc: '2.0',
          id,
          result: toolResult,
        },
        framing,
      );
    }
    return;
  }

  if (hasId) {
    sendJsonRpc(
      {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      },
      framing,
    );
  }
}

function skipLeadingNewlines(buf: Buffer): Buffer {
  let idx = 0;
  while (idx < buf.length && (buf[idx] === 0x0d || buf[idx] === 0x0a)) {
    idx += 1;
  }
  return idx === 0 ? buf : buf.subarray(idx);
}

function startServer(): void {
  const rawArgv = process.argv.slice(2);
  for (const arg of rawArgv) {
    if (arg === '--') break;
    if (arg === '--help' || arg === '-h') {
      process.stderr.write(HELP_TEXT);
      return;
    }
  }

  const parsedFlags = parseDatasourceFlags(rawArgv);
  const datasource = requireDatasource(parsedFlags.config);
  const allowWrite = parsedFlags.allowWrite;
  const enqueue = withSerializedExecution();

  let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let lastFraming: FramingMode = 'ndjson';
  let dispatchChain: Promise<void> = Promise.resolve();

  const dispatchMessage = (rawJson: string, framing: FramingMode) => {
    dispatchChain = dispatchChain.then(() =>
      handleRpcMessage(rawJson, framing, datasource, allowWrite, enqueue).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        process.stderr.write(`MCP internal error: ${msg}\n`);
      }),
    );
  };

  const drainBuffer = (eof: boolean) => {
    while (buffer.length > 0) {
      buffer = skipLeadingNewlines(buffer);
      if (buffer.length === 0) break;

      const nlIdx = buffer.indexOf(0x0a);
      const firstLinePreview = (nlIdx === -1 ? buffer : buffer.subarray(0, nlIdx)).toString('ascii');
      if (/^(?:Content-Length|Content-Type)\s*:/i.test(firstLinePreview)) {
        let sepIdx = buffer.indexOf('\r\n\r\n');
        let sepLen = 4;
        if (sepIdx === -1) {
          sepIdx = buffer.indexOf('\n\n');
          sepLen = 2;
        }
        if (sepIdx === -1) {
          if (eof) {
            buffer = Buffer.alloc(0);
          }
          break;
        }
        const headerBlock = buffer.subarray(0, sepIdx).toString('ascii');
        const lenMatch = /(?:^|\r?\n)Content-Length\s*:\s*(\d+)/i.exec(headerBlock);
        if (!lenMatch) {
          buffer = buffer.subarray(sepIdx + sepLen);
          lastFraming = 'content-length';
          sendJsonRpc(
            {
              jsonrpc: '2.0',
              id: null,
              error: { code: -32700, message: 'Parse error: missing Content-Length header.' },
            },
            lastFraming,
          );
          continue;
        }
        const bodyLen = Number.parseInt(lenMatch[1]!, 10);
        const bodyStart = sepIdx + sepLen;
        if (buffer.length < bodyStart + bodyLen) {
          break;
        }
        const bodyText = buffer.subarray(bodyStart, bodyStart + bodyLen).toString('utf8');
        buffer = buffer.subarray(bodyStart + bodyLen);
        lastFraming = 'content-length';
        dispatchMessage(bodyText, 'content-length');
        continue;
      }

      if (nlIdx === -1) {
        if (!eof) break;
        const tailText = buffer.toString('utf8').trim();
        buffer = Buffer.alloc(0);
        if (tailText) {
          lastFraming = 'ndjson';
          dispatchMessage(tailText, 'ndjson');
        }
        break;
      }

      const line = buffer.subarray(0, nlIdx).toString('utf8').trim();
      buffer = buffer.subarray(nlIdx + 1);
      if (!line) continue;
      lastFraming = 'ndjson';
      dispatchMessage(line, 'ndjson');
    }
  };

  process.stdin.on('data', (chunk: Buffer | string) => {
    const bufChunk = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    buffer = Buffer.concat([buffer, bufChunk]);
    drainBuffer(false);
  });

  process.stdin.on('end', () => {
    drainBuffer(true);
  });

  process.stdin.resume();
}

try {
  startServer();
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
}
