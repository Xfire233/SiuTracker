<script lang="ts">
  import {
    collectSourceTasks,
    deriveContextFromFilter,
    matchesTaskFilter,
    projectFilteredTasks,
    resolveDue,
    type BoardDimension,
    type CustomPageConfig,
    type DueFilterState,
    type EffectivePriority,
    type ListDensity,
    type PageSectionConfig,
    type SectionPresentation,
    type SectionSource,
    type SortField,
  } from '@siutracker/core';
  import { formatDueLabel } from '../lib/dateFormat';
  import { BOARD_DIMENSION_LABELS, DENSITY_LABELS, SORT_LABELS } from '../lib/priorityMeta';
  import { generateId, store } from '../lib/store.svelte';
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

  $effect(() => {
    if (isEditing) titleDraft = page.title;
  });

  let activeParents = $derived(
    Object.values(store.state.tasks)
      .filter((t) => t.deletedAt === null && t.status !== 'inbox')
      .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title)),
  );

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
</script>

{#if page.sections.length === 0}
  <div class="empty-state">
    <Icon name="dashboard" size={32} />
    <p class="empty-title">此页面还没有区块</p>
    <m3e-button variant="tonal" size="small" onclick={() => (store.editingCustomPageId = page.id)}>
      配置区块
    </m3e-button>
  </div>
{:else}
  <div class="custom-page-stack">
    {#each page.sections as sec (sec.id)}
      {@const ctx = deriveContextFromFilter(sec.source, sec.filter, store.todayYmd)}
      {@const collected = collectSourceTasks(store.state, sec.source, store.viewConfig.showCompleted)}
      {@const filteredList = collected.missing
        ? []
        : collected.tasks.filter((t) =>
            matchesTaskFilter(t, sec.filter, store.state, store.todayYmd, store.nowLocalIso),
          )}
      <section class="custom-section">
        <header class="section-bar">
          <div class="section-heading">
            <span>{sec.title}</span>
            {#if !collected.missing}
              <span class="title-count">{filteredList.length}</span>
            {/if}
          </div>
          {#if !collected.missing}
            <m3e-icon-button
              size="extra-small"
              aria-label={`在「${sec.title}」新增待办`}
              onclick={() => (addingSectionId = addingSectionId === sec.id ? null : sec.id)}
            >
              <Icon name="add" size={17} />
            </m3e-icon-button>
          {/if}
        </header>

        {#if collected.missing}
          <DeletedTargetView
            label={sec.title}
            fallbackKind={sec.source.kind === 'tag' ? 'tag' : 'task'}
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
              placeholder={`添加到「${sec.title}」…`}
              onCancel={() => (addingSectionId = null)}
            />
          {/if}

          {#if sec.presentation === 'board'}
            <BoardView
              embedded
              tasks={filteredList}
              forcedDimension={sec.boardDimension ?? 'priority'}
              forcedParentId={sec.boardParentId ?? (sec.source.kind === 'parent' ? sec.source.parentId : null)}
              sortField={sec.sort}
              rowDisplayOverride={sec.rowDisplayOverride}
              keyPrefix={`cp:${page.id}:${sec.id}:`}
            />
          {:else if sec.presentation === 'agenda'}
            {@const dated = [...filteredList]
              .filter((t) => t.scheduledAt !== null || resolveDue(t) !== null)
              .sort((a, b) => (a.scheduledAt ?? resolveDue(a)!.value).localeCompare(b.scheduledAt ?? resolveDue(b)!.value))}
            {#if dated.length === 0}
              <p class="trash-meta" style="padding: 6px 8px; margin: 0;">暂无带日期条目</p>
            {:else}
              <div class="tree-list">
                {#each dated as item (item.id)}
                  {@const due = resolveDue(item)}
                  <div class="cal-agenda-row">
                    <m3e-checkbox
                      checked={item.status === 'done'}
                      aria-label={`完成 ${item.title}`}
                      onchange={() => store.toggleDone(item.id)}
                    ></m3e-checkbox>
                    <span class="cal-agenda-time">
                      {due
                        ? formatDueLabel(due, store.todayYmd)
                        : (item.scheduledAt?.slice(0, 10) ?? '')}
                    </span>
                    <span class="row-title" onclick={() => (store.detailTaskId = item.id)} role="presentation">
                      {item.title}
                    </span>
                  </div>
                {/each}
              </div>
            {/if}
          {:else}
            {@const proj = projectFilteredTasks(store.state, {
              source: sec.source,
              filter: sec.filter,
              sortField: sec.sort,
              expandedIds: store.expandedIds,
              expandedDoneGroupKeys: store.expandedDoneGroupKeys,
              showCompleted: store.viewConfig.showCompleted,
              todayYmd: store.todayYmd,
              nowLocalIso: store.nowLocalIso,
              keyPrefix: `cp:${page.id}:${sec.id}:`,
            })}
            {#if proj.rows.length > 0}
              <TreeList
                rows={proj.rows}
                context={`cp:${page.id}:${sec.id}`}
                keyPrefix={`cp:${page.id}:${sec.id}:`}
                rowDisplayOverride={sec.rowDisplayOverride}
              />
            {:else}
              <p class="trash-meta" style="padding: 6px 8px; margin: 0;">暂无符合条件的待办</p>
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
  onclosed={() => (store.editingCustomPageId = null)}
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

    {#each page.sections as sec, idx (sec.id)}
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
            <span>数据源</span>
            <select
              class="native-input"
              value={sec.source.kind}
              onchange={(e) => {
                const kind = (e.currentTarget as HTMLSelectElement).value as SectionSource['kind'];
                updateSection(sec.id, (s) => ({ ...s, source: changeSourceKind(s, kind) }));
              }}
            >
              <option value="all-active">全部活跃待办</option>
              <option value="focus">今日焦点</option>
              <option value="inbox">收集箱</option>
              <option value="tag">指定标签</option>
              <option value="parent">指定父待办</option>
            </select>
          </label>

          <label class="field-group">
            <span>展示形态</span>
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
              <option value="agenda">议程</option>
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
            aria-label="绑定标签"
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
            aria-label="绑定父待办"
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
              value={sec.filter.priorities?.[0] ?? ''}
              onchange={(e) => {
                const v = (e.currentTarget as HTMLSelectElement).value as EffectivePriority | '';
                updateSection(sec.id, (s) => ({
                  ...s,
                  filter: { ...s.filter, priorities: v ? [v] : undefined },
                }));
              }}
            >
              <option value="">不限</option>
              <option value="urgent">紧急</option>
              <option value="high">高</option>
              <option value="medium">中</option>
              <option value="low">低</option>
              <option value="none">无优先级</option>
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
              <option value="overdue">已逾期</option>
              <option value="today">今天</option>
              <option value="week">未来 7 天</option>
              <option value="no-due">无截止</option>
            </select>
          </label>

          {#if sec.presentation === 'board'}
            <label class="field-group">
              <span>看板维度</span>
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
              <span>密度覆写</span>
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
    <m3e-button variant="filled" onclick={() => (store.editingCustomPageId = null)}>完成</m3e-button>
  </div>
</m3e-dialog>
