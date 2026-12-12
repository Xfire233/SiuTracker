import { once } from 'node:events';
import { AI_TOOL_DEFINITIONS, isPlainObject } from '@siutracker/core';
import {
  runExternalTool,
  parseDatasourceFlags,
  requireDatasource,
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
  --dry-run                    Force apply_changes to preview only, even with --allow-write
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
      destructiveHint: def.mode === 'write',
      idempotentHint: def.mode === 'read',
    },
  }));
}

async function handleRpcMessage(
  rawJson: string,
  framing: FramingMode,
  datasource: ExternalDatasource,
  allowWrite: boolean,
  dryRun: boolean,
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

  if (!isPlainObject(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' || !msg.method ||
      ('id' in msg && typeof msg.id !== 'string' && !Number.isSafeInteger(msg.id))) {
    sendJsonRpc({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }, framing);
    return;
  }

  // MCP tool calls are requests, never notifications. Do not execute unacknowledged writes.
  if (!('id' in msg)) return;
  const { id, method, params } = msg;
  if (params !== undefined && !isPlainObject(params)) {
    sendJsonRpc({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params' } }, framing);
    return;
  }

  if (method === 'initialize') {
    const requestedVersion =
      params?.protocolVersion === '2024-11-05' ? '2024-11-05' : '2025-03-26';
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
    sendJsonRpc({ jsonrpc: '2.0', id, result: {} }, framing);
    return;
  }

  if (method === 'tools/list') {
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
    if (typeof params?.name !== 'string' || !params.name.trim() ||
        (params.arguments !== undefined && !isPlainObject(params.arguments))) {
      sendJsonRpc({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Expected a tool name and argument object.' } }, framing);
      return;
    }
    const name = params.name.trim();
    const args: Record<string, unknown> = params.arguments ?? {};
    if (dryRun && name === 'apply_changes') args.dryRun = true;
    let payload;
    try {
      const res = await runExternalTool(datasource, name, args, allowWrite);
      payload = res.ok ? { ok: true, data: res.data } : res;
    } catch (err) {
      payload = { ok: false, code: 'DATASOURCE_ERROR', message: err instanceof Error ? err.message : String(err) };
    }
    sendJsonRpc({ jsonrpc: '2.0', id, result: {
      content: [{ type: 'text', text: JSON.stringify(payload) }], isError: !payload.ok,
    } }, framing);
    return;
  }

  sendJsonRpc({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } }, framing);
}

const MAX_FRAME = 1024 * 1024;
const MAX_HEADERS = 8192;

/** Consume each byte once. Only the current frame can accumulate while waiting for I/O. */
async function* readFrames(): AsyncGenerator<{ json: string; framing: FramingMode }> {
  let parts: Buffer[] = [];
  let length = 0;
  let headerBytes = 0;
  let contentLength: number | null = null;
  let readingBody = false;
  const takeText = () => {
    const text = (parts.length === 1 ? parts[0]! : Buffer.concat(parts, length)).toString('utf8');
    parts = [];
    length = 0;
    return text;
  };
  const fail = (framing: FramingMode) => {
    sendJsonRpc({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Incomplete, invalid or oversized MCP frame.' } }, framing);
  };
  for await (const raw of process.stdin) {
    const chunk = typeof raw === 'string' ? Buffer.from(raw) : raw;
    let offset = 0;
    while (offset < chunk.length) {
      const newline = readingBody ? -1 : chunk.indexOf(0x0a, offset);
      const end = readingBody ? Math.min(chunk.length, offset + contentLength! - length)
        : newline < 0 ? chunk.length : newline;
      if (end > offset) parts.push(chunk.subarray(offset, end));
      length += end - offset;
      offset = newline < 0 ? end : end + 1;
      if (length > MAX_FRAME || (headerBytes && headerBytes + length > MAX_HEADERS)) {
        return fail(readingBody || headerBytes ? 'content-length' : 'ndjson');
      }
      if (readingBody) {
        if (length !== contentLength) continue;
        yield { json: takeText(), framing: 'content-length' };
        contentLength = null;
        readingBody = false;
        continue;
      }
      if (newline < 0) continue;
      const bytes = length + 1;
      const line = takeText().trim();
      if (!line) {
        if (!headerBytes) continue;
        if (!contentLength) return fail('content-length');
        headerBytes = 0;
        readingBody = true;
        continue;
      }
      if (!headerBytes && !/^Content-(?:Length|Type)\s*:/i.test(line)) {
        yield { json: line, framing: 'ndjson' };
        continue;
      }
      headerBytes += bytes;
      const header = /^([^:\s]+)\s*:\s*(.*)$/.exec(line);
      if (!header || headerBytes > MAX_HEADERS) return fail('content-length');
      if (header[1]!.toLowerCase() === 'content-length') {
        const value = header[2]!;
        if (contentLength !== null || !/^\d+$/.test(value) || Number(value) < 1 || Number(value) > MAX_FRAME) {
          return fail('content-length');
        }
        contentLength = Number(value);
      }
    }
  }
  if (readingBody || headerBytes) return fail('content-length');
  if (length) yield { json: takeText(), framing: 'ndjson' };
}

async function startServer(): Promise<void> {
  const rawArgv = process.argv.slice(2);
  for (const arg of rawArgv) {
    if (arg === '--') break;
    if (arg === '--help' || arg === '-h') {
      process.stderr.write(HELP_TEXT);
      return;
    }
  }

  const parsedFlags = parseDatasourceFlags(rawArgv);
  if (parsedFlags.rest.some((arg) => arg !== '--dry-run')) throw new Error('Unknown MCP option. Run with --help for usage.');
  const datasource = requireDatasource(parsedFlags.config);
  const dryRun = parsedFlags.rest.includes('--dry-run');
  for await (const frame of readFrames()) {
    await handleRpcMessage(frame.json, frame.framing, datasource, parsedFlags.allowWrite, dryRun);
    if (process.stdout.writableNeedDrain) await once(process.stdout, 'drain');
  }
}

startServer().catch((err) => {
  process.stderr.write((err instanceof Error ? err.message : String(err)) + '\n');
  process.exitCode = 1;
});
