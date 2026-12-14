<script lang="ts">
  import {
    buildCustomPageFromTemplate, CUSTOM_PAGE_TEMPLATES,
    type CustomPageConfig, type CustomPageTemplateId, type SectionSource,
  } from '@siutracker/core';
  import { generateId } from '../lib/store.svelte';
  import MatrixGuide from './MatrixGuide.svelte';
  import PagePreview from './PagePreview.svelte';

  interface Props {
    page: CustomPageConfig;
    parents: readonly { id: string; title: string }[];
    onapply: (next: CustomPageConfig) => void;
    editing?: boolean;
  }
  let { page, parents, onapply, editing = false }: Props = $props();
  const templates = CUSTOM_PAGE_TEMPLATES.filter((t) => t.id !== 'blank');
  let templateId = $state<CustomPageTemplateId>('eisenhower');
  let template = $derived(templates.find((t) => t.id === templateId)!);
  let parentId = $state<string>();
  let initialParent = $derived(page.sections[0]?.source);
  let selectedId = $derived(parentId ?? (initialParent?.kind === 'parent' ? initialParent.parentId : ''));
  let unavailable = $derived(template.supportsSource && selectedId && !parents.some((p) => p.id === selectedId));
  let preview = $derived.by(() => {
    const source: SectionSource = template.supportsSource && selectedId
      ? { kind: 'parent', parentId: selectedId } : { kind: 'all-active' };
    const built = buildCustomPageFromTemplate(template.id, source, generateId);
    const rename = ['', '新页面', '自定义页面', '未命名页面'].includes(page.title.trim());
    return { ...built, id: page.id, title: rename ? built.title : page.title };
  });
</script>

<div class="templates">
  <label class="field-group">
    <span>选择模板</span>
    <select class="native-input" bind:value={templateId}>
      {#each templates as t (t.id)}<option value={t.id}>{t.title}</option>{/each}
    </select>
  </label>
  <p>{template.description}</p>
  {#if template.supportsSource}
    <label class="field-group">
      <span>套用范围</span>
      <select class="native-input" aria-label="选择模板套用范围" value={selectedId}
        onchange={(e) => (parentId = e.currentTarget.value)}>
        <option value="">全部待办（不含收集箱）</option>
        {#if unavailable}<option disabled value={selectedId}>原清单不可用</option>{/if}
        {#each parents as parent (parent.id)}<option value={parent.id}>{parent.title}</option>{/each}
      </select>
    </label>
    {#if unavailable}<p>原清单不可用，请另选范围。</p>
    {:else if selectedId}<p>只在所选清单的各层子项中筛选，不含清单本身。</p>
    {:else if !parents.length}<p>还没有清单。先在待办详情里开启「清单」，就能只看其中的内容。</p>{/if}
  {:else}
    <p>这是全局总览，各区块有固定来源，不受之前选择的清单限制。</p>
  {/if}
  {#if template.id === 'eisenhower'}<MatrixGuide />{/if}
  <PagePreview page={preview} />
  {#if page.sections.length}
    <p>将替换当前 {page.sections.length} 个区块和排版，不删除待办。保存页面后生效。</p>
  {:else}
    <p>{editing ? '套用后还可以调整，保存页面后生效。' : '套用后，点「编辑页面」即可调整每个区块。'}</p>
  {/if}
  <m3e-button variant="filled" disabled={Boolean(unavailable)} onclick={() => onapply(preview)}>
    {page.sections.length ? '确认替换区块' : '套用模板'}
  </m3e-button>
</div>

<style>
  .templates { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; line-height: 1.5; }
  p { margin: 0; color: var(--md-sys-color-on-surface-variant); font-size: .88rem; }
  .field-group { font-size: .94rem; font-weight: 600; color: var(--md-sys-color-on-surface); }
  select { font-weight: 400; min-height: 48px; text-overflow: ellipsis; }
  m3e-button { min-height: 48px; }
</style>
