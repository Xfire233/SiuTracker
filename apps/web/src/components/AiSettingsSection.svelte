<script lang="ts">
  import { DEFAULT_AI_BASE_URLS, type AiProvider } from '@siutracker/core';
  import { aiController } from '../lib/aiController.svelte';
  import type { AiSecretMode } from '../lib/aiStorage';
  import { isAndroidNative } from '../lib/androidBridge';
  import Icon from './Icon.svelte';

  const isNative = isAndroidNative();

  const PROVIDER_OPTIONS: readonly { value: AiProvider; label: string }[] = [
    { value: 'openai-compatible', label: 'OpenAI 兼容' },
    { value: 'anthropic', label: 'Anthropic' },
    { value: 'gemini', label: 'Gemini' },
  ];

  let enabled = $state(aiController.config.enabled);
  let provider = $state<AiProvider>(aiController.config.provider);
  let baseUrl = $state(aiController.config.baseUrl);
  let model = $state(aiController.config.model);
  let secretMode = $state<AiSecretMode>(aiController.config.secretMode);
  let webLocalRiskAccepted = $state(aiController.config.webLocalRiskAccepted);
  let apiKeyInput = $state('');

  let saving = $state(false);
  let clearing = $state(false);
  let statusMessage = $state('');
  let statusError = $state(false);

  let saveDisabled = $derived(
    saving || (!isNative && secretMode === 'local' && !webLocalRiskAccepted),
  );

  function handleProviderChange(nextProvider: AiProvider): void {
    const trimmed = baseUrl.trim();
    const presets = Object.values(DEFAULT_AI_BASE_URLS);
    if (!trimmed || presets.includes(trimmed)) {
      baseUrl = DEFAULT_AI_BASE_URLS[nextProvider];
    }
    provider = nextProvider;
  }

  async function handleToggleEnabled(next: boolean): Promise<void> {
    enabled = next;
    statusMessage = '';
    statusError = false;
    await aiController.setEnabled(next);
  }

  async function handleSave(): Promise<void> {
    saving = true;
    statusMessage = '';
    statusError = false;
    try {
      const res = await aiController.saveSettings(
        {
          enabled,
          provider,
          baseUrl,
          model,
          secretMode,
          webLocalRiskAccepted,
        },
        apiKeyInput,
      );
      if (!res.ok) {
        statusError = true;
        statusMessage = res.message;
        return;
      }
      apiKeyInput = '';
      statusError = false;
      statusMessage = '已保存 AI 配置。';
    } finally {
      saving = false;
    }
  }

  async function handleTest(): Promise<void> {
    statusMessage = '';
    statusError = false;
    await aiController.testConnection(
      {
        provider,
        baseUrl,
        model,
      },
      apiKeyInput,
    );
  }

  async function handleClearSecret(): Promise<void> {
    clearing = true;
    statusMessage = '';
    statusError = false;
    try {
      await aiController.clearSecret();
      apiKeyInput = '';
      statusError = false;
      statusMessage = '已清除本机 AI 密钥（未影响 WebDAV 同步凭据）。';
    } finally {
      clearing = false;
    }
  }
</script>

<m3e-card variant="outlined" class="settings-card">
  <div class="settings-card-body">
    <div class="detail-section-head">
      <h2 class="settings-heading">AI 助手（自定义模型端点）</h2>
      <span class="meta-pill">
        <Icon name="autoAwesome" size={14} />
        {aiController.enabled ? '已启用' : '默认关闭'}
      </span>
    </div>

    <div class="setting-row ai-toggle-row">
      <div class="setting-copy">
        <span class="setting-label">启用应用内 AI 助手</span>
        <span class="setting-desc">
          默认严格关闭；关闭时界面不显示任何 AI 入口。API Key 仅保留在本机，绝不导出或经 WebDAV 同步；浏览器直连需模型服务端允许 CORS（Android 原生端经 OkHttp 直连无此限制）。
        </span>
      </div>
      <m3e-switch
        checked={enabled}
        aria-label="启用应用内 AI 助手"
        onchange={(e: Event) => {
          const el = e.currentTarget as HTMLElement & { checked?: boolean };
          void handleToggleEnabled(Boolean(el.checked));
        }}
      ></m3e-switch>
    </div>

    <m3e-divider></m3e-divider>

    <div class="dialog-stack">
      <div class="time-grid-2">
        <label class="field-group">
          <span>模型协议通道</span>
          <select
            class="native-input"
            aria-label="模型协议通道"
            value={provider}
            onchange={(e) => handleProviderChange((e.currentTarget as HTMLSelectElement).value as AiProvider)}
          >
            {#each PROVIDER_OPTIONS as opt (opt.value)}
              <option value={opt.value}>{opt.label}</option>
            {/each}
          </select>
        </label>

        <label class="field-group">
          <span>模型名称</span>
          <input
            class="native-input"
            type="text"
            placeholder="gpt-4o-mini"
            bind:value={model}
          />
        </label>
      </div>

      <label class="field-group">
        <span>Base URL</span>
        <input
          class="native-input"
          type="url"
          placeholder={DEFAULT_AI_BASE_URLS[provider]}
          bind:value={baseUrl}
        />
      </label>

      <label class="field-group">
        <span>API Key</span>
        <input
          class="native-input"
          type="password"
          autocomplete="off"
          placeholder={aiController.hasSavedSecret ? '已保存，留空保持不变' : '输入 API Key（不会写入导出或同步数据）'}
          bind:value={apiKeyInput}
        />
      </label>

      <fieldset class="ai-radio-group">
        <legend class="triage-group-label">密钥保存方式</legend>
        {#if isNative}
          <label class="ai-radio-option">
            <input
              type="radio"
              name="ai-secret-mode"
              value="local"
              checked={secretMode === 'local'}
              onchange={() => (secretMode = 'local')}
            />
            <span>设备安全存储（Android Keystore 加密，推荐）</span>
          </label>
          <label class="ai-radio-option">
            <input
              type="radio"
              name="ai-secret-mode"
              value="session"
              checked={secretMode === 'session'}
              onchange={() => (secretMode = 'session')}
            />
            <span>仅本次会话（内存，退出后清除）</span>
          </label>
        {:else}
          <label class="ai-radio-option">
            <input
              type="radio"
              name="ai-secret-mode"
              value="session"
              checked={secretMode === 'session'}
              onchange={() => (secretMode = 'session')}
            />
            <span>仅本次会话（内存，刷新后清除，推荐）</span>
          </label>
          <label class="ai-radio-option">
            <input
              type="radio"
              name="ai-secret-mode"
              value="local"
              checked={secretMode === 'local'}
              onchange={() => (secretMode = 'local')}
            />
            <span>记住在本机浏览器（localStorage 明文，风险自担）</span>
          </label>

          {#if secretMode === 'local'}
            <div class="ai-risk-callout" role="note">
              <strong>浏览器明文存储提醒：</strong>
              <span><code>localStorage</code> 中的内容可被同源脚本或浏览器扩展读取，仅建议在个人受信任设备上使用。</span>
              <label class="ai-checkbox-row">
                <input type="checkbox" bind:checked={webLocalRiskAccepted} />
                <span>我已了解浏览器明文存储风险，仅在受信任设备启用</span>
              </label>
            </div>
          {/if}
        {/if}
      </fieldset>

      <div class="triage-actions">
        <m3e-button
          variant="filled"
          size="small"
          disabled={saveDisabled}
          onclick={() => void handleSave()}
        >
          <Icon slot="icon" name="check" size={18} />
          {saving ? '保存中…' : '保存配置'}
        </m3e-button>

        <m3e-button
          variant="tonal"
          size="small"
          disabled={aiController.testing || saving}
          onclick={() => void handleTest()}
        >
          {aiController.testing ? '测试中…' : '测试连接'}
        </m3e-button>

        <m3e-button
          variant="outlined"
          size="small"
          disabled={clearing || (!aiController.hasSavedSecret && !aiController.hasActiveKey && !apiKeyInput.trim())}
          onclick={() => void handleClearSecret()}
        >
          清除密钥
        </m3e-button>
      </div>

      <div class="ai-status-region" aria-live="polite">
        {#if statusMessage}
          <div class={statusError ? 'backup-error' : 'ai-status-msg ok'}>{statusMessage}</div>
        {/if}
        {#if aiController.testStatus}
          <div class={aiController.testStatus.ok ? 'ai-status-msg ok' : 'backup-error'}>
            {aiController.testStatus.message}
          </div>
        {/if}
      </div>
    </div>
  </div>
</m3e-card>
