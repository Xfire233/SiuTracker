<script lang="ts">
  import { SvelteSet } from 'svelte/reactivity';
  import {
    CUSTOM_PAGE_TEMPLATES,
    buildCustomPageFromTemplate,
    collectFilteredTasks,
    deriveContextFromFilter,
    isTaskClosed,
    projectBoardColumns,
    projectFilteredTasks,
    sortFilteredTasks,
    type BoardDimension,
    type CustomPageConfig,
    type CustomPageLayout,
    type CustomPageTemplateId,
    type DueFilterState,
    type EffectivePriority,
    type ListDensity,
    type PageSectionConfig,
    type SectionPresentation,
    type SectionSource,
    type SortField,
  } from '@siutracker/core';
  import { M3eSnackbar } from '@m3e/web/snackbar';
  import { aiController } from '../lib/aiController.svelte';
  import { formatDueLabel, formatScheduleLabel } from '../lib/dateFormat';
  import { asIconName } from '../lib/icons';
  import { BOARD_DIMENSION_LABELS, DENSITY_LABELS, SORT_LABELS } from '../lib/priorityMeta';
  import { generateId, store } from '../lib/store.svelte';
  import { checkmarkColor } from '../lib/taskIconColor';
  import BoardView from './BoardView.svelte';
  import DeletedTargetView from './DeletedTargetView.svelte';
  import Icon from './Icon.svelte';
  import QuickAdd from './QuickAdd.svelte';
  import TreeList from './TreeList.svelte';

  interface Props {
    page: CustomPageConfig;
  }

  let { page }: Props = $props();
  let addingSectionId = $state<string | null>(null);
  let titleDraft = $state('');
  let isEditing = $derived(store.editingCustomPageId === page.id);
  let templateSourceParentId = $state('');
  let confirmTemplateId = $state<CustomPageTemplateId | null>(null);

  const EDITOR_TEMPLATES = CUSTOM_PAGE_TEMPLATES.filter((t) => t.id !== 'blank');
  let confirmTemplate = $derived(
    confirmTemplateId
      ? (CUSTOM_PAGE_TEMPLATES.find((t) => t.id === confirmTemplateId) ?? null)
      : null,
  );

  $effect(() => {
    if (isEditing) {
      titleDraft = page.title;
    } else {
      confirmTemplateId = null;
    }
  });

  let activeParents = $derived.by(() => {
    if (!isEditing && page.sections.length > 0) return [];
    const referencedIds = new SvelteSet<string>();
    for (const sec of page.sections) {
      if (sec.source.kind === 'parent' && sec.source.parentId) {
        referencedIds.add(sec.source.parentId);
      }
      if (sec.boardParentId) {
        referencedIds.add(sec.boardParentId);
      }
    }
    if (templateSourceParentId) referencedIds.add(templateSourceParentId);
    return store.treeIndex.liveTasks
      .filter(
        (t) =>
          t.status !== 'inbox' &&
          (Boolean(t.isList || t.nonCompletable) || referencedIds.has(t.id)),
      )
      .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  });

  function addSection(): void {
    const section: PageSectionConfig = {
      id: generateId(),
      title: '新区块',
      source: { kind: 'all-active' },
      filter: {},
      presentation: 'list',
      sort: 'manual',
    };
    store.addSectionToPage(page.id, section);
  }

  function updateSection(sectionId: string, updater: (sec: PageSectionConfig) => PageSectionConfig): void {
    store.updateCustomPage(page.id, (p) => ({
      ...p,
      sections: p.sections.map((s) => (s.id === sectionId ? updater(s) : s)),
    }));
  }

  function moveSection(sectionId: string, dir: -1 | 1): void {
    store.updateCustomPage(page.id, (p) => {
      const list = [...p.sections];
      const idx = list.findIndex((s) => s.id === sectionId);
      const target = idx + dir;
      if (idx === -1 || target < 0 || target >= list.length) return p;
      const [item] = list.splice(idx, 1);
      list.splice(target, 0, item!);
      return { ...p, sections: list };
    });
  }

  function removeSection(sectionId: string): void {
    store.updateCustomPage(page.id, (p) => ({
      ...p,
      sections: p.sections.filter((s) => s.id !== sectionId),
    }));
  }

  function changeSourceKind(sec: PageSectionConfig, kind: SectionSource['kind']): SectionSource {
    if (kind === 'tag') return { kind: 'tag', tagId: store.tags[0]?.id ?? '' };
    if (kind === 'parent') return { kind: 'parent', parentId: activeParents[0]?.id ?? '' };
    return { kind };
  }

  function resolveTemplateSource(): SectionSource {
    if (templateSourceParentId) {
      return { kind: 'parent', parentId: templateSourceParentId };
    }
    return { kind: 'all-active' };
  }

  function isGenericPageTitle(title: string): boolean {
    const trimmed = title.trim();
    return trimmed === '' || trimmed === '新页面' || trimmed === '自定义页面' || trimmed === '未命名页面';
  }

  function applyTemplate(templateId: CustomPageTemplateId): void {
    const tpl = CUSTOM_PAGE_TEMPLATES.find((t) => t.id === templateId);
    const source = tpl?.supportsSource ? resolveTemplateSource() : ({ kind: 'all-active' } as const);
    const built = buildCustomPageFromTemplate(templateId, source, generateId);

    store.updateCustomPage(page.id, (p) => {
      const shouldRename = templateId !== 'blank' && isGenericPageTitle(p.title);
      return {
        ...p,
        title: shouldRename ? built.title : p.title,
        icon: templateId !== 'blank' ? built.icon : p.icon,
        layout: built.layout,
        sections: built.sections,
      };
    });

    if (templateId !== 'blank' && isGenericPageTitle(page.title)) {
      titleDraft = built.title;
    }

    if (templateId === 'blank') {
      confirmTemplateId = null;
      store.editingCustomPageId = page.id;
    } else {
      confirmTemplateId = null;
    }
  }

  function handleEditorTemplateClick(templateId: CustomPageTemplateId): void {
    if (page.sections.length >= 2) {
      confirmTemplateId = templateId;
    } else {
      applyTemplate(templateId);
    }
  }

  function openAiBoardDesign(): void {
    if (aiController.enabled) {
      store.editingCustomPageId = null;
      aiController.openDialog('board-design');
      return;
    }
    M3eSnackbar.open('请先在设置中启用并配置 AI 助手', '去设置', {
      duration: 4000,
      actionCallback: () => {
        store.editingCustomPageId = null;
        store.navigate('settings');
      },
    });
  }

  const KNOWN_PRIO_KEYS: Record<string, true> = {
    '': true,
    'urgent,high': true,
    'medium,low,none': true,
    urgent: true,
    high: true,
    medium: true,
    low: true,
    none: true,
  };

  function encodePriorities(priorities?: readonly EffectivePriority[]): string {
    if (!priorities || priorities.length === 0) return '';
    if (priorities.length === 1) return priorities[0]!;
    const seen: Record<string, true> = {};
    let uniqueCount = 0;
    for (const p of priorities) {
      if (!seen[p]) {
        seen[p] = true;
        uniqueCount += 1;
      }
    }
    if (uniqueCount === 2 && seen.urgent && seen.high) return 'urgent,high';
    if (uniqueCount === 3 && seen.medium && seen.low && seen.none) {
      return 'medium,low,none';
    }
    return priorities.join(',');
  }

  function decodePriorities(val: string): EffectivePriority[] | undefined {
    if (!val) return undefined;
    return val.split(',').filter(Boolean) as EffectivePriority[];
  }

  function projectSection(sec: PageSectionConfig, keyPrefix: string) {
    const state = store.state;
    const index = store.treeIndex;
    const options = {
      index,
      source: sec.source,
      filter: sec.filter,
      sortField: sec.sort,
      showCompleted: store.viewConfig.showCompleted,
      todayYmd: store.todayYmd,
      nowLocalIso: store.nowLocalIso,
      matchesTask: store.taskDisplayMatches,
      keyPrefix,
    };
    if (sec.presentation === 'list') {
      const list = projectFilteredTasks(state, {
        ...options,
        expandedIds: store.expandedIds,
        expandedDoneGroupKeys: store.expandedDoneGroupKeys,
      });
      return { rows: list.rows, count: list.totalMatched, missing: list.missingSource };
    }

    const { missing, tasks } = collectFilteredTasks(state, options);
    if (missing) return { missing, count: 0 };
    if (sec.presentation === 'agenda') {
      const dated = sortFilteredTasks(state, index, tasks.filter((t) => t.scheduledAt !== null || t.dueAt !== null), sec.sort);
      return { dated, count: dated.length, missing };
    }

    const board = projectBoardColumns(state, {
      index, tasks, keyPrefix,
      dimension: sec.boardDimension ?? 'priority',
      parentId: sec.boardParentId ?? (sec.source.kind === 'parent' ? sec.source.parentId : null),
      sortField: sec.sort,
      expandedIds: store.expandedIds,
      expandedDoneGroupKeys: store.expandedDoneGroupKeys,
      showCompleted: options.showCompleted || Boolean(sec.filter.statuses?.length),
      todayYmd: options.todayYmd,
      nowLocalIso: options.nowLocalIso,
    });
    // A multi-tag card can occur in multiple columns, while the parent
    // dimension only includes descendants of its column roots.
    const count = board.dimension === 'parent'
      ? board.columns.reduce((sum, col) => sum + col.count, 0) : tasks.length;
    return { board, count, missing: board.missingParent };
  }
</script>

{#if page.sections.length === 0}
  <div class="tpl-onboarding">
    <div class="tpl-gallery-head">
      <h2>选一套模板开始</h2>
      <p>点一下就能直接生成页面；进去后点右上角「编辑页面」，随时可以增删区块或改条件。</p>
    </div>

    <div class="tpl-source-row">
      <label class="setting-label" for="tpl-gallery-source">套用范围</label>
      <select
        id="tpl-gallery-source"
        class="native-input compact-select"
        aria-label="选择模板套用范围"
        bind:value={templateSourceParentId}
      >
        <option value="">全部待办</option>
        {#each activeParents as opt (opt.id)}
          <option value={opt.id}>仅「{opt.title}」下的待办</option>
        {/each}
      </select>
      <span class="setting-desc">部分总览模板固定汇总全局待办</span>
    </div>

    <div class="tpl-gallery-grid">
      {#each CUSTOM_PAGE_TEMPLATES as tpl (tpl.id)}
        <button type="button" class="tpl-card" onclick={() => applyTemplate(tpl.id)}>
          <span class="tpl-card-head">
            <span class="tpl-card-icon"><Icon name={asIconName(tpl.icon)} size={20} /></span>
            <span class="tpl-card-title">{tpl.title}</span>
          </span>
          <span class="tpl-card-desc">{tpl.description}</span>
          {#if tpl.previewSections.length > 0}
            <span class="tpl-card-chips">
              {#each tpl.previewSections as secTitle (secTitle)}
                <span class="tpl-card-chip">{secTitle}</span>
              {/each}
            </span>
          {/if}
        </button>
      {/each}
    </div>
  </div>
{:else}
  <div class="custom-page-stack" class:grid-2={page.layout === 'grid-2'}>
    {#each page.sections as sec (sec.id)}
      {@const ctx = deriveContextFromFilter(sec.source, sec.filter, store.todayYmd)}
      {@const displayMatch = store.taskDisplayMatches}
      {@const keyPrefix = `cp:${page.id}:${sec.id}:`}
      {@const result = projectSection(sec, keyPrefix)}
      <section class="custom-section">
        <header class="section-bar">
          <div class="section-heading">
            <span>{sec.title}</span>
            {#if !result.missing}
              <span class="title-count">{result.count}</span>
            {/if}
          </div>
          {#if !result.missing}
            <m3e-icon-button
              size="extra-small"
              aria-label={`在「${sec.title}」新增待办`}
              onclick={() => (addingSectionId = addingSectionId === sec.id ? null : sec.id)}
            >
              <Icon name="add" size={17} />
            </m3e-icon-button>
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
          {#if addingSectionId === sec.id}
            <QuickAdd
              compact
              autofocus
              parentId={ctx.parentId ?? null}
              status={ctx.status}
              tagIds={ctx.tagIds ?? []}
              defaultPriority={ctx.priority ?? 'inherit'}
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
                {displayMatch ? '没有符合当前筛选的待办。请放宽筛选条件。' : '暂无待办。可在区块右上角添加，或编辑页面调整区块范围。'}
              </p>
            {/if}
          {/if}
        {/if}
      </section>
    {/each}
  </div>
{/if}

<m3e-dialog
  class="detail-dialog"
  open={isEditing}
  onclosed={() => {
    confirmTemplateId = null;
    store.editingCustomPageId = null;
  }}
>
  <span slot="header">编辑自定义页面</span>
  <div class="detail-body">
    <div class="setting-row">
      <input
        type="text"
        class="native-input"
        style="flex: 1;"
        bind:value={titleDraft}
        aria-label="页面名称"
        onblur={() => {
          const trimmed = titleDraft.trim();
          if (trimmed && trimmed !== page.title) {
            store.updateCustomPage(page.id, (p) => ({ ...p, title: trimmed }));
          }
        }}
      />
      <m3e-button
        variant="outlined"
        size="small"
        onclick={() => {
          const id = page.id;
          store.editingCustomPageId = null;
          store.deleteCustomPage(id);
          store.navigate('tasks');
        }}
      >
        删除页面
      </m3e-button>
    </div>

    <div class="setting-row">
      <label class="field-group" style="flex: 1;">
        <span>页面排版</span>
        <select
          class="native-input"
          value={page.layout ?? 'stack'}
          onchange={(e) => {
            const layout = (e.currentTarget as HTMLSelectElement).value as CustomPageLayout;
            store.updateCustomPage(page.id, (p) => ({ ...p, layout }));
          }}
        >
          <option value="stack">单列排列</option>
          <option value="grid-2">双列宫格（适合四象限）</option>
        </select>
      </label>
    </div>

    <div class="editor-group-box">
      <div class="setting-row">
        <span class="setting-label">快速套用模板</span>
        <m3e-button variant="tonal" size="extra-small" onclick={openAiBoardDesign}>
          <Icon slot="icon" name="autoAwesome" size={16} />
          AI 设计看板
        </m3e-button>
      </div>
      <div class="setting-row">
        <label class="field-group" style="flex: 1;">
          <span>套用范围</span>
          <select
            class="native-input"
            aria-label="选择模板套用范围"
            bind:value={templateSourceParentId}
          >
            <option value="">全部待办</option>
            {#each activeParents as opt (opt.id)}
              <option value={opt.id}>仅「{opt.title}」下的待办</option>
            {/each}
          </select>
        </label>
      </div>
      <div class="tpl-editor-grid">
        {#each EDITOR_TEMPLATES as tpl (tpl.id)}
          <button
            type="button"
            class="tpl-editor-pill"
            onclick={() => handleEditorTemplateClick(tpl.id)}
          >
            <Icon name={asIconName(tpl.icon)} size={16} />
            <span>{tpl.title}</span>
          </button>
        {/each}
      </div>
      {#if confirmTemplate}
        {@const targetTpl = confirmTemplate}
        <div class="tpl-editor-confirm">
          <span>将把当前 {page.sections.length} 个区块替换为「{targetTpl.title}」，原有筛选会覆盖。</span>
          <m3e-button
            variant="filled"
            size="extra-small"
            onclick={() => applyTemplate(targetTpl.id)}
          >
            确认替换
          </m3e-button>
          <m3e-button
            variant="text"
            size="extra-small"
            onclick={() => (confirmTemplateId = null)}
          >
            取消
          </m3e-button>
        </div>
      {/if}
    </div>

    {#each page.sections as sec, idx (sec.id)}
      {@const prioKey = encodePriorities(sec.filter.priorities)}
      <div class="editor-group-box">
        <div class="setting-row">
          <input
            type="text"
            class="native-input"
            style="flex: 1;"
            value={sec.title}
            aria-label="区块标题"
            onchange={(e) =>
              updateSection(sec.id, (s) => ({
                ...s,
                title: (e.currentTarget as HTMLInputElement).value.trim() || s.title,
              }))}
          />
          <m3e-icon-button size="extra-small" disabled={idx === 0} aria-label="上移区块" onclick={() => moveSection(sec.id, -1)}>
            <Icon name="arrowUpward" size={16} />
          </m3e-icon-button>
          <m3e-icon-button
            size="extra-small"
            disabled={idx === page.sections.length - 1}
            aria-label="下移区块"
            onclick={() => moveSection(sec.id, 1)}
          >
            <Icon name="arrowDownward" size={16} />
          </m3e-icon-button>
          <m3e-icon-button size="extra-small" aria-label="删除区块" onclick={() => removeSection(sec.id)}>
            <Icon name="delete" size={16} />
          </m3e-icon-button>
        </div>

        <div class="time-grid-3">
          <label class="field-group">
            <span>内容来源</span>
            <select
              class="native-input"
              value={sec.source.kind}
              onchange={(e) => {
                const kind = (e.currentTarget as HTMLSelectElement).value as SectionSource['kind'];
                updateSection(sec.id, (s) => ({ ...s, source: changeSourceKind(s, kind) }));
              }}
            >
              <option value="all-active">全部待办</option>
              <option value="focus">今日焦点</option>
              <option value="inbox">收集箱</option>
              <option value="tag">指定标签</option>
              <option value="parent">指定清单下的待办</option>
            </select>
          </label>

          <label class="field-group">
            <span>展示样式</span>
            <select
              class="native-input"
              value={sec.presentation}
              onchange={(e) => {
                const pres = (e.currentTarget as HTMLSelectElement).value as SectionPresentation;
                updateSection(sec.id, (s) => ({ ...s, presentation: pres }));
              }}
            >
              <option value="list">列表</option>
              <option value="board">看板</option>
              <option value="agenda">日程</option>
            </select>
          </label>

          <label class="field-group">
            <span>排序</span>
            <select
              class="native-input"
              value={sec.sort}
              onchange={(e) => {
                const sort = (e.currentTarget as HTMLSelectElement).value as SortField;
                updateSection(sec.id, (s) => ({ ...s, sort }));
              }}
            >
              {#each ['manual', 'priority', 'due'] as SortField[] as sf (sf)}
                <option value={sf}>{SORT_LABELS[sf]}</option>
              {/each}
            </select>
          </label>
        </div>

        {#if sec.source.kind === 'tag'}
          <select
            class="native-input"
            aria-label="选择标签"
            value={sec.source.tagId}
            onchange={(e) =>
              updateSection(sec.id, (s) => ({
                ...s,
                source: { kind: 'tag', tagId: (e.currentTarget as HTMLSelectElement).value },
              }))}
          >
            {#each store.tags as tag (tag.id)}
              <option value={tag.id}>#{tag.name}</option>
            {/each}
          </select>
        {:else if sec.source.kind === 'parent'}
          <select
            class="native-input"
            aria-label="选择清单"
            value={sec.source.parentId}
            onchange={(e) =>
              updateSection(sec.id, (s) => ({
                ...s,
                source: { kind: 'parent', parentId: (e.currentTarget as HTMLSelectElement).value },
              }))}
          >
            {#each activeParents as opt (opt.id)}
              <option value={opt.id}>{opt.title}</option>
            {/each}
          </select>
        {/if}

        <div class="time-grid-3">
          <label class="field-group">
            <span>优先级筛选</span>
            <select
              class="native-input"
              value={prioKey}
              onchange={(e) => {
                const v = (e.currentTarget as HTMLSelectElement).value;
                updateSection(sec.id, (s) => ({
                  ...s,
                  filter: { ...s.filter, priorities: decodePriorities(v) },
                }));
              }}
            >
              <option value="">不限</option>
              <option value="urgent,high">紧急或高（重要）</option>
              <option value="medium,low,none">中 / 低 / 无（常规）</option>
              <option value="urgent">紧急</option>
              <option value="high">高</option>
              <option value="medium">中</option>
              <option value="low">低</option>
              <option value="none">无优先级</option>
              {#if !Object.hasOwn(KNOWN_PRIO_KEYS, prioKey)}
                <option value={prioKey}>自定义（{prioKey}）</option>
              {/if}
            </select>
          </label>

          <label class="field-group">
            <span>截止筛选</span>
            <select
              class="native-input"
              value={sec.filter.dueState ?? 'any'}
              onchange={(e) => {
                const v = (e.currentTarget as HTMLSelectElement).value as DueFilterState;
                updateSection(sec.id, (s) => ({
                  ...s,
                  filter: { ...s.filter, dueState: v === 'any' ? undefined : v },
                }));
              }}
            >
              <option value="any">不限</option>
              <option value="due-soon">已逾期或 7 天内</option>
              <option value="later-or-none">7 天以后或无日期</option>
              <option value="overdue">已逾期</option>
              <option value="today">今天</option>
              <option value="week">未来 7 天</option>
              <option value="no-due">无截止日期</option>
            </select>
          </label>

          {#if sec.presentation === 'board'}
            <label class="field-group">
              <span>看板分列</span>
              <select
                class="native-input"
                value={sec.boardDimension ?? 'priority'}
                onchange={(e) =>
                  updateSection(sec.id, (s) => ({
                    ...s,
                    boardDimension: (e.currentTarget as HTMLSelectElement).value as BoardDimension,
                  }))}
              >
                {#each ['priority', 'tag', 'due-bucket', 'parent'] as BoardDimension[] as bd (bd)}
                  <option value={bd}>{BOARD_DIMENSION_LABELS[bd]}</option>
                {/each}
              </select>
            </label>
          {:else}
            <label class="field-group">
              <span>列表松紧</span>
              <select
                class="native-input"
                value={sec.rowDisplayOverride?.density ?? ''}
                onchange={(e) => {
                  const v = (e.currentTarget as HTMLSelectElement).value as ListDensity | '';
                  updateSection(sec.id, (s) => ({
                    ...s,
                    rowDisplayOverride: v ? { ...s.rowDisplayOverride, density: v } : undefined,
                  }));
                }}
              >
                <option value="">跟随全局</option>
                {#each ['compact', 'standard', 'comfortable'] as ListDensity[] as d (d)}
                  <option value={d}>{DENSITY_LABELS[d]}</option>
                {/each}
              </select>
            </label>
          {/if}
        </div>

        <label class="ai-checkbox-row">
          <input
            type="checkbox"
            checked={Boolean(sec.filter.leavesOnly)}
            onchange={(e) => {
              const checked = (e.currentTarget as HTMLInputElement).checked;
              updateSection(sec.id, (s) => ({
                ...s,
                filter: { ...s.filter, leavesOnly: checked || undefined },
              }));
            }}
          />
          <span>只看最底层的具体待办（隐藏父清单标题）</span>
        </label>
      </div>
    {/each}

    <div>
      <m3e-button variant="tonal" size="small" onclick={addSection}>
        <Icon slot="icon" name="add" size={18} />
        添加区块
      </m3e-button>
    </div>
  </div>
  <div slot="actions">
    <m3e-button
      variant="filled"
      onclick={() => {
        confirmTemplateId = null;
        store.editingCustomPageId = null;
      }}
    >
      完成
    </m3e-button>
  </div>
</m3e-dialog>

<style>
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
