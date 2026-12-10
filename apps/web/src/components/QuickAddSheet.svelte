<script lang="ts">
  import type { TaskStatus } from '@siutracker/core';
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';
  import QuickAdd from './QuickAdd.svelte';

  type DestMode = 'preset' | 'zoom' | 'inbox' | 'tag' | 'tasks';

  let destMode = $state<DestMode>('tasks');
  let keyboardOffset = $state(0);

  let presetParentTask = $derived(
    store.quickAddPreset?.parentId &&
      store.state.tasks[store.quickAddPreset.parentId]?.deletedAt === null
      ? store.state.tasks[store.quickAddPreset.parentId]!
      : null,
  );

  function computeDefaultDest(): DestMode {
    const preset = store.quickAddPreset;
    if (preset) {
      if (preset.parentId && presetParentTask) {
        return store.zoomTask?.id === presetParentTask.id ? 'zoom' : 'preset';
      }
      if (preset.status === 'inbox') return 'inbox';
      if (preset.tagIds && preset.tagIds.length > 0 && store.activePinnedTag?.id === preset.tagIds[0]) {
        return 'tag';
      }
      if (preset.status === 'active') return 'tasks';
    }
    return store.createDefaults.defaultDestination === 'active' ? 'tasks' : 'inbox';
  }

  let wasOpen = false;
  $effect(() => {
    if (store.globalQuickAddOpen && !wasOpen) {
      destMode = computeDefaultDest();
    } else if (!store.globalQuickAddOpen && wasOpen) {
      store.quickAddPreset = null;
    }
    wasOpen = store.globalQuickAddOpen;
  });

  $effect(() => {
    if (!store.globalQuickAddOpen || typeof window === 'undefined') {
      keyboardOffset = 0;
      return;
    }
    const vv = window.visualViewport;
    if (!vv) {
      keyboardOffset = 0;
      return;
    }
    const updateOffset = () => {
      keyboardOffset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    };
    updateOffset();
    vv.addEventListener('resize', updateOffset);
    vv.addEventListener('scroll', updateOffset);
    return () => {
      vv.removeEventListener('resize', updateOffset);
      vv.removeEventListener('scroll', updateOffset);
    };
  });

  function closeSheet(): void {
    store.globalQuickAddOpen = false;
    store.quickAddPreset = null;
  }

  let effectiveMode = $derived.by<DestMode>(() => {
    if (destMode === 'preset' && !presetParentTask) return computeDefaultDest();
    if (destMode === 'zoom' && !store.zoomTask) return computeDefaultDest();
    if (destMode === 'tag' && !store.activePinnedTag) return computeDefaultDest();
    return destMode;
  });

  let targetParentId = $derived(
    effectiveMode === 'preset' && presetParentTask
      ? presetParentTask.id
      : effectiveMode === 'zoom' && store.zoomTask
        ? store.zoomTask.id
        : null,
  );
  let targetExpandKey = $derived(
    effectiveMode === 'preset' && presetParentTask
      ? (store.builtinRoute === 'inbox' && store.zoomTask === null
          ? `inbox:${presetParentTask.id}`
          : presetParentTask.id)
      : effectiveMode === 'zoom' && store.zoomTask
        ? store.zoomTask.id
        : undefined,
  );
  let targetStatus = $derived<TaskStatus | undefined>(
    effectiveMode === 'preset' || effectiveMode === 'zoom'
      ? undefined
      : effectiveMode === 'inbox'
        ? 'inbox'
        : 'active',
  );
  let targetTagIds = $derived(
    effectiveMode === 'tag' && store.activePinnedTag
      ? [store.activePinnedTag.id]
      : effectiveMode === 'preset' || (effectiveMode === 'tasks' && !store.activePinnedTag)
        ? (store.quickAddPreset?.tagIds ?? [])
        : [],
  );

  let placeholder = $derived.by(() => {
    if (effectiveMode === 'preset' && presetParentTask) {
      return `在「${presetParentTask.title}」下添加子项，回车继续…`;
    }
    if (effectiveMode === 'zoom' && store.zoomTask) {
      return `在「${store.zoomTask.title}」下添加子项，回车继续…`;
    }
    if (effectiveMode === 'tag' && store.activePinnedTag) {
      return `添加 #${store.activePinnedTag.name} 待办，回车继续…`;
    }
    if (effectiveMode === 'inbox') {
      return '先记到收集箱，试试「明天下午3点开会」或「每周五发周报」…';
    }
    return '记一条待办，试试「明天下午3点开会」或「每周五发周报」…';
  });
</script>

{#if store.globalQuickAddOpen}
  <div class="quick-add-sheet-backdrop" onclick={closeSheet} role="presentation"></div>

  <div
    class="quick-add-sheet"
    class:keyboard-open={keyboardOffset > 0}
    style={`bottom: ${keyboardOffset}px;`}
    role="dialog"
    aria-modal="true"
    aria-label="快速新建待办"
    tabindex="-1"
    onkeydown={(e) => {
      if (e.key === 'Escape' && !(e.target instanceof HTMLInputElement)) {
        e.stopPropagation();
        closeSheet();
      }
    }}
  >
    <div class="quick-add-sheet-panel">
      <div class="sheet-handle-row" aria-hidden="true">
        <span class="sheet-handle"></span>
      </div>

      <div class="quick-add-sheet-head">
        <div class="quick-add-sheet-dests" role="group" aria-label="保存位置">
          <m3e-button
            class="quick-add-dest-pill"
            variant={effectiveMode === 'inbox' ? 'tonal' : 'outlined'}
            size="extra-small"
            onpointerdown={(e: PointerEvent) => e.preventDefault()}
            onclick={() => (destMode = 'inbox')}
          >
            <Icon slot="icon" name="inbox" size={15} />
            收集箱
          </m3e-button>

          {#if store.zoomTask}
            <m3e-button
              class="quick-add-dest-pill"
              variant={effectiveMode === 'zoom' ? 'tonal' : 'outlined'}
              size="extra-small"
              onpointerdown={(e: PointerEvent) => e.preventDefault()}
              onclick={() => (destMode = 'zoom')}
            >
              <Icon slot="icon" name="layers" size={15} />
              放进「{store.zoomTask.title}」
            </m3e-button>
          {:else if store.activePinnedTag}
            <m3e-button
              class="quick-add-dest-pill"
              variant={effectiveMode === 'tag' ? 'tonal' : 'outlined'}
              size="extra-small"
              onpointerdown={(e: PointerEvent) => e.preventDefault()}
              onclick={() => (destMode = 'tag')}
            >
              <Icon slot="icon" name="label" size={15} />
              #{store.activePinnedTag.name}
            </m3e-button>
          {/if}

          {#if presetParentTask && presetParentTask.id !== store.zoomTask?.id}
            <m3e-button
              class="quick-add-dest-pill"
              variant={effectiveMode === 'preset' ? 'tonal' : 'outlined'}
              size="extra-small"
              onpointerdown={(e: PointerEvent) => e.preventDefault()}
              onclick={() => (destMode = 'preset')}
            >
              <Icon slot="icon" name="subdirectory" size={15} />
              放进「{presetParentTask.title}」
            </m3e-button>
          {/if}

          <m3e-button
            class="quick-add-dest-pill"
            variant={effectiveMode === 'tasks' ? 'tonal' : 'outlined'}
            size="extra-small"
            onpointerdown={(e: PointerEvent) => e.preventDefault()}
            onclick={() => (destMode = 'tasks')}
          >
            <Icon slot="icon" name="checklist" size={15} />
            待办
          </m3e-button>
        </div>

        <m3e-button
          class="quick-add-dest-pill"
          variant="text"
          size="extra-small"
          onpointerdown={(e: PointerEvent) => e.preventDefault()}
          onclick={() => {
            const target = {
              parentId: targetParentId,
              status: (targetStatus === 'active' ? 'active' : 'inbox') as 'active' | 'inbox',
            };
            closeSheet();
            store.openTemplatesDialog(target);
          }}
        >
          <Icon slot="icon" name="layers" size={15} />
          从模板
        </m3e-button>

        <m3e-icon-button size="extra-small" aria-label="关闭输入框" onclick={closeSheet}>
          <Icon name="close" size={18} />
        </m3e-icon-button>
      </div>

      <QuickAdd
        alwaysShowBar
        autofocus
        parentId={targetParentId}
        status={targetStatus}
        tagIds={targetTagIds}
        expandParentKey={targetExpandKey}
        {placeholder}
        onCancel={closeSheet}
      />
    </div>
  </div>
{/if}
