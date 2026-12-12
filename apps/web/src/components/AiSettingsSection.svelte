<script lang="ts">
  import { DEFAULT_AI_BASE_URLS, type AiProvider } from '@siutracker/core';
  import { aiController } from '../lib/aiController.svelte';
  import type { AiSecretMode } from '../lib/aiStorage';
  import { isAndroidNative } from '../lib/androidBridge';
  import Icon from './Icon.svelte';

  const isNative = isAndroidNative();

  const PROVIDER_OPTIONS: readonly { value: AiProvider; label: string }[] = [
    { value: 'openai-compatible', label: 'OpenAI 兼容（通用）' },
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

  const busy = $derived(saving || clearing || aiController.testing);
  let saveDisabled = $derived(
    busy || (!isNative && secretMode === 'local' && !webLocalRiskAccepted),
  );

  function clearFeedback(): void {
    aiController.testStatus = null;
    statusMessage = '';
  }

  function handleProviderChange(nextProvider: AiProvider): void {
    clearFeedback();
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
    saving = true;
    aiController.testStatus = null;
    try {
      await aiController.setEnabled(next);
    } catch {
      enabled = aiController.enabled;
      statusError = true;
      statusMessage = next ? '无法开启，请检查本机存储权限。' : '本次已关闭，但无法保存；重新打开应用后请再次检查。';
    } finally {
      saving = false;
    }
  }

  async function handleSave(): Promise<void> {
    saving = true;
    statusMessage = '';
    statusError = false;
    try {
      aiController.testStatus = null;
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
      statusMessage = '已保存 AI 设置。';
    } catch {
      statusError = true;
      statusMessage = '保存失败，请检查本机存储权限后重试。';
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
      aiController.testStatus = null;
      await aiController.clearSecret();
      apiKeyInput = '';
      statusError = false;
      statusMessage = '已清除本机 AI 密钥（不会影响网盘同步）。';
    } catch {
      statusError = true;
      statusMessage = '未能清除本机 AI 密钥，请检查存储权限后重试。';
    } finally {
      clearing = false;
    }
  }
</script>

<m3e-card variant="outlined" class="settings-card">
  <div class="settings-card-body">
    <div class="detail-section-head">
      <h2 class="settings-heading">AI 助手</h2>
      <span class="meta-pill">
        <Icon name="autoAwesome" size={14} />
        {aiController.enabled ? '已开启' : '已关闭'}
      </span>
    </div>

    <div class="setting-row ai-toggle-row">
      <div class="setting-copy">
        <span class="setting-label">开启 AI 助手</span>
        <span class="setting-desc">
          填入你自己的大模型服务地址和密钥，就能用 AI 帮忙整理收集箱、拆解任务和生成页面。关闭后会隐藏页面上的 AI 入口，不会消耗任何额度；所有修改都会先给你预览确认，不会擅自改动数据。密钥仅保存在本机，不会导出或同步；网页版连接部分接口可能受浏览器限制，手机 App 可直接连接。
        </span>
      </div>
      <m3e-switch
        checked={enabled}
        disabled={busy}
        aria-label="开启 AI 助手"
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
          <span>接口格式</span>
          <select
            class="native-input"
            aria-label="接口格式"
            disabled={busy}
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
            disabled={busy}
            oninput={clearFeedback}
            placeholder="gpt-4o-mini"
            bind:value={model}
          />
        </label>
      </div>

      <label class="field-group">
        <span>服务地址</span>
        <input
          class="native-input"
          type="url"
          disabled={busy}
          oninput={clearFeedback}
          placeholder={DEFAULT_AI_BASE_URLS[provider]}
          bind:value={baseUrl}
        />
      </label>

      <label class="field-group">
        <span>密钥（API Key）</span>
        <input
          class="native-input"
          type="password"
          disabled={busy}
          oninput={clearFeedback}
          autocomplete="off"
          placeholder={aiController.hasSavedSecret ? '已保存密钥，不改请留空' : '输入密钥（不会导出或同步到网盘）'}
          bind:value={apiKeyInput}
        />
      </label>

      <fieldset class="ai-radio-group" disabled={busy}>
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
            <span>加密保存在本机安全空间（推荐）</span>
          </label>
          <label class="ai-radio-option">
            <input
              type="radio"
              name="ai-secret-mode"
              value="session"
              checked={secretMode === 'session'}
              onchange={() => (secretMode = 'session')}
            />
            <span>仅本次打开有效（关闭应用后清除）</span>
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
            <span>仅本次打开有效（关闭或刷新页面后清除，推荐）</span>
          </label>
          <label class="ai-radio-option">
            <input
              type="radio"
              name="ai-secret-mode"
              value="local"
              checked={secretMode === 'local'}
              onchange={() => (secretMode = 'local')}
            />
            <span>保存在当前浏览器（安全性较低，公共电脑勿选）</span>
          </label>

          {#if secretMode === 'local'}
            <div class="ai-risk-callout" role="note">
              <strong>安全提醒：</strong>
              <span>选择此方式时，密钥会明文存在当前浏览器里，可能被浏览器扩展或页面脚本读取，建议仅在自己的个人设备上使用。</span>
              <label class="ai-checkbox-row">
                <input type="checkbox" bind:checked={webLocalRiskAccepted} />
                <span>我已了解密钥会明文存在当前浏览器里的风险，仅在个人受信任设备上使用</span>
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
          {saving ? '保存中…' : '保存设置'}
        </m3e-button>

        <m3e-button
          variant="tonal"
          size="small"
          disabled={busy}
          onclick={() => void handleTest()}
        >
          {aiController.testing ? '测试中…' : '测试连接'}
        </m3e-button>

        <m3e-button
          variant="outlined"
          size="small"
          disabled={busy || (!aiController.storageError && !aiController.hasSavedSecret && !aiController.hasActiveKey && !apiKeyInput.trim())}
          onclick={() => void handleClearSecret()}
        >
          清除密钥
        </m3e-button>
      </div>

      <div class="ai-status-region" aria-live="polite">
        {#if aiController.storageError}
          <div class="backup-error" role="alert">{aiController.storageError}</div>
        {/if}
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
