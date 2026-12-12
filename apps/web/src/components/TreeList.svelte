<script lang="ts">
  import type { ProjectedRow, RowDisplayOverride } from '@siutracker/core';
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';
  import QuickAdd from './QuickAdd.svelte';
  import TaskRow from './TaskRow.svelte';

  interface Props {
    rows: readonly ProjectedRow[];
    context: string;
    keyPrefix?: string;
    boardColumnId?: string;
    rowDisplayOverride?: RowDisplayOverride;
    onOpenBoardMove?: (taskId: string, anchor: HTMLElement) => void;
    footerAddLabel?: string;
    onFooterAdd?: () => void;
    allowInlineChildAdd?: boolean;
  }

  let {
    rows,
    context,
    keyPrefix = '',
    boardColumnId,
    rowDisplayOverride,
    onOpenBoardMove,
    footerAddLabel,
    onFooterAdd,
    allowInlineChildAdd,
  }: Props = $props();

  type ParentAddTarget = { id: string; title: string; depth: number };

  let canShowInlineChildAdd = $derived(allowInlineChildAdd ?? (!boardColumnId && context !== 'focus'));

  let trailingChildAddParents = $derived.by(() => {
    const out: ParentAddTarget[][] = [];
    if (!canShowInlineChildAdd || store.selectionMode || rows.length === 0) return out;
    const stack: ParentAddTarget[] = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      if (row.kind === 'task' && row.isExpanded && Boolean(row.task.isList)) {
        stack.push({ id: row.task.id, title: row.task.title, depth: row.depth });
      }
      const nextDepth = i + 1 < rows.length ? rows[i + 1]!.depth : -1;
      while (stack.length > 0 && nextDepth <= stack[stack.length - 1]!.depth) {
        const parent = stack.pop()!;
        if (
          store.addingChildTarget?.parentId === parent.id &&
          store.addingChildTarget.context === context
        ) {
          continue;
        }
        (out[i] ??= []).push(parent);
      }
    }
    return out;
  });
</script>

<div class="tree-list" class:long-list={rows.length > 50}>
  {#each rows as row, i (row.rowKey)}
    {#if row.kind === 'done-toggle'}
      <div class="done-toggle-row" style={`--depth: ${row.depth};`}>
        <m3e-button
          variant="text"
          size="extra-small"
          aria-expanded={row.isExpanded}
          onclick={() => store.toggleDoneGroup(row.parentKey)}
        >
          <Icon slot="icon" name="chevronRight" class="disclosure-icon" size={16} />
          已完成 ({row.count})
        </m3e-button>
      </div>
    {:else}
      <TaskRow {row} {context} {keyPrefix} {boardColumnId} {rowDisplayOverride} {onOpenBoardMove} />
      {#if store.addingChildTarget?.parentId === row.task.id && store.addingChildTarget.context === context}
        <div class="inline-child-wrap" style={`--depth: ${row.depth};`}>
          <QuickAdd
            compact
            autofocus
            parentId={row.task.id}
            expandParentKey={`${keyPrefix}${row.task.id}`}
            placeholder={`添加到「${row.task.title}」…`}
            onCancel={() => (store.addingChildTarget = null)}
          />
        </div>
      {/if}
    {/if}
    {#each trailingChildAddParents[i] ?? [] as parent (parent.id)}
      <button
        type="button"
        class="inline-add-row"
        style={`--depth: ${parent.depth + 1};`}
        onclick={() => store.requestAddChild(parent.id, context)}
      >
        <Icon name="add" size={16} />
        <span>添加到「{parent.title}」</span>
      </button>
    {/each}
  {/each}

  {#if footerAddLabel && onFooterAdd && !store.selectionMode}
    <button type="button" class="inline-add-row inline-add-root" onclick={onFooterAdd}>
      <Icon name="add" size={18} />
      <span>{footerAddLabel}</span>
    </button>
  {/if}
</div>
