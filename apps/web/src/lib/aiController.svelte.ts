import {
  buildAiScenarioContext,
  checkProposalStaleness,
  formatLocalIso,
  formatLocalYmd,
  isValidAiBaseUrl,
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

const ENDPOINT_CHANGED = '已更改接口或服务地址，请重新输入对应密钥，或先清除旧密钥。';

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
  proposal = $state.raw<Proposal | null>(null);
  private blockedReasons = $state<string[]>([]);
  storageError = $state<string | null>(null);
  proposalErrors = $state<string[]>([]);
  lastContextStats = $state<AiContextStats | null>(null);

  private initPromise: Promise<void> | null = null;
  private initialized = false;
  private requestEpoch = 0;
  private request: AbortController | null = null;

  staleness = $derived<ProposalStaleness>(
    this.blockedReasons.length ? { stale: true, reasons: this.blockedReasons } :
      this.proposal ? checkProposalStaleness(store.state, this.proposal.base) : { stale: false },
  );

  // Prompt edits only affect one JSON string. Do not sort the task tree on every keystroke.
  private contextTemplate = $derived.by(() => {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- ephemeral snapshot for formatting local date
    const now = new Date();
    const { stats, instructionChars } = buildAiScenarioContext({
      state: store.state,
      scenario: this.scenario,
      userPrompt: '',
      targetTaskId: this.targetTaskId,
      todayYmd: store.todayYmd || formatLocalYmd(now),
      nowLocalIso: store.nowLocalIso || formatLocalIso(now),
    });
    return { stats, instructionChars };
  });

  previewContextStats = $derived.by<AiContextStats>(() => {
    const { stats, instructionChars } = this.contextTemplate;
    const prompt = this.prompt.trim();
    return prompt ? { ...stats, approxChars: stats.approxChars - instructionChars + JSON.stringify(prompt).length } : stats;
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
      try {
        this.apiKey = await loadAiSecret(this.config);
        this.hasSavedSecret = this.apiKey.length > 0;
      } catch {
        this.storageError = '无法读取本机 AI 密钥，请检查存储权限后重新保存或清除密钥。';
      }
      this.initialized = true;
    })();
    return this.initPromise;
  }

  openDialog(
    scenario: AiScenario,
    options?: { targetTaskId?: string | null; prompt?: string },
  ): boolean {
    if (!this.config.enabled) return false;
    this.resetRequest();
    this.scenario = scenario;
    this.targetTaskId = options?.targetTaskId ?? null;
    this.prompt = options?.prompt ?? '';
    this.dialogOpen = true;
    return true;
  }

  closeDialog(): void {
    this.resetRequest();
    this.dialogOpen = false;
    this.prompt = '';
    this.targetTaskId = null;
  }

  private resetRequest(): void {
    this.requestEpoch++;
    this.request?.abort();
    this.request = null;
    this.busy = false;
    this.blockedReasons = [];
    this.error = null;
    this.answer = '';
    this.proposal = null;
    this.proposalErrors = [];
    this.lastContextStats = null;
  }

  setScenario(nextScenario: AiScenario): void {
    if (this.scenario === nextScenario) return;
    this.resetRequest();
    this.scenario = nextScenario;
    this.targetTaskId = null;
  }

  clearTargetTask(): void {
    this.resetRequest();
    this.targetTaskId = null;
  }

  async setEnabled(enabled: boolean): Promise<void> {
    await this.init();
    if (!enabled) this.closeDialog();
    try {
      this.config = saveAiConfig({ ...this.config, enabled });
    } catch (err) {
      // Disabling must take effect in memory even if durable storage is unavailable.
      if (!enabled) this.config = { ...this.config, enabled: false };
      throw err;
    }
  }

  private endpointChanged(config: Pick<AiEndpointConfig, 'baseUrl' | 'provider'>): boolean {
    return config.provider !== this.config.provider ||
      config.baseUrl.trim().replace(/\/+$/, '') !== this.config.baseUrl.replace(/\/+$/, '');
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

    if (!isValidAiBaseUrl(trimmedUrl)) {
      return { ok: false, message: '请填写有效的 http(s) 服务地址，不要包含用户凭据、查询参数或片段。' };
    }
    if (!trimmedModel) return { ok: false, message: '请填写模型名称。' };

    const typedKey = nextApiKeyInput.trim();
    if (!typedKey && this.hasActiveKey && this.endpointChanged(nextConfig)) {
      return { ok: false, message: ENDPOINT_CHANGED };
    }
    if (!typedKey && this.storageError) return { ok: false, message: this.storageError };
    // A key typed into the assistant (not settings) is strictly session-only.
    const effectiveKey = typedKey || (this.hasSavedSecret ? this.apiKey.trim() : '');

    const candidate: StoredAiConfig = {
      enabled: Boolean(nextConfig.enabled),
      provider: nextConfig.provider,
      baseUrl: trimmedUrl,
      model: trimmedModel,
      secretMode: nextConfig.secretMode,
      webLocalRiskAccepted: Boolean(nextConfig.webLocalRiskAccepted),
    };

    let saved: StoredAiConfig;
    try {
      saved = saveAiConfig(candidate);
    } catch {
      return { ok: false, message: '保存 AI 设置失败，请检查本机存储权限与剩余空间。' };
    }
    try {
      await saveAiSecret(effectiveKey, candidate);
    } catch {
      try {
        saveAiConfig(this.config);
      } catch {
        this.storageError = '密钥与设置未能一起保存，请检查本机存储并重新输入密钥。';
      }
      return { ok: false, message: '未能保存或移除本机密钥，请检查存储权限后重试。' };
    }
    this.config = saved;
    if (effectiveKey || this.hasSavedSecret) this.apiKey = effectiveKey;
    this.hasSavedSecret = effectiveKey.length > 0;
    this.storageError = null;
    this.testStatus = null;
    if (this.dialogOpen) this.closeDialog();
    return { ok: true };
  }

  async testConnection(
    draftConfig: Pick<AiEndpointConfig, 'provider' | 'baseUrl' | 'model'>,
    draftApiKeyInput: string,
  ): Promise<{ ok: boolean; message: string }> {
    await this.init();
    if (!draftApiKeyInput.trim() && this.hasActiveKey && this.endpointChanged(draftConfig)) {
      this.testStatus = { ok: false, message: ENDPOINT_CHANGED };
      return this.testStatus;
    }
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
    } catch {
      this.testStatus = { ok: false, message: '测试连接失败，请检查服务地址和模型配置后重试。' };
      return this.testStatus;
    } finally {
      this.testing = false;
    }
  }

  async submit(sessionKeyOverride?: string): Promise<void> {
    if (this.busy || !this.dialogOpen) return;
    this.resetRequest();
    const epoch = this.requestEpoch;
    await this.init();
    if (epoch !== this.requestEpoch || !this.dialogOpen || this.busy) return;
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
    if (this.scenario === 'capture-breakdown' && this.targetTaskId && !liveTarget) {
      this.error = '拆解目标已删除，请清除目标后创建新待办，或重新选择要拆解的待办。';
      return;
    }
    if (this.scenario === 'capture-breakdown' && !liveTarget && !this.prompt.trim()) {
      this.error = '请输入要创建的待办描述，或先从待办详情中选择要拆解的目标待办。';
      return;
    }

    const controller = new AbortController();
    this.request = controller;
    this.busy = true;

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
        http: { request: (req) => webHttpPort.request({ ...req, signal: controller.signal }) },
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
    } catch {
      if (epoch === this.requestEpoch) this.error = '无法生成建议，请检查模型配置或稍后重试。';
    } finally {
      if (epoch === this.requestEpoch) {
        this.request = null;
        this.busy = false;
      }
    }
  }

  recomputeCurrentProposal(): void {
    if (!this.proposal) return;
    this.blockedReasons = [];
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
    if (!this.dialogOpen || !this.enabled || this.busy || !this.proposal || this.blockedReasons.length) return null;
    const currentProposal = this.proposal;
    const res = store.applyAiProposal(currentProposal);
    if (!res.ok) {
      this.blockedReasons = res.reasons;
      this.error = res.message;
      return res;
    }
    const createdPageId = currentProposal.createdPageIds?.[0];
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
    this.resetRequest();
  }

  async clearSecret(): Promise<void> {
    await this.init();
    await clearAiSecret();
    this.resetRequest();
    this.storageError = null;
    this.apiKey = '';
    this.hasSavedSecret = false;
    this.testStatus = null;
  }
}

export const aiController = new AiController();
