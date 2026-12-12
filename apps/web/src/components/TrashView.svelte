<script lang="ts">
  import type { TrashRetentionDays } from '@siutracker/core';
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';

  let retentionDays = $derived(store.viewConfig.trashRetentionDays);

  function getRemainingDaysLabel(deletedAt: string | null, days: TrashRetentionDays): string | null {
    if (days <= 0 || !deletedAt) return null;
    const deletedMs = Date.parse(deletedAt);
    if (!Number.isFinite(deletedMs)) return null;
    const remainingMs = deletedMs + days * 86_400_000 - Date.now();
    const daysLeft = Math.ceil(remainingMs / 86_400_000);
    return daysLeft <= 0 ? '即将清除' : `约 ${daysLeft} 天后清除`;
  }
</script>

<div class="trash-retention-bar">
  <label class="trash-retention-label">
    <span>自动清理：</span>
    <select
      class="native-input compact-select"
      aria-label="回收站自动清理周期"
      value={String(retentionDays)}
      onchange={(e) => {
        const v = (e.currentTarget as HTMLSelectElement).value;
        e.currentTarget.value = String(retentionDays);
        store.setTrashRetentionDays(Number(v) as TrashRetentionDays);
      }}
    >
      <option value="0">不自动清理</option>
      <option value="7">7 天后</option>
      <option value="30">30 天后</option>
      <option value="90">90 天后</option>
    </select>
  </label>
</div>

{#if store.trashItems.length === 0}
  <div class="empty-state">
    <Icon name="delete" size={32} />
    <p class="empty-title">回收站为空</p>
    <p class="empty-hint">{retentionDays ? '删除后可在 ' + retentionDays + ' 天内恢复。' : '删除的待办会保留在这里，可恢复或彻底删除。'}</p>
  </div>
{:else}
  <div class="tree-list">
    {#each store.trashItems as item (item.task.id)}
      {@const daysLeftLabel = getRemainingDaysLabel(item.task.deletedAt, retentionDays)}
      <div class="trash-row">
        <div class="setting-copy">
          <span class="setting-label">{item.task.title}</span>
          <span class="trash-meta">
            {#if item.descendantCount > 0}含 {item.descendantCount} 个子项 · {/if}
            删除于 {item.task.deletedAt ? new Date(item.task.deletedAt).toLocaleString('zh-CN', { hour12: false }) : ''}
            {#if daysLeftLabel}
              <span class="trash-days-left">{daysLeftLabel}</span>
            {/if}
          </span>
        </div>
        <div class="section-heading-actions">
          <m3e-button variant="tonal" size="extra-small" onclick={() => store.restore(item.task.id)}>
            <Icon slot="icon" name="restoreFromTrash" size={16} />
            恢复
          </m3e-button>
          <m3e-button variant="text" size="extra-small" onclick={() => store.requestPurge(item.task.id)}>
            <Icon slot="icon" name="deleteForever" size={16} />
            彻底删除
          </m3e-button>
        </div>
      </div>
    {/each}
  </div>
{/if}
