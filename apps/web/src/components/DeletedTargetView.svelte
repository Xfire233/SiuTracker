<script lang="ts">
  import { store } from '../lib/store.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    label: string;
    fallbackKind: 'task' | 'tag' | 'custom-page';
    canDetach?: boolean;
    onDetach?: () => void;
  }

  let { label, fallbackKind, canDetach = false, onDetach }: Props = $props();
</script>

<div class="deleted-placeholder" role="status">
  <Icon name="linkOff" size={32} />
  <p class="empty-title">目标已删除：{label}</p>
  <p class="empty-hint">
    {#if fallbackKind === 'task'}
      原待办位于回收站或已清除。从回收站恢复后，此入口会自动接回。
    {:else if fallbackKind === 'tag'}
      原标签已被删除，已停止展示条目而非回落全库。
    {:else}
      原自定义页面已被删除。
    {/if}
  </p>
  <div class="triage-actions" style="justify-content: center; margin-top: 8px;">
    {#if fallbackKind === 'task'}
      <m3e-button variant="tonal" size="small" onclick={() => store.navigate('trash')}>
        <Icon slot="icon" name="delete" size={18} />
        前往回收站
      </m3e-button>
    {/if}
    {#if canDetach && onDetach}
      <m3e-button variant="outlined" size="small" onclick={onDetach}>
        移除此引用
      </m3e-button>
    {/if}
  </div>
</div>
