<script lang="ts">
  import { isTaskClosed } from '@siutracker/core';
  import type { M3eMenuElement } from '@m3e/web/menu';
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    visibleTaskIds: readonly string[];
  }

  let { visibleTaskIds }: Props = $props();

  let selectedLiveTasks = $derived.by(() => {
    const list: NonNullable<ReturnType<typeof store.getTaskById>>[] = [];
    for (const id of store.selectedTaskIds) {
      const task = store.getTaskById(id);
      if (task) list.push(task);
    }
    return list;
  });

  let count = $derived(selectedLiveTasks.length);
  let deferMenuEl = $state<M3eMenuElement | null>(null);
  let hasCompletable = $derived(
    selectedLiveTasks.some((t) => !t.nonCompletable && !isTaskClosed(t.status)),
  );
  let hasNonPersistent = $derived(selectedLiveTasks.some((t) => !t.nonCompletable));
  let canSelectAll = $derived(
    visibleTaskIds.length > count || visibleTaskIds.some((id) => !store.selectedTaskIds.has(id)),
  );
</script>

<div class="batch-bar-wrap">
  <div class="batch-bar" role="region" aria-label="批量操作">
    <div class="batch-bar-head">
      <m3e-icon-button
        size="extra-small"
        aria-label="取消多选"
        title="取消多选"
        onclick={() => store.clearSelection()}
      >
        <Icon name="close" size={18} />
      </m3e-icon-button>

      <span class="batch-bar-count">已选 {count} 项</span>

      {#if canSelectAll && visibleTaskIds.length > 0}
        <m3e-button
          variant="text"
          size="extra-small"
          onclick={() => store.selectAllTasks(visibleTaskIds)}
        >
          <Icon slot="icon" name="selectAll" size={16} />
          全选
        </m3e-button>
      {/if}
    </div>

    <div class="batch-bar-actions">
      {#if hasCompletable}
        <m3e-button variant="tonal" size="extra-small" onclick={() => store.batchComplete()}>
          <Icon slot="icon" name="check" size={16} />
          完成
        </m3e-button>

        <m3e-button
          variant="outlined"
          size="extra-small"
          onclick={(e: MouseEvent) => void deferMenuEl?.toggle(e.currentTarget as HTMLElement)}
        >
          <Icon slot="icon" name="skipNext" size={16} />
          顺延
        </m3e-button>

        <m3e-button
          variant="tonal"
          size="extra-small"
          aria-label="标为不再做"
          title="标为不再做"
          onclick={() => store.batchAbandon()}
        >
          <Icon slot="icon" name="stopCircle" size={16} />
          不再做
        </m3e-button>
      {/if}
      <m3e-button
        variant="outlined"
        size="extra-small"
        onclick={(e: MouseEvent) => store.openBatchPriorityMenu(e.currentTarget as HTMLElement)}
      >
        <Icon slot="icon" name="flag" size={16} />
        优先级
      </m3e-button>

      {#if hasNonPersistent}
        <m3e-button variant="outlined" size="extra-small" onclick={() => store.openBatchDueDialog()}>
          <Icon slot="icon" name="event" size={16} />
          日期
        </m3e-button>

        <m3e-button variant="outlined" size="extra-small" onclick={() => store.batchToggleFocus()}>
          <Icon slot="icon" name="wbSunnyOutline" size={16} />
          焦点
        </m3e-button>
      {/if}

      <m3e-button variant="outlined" size="extra-small" onclick={() => store.openBatchMoveDialog()}>
        <Icon slot="icon" name="driveFileMove" size={16} />
        移动
      </m3e-button>

      <m3e-button variant="outlined" size="extra-small" onclick={() => store.batchTogglePin()}>
        <Icon slot="icon" name="keepOutline" size={16} />
        置顶
      </m3e-button>

      <m3e-button variant="outlined" size="extra-small" onclick={() => store.batchSoftDelete()}>
        <Icon slot="icon" name="delete" size={16} />
        删除
      </m3e-button>
    </div>
  </div>
  <m3e-menu bind:this={deferMenuEl} position-x="after" position-y="above">
    <m3e-menu-item
      onclick={() => {
        store.batchDefer({ kind: 'days', days: 1 });
        deferMenuEl?.hide();
      }}
    >
      <Icon slot="icon" name="skipNext" size={16} />
      顺延 1 天
    </m3e-menu-item>
    <m3e-menu-item
      onclick={() => {
        store.batchDefer({ kind: 'days', days: 7 });
        deferMenuEl?.hide();
      }}
    >
      <Icon slot="icon" name="skipNext" size={16} />
      推迟 1 周
    </m3e-menu-item>
    <m3e-menu-item
      onclick={() => {
        store.batchDefer({ kind: 'next-monday' });
        deferMenuEl?.hide();
      }}
    >
      <Icon slot="icon" name="calendarMonth" size={16} />
      推到下周一
    </m3e-menu-item>
  </m3e-menu>
</div>
