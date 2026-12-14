<script lang="ts">
  import { addDaysYmd } from '@siutracker/core';
  import { formatShortDate } from '../lib/dateFormat';
  import { store } from '../lib/store.svelte';
</script>

<details>
  <summary>四象限怎么分？</summary>
  <dl>
    <dt>看重要性</dt>
    <dd>优先级为「紧急」或「高」算重要；中、低、无算不重要。跟随上级时，按继承到的等级判断。</dd>
    <dt>看紧急程度</dt>
    <dd>已逾期，或从今天到{formatShortDate(addDaysYmd(store.todayYmd, 6), store.todayYmd)}（含）截止，算紧急。更晚或无截止日期算不紧急。</dd>
    <dt>只填了计划？</dt>
    <dd>默认按计划结束时间算截止。另设截止日期时以截止为准，手动清除截止后则算无截止。</dd>
  </dl>
  <p>例如：明天截止、优先级中 → 紧急不重要。父项和子项各看自己的日期，不共用截止日期。</p>
  <p>找不到待办时，检查页面筛选、已完成显示和区块的「平铺」。平铺只显示可完成的末级待办。</p>
</details>

<style>
  details { font-size: .88rem; line-height: 1.55; max-width: 64ch; color: var(--md-sys-color-on-surface-variant); }
  summary { color: var(--md-sys-color-primary); min-height: 44px; padding-block: 10px; cursor: pointer; font-weight: 600; }
  dl, p { margin: 0 0 8px; }
  dt { color: var(--md-sys-color-on-surface); font-weight: 600; }
  dd { margin: 0 0 8px; }
</style>
