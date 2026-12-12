import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { AI_TOOL_DEFINITIONS, isPlainObject } from '@siutracker/core';
import {
  runExternalTool,
  parseDatasourceFlags,
  requireDatasource,
  type ExternalDatasource,
} from './datasource';
import { startLocalHttpServer } from './httpServer';

class CliError extends Error {
  readonly code: string;
  readonly details?: string[];

  constructor(code: string, message: string, details?: string[]) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

const HELP_TEXT = `SiuTracker CLI (read-only by default)

Usage:
  siutracker <command> [options]

Datasource options (required for data commands):
  --file <path>                JSON backup file (env: SIUTRACKER_FILE)
  --webdav-url <url>           WebDAV vault base URL (env: SIUTRACKER_WEBDAV_URL)
  --webdav-user <user>         WebDAV username (env: SIUTRACKER_WEBDAV_USER)
  --webdav-pass <pass>         WebDAV password (env: SIUTRACKER_WEBDAV_PASS)
  --webdav-passphrase <pass>   WebDAV E2EE passphrase (env: SIUTRACKER_WEBDAV_PASSPHRASE)
  --webdav-device-id <id>      Device id for WebDAV snapshots (env: SIUTRACKER_WEBDAV_DEVICE_ID)
  --allow-write                Explicitly permit mutations (default: false)

Commands:
  tools                        List AI tool schemas
  list                         List tasks (--status, --parent-id, --tag-id, --priority, --focused, --has-due, --has-date, --include-deleted, --limit)
  get <taskId>                 Get single task details
  tags                         List active tags
  search [query]               Search tasks (--statuses, --priorities, --tag-ids, --tag-match, --due-state, --date-state, --focused, --pinned, --limit)
  focus-inbox                  Get Daily Focus, Inbox, tags, and candidate parents
  overdue-upcoming             Get overdue, upcoming (--days N), and dateless urgent/high tasks
  propose                      Build Proposal diff (--ops <json|-> | --ops-file <path>, --summary <text>)
  apply                        Apply Proposal ops (--ops <json|-> | --ops-file <path>, --summary <text>, --base-file <path>, --dry-run, --allow-write)
  tool <name>                  Execute raw tool (--args <json|-> | --args-file <path>, --allow-write, --dry-run for apply_changes)
  serve                        Start loopback HTTP API (--host 127.0.0.1, --port 3789, --token <tok>, --cors-origin <origin>, --allow-write)
  --help, -h                   Show help
`;

function readValueArg(args: string[], index: number, flag: string): { value: string; nextIndex: number } {
  const arg = args[index]!;
  const eqIdx = arg.indexOf('=');
  if (eqIdx !== -1) {
    return { value: arg.slice(eqIdx + 1), nextIndex: index };
  }
  const next = args[index + 1];
  if (next === undefined || next.startsWith('--')) {
    throw new CliError('INVALID_ARGS', `Missing value for ${flag}.`);
  }
  return { value: next, nextIndex: index + 1 };
}

function parseBoolArg(raw: string, flag: string): boolean {
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  throw new CliError('INVALID_ARGS', `Invalid boolean value for ${flag}: ${raw}`);
}

function parseIntArg(raw: string, flag: string): number {
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new CliError('INVALID_ARGS', `Invalid integer value for ${flag}: ${raw}`);
  }
  return Number.parseInt(trimmed, 10);
}

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readJsonFromFlagOrFile(options: {
  inline?: string;
  filePath?: string;
  inlineFlag: string;
  fileFlag: string;
}): Promise<unknown> {
  if (options.inline !== undefined && options.filePath !== undefined) {
    throw new CliError('INVALID_ARGS', `Cannot specify both ${options.inlineFlag} and ${options.fileFlag}.`);
  }
  let rawText: string;
  if (options.inline !== undefined) {
    rawText = options.inline === '-' ? await readStdinText() : options.inline;
  } else if (options.filePath !== undefined) {
    try {
      rawText = await readFile(resolve(options.filePath), 'utf8');
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new CliError('INVALID_ARGS', `Failed to read ${options.fileFlag} (${options.filePath}): ${detail}`);
    }
  } else {
    throw new CliError('INVALID_ARGS', `Provide ${options.inlineFlag} <json|-> or ${options.fileFlag} <path>.`);
  }

  try {
    return JSON.parse(rawText.replace(/^\uFEFF/, ''));
  } catch {
    throw new CliError('INVALID_ARGS', `Invalid JSON provided to ${options.inline !== undefined ? options.inlineFlag : options.fileFlag}.`);
  }
}

async function readBaseSnapshotFile(filePath: string): Promise<Record<string, unknown>> {
  let rawText: string;
  try {
    rawText = await readFile(resolve(filePath), 'utf8');
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new CliError('INVALID_ARGS', `Failed to read --base-file (${filePath}): ${detail}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText.replace(/^\uFEFF/, ''));
  } catch {
    throw new CliError('INVALID_ARGS', `Invalid JSON in --base-file (${filePath}).`);
  }

  if (isPlainObject(parsed)) {
    const candidate =
      isPlainObject(parsed.data) && isPlainObject(parsed.data.base)
        ? parsed.data.base
        : isPlainObject(parsed.base)
          ? parsed.base
          : parsed;
    if (isPlainObject(candidate.taskRevs) && isPlainObject(candidate.tagRevs)) {
      return candidate;
    }
  }
  throw new CliError(
    'INVALID_ARGS',
    'Base file must contain a ProposalBaseSnapshot ({ taskRevs, tagRevs }) or full propose JSON output.',
  );
}

function normalizeOperationsInput(parsed: unknown, summaryFlag?: string): Record<string, unknown> {
  if (Array.isArray(parsed)) {
    return {
      operations: parsed,
      ...(summaryFlag !== undefined ? { summary: summaryFlag } : {}),
    };
  }
  if (isPlainObject(parsed)) {
    return {
      ...parsed,
      ...(summaryFlag !== undefined ? { summary: summaryFlag } : {}),
    };
  }
  throw new CliError('INVALID_ARGS', 'Operations payload must be a JSON array or object with "operations".');
}

function parseListArgs(rest: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === '--status' || arg.startsWith('--status=')) {
      const read = readValueArg(rest, i, '--status');
      out.status = read.value;
      i = read.nextIndex;
    } else if (arg === '--parent-id' || arg.startsWith('--parent-id=')) {
      const read = readValueArg(rest, i, '--parent-id');
      out.parentId = read.value === 'null' ? null : read.value;
      i = read.nextIndex;
    } else if (arg === '--tag-id' || arg.startsWith('--tag-id=')) {
      const read = readValueArg(rest, i, '--tag-id');
      out.tagId = read.value;
      i = read.nextIndex;
    } else if (arg === '--priority' || arg.startsWith('--priority=')) {
      const read = readValueArg(rest, i, '--priority');
      out.priority = read.value;
      i = read.nextIndex;
    } else if (arg === '--focused' || arg === '--focused-only') {
      out.focusedOnly = true;
    } else if (arg.startsWith('--focused-only=')) {
      out.focusedOnly = parseBoolArg(arg.slice('--focused-only='.length), '--focused-only');
    } else if (arg === '--has-due') {
      out.hasDue = true;
    } else if (arg === '--no-has-due') {
      out.hasDue = false;
    } else if (arg.startsWith('--has-due=')) {
      out.hasDue = parseBoolArg(arg.slice('--has-due='.length), '--has-due');
    } else if (arg === '--has-date') {
      out.hasDate = true;
    } else if (arg === '--no-has-date') {
      out.hasDate = false;
    } else if (arg.startsWith('--has-date=')) {
      out.hasDate = parseBoolArg(arg.slice('--has-date='.length), '--has-date');
    } else if (arg === '--include-deleted') {
      out.includeDeleted = true;
    } else if (arg.startsWith('--include-deleted=')) {
      out.includeDeleted = parseBoolArg(arg.slice('--include-deleted='.length), '--include-deleted');
    } else if (arg === '--limit' || arg.startsWith('--limit=')) {
      const read = readValueArg(rest, i, '--limit');
      out.limit = parseIntArg(read.value, '--limit');
      i = read.nextIndex;
    } else {
      throw new CliError('INVALID_ARGS', `Unknown option for list: ${arg}`);
    }
  }
  return out;
}

function parseSearchArgs(rest: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const positionals: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === '--query' || arg.startsWith('--query=')) {
      const read = readValueArg(rest, i, '--query');
      out.query = read.value;
      i = read.nextIndex;
    } else if (arg === '--statuses' || arg.startsWith('--statuses=')) {
      const read = readValueArg(rest, i, '--statuses');
      out.statuses = read.value.split(',').map((s) => s.trim()).filter(Boolean);
      i = read.nextIndex;
    } else if (arg === '--status' || arg.startsWith('--status=')) {
      const read = readValueArg(rest, i, '--status');
      out.statuses = read.value.split(',').map((s) => s.trim()).filter(Boolean);
      i = read.nextIndex;
    } else if (arg === '--priorities' || arg.startsWith('--priorities=')) {
      const read = readValueArg(rest, i, '--priorities');
      out.priorities = read.value.split(',').map((s) => s.trim()).filter(Boolean);
      i = read.nextIndex;
    } else if (arg === '--priority' || arg.startsWith('--priority=')) {
      const read = readValueArg(rest, i, '--priority');
      out.priorities = read.value.split(',').map((s) => s.trim()).filter(Boolean);
      i = read.nextIndex;
    } else if (arg === '--tag-ids' || arg.startsWith('--tag-ids=')) {
      const read = readValueArg(rest, i, '--tag-ids');
      out.tagIds = read.value.split(',').map((s) => s.trim()).filter(Boolean);
      i = read.nextIndex;
    } else if (arg === '--tag-id' || arg.startsWith('--tag-id=')) {
      const read = readValueArg(rest, i, '--tag-id');
      out.tagIds = read.value.split(',').map((s) => s.trim()).filter(Boolean);
      i = read.nextIndex;
    } else if (arg === '--tag-match' || arg.startsWith('--tag-match=')) {
      const read = readValueArg(rest, i, '--tag-match');
      out.tagMatch = read.value;
      i = read.nextIndex;
    } else if (arg === '--due-state' || arg.startsWith('--due-state=')) {
      const read = readValueArg(rest, i, '--due-state');
      out.dueState = read.value;
      i = read.nextIndex;
    } else if (arg === '--date-state' || arg.startsWith('--date-state=')) {
      const read = readValueArg(rest, i, '--date-state');
      out.dateState = read.value;
      i = read.nextIndex;
    } else if (arg === '--focused' || arg === '--focused-only') {
      out.focusedOnly = true;
    } else if (arg === '--pinned' || arg === '--pinned-only') {
      out.pinnedOnly = true;
    } else if (arg === '--limit' || arg.startsWith('--limit=')) {
      const read = readValueArg(rest, i, '--limit');
      out.limit = parseIntArg(read.value, '--limit');
      i = read.nextIndex;
    } else if (arg.startsWith('-')) {
      throw new CliError('INVALID_ARGS', `Unknown option for search: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }
  if (out.query === undefined && positionals.length > 0) {
    out.query = positionals.join(' ');
  }
  return out;
}

async function runToolAndPrint(
  datasource: ExternalDatasource,
  toolName: string,
  rawArgs: unknown,
  allowWrite: boolean,
): Promise<void> {
  const res = await runExternalTool(datasource, toolName, rawArgs, allowWrite);
  if (!res.ok) {
    throw new CliError(res.code, res.message, res.details);
  }
  console.log(JSON.stringify({ ok: true, data: res.data }));
}

async function main(): Promise<void> {
  const rawArgv = process.argv.slice(2);
  for (const arg of rawArgv) {
    if (arg === '--') break;
    if (arg === '--help' || arg === '-h') {
      process.stdout.write(HELP_TEXT);
      return;
    }
  }

  let parsedFlags;
  try {
    parsedFlags = parseDatasourceFlags(rawArgv);
  } catch (err) {
    throw new CliError('INVALID_ARGS', err instanceof Error ? err.message : String(err));
  }

  const [command, ...rest] = parsedFlags.rest;
  if (!command) {
    throw new CliError('INVALID_ARGS', 'Missing command. Run with --help for usage.');
  }

  if (command === 'tools') {
    if (rest.length > 0) {
      throw new CliError('INVALID_ARGS', `Unexpected arguments for tools: ${rest.join(' ')}`);
    }
    console.log(
      JSON.stringify({
        ok: true,
        data: {
          allowWrite: parsedFlags.allowWrite,
          tools: AI_TOOL_DEFINITIONS,
        },
      }),
    );
    return;
  }

  let datasource: ExternalDatasource;
  try {
    datasource = requireDatasource(parsedFlags.config);
  } catch (err) {
    throw new CliError('INVALID_ARGS', err instanceof Error ? err.message : String(err));
  }

  switch (command) {
    case 'list': {
      await runToolAndPrint(datasource, 'list_tasks', parseListArgs(rest), parsedFlags.allowWrite);
      return;
    }

    case 'get': {
      const taskId = rest[0];
      if (!taskId || rest.length > 1) {
        throw new CliError('INVALID_ARGS', 'Usage: siutracker get <taskId>');
      }
      await runToolAndPrint(datasource, 'get_task', { taskId }, parsedFlags.allowWrite);
      return;
    }

    case 'tags': {
      if (rest.length > 0) {
        throw new CliError('INVALID_ARGS', `Unexpected arguments for tags: ${rest.join(' ')}`);
      }
      await runToolAndPrint(datasource, 'list_tags', {}, parsedFlags.allowWrite);
      return;
    }

    case 'search': {
      await runToolAndPrint(datasource, 'search_tasks', parseSearchArgs(rest), parsedFlags.allowWrite);
      return;
    }

    case 'focus-inbox': {
      if (rest.length > 0) {
        throw new CliError('INVALID_ARGS', `Unexpected arguments for focus-inbox: ${rest.join(' ')}`);
      }
      await runToolAndPrint(datasource, 'get_focus_and_inbox', {}, parsedFlags.allowWrite);
      return;
    }

    case 'overdue-upcoming': {
      const args: Record<string, unknown> = {};
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]!;
        if (arg === '--days' || arg.startsWith('--days=')) {
          const read = readValueArg(rest, i, '--days');
          args.days = parseIntArg(read.value, '--days');
          i = read.nextIndex;
        } else {
          throw new CliError('INVALID_ARGS', `Unknown option for overdue-upcoming: ${arg}`);
        }
      }
      await runToolAndPrint(datasource, 'get_overdue_and_upcoming', args, parsedFlags.allowWrite);
      return;
    }

    case 'propose': {
      let opsInline: string | undefined;
      let opsFile: string | undefined;
      let summary: string | undefined;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]!;
        if (arg === '--ops' || arg.startsWith('--ops=')) {
          const read = readValueArg(rest, i, '--ops');
          opsInline = read.value;
          i = read.nextIndex;
        } else if (arg === '--ops-file' || arg.startsWith('--ops-file=')) {
          const read = readValueArg(rest, i, '--ops-file');
          opsFile = read.value;
          i = read.nextIndex;
        } else if (arg === '--summary' || arg.startsWith('--summary=')) {
          const read = readValueArg(rest, i, '--summary');
          summary = read.value;
          i = read.nextIndex;
        } else {
          throw new CliError('INVALID_ARGS', `Unknown option for propose: ${arg}`);
        }
      }
      const rawPayload = await readJsonFromFlagOrFile({
        inline: opsInline,
        filePath: opsFile,
        inlineFlag: '--ops',
        fileFlag: '--ops-file',
      });
      await runToolAndPrint(
        datasource,
        'propose_changes',
        normalizeOperationsInput(rawPayload, summary),
        parsedFlags.allowWrite,
      );
      return;
    }

    case 'apply': {
      let opsInline: string | undefined;
      let opsFile: string | undefined;
      let summary: string | undefined;
      let baseFile: string | undefined;
      let dryRun = false;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]!;
        if (arg === '--ops' || arg.startsWith('--ops=')) {
          const read = readValueArg(rest, i, '--ops');
          opsInline = read.value;
          i = read.nextIndex;
        } else if (arg === '--ops-file' || arg.startsWith('--ops-file=')) {
          const read = readValueArg(rest, i, '--ops-file');
          opsFile = read.value;
          i = read.nextIndex;
        } else if (arg === '--summary' || arg.startsWith('--summary=')) {
          const read = readValueArg(rest, i, '--summary');
          summary = read.value;
          i = read.nextIndex;
        } else if (arg === '--base-file' || arg.startsWith('--base-file=')) {
          const read = readValueArg(rest, i, '--base-file');
          baseFile = read.value;
          i = read.nextIndex;
        } else if (arg === '--dry-run') {
          dryRun = true;
        } else {
          throw new CliError('INVALID_ARGS', `Unknown option for apply: ${arg}`);
        }
      }
      const rawPayload = await readJsonFromFlagOrFile({
        inline: opsInline,
        filePath: opsFile,
        inlineFlag: '--ops',
        fileFlag: '--ops-file',
      });
      const argsObj = normalizeOperationsInput(rawPayload, summary);
      if (dryRun) argsObj.dryRun = true;
      if (baseFile !== undefined) {
        argsObj.expectedBase = await readBaseSnapshotFile(baseFile);
      }
      await runToolAndPrint(datasource, 'apply_changes', argsObj, parsedFlags.allowWrite);
      return;
    }

    case 'tool': {
      const toolName = rest[0];
      if (!toolName || toolName.startsWith('-')) {
        throw new CliError('INVALID_ARGS', 'Usage: siutracker tool <name> [--args <json|-> | --args-file <path>]');
      }
      let argsInline: string | undefined;
      let argsFile: string | undefined;
      let dryRun = false;
      for (let i = 1; i < rest.length; i++) {
        const arg = rest[i]!;
        if (arg === '--args' || arg.startsWith('--args=')) {
          const read = readValueArg(rest, i, '--args');
          argsInline = read.value;
          i = read.nextIndex;
        } else if (arg === '--args-file' || arg.startsWith('--args-file=')) {
          const read = readValueArg(rest, i, '--args-file');
          argsFile = read.value;
          i = read.nextIndex;
        } else if (arg === '--dry-run' && toolName === 'apply_changes') {
          dryRun = true;
        } else {
          throw new CliError('INVALID_ARGS', `Unknown option for tool: ${arg}`);
        }
      }
      const toolArgs =
        argsInline !== undefined || argsFile !== undefined
          ? await readJsonFromFlagOrFile({
              inline: argsInline,
              filePath: argsFile,
              inlineFlag: '--args',
              fileFlag: '--args-file',
            })
          : {};
      if (dryRun && isPlainObject(toolArgs)) toolArgs.dryRun = true;
      await runToolAndPrint(datasource, toolName, toolArgs, parsedFlags.allowWrite);
      return;
    }

    case 'serve': {
      let host = '127.0.0.1';
      let port = 3789;
      let token = process.env.SIUTRACKER_API_TOKEN;
      let corsOrigin: string | undefined;
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]!;
        if (arg === '--host' || arg.startsWith('--host=')) {
          const read = readValueArg(rest, i, '--host');
          host = read.value;
          i = read.nextIndex;
        } else if (arg === '--port' || arg.startsWith('--port=')) {
          const read = readValueArg(rest, i, '--port');
          const parsedPort = parseIntArg(read.value, '--port');
          if (parsedPort < 0 || parsedPort > 65535) {
            throw new CliError('INVALID_ARGS', `Port out of range (0-65535): ${parsedPort}`);
          }
          port = parsedPort;
          i = read.nextIndex;
        } else if (arg === '--token' || arg.startsWith('--token=')) {
          const read = readValueArg(rest, i, '--token');
          token = read.value;
          i = read.nextIndex;
        } else if (arg === '--cors-origin' || arg.startsWith('--cors-origin=')) {
          const read = readValueArg(rest, i, '--cors-origin');
          corsOrigin = read.value;
          i = read.nextIndex;
        } else {
          throw new CliError('INVALID_ARGS', `Unknown option for serve: ${arg}`);
        }
      }

      const handle = await startLocalHttpServer({
        datasource,
        allowWrite: parsedFlags.allowWrite,
        host,
        port,
        token,
        corsOrigin,
      });

      console.log(
        JSON.stringify({
          ok: true,
          url: handle.url,
          mode: parsedFlags.allowWrite ? 'read-write' : 'read-only',
          tokenGenerated: handle.tokenGenerated,
          ...(handle.tokenGenerated ? { token: handle.token } : {}),
        }),
      );

      const { promise: donePromise, resolve: resolveDone } = Promise.withResolvers<void>();
      let closing = false;
      const shutdown = () => {
        if (closing) return;
        closing = true;
        void handle.close().finally(resolveDone);
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
      await donePromise;
      return;
    }

    default:
      throw new CliError('INVALID_ARGS', `Unknown command: ${command}`);
  }
}

main().catch((err) => {
  if (err instanceof CliError) {
    console.error(
      JSON.stringify({
        ok: false,
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      }),
    );
  } else {
    console.error(
      JSON.stringify({
        ok: false,
        code: 'ERROR',
        message: err instanceof Error ? err.message : String(err),
      }),
    );
  }
  process.exitCode = 1;
});
