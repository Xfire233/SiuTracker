<script lang="ts">
  import type { CustomPageConfig } from '@siutracker/core';
  import { previewCoverage, previewItems, projectSection, sampleReason, sectionKey, sectionRules } from '../lib/customPage';
  import Icon from './Icon.svelte';

  interface Props {
    page: CustomPageConfig;
    onedit?: (id: string) => void;
  }

  let { page, onedit }: Props = $props();
  let sections = $derived(page.sections);
  let entries = $derived(sections.map((section) => {
    const key = sectionKey(page.id, section.id);
    const result = projectSection(section, key);
    return { section, result, rules: sectionRules(section, key), samples: previewItems(result) };
  }));

  let coverage = $derived(previewCoverage(page.id, entries));
</script>

<div class="preview-heading" role="status" aria-atomic="true">
  <strong>实时预览</strong>
  {#if coverage}
    <span>显示 {coverage.count} / {coverage.total} 项</span>
    {#if coverage.repeated}<span>{coverage.repeated} 项跨区块重复</span>{/if}
    {#if coverage.omitted}<span>未显示 {coverage.total - coverage.count} 项，如「{coverage.omitted.title}」</span>{/if}
  {:else}
    <span>{entries.map((entry) => entry.result.missing ? '来源失效' : `${entry.result.count} 项`).join(' / ')}</span>
  {/if}
</div>
<div class="preview" class:grid={page.layout === 'grid-2'}>
  {#each entries as entry (entry.section.id)}
    {@const { section, result, rules, samples } = entry}
    <div class="preview-section">
      <div class="preview-title">
        {#if onedit}
          <button type="button" aria-label={`编辑区块「${section.title}」`} onclick={() => onedit?.(section.id)}>
            <strong>{section.title || '未命名区块'}</strong><Icon name="edit" size={18} />
          </button>
        {:else}
          <strong>{section.title}</strong>
        {/if}
        {#if !result.missing}<span>{result.count} 项</span>{/if}
      </div>
      {#if result.missing}
        <p>来源或分列清单不可用，请重新选择。</p>
      {:else}
        <p>{rules.source} · {rules.conditions}</p>
        <p>{rules.display}</p>
        {#if rules.extra}<p class="notice">{rules.extra}</p>{/if}
        {#if result.board}
          <p>{result.board.columns.filter(c => c.count).slice(0, 4).map(c => `${c.title} ${c.count}`).join(' · ')}</p>
        {/if}
        {#each samples as item (item.id)}
          <div class="sample"><span>{item.title}</span><small>{sampleReason(item)}</small></div>
        {:else}
          <p class="empty">暂无符合条件的待办</p>
        {/each}
        {#if result.count > samples.length}<small>另有 {result.count - samples.length} 项</small>{/if}
      {/if}
    </div>
  {/each}
</div>

<style>
  .preview-heading, .preview-title, button {
    display: flex;
    align-items: center;
    gap: 6px 10px;
    color: var(--md-sys-color-on-surface);
  }
  .preview-heading { flex-wrap: wrap; margin-block: 4px 0; font-size: .9rem; }
  .preview-heading span, .preview-title > span { color: var(--md-sys-color-primary); font-variant-numeric: tabular-nums; }
  .preview-heading, .preview { overflow-wrap: anywhere; line-height: 1.5; }
  .preview { display: grid; gap: 12px; font-size: .86rem; grid-template-columns: minmax(0, 1fr); color: var(--md-sys-color-on-surface-variant); }
  .preview.grid { grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr)); }
  .preview-section { padding: 12px; min-width: 0; border-radius: 14px; background: var(--md-sys-color-surface); border: 1px solid var(--md-sys-color-outline-variant); }
  .grid .preview-section { border-top: 3px solid var(--md-sys-color-outline-variant); }
  .grid .preview-section:nth-child(1) { border-top-color: var(--prio-urgent); }
  .grid .preview-section:nth-child(2) { border-top-color: var(--prio-high); }
  .grid .preview-section:nth-child(3) { border-top-color: var(--prio-medium); }
  .preview-title { justify-content: space-between; font-size: .96rem; }
  .preview-title > span { flex: none; }
  button { flex: 1; min-height: 48px; min-width: 0; border: none; padding: 0; font: inherit; cursor: pointer; background: none; text-align: start; color: var(--md-sys-color-primary); }
  button:hover, button:focus-visible { text-decoration: underline; }
  button:focus-visible { outline: 2px solid currentColor; }
  button:active { opacity: .7; }
  p { margin: 4px 0 0; }
  .sample, .empty { margin-top: 8px; border-top: 1px solid var(--md-sys-color-outline-variant); padding-top: 8px; }
  .sample span { color: var(--md-sys-color-on-surface); font-size: .95rem; }
  small { display: block; font-size: .81rem; }
  .notice { color: var(--md-sys-color-primary); }
</style>
