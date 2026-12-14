<script lang="ts">
  import { deriveContextFromFilter, eisenhowerMode, isTaskClosed, type CustomPageConfig } from '@siutracker/core';
  import { listOptions, projectSection, sectionKey, sectionRules, sourceLabel } from '../lib/customPage';
  import { formatDueLabel, formatScheduleLabel } from '../lib/dateFormat';
  import { store } from '../lib/store.svelte';
  import CustomPageEditor from './CustomPageEditor.svelte';
  import PageTemplates from './PageTemplates.svelte';
  import MatrixGuide from './MatrixGuide.svelte';
  import { checkmarkColor } from '../lib/taskIconColor';
  import BoardView from './BoardView.svelte';
  import DeletedTargetView from './DeletedTargetView.svelte';
  import FilterControls from './FilterControls.svelte';
  import Icon from './Icon.svelte';
  import QuickAdd from './QuickAdd.svelte';
  import TreeList from './TreeList.svelte';

  interface Props {
    page: CustomPageConfig;
  }

  let { page }: Props = $props();
  let addingSectionId = $state<string | null>(null);
  let isEditing = $derived(store.editingCustomPageId === page.id);
  let matrix = $derived(eisenhowerMode(page.sections));
  let parents = $derived(listOptions(page.sections));

  function includeParents(): void {
    store.updateCustomPage(page.id, (p) => ({
      ...p,
      sections: p.sections.map((s) => ({ ...s, filter: { ...s.filter, leavesOnly: false } })),
    }));
  }

  function removeSection(sectionId: string): void {
    store.updateCustomPage(page.id, (p) => ({
      ...p,
      sections: p.sections.filter((s) => s.id !== sectionId),
    }));
  }

</script>

{#if page.sections.length === 0}
  {#if !isEditing}
    <div class="page-start">
      <h2>这个页面想看哪些待办？</h2>
      <p>先选模板看效果，或从空白开始。每个区块都能单独选清单、设条件，不会移动原待办。</p>
      <PageTemplates {page} {parents} onapply={(next) => store.updateCustomPage(page.id, () => next)} />
      <m3e-button variant="outlined" onclick={() => (store.editingCustomPageId = page.id)}>
        <Icon slot="icon" name="add" size={18} />从空白开始
      </m3e-button>
    </div>
  {/if}
{:else}
  {#if matrix}
    <div class="matrix-summary">
      <span>{sourceLabel(page.sections[0]!.source)} · {matrix === 'leaves' ? '仅末级，已隐藏父项' : '父子项分别归类'}</span>
      {#if matrix === 'leaves'}
        <m3e-button size="small" variant="tonal" onclick={includeParents}>四个象限都包含父项</m3e-button>
      {/if}
      <MatrixGuide />
    </div>
  {/if}
  <div class="custom-page-stack" class:grid-2={page.layout === 'grid-2'}>
    {#each page.sections as sec (sec.id)}
      {@const ctx = deriveContextFromFilter(sec.source, sec.filter, store.todayYmd)}
      {@const keyPrefix = sectionKey(page.id, sec.id)}
      {@const plain = sec.presentation === 'list' && store.plainFor(keyPrefix)}
      {@const displayMatch = plain ? store.displayFilterCount(plain.filter) : store.taskDisplayMatches}
      {@const result = projectSection(sec, keyPrefix)}
      {@const rules = sectionRules(sec, keyPrefix)}
      <section class="custom-section">
        <header class="section-bar">
          <div class="section-heading">
            <h2>{sec.title}</h2>
            {#if !result.missing}
              <span class="title-count">{result.count}</span>
            {/if}
          </div>
          {#if !result.missing}
            <div class="section-heading-actions">
              {#if sec.presentation === 'list'}
                <m3e-button
                  size="small"
                  variant={plain ? 'tonal' : 'text'}
                  toggle
                  selected={Boolean(plain)}
                  aria-label={`平铺「${sec.title}」`}
                  oninput={() => store.updatePlainList(keyPrefix, { enabled: !plain })}
                >
                  <Icon slot="icon" name={plain ? 'check' : 'checklist'} size={17} />
                  平铺
                </m3e-button>
              {/if}
              <m3e-icon-button
                size="small"
                aria-label={`在「${sec.title}」新增待办`}
                onclick={() => (addingSectionId = addingSectionId === sec.id ? null : sec.id)}
              >
                <Icon name="add" size={17} />
              </m3e-icon-button>
            </div>
          {/if}
        </header>

        {#if result.missing}
          <DeletedTargetView
            label={sec.title}
            fallbackKind={sec.source.kind === 'tag' && !result.board ? 'tag' : 'task'}
            canDetach
            onDetach={() => removeSection(sec.id)}
          />
        {:else}
          <details class="section-rules">
            <summary>{matrix ? rules.conditions : rules.source}{plain ? ' · 平铺仅末级' : ''}</summary>
            <p>{matrix ? rules.source : rules.conditions}</p>
            <p>{rules.display}</p>
            {#if rules.extra}<p>{rules.extra}</p>{/if}
            <p>点右上角「编辑页面」调整规则。「+」新增的待办按实际属性归类，可能显示在其他区块。</p>
          </details>
          {#if plain}
            <FilterControls sectionKey={keyPrefix} allowCompleted={sec.source.kind !== 'focus' && !sec.filter.statuses?.length} />
          {/if}
          {#if addingSectionId === sec.id}
            <QuickAdd
              compact
              autofocus
              parentId={ctx.parentId ?? null}
              status={ctx.status}
              tagIds={ctx.tagIds ?? []}
              defaultPriority={ctx.priority ?? (matrix ? (sec.filter.priorities!.includes('high') ? 'high' : 'medium') : 'inherit')}
              defaultDueAt={ctx.dueAt ?? null}
              defaultFocused={Boolean(ctx.isFocused)}
              defaultPinned={Boolean(ctx.isPinned)}
              placeholder={`添加到「${sec.title}」…`}
              onCancel={() => (addingSectionId = null)}
            />
          {/if}

          {#if result.board}
            <BoardView
              embedded
              projected={result.board}
              contextDefaults={ctx}
              forcedDimension={sec.boardDimension ?? 'priority'}
              forcedParentId={sec.boardParentId ?? (sec.source.kind === 'parent' ? sec.source.parentId : null)}
              sortField={sec.sort}
              rowDisplayOverride={sec.rowDisplayOverride}
              {keyPrefix}
            />
          {:else if result.dated}
            {#if result.dated.length === 0}
              <p class="trash-meta" style="padding: 6px 8px; margin: 0;">
                {displayMatch ? '没有符合当前筛选的带日期待办。请放宽筛选条件。' : '为待办设置计划或截止日期后，它会显示在这里。'}
              </p>
            {:else}
              <div class="tree-list" class:long-list={result.dated.length > 50}>
                {#each result.dated as item (item.id)}
                  <div class="cal-agenda-row" class:is-done={isTaskClosed(item.status)} style:--task-icon-color={item.iconColor ?? undefined}>
                    {#if item.nonCompletable || item.status === 'abandoned'}
                      <span class="list-kind-icon" aria-label={item.nonCompletable ? '持久清单' : '不再做'}>
                        <Icon name={item.nonCompletable ? 'folder' : 'stopCircle'} size={16} />
                      </span>
                    {:else}
                      <m3e-checkbox
                        style:--m3e-checkbox-unselected-outline-color={item.iconColor ?? 'var(--md-sys-color-on-surface-variant)'}
                        style:--m3e-checkbox-unselected-hover-outline-color={item.iconColor ?? 'var(--md-sys-color-on-surface-variant)'}
                        style:--m3e-checkbox-selected-container-color={item.iconColor ?? 'var(--md-sys-color-on-surface-variant)'}
                        style:--m3e-checkbox-selected-icon-color={item.iconColor ? checkmarkColor(item.iconColor) : 'var(--md-sys-color-surface)'}
                        checked={item.status === 'done'}
                        aria-label={`${item.status === 'done' ? '重新打开' : '完成'} ${item.title}`}
                        onchange={(e: Event) => {
                          const box = e.currentTarget as HTMLElement & { checked: boolean };
                          store.toggleDone(item.id);
                          if (item.recurrence) queueMicrotask(() => {
                            box.checked = store.state.tasks[item.id]?.status === 'done';
                          });
                        }}
                      ></m3e-checkbox>
                    {/if}
                    <span class="cal-agenda-time">
                      {#if item.scheduledAt}
                        {formatScheduleLabel(item.scheduledAt, item.scheduledEndAt, item.scheduledHasTime, store.todayYmd)}
                      {/if}
                      {#if item.dueAt}
                        截止 {formatDueLabel({ value: item.dueAt, hasTime: item.dueHasTime, fromSchedule: false }, store.todayYmd)}
                      {/if}
                    </span>
                    <button type="button" class="row-title" onclick={() => (store.detailTaskId = item.id)}>
                      {item.title}
                    </button>
                  </div>
                {/each}
              </div>
            {/if}
          {:else}
            {#if result.rows?.length}
              <TreeList
                rows={result.rows}
                context={`cp:${page.id}:${sec.id}`}
                {keyPrefix}
                rowDisplayOverride={sec.rowDisplayOverride}
              />
            {:else}
              <p class="trash-meta" style="padding: 6px 8px; margin: 0;">
                {displayMatch ? '没有符合当前筛选的待办。请放宽筛选条件。' : plain ? '区块范围内没有可显示的末级待办。' : '暂无待办。可在区块右上角添加，或编辑页面调整区块范围。'}
              </p>
            {/if}
          {/if}
        {/if}
      </section>
    {/each}
  </div>
{/if}

{#if isEditing}
  <CustomPageEditor {page} {parents} />
{/if}

<style>
  .page-start {
    display: grid;
    gap: 12px;
    max-width: 820px;
    margin-inline: auto;
  }
  .page-start h2, .page-start p, .section-heading h2, .section-rules p { margin: 0; }
  .page-start h2 { font-size: 1.2rem; }
  .page-start p, .matrix-summary, .section-rules {
    color: var(--md-sys-color-on-surface-variant);
    font-size: .88rem;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  .matrix-summary { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; margin-bottom: 12px; }
  .section-heading h2 { font-size: 1rem; color: var(--md-sys-color-on-surface); line-height: 1.4; }
  .section-rules { margin: -8px 6px 0; }
  .section-rules summary { cursor: pointer; min-height: 44px; padding-block: 10px; }
  .section-rules p { margin-block: 4px; }
  .section-heading-actions m3e-icon-button { min-width: 44px; min-height: 44px; }

  .custom-section .section-bar {
    flex-wrap: wrap;
  }

  .custom-section .section-heading {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .section-heading-actions m3e-button {
    min-height: 44px;
  }

  button.row-title {
    padding: 0;
    min-block-size: 24px;
    text-align: start;
    color: inherit;
    background: transparent;
    border: 0;
  }

  .long-list > .cal-agenda-row {
    content-visibility: auto;
    contain-intrinsic-block-size: auto 44px;
  }
</style>
