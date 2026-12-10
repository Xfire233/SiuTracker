import {
  buildAiScenarioContext,
  checkProposalStaleness,
  formatLocalIso,
  formatLocalYmd,
  recomputeProposal,
  runAiScenario,
  testAiConnection,
  type AiContextStats,
  type AiEndpointConfig,
  type AiScenario,
  type Proposal,
  type ProposalCommitResult,
  type ProposalStaleness,
} from '@siutracker/core';
import {
  clearAiSecret,
  getDefaultAiConfig,
  loadAiConfig,
  loadAiSecret,
  saveAiConfig,
  saveAiSecret,
  setMemoryAiSecret,
  type StoredAiConfig,
} from './aiStorage';
import { isAndroidNative } from './androidBridge';
import { generateId, store } from './store.svelte';
import { webHttpPort } from './webHttp';

const VALID_URL_RE = /^https?:\/\/[^/\s]+/i;

export class AiController {
  config = $state<StoredAiConfig>(
    typeof window !== 'undefined' ? loadAiConfig() : getDefaultAiConfig(),
  );
  hasSavedSecret = $state(false);
  apiKey = $state('');
  dialogOpen = $state(false);
  scenario = $state<AiScenario>('qa-focus');
  targetTaskId = $state<string | null>(null);
  prompt = $state('');
  busy = $state(false);
  testing = $state(false);
  testStatus = $state<{ ok: boolean; message: string } | null>(null);
  error = $state<string | null>(null);
  answer = $state('');
  proposal = $state<Proposal | null>(null);
  proposalErrors = $state<string[]>([]);
  lastContextStats = $state<AiContextStats | null>(null);

  private initPromise: Promise<void> | null = null;
  private initialized = false;
  private requestEpoch = 0;

  staleness = $derived<ProposalStaleness>(
    this.proposal ? checkProposalStaleness(store.state, this.proposal.base) : { stale: false },
  );

  previewContextStats = $derived.by<AiContextStats>(() => {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- ephemeral snapshot for formatting local date
    const now = new Date();
    return buildAiScenarioContext({
      state: store.state,
      scenario: this.scenario,
      userPrompt: this.prompt,
      targetTaskId: this.targetTaskId,
      todayYmd: store.todayYmd || formatLocalYmd(now),
      nowLocalIso: store.nowLocalIso || formatLocalIso(now),
    }).stats;
  });

  constructor() {
    if (typeof window !== 'undefined') {
      store.registerNativeBackHandler(() => {
        if (!this.dialogOpen) return false;
        this.closeDialog();
        return true;
      });
      void this.init();
    }
  }

  get enabled(): boolean {
    return this.config.enabled;
  }

  get hasActiveKey(): boolean {
    return this.apiKey.trim().length > 0;
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      if (typeof window === 'undefined') {
        this.initialized = true;
        return;
      }
      this.config = loadAiConfig();
      const loaded = await loadAiSecret(this.config);
      this.apiKey = loaded;
      this.hasSavedSecret = loaded.length > 0;
      this.initialized = true;
    })();
    return this.initPromise;
  }

  openDialog(
    scenario: AiScenario,
    options?: { targetTaskId?: string | null; prompt?: string },
  ): boolean {
    if (!this.config.enabled) return false;
    this.requestEpoch += 1;
    this.busy = false;
    this.scenario = scenario;
    this.targetTaskId = options?.targetTaskId ?? null;
    this.prompt = options?.prompt ?? '';
    this.error = null;
    this.answer = '';
    this.proposal = null;
    this.proposalErrors = [];
    this.lastContextStats = null;
    this.dialogOpen = true;
    return true;
  }

  closeDialog(): void {
    this.requestEpoch += 1;
    this.busy = false;
    this.dialogOpen = false;
  }

  setScenario(nextScenario: AiScenario): void {
    this.requestEpoch += 1;
    this.busy = false;
    this.scenario = nextScenario;
    this.error = null;
    this.answer = '';
    this.proposal = null;
    this.proposalErrors = [];
    this.lastContextStats = null;
  }

  clearTargetTask(): void {
    this.targetTaskId = null;
  }

  async setEnabled(enabled: boolean): Promise<void> {
    await this.init();
    const next = saveAiConfig({ ...this.config, enabled });
    this.config = next;
    if (!enabled && this.dialogOpen) {
      this.closeDialog();
    }
  }

  async saveSettings(
    nextConfig: StoredAiConfig,
    nextApiKeyInput: string,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    await this.init();

    const trimmedUrl = nextConfig.baseUrl.trim();
    const trimmedModel = nextConfig.model.trim();
    if (!isAndroidNative() && nextConfig.secretMode === 'local' && !nextConfig.webLocalRiskAccepted) {
      return {
        ok: false,
        message: '请先勾选确认浏览器明文存储风险，或改用「仅本次会话」模式。',
      };
    }

    if (nextConfig.enabled) {
      if (!trimmedUrl || !VALID_URL_RE.test(trimmedUrl)) {
        return { ok: false, message: '请填写有效的 http:// 或 https:// Base URL。' };
      }
      if (!trimmedModel) {
        return { ok: false, message: '请填写模型名称。' };
      }
    }

    const typedKey = nextApiKeyInput.trim();
    const effectiveKey = typedKey || this.apiKey.trim();

    const candidate: StoredAiConfig = {
      enabled: Boolean(nextConfig.enabled),
      provider: nextConfig.provider,
      baseUrl: trimmedUrl || nextConfig.baseUrl,
      model: trimmedModel || nextConfig.model,
      secretMode: nextConfig.secretMode,
      webLocalRiskAccepted: Boolean(nextConfig.webLocalRiskAccepted),
    };

    try {
      await saveAiSecret(effectiveKey, candidate);
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : '保存密钥失败。',
      };
    }

    const saved = saveAiConfig(candidate);
    this.config = saved;
    this.apiKey = effectiveKey;
    this.hasSavedSecret = effectiveKey.length > 0;
    this.testStatus = null;
    if (!saved.enabled && this.dialogOpen) {
      this.closeDialog();
    }
    return { ok: true };
  }

  async testConnection(
    draftConfig: Pick<AiEndpointConfig, 'provider' | 'baseUrl' | 'model'>,
    draftApiKeyInput: string,
  ): Promise<{ ok: boolean; message: string }> {
    await this.init();
    const key = draftApiKeyInput.trim() || this.apiKey.trim();
    this.testing = true;
    this.testStatus = null;
    try {
      const res = await testAiConnection(
        {
          provider: draftConfig.provider,
          baseUrl: draftConfig.baseUrl,
          model: draftConfig.model,
        },
        key,
        webHttpPort,
      );
      this.testStatus = res;
      return res;
    } finally {
      this.testing = false;
    }
  }

  async submit(sessionKeyOverride?: string): Promise<void> {
    await this.init();
    if (this.busy) return;
    if (!this.config.enabled) {
      this.error = '应用内 AI 助手当前处于关闭状态，请先在设置中启用。';
      return;
    }

    const override = sessionKeyOverride?.trim() ?? '';
    if (override) {
      this.apiKey = override;
      setMemoryAiSecret(override);
    }

    const activeKey = this.apiKey.trim();
    const liveTarget =
      this.targetTaskId && store.state.tasks[this.targetTaskId]?.deletedAt === null
        ? store.state.tasks[this.targetTaskId]!
        : null;
    if (this.scenario === 'capture-breakdown' && !liveTarget && !this.prompt.trim()) {
      this.error = '请输入要创建的待办描述，或先从待办详情中选择要拆解的目标待办。';
      return;
    }

    const epoch = ++this.requestEpoch;
    this.busy = true;
    this.error = null;
    this.answer = '';
    this.proposal = null;
    this.proposalErrors = [];

    try {
      // eslint-disable-next-line svelte/prefer-svelte-reactivity -- ephemeral timestamp snapshot for request
      const now = new Date();
      const res = await runAiScenario({
        config: this.config,
        apiKey: activeKey,
        state: store.state,
        scenario: this.scenario,
        userPrompt: this.prompt,
        targetTaskId: liveTarget?.id ?? null,
        todayYmd: store.todayYmd || formatLocalYmd(now),
        nowLocalIso: store.nowLocalIso || formatLocalIso(now),
        nowIso: now.toISOString(),
        nextId: generateId,
        http: webHttpPort,
      });

      if (epoch !== this.requestEpoch) return;

      if (res.contextStats) {
        this.lastContextStats = res.contextStats;
      }
      if (!res.ok) {
        this.error = res.message;
        return;
      }
      this.answer = res.answer;
      this.proposal = res.proposal;
      this.proposalErrors = res.proposalErrors;
    } finally {
      if (epoch === this.requestEpoch) {
        this.busy = false;
      }
    }
  }

  recomputeCurrentProposal(): void {
    if (!this.proposal) return;
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- ephemeral timestamp snapshot for recompute
    const now = new Date();
    const rebuilt = recomputeProposal(store.state, this.proposal, {
      nowIso: now.toISOString(),
      todayYmd: store.todayYmd || formatLocalYmd(now),
      nextId: generateId,
    });
    if (rebuilt.ok) {
      this.proposal = rebuilt.proposal;
      this.proposalErrors = [];
      this.error = null;
    } else {
      this.proposal = null;
      this.proposalErrors = rebuilt.errors;
      this.error = '刚才有待办变动，原建议已过期，请重新生成。';
    }
  }

  confirmProposal(): ProposalCommitResult | null {
    if (!this.proposal) return null;
    const currentProposal = this.proposal;
    const res = store.applyAiProposal(currentProposal);
    if (!res.ok) {
      this.error = res.message;
      return res;
    }
    const createdPageId = currentProposal.createdPageIds?.[0];
    this.proposal = null;
    this.proposalErrors = [];
    this.answer = '';
    this.error = null;
    this.closeDialog();
    if (createdPageId) {
      store.openNavEntry({
        id: `ai-page-${createdPageId}`,
        kind: 'custom-page',
        pageId: createdPageId,
      });
    }
    return res;
  }

  discardProposal(): void {
    this.proposal = null;
    this.proposalErrors = [];
  }

  async clearSecret(): Promise<void> {
    await this.init();
    await clearAiSecret();
    this.apiKey = '';
    this.hasSavedSecret = false;
    this.testStatus = null;
  }
}

export const aiController = new AiController();
