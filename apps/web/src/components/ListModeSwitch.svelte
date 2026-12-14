<script lang="ts">
  import Icon from './Icon.svelte';

  let { plain, label = '清单视图', onchange }: {
    plain: boolean;
    label?: string;
    onchange: (plain: boolean) => void;
  } = $props();
</script>

<m3e-segmented-button class="list-mode" hide-selection-indicator aria-label={label}>
  <m3e-button-segment value="tree" checked={!plain} oninput={() => onchange(false)}>
    <span class="mode-option"><Icon name="accountTree" size={18} />树状</span>
  </m3e-button-segment>
  <m3e-button-segment value="plain" checked={plain} title="平铺：只看末级待办" oninput={() => onchange(true)}>
    <span class="mode-option"><Icon name="formatListBulleted" size={18} />平铺</span>
  </m3e-button-segment>
</m3e-segmented-button>

<style>
  .list-mode {
    flex: none;
    --m3e-segmented-button-height: var(--mode-height, max(48px, 2.5rem));
    --m3e-segmented-button-padding-start: var(--mode-padding, 10px);
    --m3e-segmented-button-padding-end: var(--mode-padding, 10px);
    --m3e-segmented-button-selected-container-color: var(--md-sys-color-primary);
    --m3e-segmented-button-selected-icon-color: var(--md-sys-color-on-primary);
    --m3e-segmented-button-selected-label-text-color: var(--md-sys-color-on-primary);
    --m3e-segmented-button-selected-container-hover-color: var(--md-sys-color-on-primary);
    --m3e-segmented-button-selected-container-focus-color: var(--md-sys-color-on-primary);
    --m3e-segmented-button-selected-ripple-color: var(--md-sys-color-on-primary);
  }

  .mode-option {
    display: flex;
    flex-direction: var(--mode-direction, row);
    align-items: center;
    justify-content: center;
    gap: 2px 4px;
    line-height: 1.1;
  }

  m3e-button-segment {
    min-width: 48px;
  }

  m3e-button-segment[checked] {
    --m3e-segmented-button-font-weight: 700;
  }
</style>
