<script lang="ts">
  import { eisenhowerMode, type CustomPageConfig, type PageSectionConfig, type SectionSource } from '@siutracker/core';
  import { M3eSnackbar } from '@m3e/web/snackbar';
  import { aiController } from '../lib/aiController.svelte';
  import { previewItems, projectSection, sampleReason, sectionKey, sectionRules } from '../lib/customPage';
  import { generateId, store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';
  import MatrixGuide from './MatrixGuide.svelte';
  import PagePreview from './PagePreview.svelte';
  import PageTemplates from './PageTemplates.svelte';
  import SectionFields from './SectionFields.svelte';

  interface Props {
    page: CustomPageConfig;
    parents: readonly { id: string; title: string }[];
  }
  let { page, parents }: Props = $props();
  // Nothing is persisted until the whole page is saved. Unchanged sections keep their IDs and preferences.
  let draft = $state.raw<CustomPageConfig>();
  let base = $state.raw<CustomPageConfig>();
  let current = $derived(draft ?? page);
  let sections = $derived(current.sections);
  let matrix = $derived(eisenhowerMode(sections));
  let selectedId = $state<string | null>(null);
  let index = $derived(sections.findIndex((s) => s.id === selectedId));
  let section = $derived(sections[index]);
  let templates = $state(false);
  let confirm = $state<'discard' | 'delete' | null>(null);
  let key = $derived(section ? sectionKey(page.id, section.id) : '');
  let result = $derived(section && projectSection(section, key));
  let samples = $derived(result ? previewItems(result) : []);
  let conflict = $derived(base && base !== page && JSON.stringify(base) !== JSON.stringify(page));
  let invalid = $derived(!current.title.trim() || sections.some((s) => !s.title.trim() ||
    (s.source.kind === 'parent' && !s.source.parentId) || (s.source.kind === 'tag' && !s.source.tagId)));
  let body: HTMLDivElement;

  function change(patch: Partial<CustomPageConfig>) {
    base ??= page;
    draft = { ...current, ...patch };
  }

  function show(id: string | null, chooseTemplate = false) {
    selectedId = id;
    templates = chooseTemplate;
    confirm = null;
    queueMicrotask(() => {
      body?.focus({ preventScroll: true });
      body?.scrollIntoView({ block: 'start' });
    });
  }

  function back() {
    if (confirm) confirm = null;
    else if (templates || section) show(null);
    else if (draft) confirm = 'discard';
    else store.editingCustomPageId = null;
  }

  $effect(() => {
    store.customPageBack = back;
    return () => { store.customPageBack = null; };
  });

  function save() {
    if (conflict || invalid) return;
    if (draft) store.updateCustomPage(page.id, () => ({
      ...current, title: current.title.trim(),
      sections: sections.map((s) => ({ ...s, title: s.title.trim() })),
    }));
    store.editingCustomPageId = null;
  }

  function add() {
    const added: PageSectionConfig = {
      id: generateId(), title: '新区块', source: { kind: 'all-active' }, filter: {}, presentation: 'list', sort: 'manual',
    };
    change({ sections: [...sections, added] });
    show(added.id);
  }

  function move(direction: -1 | 1) {
    const updated = sections.slice();
    const [moved] = updated.splice(index, 1);
    updated.splice(index + direction, 0, moved!);
    change({ sections: updated });
  }

  function openAiBoardDesign() {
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
</script>

<m3e-dialog class="page-editor" open onclosing={(e: Event) => { e.preventDefault(); back(); }}>
  <div slot="header" class="heading">
    <h2>{confirm === 'delete' ? '删除页面？' : confirm ? '放弃修改？' : templates ? '选择模板' : section ? `编辑区块 · ${index + 1} / ${sections.length}` : '编辑页面'}</h2>
    {#if section && result}
      <div class="live-count" role="status" aria-atomic="true">
        <strong>实时预览 · {result.missing ? '来源不可用' : `${result.count} 项`}</strong>
        <span>{samples.length ? samples.map((item) => item.title).join('、') : '请调整来源或筛选条件'}</span>
      </div>
    {/if}
  </div>

  <div class="page-body" bind:this={body} tabindex="-1">
    {#if confirm}
      <p>{confirm === 'delete' ? `删除「${page.title}」及其区块，不会删除待办。` : '这次对页面和区块的修改还没有保存。'}</p>
    {:else if templates}
      <PageTemplates page={current} {parents} editing onapply={(next) => { change(next); show(null); }} />
    {:else if section && result}
      {@const rules = sectionRules(section, key)}
      <div class="explanation">
        <p>{rules.source} · {rules.conditions}</p>
        <p>{rules.display}</p>
        {#if rules.extra}<p>{rules.extra}</p>{/if}
        {#if store.plainFor(key) && section.presentation === 'list'}
          <p>平铺正在使用独立的排序和筛选。退出平铺后才会看到父项和这里设置的排序。</p>
        {/if}
        {#if matrix}<p>这里只改一个象限。要同时换清单，请返回总览调整「四象限范围」。</p>{/if}
      </div>
      <SectionFields {section} {parents} onchange={(next) => change({ sections: sections.map((s) => s.id === next.id ? next : s) })} />
      {#if samples.length}
        <div class="explanation">
          <h3>命中示例</h3>
          {#each samples as item (item.id)}<p>{item.title}：{sampleReason(item)}</p>{/each}
        </div>
      {/if}
      <div class="actions">
        <m3e-button variant="outlined" size="small" disabled={index === 0} onclick={() => move(-1)}>
          <Icon slot="icon" name="arrowUpward" size={16} />上移区块
        </m3e-button>
        <m3e-button variant="outlined" size="small" disabled={index === sections.length - 1} onclick={() => move(1)}>
          <Icon slot="icon" name="arrowDownward" size={16} />下移区块
        </m3e-button>
        <m3e-button variant="text" size="small" onclick={() => {
          change({ sections: sections.filter((s) => s.id !== selectedId) });
          show(null);
        }}>移除区块</m3e-button>
      </div>
      <p>只调整页面，不会移动或删除待办。返回总览可查看所有区块的变化。</p>
    {:else}
      <div class="fields">
        <label class="field-group">页面名称
          <input type="text" class="native-input" autocomplete="off" value={current.title} oninput={(e) => change({ title: e.currentTarget.value })} />
        </label>
        <label class="field-group">页面排版
          <select class="native-input" value={current.layout ?? 'stack'} onchange={(e) => change({ layout: e.currentTarget.value === 'grid-2' ? 'grid-2' : 'stack' })}>
            <option value="stack">单列排列</option><option value="grid-2">双列宫格</option>
          </select>
        </label>
      </div>
      {#if current.layout === 'grid-2'}<p>双列按从左到右、从上到下排列。窄屏会改为单列。</p>{/if}
      <div class="actions">
        <m3e-button variant="tonal" size="small" onclick={add}><Icon slot="icon" name="add" size={18} />添加区块</m3e-button>
        <m3e-button variant="outlined" size="small" onclick={() => show(null, true)}>{sections.length ? '更换模板' : '选择模板'}</m3e-button>
      </div>
      {#if matrix}
        {@const source = sections[0]!.source}
        {@const currentId = source.kind === 'parent' ? source.parentId : ''}
        <div class="matrix-options">
          <label class="field-group">四象限范围
            <select class="native-input" value={currentId} onchange={(e) => {
              const parentId = e.currentTarget.value;
              const source: SectionSource = parentId ? { kind: 'parent', parentId } : { kind: 'all-active' };
              change({ sections: sections.map((s) => ({ ...s, source })) });
            }}>
              <option value="">全部待办（不含收集箱）</option>
              {#if currentId && !parents.some((p) => p.id === currentId)}<option value={currentId} disabled>原清单不可用</option>{/if}
              {#each parents as parent (parent.id)}<option value={parent.id}>{parent.title}</option>{/each}
            </select>
          </label>
          <label class="leaves">
            <input type="checkbox" checked={matrix === 'leaves'} onchange={(e) => {
              const leavesOnly = e.currentTarget.checked;
              change({ sections: sections.map((s) => ({ ...s, filter: { ...s.filter, leavesOnly } })) });
            }} />四个象限只看末级待办
          </label>
          <MatrixGuide />
        </div>
      {/if}
      {#if sections.length}
        <p>点区块标题修改来源、条件和显示方式，或调整顺序。{matrix ? '父项与子项各自归类。' : '区块独立筛选，同一待办可出现在多个区块。'}</p>
        <PagePreview page={current} onedit={(id) => show(id)} />
      {:else}
        <h3>从一个区块开始</h3>
        <p>比如想看「本周工作」：添加区块，来源选「工作」清单，截止筛选选「从今天起 7 天内」。再选列表、看板或日程。</p>
      {/if}
      <div class="actions">
        <m3e-button variant="text" size="small" disabled={Boolean(draft)} onclick={openAiBoardDesign}>
          <Icon slot="icon" name="autoAwesome" size={16} />AI 设计看板
        </m3e-button>
        <m3e-button variant="text" size="small" onclick={() => (confirm = 'delete')}>删除页面</m3e-button>
      </div>
      {#if draft}<p>保存后可使用 AI 设计看板。</p>{/if}
    {/if}
    {#if conflict}<p role="alert">此页面已在其他地方修改，请取消并重新打开。</p>
    {:else if invalid && !confirm}<p role="alert">请填写页面名和区块标题，并为指定的清单或标签选择来源。</p>{/if}
  </div>
  <div slot="actions" class="actions footer">
    {#if confirm}
      <m3e-button variant="text" onclick={() => (confirm = null)}>返回</m3e-button>
      <m3e-button variant="filled" disabled={Boolean(conflict && confirm === 'delete')} onclick={() => {
        if (confirm === 'delete') {
          store.deleteCustomPage(page.id);
          store.navigate('tasks');
        } else store.editingCustomPageId = null;
      }}>{confirm === 'delete' ? '确认删除' : '放弃修改'}</m3e-button>
    {:else if templates}
      <m3e-button variant="text" onclick={back}>取消套用</m3e-button>
    {:else}
      <m3e-button variant="text" size="small" onclick={back}>{section ? '返回总览' : '取消'}</m3e-button>
      <m3e-button variant="filled" size="small" disabled={Boolean(conflict || invalid)} onclick={save}>保存页面</m3e-button>
    {/if}
  </div>
</m3e-dialog>

<style>
  .page-editor {
    --m3e-dialog-max-width: min(720px, 100vw - 16px);
    --m3e-dialog-max-height: min(900px, 100dvh - 24px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
  }
  .page-body, .fields { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .page-body { width: min(640px, 100vw - 72px); max-width: 100%; font-size: .94rem; line-height: 1.5; overflow-wrap: anywhere; padding: 2px 0 8px; }
  .page-body:focus { outline: none; }
  .heading { min-width: 0; }
  h2, h3, p { margin: 0; }
  h2 { font-size: 1.16rem; line-height: 1.45; }
  h3 { font-size: 1rem; }
  p { font-size: .88rem; }
  [role='alert'] { color: var(--md-sys-color-error); }
  .live-count { font-size: .86rem; line-height: 1.5; display: flex; align-items: baseline; gap: 10px; margin-top: 6px; }
  .live-count strong { flex: none; color: var(--md-sys-color-primary); }
  .live-count span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .fields { grid-template-columns: repeat(auto-fit, minmax(min(12rem, 100%), 1fr)); }
  .field-group { color: var(--md-sys-color-on-surface); font-weight: 600; }
  .native-input { min-height: 48px; font-weight: 400; font-size: max(1em, 16px); text-overflow: ellipsis; }
  .matrix-options, .explanation { background: var(--md-sys-color-surface-container-low); border-radius: 14px; padding: 12px; }
  .explanation p + p { margin-top: 4px; }
  .matrix-options { padding-bottom: 4px; }
  .leaves { display: flex; align-items: center; gap: 8px; min-height: 48px; cursor: pointer; }
  .leaves input { width: 1.2em; height: 1.2em; accent-color: var(--md-sys-color-primary); }
  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .footer { justify-content: flex-end; }
  m3e-button { min-height: 44px; }
  @media (max-height: 480px) {
    .heading { display: flex; gap: 12px; align-items: center; }
    h2 { font-size: .94rem; flex: none; }
    .live-count { min-width: 0; margin: 0; }
  }
</style>
