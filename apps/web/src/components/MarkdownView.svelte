<script lang="ts">
  import { parseMarkdown, type MdInline } from '@siutracker/core';

  interface Props {
    source: string;
  }

  let { source }: Props = $props();
  let blocks = $derived(parseMarkdown(source));
</script>

{#snippet renderInlines(inlines: readonly MdInline[])}
  {#each inlines as tok, i (i)}
    {#if tok.type === 'text'}
      {tok.text}
    {:else if tok.type === 'strong'}
      <strong>{tok.text}</strong>
    {:else if tok.type === 'em'}
      <em>{tok.text}</em>
    {:else if tok.type === 'del'}
      <del>{tok.text}</del>
    {:else if tok.type === 'code'}
      <code class="md-inline-code">{tok.text}</code>
    {:else if tok.type === 'link'}
      <a class="md-link" href={tok.href} target="_blank" rel="noopener noreferrer nofollow">
        {tok.label}
      </a>
    {/if}
  {/each}
{/snippet}

{#if blocks.length === 0}
  <p class="trash-meta" style="margin: 0;">暂无备注内容</p>
{:else}
  <div class="md-body">
    {#each blocks as block, idx (idx)}
      {#if block.type === 'heading'}
        {#if block.level === 1}
          <h1>{@render renderInlines(block.inlines)}</h1>
        {:else if block.level === 2}
          <h2>{@render renderInlines(block.inlines)}</h2>
        {:else}
          <h3>{@render renderInlines(block.inlines)}</h3>
        {/if}
      {:else if block.type === 'paragraph'}
        <p>{@render renderInlines(block.inlines)}</p>
      {:else if block.type === 'blockquote'}
        <blockquote>{@render renderInlines(block.inlines)}</blockquote>
      {:else if block.type === 'code'}
        <pre class="md-code-block"><code>{block.text}</code></pre>
      {:else if block.type === 'hr'}
        <m3e-divider></m3e-divider>
      {:else if block.type === 'list'}
        {#if block.ordered}
          <ol>
            {#each block.items as item, j (j)}
              <li>{@render renderInlines(item.inlines)}</li>
            {/each}
          </ol>
        {:else}
          <ul>
            {#each block.items as item, j (j)}
              <li class:md-check-item={item.checked !== null}>
                {#if item.checked !== null}
                  <span class="md-check-box">{item.checked ? '☑' : '☐'}</span>
                {/if}
                {@render renderInlines(item.inlines)}
              </li>
            {/each}
          </ul>
        {/if}
      {/if}
    {/each}
  </div>
{/if}
