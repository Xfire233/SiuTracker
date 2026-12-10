<script lang="ts">
  import { getIconPaths, type IconName } from '../lib/icons';

  interface Props {
    name: IconName;
    size?: number;
    class?: string;
    slot?: string;
  }

  let { name, size = 20, class: className = '', slot }: Props = $props();
  let paths = $derived(getIconPaths(name));

  function bindSlot(node: SVGSVGElement, value: string | undefined) {
    if (value) node.setAttribute('slot', value);
    return {
      update(next: string | undefined) {
        if (next) node.setAttribute('slot', next);
        else node.removeAttribute('slot');
      },
    };
  }
</script>

<svg
  use:bindSlot={slot}
  class={`siu-icon ${className}`.trim()}
  width={size}
  height={size}
  viewBox="0 0 24 24"
  aria-hidden="true"
  focusable="false"
>
  {#each paths as d, idx (idx)}
    <path fill="currentColor" {d} />
  {/each}
</svg>
