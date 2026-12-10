<script lang="ts">
  import { previewSnapshot, type BackupPreviewResult } from '@siutracker/core';
  import type { ThemeScheme } from '../lib/db';
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';

  let fileInput = $state<HTMLInputElement | null>(null);
  let pendingRawJson = $state<string | null>(null);
  let pendingFileName = $state('');
  let preview = $state<BackupPreviewResult | null>(null);

  function downloadBackup(): void {
    const json = store.buildExportJson();
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `siutracker-backup-${store.todayYmd}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function handleFileChange(e: Event): Promise<void> {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const text = await file.text();
    pendingFileName = file.name;
    pendingRawJson = text;
    preview = previewSnapshot(text);
  }

  function applyRestore(): void {
    if (!pendingRawJson) return;
    const res = store.restoreFromJson(pendingRawJson);
    if (res.ok) {
      pendingRawJson = null;
      pendingFileName = '';
      preview = null;
    } else {
      preview = { ok: false, reason: 'INVALID_SHAPE', message: res.message };
    }
  }

  function cancelRestore(): void {
    pendingRawJson = null;
    pendingFileName = '';
    preview = null;
  }

  function setScheme(value: ThemeScheme): void {
    store.setThemeScheme(value);
  }
</script>

<m3e-card variant="outlined" class="settings-card">
  <div class="settings-card-body">
    <h2 class="settings-heading">显示与主题</h2>

    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">色彩模式</span>
        <span class="setting-desc">默认跟随系统浅色 / 深色设置</span>
      </div>
      <m3e-segmented-button aria-label="色彩模式">
        <m3e-button-segment
          value="auto"
          checked={store.themeScheme === 'auto'}
          onclick={() => setScheme('auto')}
        >
          系统
        </m3e-button-segment>
        <m3e-button-segment
          value="light"
          checked={store.themeScheme === 'light'}
          onclick={() => setScheme('light')}
        >
          浅色
        </m3e-button-segment>
        <m3e-button-segment
          value="dark"
          checked={store.themeScheme === 'dark'}
          onclick={() => setScheme('dark')}
        >
          深色
        </m3e-button-segment>
      </m3e-segmented-button>
    </div>

    <m3e-divider></m3e-divider>

    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">优先级整行底纹</span>
        <span class="setting-desc">在左侧色条与图标外，附加柔和的整行淡色提示</span>
      </div>
      <m3e-switch
        checked={store.state.prefs.priorityTint}
        aria-label="优先级整行底纹"
        onchange={(e: Event) => {
          const el = e.currentTarget as HTMLElement & { checked?: boolean };
          store.setPrefs({ priorityTint: Boolean(el.checked) });
        }}
      ></m3e-switch>
    </div>

    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">显示「已完成」折叠分组</span>
        <span class="setting-desc">关闭后若已完成父项仍有活跃子项，仍会原位保留上下文行</span>
      </div>
      <m3e-switch
        checked={store.state.prefs.showCompleted}
        aria-label="显示已完成折叠分组"
        onchange={(e: Event) => {
          const el = e.currentTarget as HTMLElement & { checked?: boolean };
          store.setPrefs({ showCompleted: Boolean(el.checked) });
        }}
      ></m3e-switch>
    </div>
  </div>
</m3e-card>

<m3e-card variant="outlined" class="settings-card">
  <div class="settings-card-body">
    <h2 class="settings-heading">新建默认预设</h2>

    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">未指定落点时默认进入</span>
        <span class="setting-desc">各页面快录仍优先沿用当前所在上下文（如子项、标签分组）</span>
      </div>
      <m3e-segmented-button aria-label="默认新建落点">
        <m3e-button-segment
          value="inbox"
          checked={store.state.prefs.createDefaults.defaultDestination === 'inbox'}
          onclick={() => store.setPrefs({ createDefaults: { defaultDestination: 'inbox' } })}
        >
          收集箱
        </m3e-button-segment>
        <m3e-button-segment
          value="active"
          checked={store.state.prefs.createDefaults.defaultDestination === 'active'}
          onclick={() => store.setPrefs({ createDefaults: { defaultDestination: 'active' } })}
        >
          待办主树
        </m3e-button-segment>
      </m3e-segmented-button>
    </div>
  </div>
</m3e-card>

<m3e-card variant="outlined" class="settings-card">
  <div class="settings-card-body">
    <h2 class="settings-heading">本地备份与恢复</h2>
    <span class="setting-desc">所有数据仅保存在本机 IndexedDB。导出文件为版本化 JSON（当前 v1）。</span>

    <div class="triage-actions">
      <m3e-button variant="tonal" onclick={downloadBackup}>
        <Icon slot="icon" name="download" size={18} />
        导出 JSON 备份
      </m3e-button>
      <m3e-button variant="outlined" onclick={() => fileInput?.click()}>
        <Icon slot="icon" name="upload" size={18} />
        从 JSON 恢复…
      </m3e-button>
      <input
        bind:this={fileInput}
        type="file"
        accept="application/json,.json"
        class="hidden-file"
        aria-label="选择 JSON 备份文件"
        onchange={handleFileChange}
      />
    </div>

    {#if preview}
      {#if preview.ok}
        <div class="backup-preview">
          <strong>备份预览：{pendingFileName}（v{preview.schemaVersion}）</strong>
          <span>
            活跃 {preview.counts.active} · 收集箱 {preview.counts.inbox} · 已完成 {preview.counts.done} ·
            回收站 {preview.counts.trash} · 标签 {preview.counts.tags}
          </span>
          {#if preview.exportedAt}
            <span class="trash-meta">导出时间：{new Date(preview.exportedAt).toLocaleString('zh-CN', { hour12: false })}</span>
          {/if}
          <span class="trash-meta">恢复将覆盖当前本机数据，建议先导出一份备份。</span>
          <div class="triage-actions">
            <m3e-button variant="filled" size="small" onclick={applyRestore}>
              确认覆盖恢复
            </m3e-button>
            <m3e-button variant="text" size="small" onclick={cancelRestore}>
              取消
            </m3e-button>
          </div>
        </div>
      {:else}
        <div class="backup-error" role="alert">
          {pendingFileName}：{preview.message}
        </div>
      {/if}
    {/if}
  </div>
</m3e-card>
