<script lang="ts">
  import { isInInboxScope } from '@siutracker/core';
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';
  import QuickAdd from './QuickAdd.svelte';

  type DestMode = 'preset' | 'zoom' | 'inbox' | 'tag' | 'tasks';

  const opener = document.activeElement;
  const preset = store.quickAddPreset;
  const zoomId = store.zoomTask?.id;
  const pinnedTagId = store.activePinnedTag?.id;
  let destMode = $state<DestMode>(computeDefaultDest());
  let hasDraft = $state(false);
  let visibleHeight = $state(0);
  let keyboardOffset = $state(0);

  let presetParentTask = $derived(preset?.parentId ? store.getTaskById(preset.parentId) : null);

  function computeDefaultDest(): DestMode {
    if (preset) {
      if (preset.parentId) return zoomId === preset.parentId ? 'zoom' : 'preset';
      if (preset.status === 'inbox') return 'inbox';
      if (pinnedTagId && preset.tagIds?.includes(pinnedTagId)) return 'tag';
      if (preset.status === 'active' || preset.tagIds?.length) return 'tasks';
    } else {
      if (zoomId) return 'zoom';
      if (pinnedTagId) return 'tag';
      if (store.builtinRoute === 'inbox') return 'inbox';
    }
    return store.createDefaults.defaultDestination === 'active' ? 'tasks' : 'inbox';
  }

  $effect(() => {
    const unregister = store.registerNativeBackHandler(() => {
      if (store.pendingOutlinePaste || store.templatesDialogOpen) return false;
      requestClose();
      return true;
    });
    return () => {
      unregister();
      queueMicrotask(() => {
        if (opener instanceof HTMLElement && opener.isConnected && document.activeElement === document.body) {
          opener.focus({ preventScroll: true });
        }
      });
    };
  });

  $effect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const updateOffset = () => {
      visibleHeight = Math.round(vv.height);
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

  function requestClose(): void {
    if (!hasDraft) {
      closeSheet();
      return;
    }
    store.confirmDialog = {
      title: '放弃这条待办？',
      message: '还未添加，关闭后会丢失已输入的内容。',
      confirmLabel: '放弃',
      onConfirm: closeSheet,
    };
  }

  let targetParentId = $derived(destMode === 'zoom' ? zoomId ?? null
    : destMode === 'preset' ? preset?.parentId ?? null : null);
  let targetExpandKey = $derived(targetParentId
    ? store.builtinRoute === 'inbox' && !zoomId ? `inbox:${targetParentId}` : targetParentId
    : undefined);
  let targetStatus = $derived<'active' | 'inbox'>(
    destMode === 'inbox' || (targetParentId && isInInboxScope(store.state.tasks, targetParentId))
      ? 'inbox' : 'active',
  );
  let targetTagIds = $derived.by(() => {
    if (destMode === 'tag' && pinnedTagId) {
      return preset?.tagIds?.includes(pinnedTagId) ? preset.tagIds : [pinnedTagId];
    }
    if (!preset?.tagIds || !preset.tagIds.length) return [];
    if (targetParentId) return targetParentId === preset.parentId ? preset.tagIds : [];
    if (preset.parentId || (preset.status !== 'inbox' && pinnedTagId && preset.tagIds.includes(pinnedTagId))) return [];
    return targetStatus === (preset.status ?? 'active') ? preset.tagIds : [];
  });
  let destinationMissing = $derived(Boolean(
    (targetParentId && !store.getTaskById(targetParentId)) ||
    targetTagIds.some((id) => store.state.tags[id]?.deletedAt !== null),
  ));

  let placeholder = $derived.by(() => {
    if (destMode === 'preset' && presetParentTask) {
      return `在「${presetParentTask.title}」下添加子项，回车继续…`;
    }
    if (destMode === 'zoom' && store.zoomTask) {
      return `在「${store.zoomTask.title}」下添加子项，回车继续…`;
    }
    if (destMode === 'tag' && store.activePinnedTag) {
      return `添加 #${store.activePinnedTag.name} 待办，回车继续…`;
    }
    if (destMode === 'inbox') {
      return '先记到收集箱，试试「明天下午3点开会」或「每周五发周报」…';
    }
    return '记一条待办，试试「明天下午3点开会」或「每周五发周报」…';
  });
</script>

  <div class="quick-add-sheet-backdrop" onclick={requestClose} role="presentation"></div>

  <div
    class="quick-add-sheet"
    class:keyboard-open={keyboardOffset > 0}
    style={`bottom: ${keyboardOffset}px; --quick-visible-height: ${visibleHeight ? `${visibleHeight}px` : '100dvh'};`}
    role="dialog"
    aria-modal="true"
    aria-label="快速新建待办"
    tabindex="-1"
    onkeydown={(e) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && e.keyCode !== 229 && !(e.target instanceof HTMLInputElement)) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) requestClose();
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
            variant={destMode === 'inbox' ? 'tonal' : 'outlined'}
            aria-pressed={destMode === 'inbox'}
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
              variant={destMode === 'zoom' ? 'tonal' : 'outlined'}
              aria-pressed={destMode === 'zoom'}
              aria-label={`放进「${store.zoomTask.title}」`}
              size="extra-small"
              onpointerdown={(e: PointerEvent) => e.preventDefault()}
              onclick={() => (destMode = 'zoom')}
            >
              <Icon slot="icon" name="layers" size={15} />
              放进「{store.zoomTask.title}」
            </m3e-button>
          {/if}
          {#if store.activePinnedTag}
            <m3e-button
              class="quick-add-dest-pill"
              variant={destMode === 'tag' ? 'tonal' : 'outlined'}
              aria-pressed={destMode === 'tag'}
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
              variant={destMode === 'preset' ? 'tonal' : 'outlined'}
              aria-pressed={destMode === 'preset'}
              aria-label={`放进「${presetParentTask.title}」`}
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
            variant={destMode === 'tasks' ? 'tonal' : 'outlined'}
            aria-pressed={destMode === 'tasks'}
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
          disabled={destinationMissing}
          aria-haspopup="dialog"
          onclick={() => {
            store.openTemplatesDialog({ parentId: targetParentId, status: targetStatus });
          }}
        >
          <Icon slot="icon" name="layers" size={15} />
          从模板
        </m3e-button>

        <m3e-icon-button size="extra-small" aria-label="关闭输入框" onclick={requestClose}>
          <Icon name="close" size={18} />
        </m3e-icon-button>
      </div>

      <QuickAdd
        alwaysShowBar
        autofocus
        {destinationMissing}
        parentId={targetParentId}
        status={targetStatus}
        tagIds={targetTagIds}
        expandParentKey={targetExpandKey}
        {placeholder}
        onDraftChange={(value) => { hasDraft = value; }}
        onCancel={requestClose}
        onEmptySplit={closeSheet}
      />
    </div>
  </div>
