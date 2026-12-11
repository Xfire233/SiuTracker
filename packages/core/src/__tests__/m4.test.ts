import { describe, expect, it } from 'vitest';
import {
  applyUndo,
  buildAiScenarioContext,
  buildProposal,
  buildProviderRequest,
  commitProposal,
  createEmptyState,
  createTag,
  createTask,
  createUndoEntry,
  executeAiTool,
  readRemoteVaultSnapshot,
  recomputeProposal,
  runAiScenario,
  softDeleteTask,
  toggleTaskDone,
  updateTask,
  validateRawProposalOperations,
  type CryptoPort,
  type HttpPort,
  type HttpRequest,
  type HttpResponse,
  type SymmetricKeyHandle,
  type VaultManifest,
} from '../index';

const NOW_ISO = '2026-12-10T10:00:00.000Z';
const TODAY = '2026-12-10';
const NOW_LOCAL = '2026-12-10T18:00:00';

let seq = 0;
const nextId = () => `id-${++seq}`;

function makeSampleState() {
  seq = 0;
  let state = createEmptyState();
  const tagWork = createTag(state, '工作', null, NOW_ISO, () => 'tag-work');
  state = tagWork.state;
  const root = createTask(state, { title: '发布准备', status: 'active' }, NOW_ISO, TODAY, () => 't-root');
  state = root.state;
  const child = createTask(state, { title: '写更新说明', parentId: 't-root', status: 'active' }, NOW_ISO, TODAY, () => 't-child');
  state = child.state;
  const inbox = createTask(state, { title: '整理反馈邮件', status: 'inbox' }, NOW_ISO, TODAY, () => 't-inbox');
  state = inbox.state;
  const inboxDoneChild = createTask(state, { title: '已导出原始记录', parentId: 't-inbox', status: 'inbox' }, NOW_ISO, TODAY, () => 't-inbox-done');
  state = toggleTaskDone(inboxDoneChild.state, 't-inbox-done', NOW_ISO, TODAY).state;
  const urgentDateless = createTask(state, { title: '修复关键崩溃', status: 'active', priority: 'urgent' }, NOW_ISO, TODAY, () => 't-urgent');
  state = urgentDateless.state;
  const deleted = createTask(state, { title: '废弃机密草稿', status: 'active', note: 'TOP_SECRET_DELETED' }, NOW_ISO, TODAY, () => 't-deleted');
  state = softDeleteTask(deleted.state, 't-deleted', NOW_ISO);
  return state;
}

describe('M4 Proposal engine, invariants, staleness, and undo', () => {
  it('builds nested subtasks via tempId, triages inbox preserving done descendants, and undoes in one transaction', () => {
    const initial = makeSampleState();
    const validated = validateRawProposalOperations([
      { op: 'triage_inbox', taskId: 't-inbox', targetParentId: 't-root', addTagNames: ['工作', '新标签'], priority: 'high' },
      { op: 'create_task', tempId: 'p1', parentId: 't-root', title: '灰度验证', priority: 'medium' },
      { op: 'create_task', parentTempId: 'p1', title: '核对崩溃率' },
    ]);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const built = buildProposal(initial, { summary: '整理收集箱并拆分灰度', operations: validated.operations }, { nowIso: NOW_ISO, todayYmd: TODAY, nextId });
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    expect(built.proposal.diffs).toHaveLength(3);
    expect(built.proposal.warnings.some((w) => w.includes('#新标签'))).toBe(true);

    // State before confirm is untouched.
    expect(initial.tasks['t-inbox']?.status).toBe('inbox');

    const committed = commitProposal(initial, built.proposal);
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;

    const after = committed.state;
    expect(after.tasks['t-inbox']?.status).toBe('active');
    expect(after.tasks['t-inbox']?.parentId).toBe('t-root');
    expect(after.tasks['t-inbox-done']?.status).toBe('done');
    expect(after.tasks['t-inbox']?.priority).toBe('high');

    const grayParent = Object.values(after.tasks).find((t) => t.title === '灰度验证');
    const grayChild = Object.values(after.tasks).find((t) => t.title === '核对崩溃率');
    expect(grayParent?.parentId).toBe('t-root');
    expect(grayChild?.parentId).toBe(grayParent?.id);

    // Single undo reverts entire AI batch.
    const undo = createUndoEntry(committed.undoLabel, initial, after, nextId);
    expect(undo).not.toBeNull();
    const reverted = applyUndo(after, undo!, NOW_ISO);
    expect(reverted.ok).toBe(true);
    if (reverted.ok) {
      expect(reverted.state.tasks['t-inbox']?.status).toBe('inbox');
      expect(Object.values(reverted.state.tasks).some((t) => t.title === '灰度验证')).toBe(false);
    }
  });

  it('rejects cycle moves and irreversible/unknown operations', () => {
    const state = makeSampleState();
    const badOp = validateRawProposalOperations([{ op: 'purge_task', taskId: 't-child' }]);
    expect(badOp.ok).toBe(false);

    const built = buildProposal(
      state,
      { operations: [{ op: 'move_task', taskId: 't-root', newParentId: 't-child' }] },
      { nowIso: NOW_ISO, todayYmd: TODAY, nextId },
    );
    expect(built.ok).toBe(false);
    if (!built.ok) {
      expect(built.errors[0]).toContain('父子环');
    }
  });

  it('blocks stale proposal commits and succeeds after recompute', () => {
    const initial = makeSampleState();
    const built = buildProposal(
      initial,
      { summary: '设焦点', operations: [{ op: 'update_task', taskId: 't-child', patch: { isFocused: true } }] },
      { nowIso: NOW_ISO, todayYmd: TODAY, nextId },
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    // Concurrent edit mutates t-child while user is reviewing preview.
    const edited = updateTask(initial, 't-child', { title: '写详细更新说明' }, NOW_ISO, TODAY);
    const blocked = commitProposal(edited, built.proposal);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.reason).toBe('STALE');
      expect(blocked.reasons[0]).toContain('写详细更新说明');
    }

    const refreshed = recomputeProposal(edited, built.proposal, { nowIso: NOW_ISO, todayYmd: TODAY, nextId });
    expect(refreshed.ok).toBe(true);
    if (!refreshed.ok) return;
    const applied = commitProposal(edited, refreshed.proposal);
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.state.tasks['t-child']?.title).toBe('写详细更新说明');
      expect(applied.state.tasks['t-child']?.isFocused).toBe(true);
    }
  });
});

describe('M4 unified tool dispatcher (read-only default, dryRun, dateless high-priority)', () => {
  it('refuses apply_changes when allowWrite is false, permits dryRun, and checks expectedBase', () => {
    const state = makeSampleState();
    const baseCtx = { nowIso: NOW_ISO, todayYmd: TODAY, nowLocalIso: NOW_LOCAL, nextId, allowWrite: false };

    const upcoming = executeAiTool(state, 'get_overdue_and_upcoming', { days: 7 }, baseCtx);
    expect(upcoming.ok).toBe(true);
    if (upcoming.ok) {
      const data = upcoming.data as { highPriorityDateless: Array<{ id: string }> };
      expect(data.highPriorityDateless.map((t) => t.id)).toContain('t-urgent');
    }

    const denied = executeAiTool(
      state,
      'apply_changes',
      { operations: [{ op: 'create_task', title: '未授权写入' }] },
      baseCtx,
    );
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.code).toBe('WRITE_DISABLED');

    const preview = executeAiTool(
      state,
      'apply_changes',
      { dryRun: true, operations: [{ op: 'update_task', taskId: 't-child', patch: { priority: 'high' } }] },
      baseCtx,
    );
    expect(preview.ok).toBe(true);
    if (preview.ok) {
      expect(preview.mutated).toBe(false);
      expect(preview.nextState).toBeUndefined();
    }

    const staleWrite = executeAiTool(
      state,
      'apply_changes',
      {
        operations: [{ op: 'update_task', taskId: 't-child', patch: { priority: 'high' } }],
        expectedBase: { taskRevs: { 't-child': 99 }, tagRevs: {} },
      },
      { ...baseCtx, allowWrite: true },
    );
    expect(staleWrite.ok).toBe(false);
    if (!staleWrite.ok) expect(staleWrite.code).toBe('STALE');

    const okWrite = executeAiTool(
      state,
      'apply_changes',
      { operations: [{ op: 'update_task', taskId: 't-child', patch: { priority: 'high' } }] },
      { ...baseCtx, allowWrite: true },
    );
    expect(okWrite.ok).toBe(true);
    if (okWrite.ok) {
      expect(okWrite.mutated).toBe(true);
      expect(okWrite.nextState?.tasks['t-child']?.priority).toBe('high');
    }
  });

  it('validates, applies, previews, and reports task icon colors through AI tools and context', () => {
    const state = updateTask(makeSampleState(), 't-root', { iconColor: '#fa5b62' }, NOW_ISO, TODAY);
    const ctx = { nowIso: NOW_ISO, todayYmd: TODAY, nowLocalIso: NOW_LOCAL, nextId, allowWrite: true };
    const invalid = executeAiTool(state, 'apply_changes', {
      operations: [
        { op: 'create_task', title: 'Invalid color', iconColor: '#abc' },
        { op: 'update_task', taskId: 't-child', patch: { note: 'Do not apply', iconColor: 'orange' } },
      ],
    }, ctx);
    expect(invalid).toMatchObject({ ok: false, code: 'VALIDATION_FAILED', details: [
      expect.stringContaining('operations[0].iconColor'), expect.stringContaining('operations[1].patch.iconColor'),
    ] });

    const applied = executeAiTool(state, 'apply_changes', {
      operations: [
        { op: 'create_task', title: 'Colored task', iconColor: '#ad427f' },
        { op: 'update_task', taskId: 't-root', patch: { iconColor: null } },
        { op: 'update_task', taskId: 't-child', patch: { iconColor: '#c0de75' } },
      ],
    }, ctx);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.data).toMatchObject({ diffs: [
      { op: 'create_task', changes: expect.arrayContaining([{ field: '图标颜色', before: '—', after: '#AD427F' }]) },
      { op: 'update_task', changes: [{ field: '图标颜色', before: '#FA5B62', after: '默认' }] },
      { op: 'update_task', changes: [{ field: '图标颜色', before: '默认', after: '#C0DE75' }] },
    ] });
    const after = applied.nextState!;
    expect(after.tasks['t-root']?.iconColor).toBeNull();
    const listed = executeAiTool(after, 'list_tasks', {}, ctx);
    expect(listed).toMatchObject({ ok: true, data: { tasks: expect.arrayContaining([
      expect.objectContaining({ title: 'Colored task', iconColor: '#AD427F' }),
      expect.objectContaining({ id: 't-child', iconColor: '#C0DE75' }),
    ]) } });

    const scenario = buildAiScenarioContext({
      state: after, scenario: 'capture-breakdown', targetTaskId: 't-root', userPrompt: '调整子待办配色',
      todayYmd: TODAY, nowLocalIso: NOW_LOCAL,
    });
    expect(JSON.parse(scenario.userMessage)).toMatchObject({ existingChildren: [{ id: 't-child', iconColor: '#C0DE75' }] });
  });
});

describe('M4 minimal context, provider protocols, and secret redaction', () => {
  it('excludes soft-deleted tasks and unrelated tasks from minimal breakdown/triage context', () => {
    const state = makeSampleState();
    const triage = buildAiScenarioContext({
      state,
      scenario: 'inbox-triage',
      userPrompt: '',
      todayYmd: TODAY,
      nowLocalIso: NOW_LOCAL,
    });
    expect(triage.userMessage).toContain('整理反馈邮件');
    expect(triage.userMessage).not.toContain('TOP_SECRET_DELETED');
    expect(triage.userMessage).not.toContain('写更新说明');

    const breakdown = buildAiScenarioContext({
      state,
      scenario: 'capture-breakdown',
      userPrompt: '拆成 3 步',
      targetTaskId: 't-root',
      todayYmd: TODAY,
      nowLocalIso: NOW_LOCAL,
    });
    expect(breakdown.userMessage).toContain('发布准备');
    expect(breakdown.userMessage).toContain('写更新说明');
    expect(breakdown.userMessage).not.toContain('整理反馈邮件');
    expect(breakdown.userMessage).not.toContain('TOP_SECRET_DELETED');
  });

  it('builds auth headers for openai-compatible, anthropic, and gemini without placing Gemini keys in URLs', () => {
    const oai = buildProviderRequest(
      { enabled: true, provider: 'openai-compatible', baseUrl: 'https://llm.local/v1/', model: 'gpt-4o-mini' },
      'sk-secret-1234',
      'sys',
      'hi',
    );
    expect(oai.url).toBe('https://llm.local/v1/chat/completions');
    expect(oai.headers.Authorization).toBe('Bearer sk-secret-1234');

    const ant = buildProviderRequest(
      { enabled: true, provider: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet' },
      'ant-secret-5678',
      'sys',
      'hi',
    );
    expect(ant.url).toBe('https://api.anthropic.com/v1/messages');
    expect(ant.headers['x-api-key']).toBe('ant-secret-5678');

    const gem = buildProviderRequest(
      { enabled: true, provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-flash' },
      'gem-secret-9012',
      'sys',
      'hi',
    );
    expect(gem.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
    expect(gem.url).not.toContain('gem-secret-9012');
    expect(gem.headers['x-goog-api-key']).toBe('gem-secret-9012');
  });

  it('redacts API key from HTTP error messages and compiles Proposal from fenced JSON response', async () => {
    const state = makeSampleState();
    const secretKey = 'sk-super-secret-value';
    const errHttp: HttpPort = {
      async request(): Promise<HttpResponse> {
        return { status: 401, headers: {}, body: `invalid api key ${secretKey}` };
      },
    };
    const failed = await runAiScenario({
      config: { enabled: true, provider: 'openai-compatible', baseUrl: 'https://llm.local/v1', model: 'm1' },
      apiKey: secretKey,
      state,
      scenario: 'qa-focus',
      userPrompt: '建议焦点',
      todayYmd: TODAY,
      nowLocalIso: NOW_LOCAL,
      nowIso: NOW_ISO,
      nextId,
      http: errHttp,
    });
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.message).not.toContain(secretKey);
      expect(failed.message).toContain('[REDACTED]');
    }

    const okHttp: HttpPort = {
      async request(): Promise<HttpResponse> {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            choices: [
              {
                message: {
                  content: '```json\n{"answer":"建议优先修复关键崩溃。","summary":"将关键崩溃设为今日焦点","operations":[{"op":"update_task","taskId":"t-urgent","patch":{"isFocused":true}}]}\n```',
                },
              },
            ],
          }),
        };
      },
    };
    const res = await runAiScenario({
      config: { enabled: true, provider: 'openai-compatible', baseUrl: 'https://llm.local/v1', model: 'm1' },
      apiKey: secretKey,
      state,
      scenario: 'qa-focus',
      userPrompt: '今日焦点',
      todayYmd: TODAY,
      nowLocalIso: NOW_LOCAL,
      nowIso: NOW_ISO,
      nextId,
      http: okHttp,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.proposal?.diffs).toHaveLength(1);
      expect(res.proposalErrors).toEqual([]);
    }

    // Disabled config refuses immediately without calling HTTP.
    const disabled = await runAiScenario({
      config: { enabled: false, provider: 'openai-compatible', baseUrl: 'https://llm.local/v1', model: 'm1' },
      apiKey: secretKey,
      state,
      scenario: 'qa-focus',
      userPrompt: '今日焦点',
      todayYmd: TODAY,
      nowLocalIso: NOW_LOCAL,
      nowIso: NOW_ISO,
      nextId,
      http: errHttp,
    });
    expect(disabled.ok).toBe(false);
  });

  it('readRemoteVaultSnapshot issues zero write HTTP verbs (PROPFIND/GET only)', async () => {
    const methods: string[] = [];
    const http: HttpPort = {
      async request(req: HttpRequest): Promise<HttpResponse> {
        methods.push(req.method);
        return { status: 404, headers: {}, body: '' };
      },
    };
    const noopCrypto: CryptoPort = {
      randomBytes: (n) => new Uint8Array(n),
      sha256Hex: async () => '0'.repeat(64),
      deriveAesGcmKey: async () => ({}) as SymmetricKeyHandle,
      importKeyRaw: async () => ({}) as SymmetricKeyHandle,
      exportKeyRaw: async () => new Uint8Array(32),
      encryptAesGcm: async () => new Uint8Array(0),
      decryptAesGcm: async () => new Uint8Array(0),
    };
    const manifest: VaultManifest = {
      formatVersion: 1,
      vaultId: 'v-1',
      protocol: 'per-device-v1',
      createdAt: NOW_ISO,
      encryption: { mode: 'none' },
    };
    const res = await readRemoteVaultSnapshot({
      endpoint: { baseUrl: 'https://dav.example.com/vault', username: 'u', password: 'p' },
      manifest,
      key: null,
      deps: { http, crypto: noopCrypto, nowMs: () => Date.parse(NOW_ISO), nowIso: () => NOW_ISO, nextId },
    });
    expect(res.ok).toBe(true);
    expect(methods).toEqual(['PROPFIND']);
  });
});
