<script module lang="ts">
  import autoAwesome from '@ktibow/iconset-material-symbols/auto-awesome-rounded';
  import gridView from '@ktibow/iconset-material-symbols/grid-view-rounded';
  import helpOutline from '@ktibow/iconset-material-symbols/help-outline-rounded';
  import { getIconPaths, type IconName } from '../lib/icons';

  const EXTRA_GLYPHS = {
    autoAwesome: [...autoAwesome.body.matchAll(/\bd="([^"]+)"/g)].map((m) => m[1]!),
    gridView: [...gridView.body.matchAll(/\bd="([^"]+)"/g)].map((m) => m[1]!),
    helpOutline: [...helpOutline.body.matchAll(/\bd="([^"]+)"/g)].map((m) => m[1]!),
  } as const;

  type ExtraIconName = keyof typeof EXTRA_GLYPHS;
</script>

<script lang="ts">

  interface Props {
    name: IconName | ExtraIconName;
    size?: number;
    class?: string;
    slot?: string;
  }

  let { name, size = 20, class: className = '', slot }: Props = $props();
  let paths = $derived(
    name in EXTRA_GLYPHS ? EXTRA_GLYPHS[name as ExtraIconName] : getIconPaths(name as IconName),
  );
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
