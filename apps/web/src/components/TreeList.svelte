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
  }

  let {
    rows,
    context,
    keyPrefix = '',
    boardColumnId,
    rowDisplayOverride,
    onOpenBoardMove,
  }: Props = $props();
</script>

<div class="tree-list" role="list">
  {#each rows as row (row.rowKey)}
    {#if row.kind === 'done-toggle'}
      <div class="done-toggle-row" style={`--depth: ${row.depth};`}>
        <m3e-button
          variant="text"
          size="extra-small"
          onclick={() => store.toggleDoneGroup(row.parentKey)}
        >
          <Icon slot="icon" name={row.isExpanded ? 'expandMore' : 'chevronRight'} size={16} />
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
  {/each}
</div>
