<script lang="ts">
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';
</script>

{#if store.trashItems.length === 0}
  <div class="empty-state">
    <Icon name="delete" size={32} />
    <p class="empty-title">回收站为空</p>
    <p class="empty-hint">删除的待办会保留在这里，可随时恢复或彻底清除。</p>
  </div>
{:else}
  <div class="tree-list">
    {#each store.trashItems as item (item.task.id)}
      <div class="trash-row">
        <div class="setting-copy">
          <span class="setting-label">{item.task.title}</span>
          <span class="trash-meta">
            {#if item.descendantCount > 0}含 {item.descendantCount} 个子项 · {/if}
            删除于 {item.task.deletedAt ? new Date(item.task.deletedAt).toLocaleString('zh-CN', { hour12: false }) : ''}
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
