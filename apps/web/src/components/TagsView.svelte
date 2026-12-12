<script lang="ts">
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';
  import QuickAdd from './QuickAdd.svelte';
  import TreeList from './TreeList.svelte';

  const TAG_PALETTE = ['#2A6558', '#1B5FA7', '#AD5700', '#8E3B63', '#526534', '#5A4B8A'] as const;
  let newTagName = $state('');

  function createNewTag(): void {
    const trimmed = newTagName.trim();
    if (!trimmed) return;
    const color = TAG_PALETTE[store.tags.length % TAG_PALETTE.length] ?? null;
    store.addTag(trimmed, color);
    newTagName = '';
  }
</script>

<div class="quick-add compact">
  <div class="quick-add-main">
    <span class="quick-add-plus"><Icon name="label" size={18} /></span>
    <input
      type="text"
      class="bare-input"
      bind:value={newTagName}
      placeholder="新建标签，回车确认…"
      aria-label="新建标签"
      onkeydown={(e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          createNewTag();
        }
      }}
    />
    <m3e-button variant="tonal" size="extra-small" disabled={!newTagName.trim()} onclick={createNewTag}>
      新建
    </m3e-button>
  </div>
</div>

{#each store.tagGroups as group (group.tag?.id ?? 'untagged')}
  {@const groupKey = group.tag?.id ?? 'untagged'}
  {@const collapsed = store.collapsedTagKeys.has(groupKey)}
  <section class="tag-section">
    <div class="tag-group-header">
      <div class="section-heading">
        <m3e-icon-button
          size="extra-small"
          aria-label={collapsed ? '展开分组' : '折叠分组'}
          aria-expanded={!collapsed}
          onclick={() => store.toggleTagGroupCollapse(groupKey)}
        >
          <Icon name="chevronRight" class="disclosure-icon" size={18} />
        </m3e-icon-button>
        {#if group.tag}
          <span class="tag-dot" style={group.tag.color ? `--tag-color: ${group.tag.color};` : undefined}></span>
          <span>{group.tag.name}</span>
        {:else}
          <span>未分类</span>
        {/if}
        <span class="title-count">{group.directCount}</span>
      </div>

      <div class="section-heading-actions">
        <m3e-icon-button
          size="extra-small"
          aria-label={group.tag ? `在 ${group.tag.name} 下添加待办` : '添加未分类待办'}
          title="在此分组添加待办"
          onclick={() => {
            store.quickTagGroupKey = store.quickTagGroupKey === groupKey ? null : groupKey;
            if (collapsed) store.toggleTagGroupCollapse(groupKey);
          }}
        >
          <Icon name="add" size={17} />
        </m3e-icon-button>

        {#if group.tag}
          <m3e-icon-button
            size="extra-small"
            aria-label={`重命名标签 ${group.tag.name}`}
            onclick={() => (store.renameTagId = group.tag!.id)}
          >
            <Icon name="edit" size={16} />
          </m3e-icon-button>
          <m3e-icon-button
            size="extra-small"
            aria-label={`删除标签 ${group.tag.name}`}
            onclick={() => store.removeTag(group.tag!.id)}
          >
            <Icon name="delete" size={16} />
          </m3e-icon-button>
        {/if}
      </div>
    </div>

    {#if !collapsed}
      {#if store.quickTagGroupKey === groupKey}
        <QuickAdd
          compact
          autofocus
          status="active"
          tagIds={group.tag ? [group.tag.id] : []}
          placeholder={group.tag ? `添加带 #${group.tag.name} 的待办…` : '添加未分类待办…'}
          onCancel={() => (store.quickTagGroupKey = null)}
        />
      {/if}

      {#if group.rows.length > 0}
        <TreeList
          rows={group.rows}
          context={`tag:${groupKey}`}
          keyPrefix={`tag:${groupKey}:`}
        />
      {:else}
        <div class="trash-meta" style="padding: 4px 38px 8px;">{store.taskDisplayMatches ? '没有符合筛选的待办' : '暂无待办'}</div>
      {/if}
    {/if}
  </section>
{/each}
