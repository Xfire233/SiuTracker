<script lang="ts">
  import { resolveNavEntryTarget } from '@siutracker/core';
  import { asIconName } from '../lib/icons';
  import { store } from '../lib/store.svelte';
  import { aiController } from '../lib/aiController.svelte';
  import Icon from './Icon.svelte';

  let newPageTitle = $state('');

  function createPage(): void {
    const trimmed = newPageTitle.trim();
    if (!trimmed) return;
    newPageTitle = '';
    store.createCustomPage(trimmed);
  }
</script>

<m3e-dialog
  open={store.persistentMenuOpen}
  onclosed={() => (store.persistentMenuOpen = false)}
>
  <span slot="header">菜单</span>
  <div class="dialog-stack menu-sheet-body">
    {#each store.viewConfig.menu as group (group.id)}
      <div class="menu-sheet-group">
        <div class="triage-group-label">{group.title}</div>
        {#if group.items.length === 0}
          <span class="trash-meta">空分组</span>
        {:else}
          <div class="target-list">
            {#each group.items as entry (entry.id)}
              {@const resolved = resolveNavEntryTarget(entry, store.state)}
              <div class="menu-sheet-item-row">
                <m3e-button
                  class="menu-sheet-btn"
                  variant={store.isNavEntrySelected(entry) ? 'tonal' : 'text'}
                  onclick={() => store.openNavEntry(entry, { groupId: group.id, entryId: entry.id })}
                >
                  <Icon
                    slot="icon"
                    name={resolved.status === 'deleted' ? 'linkOff' : asIconName(resolved.icon)}
                    size={18}
                  />
                  {resolved.status === 'deleted' ? `目标已删除：${resolved.label}` : resolved.label}
                </m3e-button>
                {#if resolved.status === 'deleted'}
                  <m3e-icon-button
                    size="extra-small"
                    aria-label="移除失效入口"
                    onclick={() => store.removeEntryFromMenu(group.id, entry.id)}
                  >
                    <Icon name="close" size={16} />
                  </m3e-icon-button>
                {/if}
              </div>
            {/each}
          </div>
        {/if}
      </div>
    {/each}

    <m3e-divider></m3e-divider>

    <div class="quick-add compact">
      <div class="quick-add-main">
        <span class="quick-add-plus"><Icon name="dashboard" size={17} /></span>
        <input
          type="text"
          class="bare-input"
          bind:value={newPageTitle}
          placeholder="新建自定义页面…"
          aria-label="新建自定义页面"
          onkeydown={(e) => {
            if (e.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              createPage();
            }
          }}
        />
        <m3e-button variant="tonal" size="extra-small" disabled={!newPageTitle.trim()} onclick={createPage}>
          创建
        </m3e-button>
      </div>
    </div>

    <m3e-divider></m3e-divider>

    <!-- Undeletable recovery/customization entries -->
    <div class="target-list">
      {#if aiController.enabled}
        <m3e-button
          class="menu-sheet-btn"
          variant="text"
          onclick={() => {
            store.persistentMenuOpen = false;
            aiController.openDialog('qa-focus');
          }}
        >
          <Icon slot="icon" name="autoAwesome" size={18} />
          AI 助手
        </m3e-button>
      {/if}
      <m3e-button
        class="menu-sheet-btn"
        variant="text"
        onclick={() => {
          store.persistentMenuOpen = false;
          store.navEditorOpen = true;
        }}
      >
        <Icon slot="icon" name="tune" size={18} />
        编辑导航 / 菜单
      </m3e-button>
      <m3e-button
        class="menu-sheet-btn"
        variant="text"
        onclick={() => store.resetAllViewConfig()}
      >
        <Icon slot="icon" name="restartAlt" size={18} />
        恢复默认
      </m3e-button>
    </div>
  </div>
  <div slot="actions">
    <m3e-button variant="text" onclick={() => (store.persistentMenuOpen = false)}>关闭</m3e-button>
  </div>
</m3e-dialog>
