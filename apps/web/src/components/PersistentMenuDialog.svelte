<script lang="ts">
  import { resolveNavEntryTarget } from '@siutracker/core';
  import { asIconName } from '../lib/icons';
  import { store } from '../lib/store.svelte';
  import { aiController } from '../lib/aiController.svelte';
  import Icon from './Icon.svelte';

  let newPageTitle = $state('');

  function createPage(): void {
    const title = newPageTitle.trim() || '新页面';
    newPageTitle = '';
    store.createCustomPage(title);
  }
</script>

<m3e-dialog
  class="menu-sheet-dialog"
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
          <div class="menu-tile-grid">
            {#each group.items as entry (entry.id)}
              {@const resolved = resolveNavEntryTarget(entry, store.state)}
              {#if resolved.status === 'deleted'}
                <div class="menu-tile-deleted-cell">
                  <m3e-button
                    class="menu-tile-btn"
                    variant={store.isNavEntrySelected(entry) ? 'filled' : 'tonal'}
                    size="small"
                    onclick={() => store.openNavEntry(entry, { groupId: group.id, entryId: entry.id })}
                  >
                    <Icon slot="icon" name="linkOff" size={17} />
                    {resolved.label}（已删）
                  </m3e-button>
                  <m3e-icon-button
                    size="extra-small"
                    aria-label="移除失效入口"
                    onclick={() => store.removeEntryFromMenu(group.id, entry.id)}
                  >
                    <Icon name="close" size={16} />
                  </m3e-icon-button>
                </div>
              {:else}
                <m3e-button
                  class="menu-tile-btn"
                  variant={store.isNavEntrySelected(entry) ? 'filled' : 'tonal'}
                  size="small"
                  onclick={() => store.openNavEntry(entry, { groupId: group.id, entryId: entry.id })}
                >
                  <span class="menu-entry-icon" slot="icon" style:color={resolved.iconColor ?? undefined}>
                    <Icon name={asIconName(resolved.icon)} size={17} />
                  </span>
                  {resolved.label}
                </m3e-button>
              {/if}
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
          placeholder="输入页面名（留空也能直接挑模板）…"
          aria-label="新建自定义页面"
          onkeydown={(e) => {
            if (e.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              createPage();
            }
          }}
        />
        <m3e-button variant="tonal" size="extra-small" onclick={createPage}>
          新建页面
        </m3e-button>
      </div>
    </div>

    <m3e-divider></m3e-divider>

    <!-- Undeletable recovery/customization entries -->
    <div class="menu-footer-row">
      {#if aiController.enabled}
        <m3e-button
          class="menu-tile-btn"
          variant="outlined"
          size="small"
          onclick={() => {
            store.persistentMenuOpen = false;
            aiController.openDialog('qa-focus');
          }}
        >
          <Icon slot="icon" name="autoAwesome" size={17} />
          AI 助手
        </m3e-button>
      {/if}
      <m3e-button
        class="menu-tile-btn"
        variant="outlined"
        size="small"
        onclick={() => {
          store.persistentMenuOpen = false;
          store.openTemplatesDialog();
        }}
      >
        <Icon slot="icon" name="layers" size={17} />
        {store.taskTemplates.length > 0 ? `任务模板 (${store.taskTemplates.length})` : '任务模板'}
      </m3e-button>
      <m3e-button
        class="menu-tile-btn"
        variant="outlined"
        size="small"
        onclick={() => {
          store.persistentMenuOpen = false;
          store.navEditorOpen = true;
        }}
      >
        <Icon slot="icon" name="tune" size={17} />
        底栏与菜单
      </m3e-button>
      <m3e-button
        class="menu-tile-btn"
        variant="outlined"
        size="small"
        onclick={() => store.openOnboarding()}
      >
        <Icon slot="icon" name="helpOutline" size={17} />
        使用引导
      </m3e-button>
      <m3e-button
        class="menu-tile-btn"
        variant="outlined"
        size="small"
        onclick={() => store.resetAllViewConfig()}
      >
        <Icon slot="icon" name="restartAlt" size={17} />
        恢复默认
      </m3e-button>
    </div>
  </div>
  <div slot="actions">
    <m3e-button variant="text" onclick={() => (store.persistentMenuOpen = false)}>关闭</m3e-button>
  </div>
</m3e-dialog>

<style>
  .menu-entry-icon {
    display: inline-flex;
    align-items: center;
  }
</style>
