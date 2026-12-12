<script lang="ts">
  import { SvelteSet } from 'svelte/reactivity';
  import {
    isTaskClosed,
    projectCalendar,
    shiftCalendarAnchor,
    type CalendarEntry,
    type CalendarEntryKind,
    type CalendarMode,
  } from '@siutracker/core';
  import type { ExternalCalendarEvent } from '../lib/androidBridge';
  import { formatWeekdayShort } from '../lib/dateFormat';
  import { CALENDAR_MODE_LABELS, EFFECTIVE_PRIORITY_META } from '../lib/priorityMeta';
  import { store } from '../lib/store.svelte';
  import { checkmarkColor } from '../lib/taskIconColor';
  import Icon from './Icon.svelte';
  import QuickAdd from './QuickAdd.svelte';

  const MODES: readonly CalendarMode[] = ['month', 'week', 'day', 'agenda'];
  const WEEK_HEADERS = ['一', '二', '三', '四', '五', '六', '日'] as const;

  let dragOverYmd = $state<string | null>(null);
  let addingDayYmd = $state<string | null>(null);

  let projection = $derived(
    projectCalendar(store.state, {
      index: store.treeIndex,
      mode: store.calendarMode,
      anchorYmd: store.calendarAnchorYmd,
      todayYmd: store.todayYmd,
      nowLocalIso: store.nowLocalIso,
      showCompleted: store.viewConfig.showCompleted,
      matchesTask: store.taskDisplayMatches,
    }),
  );
  let startYmd = $derived(projection.days[0]?.ymd);
  let endYmd = $derived(projection.days[projection.days.length - 1]?.ymd);

  $effect(() => {
    if (store.android.isNative && startYmd && endYmd) {
      void store.android.loadExternalEventsForRange(startYmd, endYmd);
    }
  });

  let icsOverlayEvents = $derived.by<ExternalCalendarEvent[]>(() => {
    if (!startYmd || !endYmd) return [];
    return store.getIcsOverlayEvents(startYmd, endYmd).map((ev) => ({
      instanceId: ev.instanceId,
      eventId: ev.eventId,
      calendarId: `ics:${ev.subscriptionId}`,
      calendarName: ev.calendarName,
      colorHex: ev.color,
      title: ev.title,
      description: ev.description,
      allDay: ev.allDay,
      startYmd: ev.startYmd,
      endYmd: ev.endYmd,
      startTimeHm: ev.startTime,
      endTimeHm: ev.endTime,
    }));
  });

  let externalByDay = $derived.by(() => {
    const map: Record<string, ExternalCalendarEvent[]> = {};
    if (!startYmd || !endYmd || (!store.android.externalEvents.length && !icsOverlayEvents.length)) return map;
    const days = projection.days;
    const positions = new Map(days.map((day, i) => [day.ymd, i]));
    const seen = new SvelteSet<string>();
    for (const events of [store.android.externalEvents, icsOverlayEvents]) {
      for (const ev of events) {
        if (ev.endYmd < startYmd || ev.startYmd > endYmd) continue;
        const key = JSON.stringify([ev.calendarId, ev.instanceId]);
        if (seen.has(key)) continue;
        seen.add(key);
        const first = ev.startYmd < startYmd ? 0 : positions.get(ev.startYmd);
        if (first === undefined) continue;
        // Midnight is the exclusive end of a timed span, not an extra day.
        const midnightEnd = !ev.allDay && ev.endTimeHm === '00:00' && ev.endYmd > ev.startYmd;
        for (let i = first; i < days.length; i++) {
          const ymd = days[i]!.ymd;
          if (ymd > ev.endYmd || (midnightEnd && ymd === ev.endYmd)) break;
          (map[ymd] ??= []).push(ev);
        }
      }
    }
    for (const hits of Object.values(map)) {
      hits.sort((a, b) => a.allDay === b.allDay
        ? (a.startTimeHm ?? '').localeCompare(b.startTimeHm ?? '') : a.allDay ? -1 : 1);
    }
    return map;
  });

  let noDatedMatches = $derived(!projection.days.some((day) => day.entries.length));
  let emptyAgenda = $derived(store.calendarMode === 'agenda' && noDatedMatches &&
    !projection.days.some((day) => externalByDay[day.ymd]?.length || day.isToday || day.ymd === addingDayYmd));

  function finishDrag(): void {
    dragOverYmd = null;
    store.endDrag();
  }

  function startEntryDrag(e: DragEvent, entry: CalendarEntry): void {
    store.draggingTaskId = entry.task.id;
    store.draggingCalendarKind = entry.kind;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', entry.task.id);
    }
  }

  function startUnscheduledDrag(e: DragEvent, taskId: string): void {
    store.draggingTaskId = taskId;
    store.draggingCalendarKind = 'primary';
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', taskId);
    }
  }

  function handleDayDragOver(e: DragEvent, ymd: string): void {
    if (!store.draggingTaskId || !store.draggingCalendarKind) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    dragOverYmd = ymd;
  }

  function handleDayDrop(e: DragEvent, ymd: string): void {
    e.preventDefault();
    const taskId = store.draggingTaskId;
    const kind: CalendarEntryKind | null = store.draggingCalendarKind;
    if (!taskId || !kind) return;
    finishDrag();
    store.rescheduleOnCalendar(taskId, kind, ymd);
  }
</script>

<div class="cal-toolbar">
  <div class="cal-nav-group">
    <m3e-icon-button
      size="small"
      aria-label="上一周期"
      onclick={() =>
        (store.calendarAnchorYmd = shiftCalendarAnchor(store.calendarAnchorYmd, store.calendarMode, -1))}
    >
      <Icon name="chevronLeft" size={20} />
    </m3e-icon-button>
    <m3e-button variant="outlined" size="extra-small" onclick={() => (store.calendarAnchorYmd = store.todayYmd)}>
      今天
    </m3e-button>
    <m3e-icon-button
      size="small"
      aria-label="下一周期"
      onclick={() =>
        (store.calendarAnchorYmd = shiftCalendarAnchor(store.calendarAnchorYmd, store.calendarMode, 1))}
    >
      <Icon name="chevronRight" size={20} />
    </m3e-icon-button>
    <span class="cal-range-label">{projection.rangeLabel}</span>
  </div>

  <div class="cal-nav-group">
    <m3e-segmented-button aria-label="日历视图切换">
      {#each MODES as mode (mode)}
        <m3e-button-segment
          value={mode}
          checked={store.calendarMode === mode}
          onclick={() => {
            store.calendarMode = mode;
            addingDayYmd = null;
          }}
        >
          {CALENDAR_MODE_LABELS[mode]}
        </m3e-button-segment>
      {/each}
    </m3e-segmented-button>

    <m3e-button
      variant={store.calendarSidebarOpen ? 'tonal' : 'outlined'}
      size="extra-small"
      aria-expanded={store.calendarSidebarOpen}
      onclick={() => (store.calendarSidebarOpen = !store.calendarSidebarOpen)}
    >
      无日期 ({projection.unscheduledCount})
    </m3e-button>

    <m3e-button
      variant="outlined"
      size="extra-small"
      aria-label="管理日历链接订阅"
      onclick={() => store.openSettingsSection('ics-subscriptions')}
    >
      <Icon slot="icon" name="sync" size={16} />
      {store.icsSubscriptions.length > 0 ? `订阅 (${store.icsSubscriptions.length})` : '订阅'}
    </m3e-button>
  </div>
</div>

<div class="cal-layout" class:with-sidebar={store.calendarSidebarOpen}>
  <div class="cal-main">
    {#if noDatedMatches && store.taskDisplayMatches}
      <div class="setting-row">
        <span class="trash-meta" role="status">本期没有符合筛选条件的带日期待办。</span>
        <m3e-button variant="text" size="extra-small" onclick={() => store.setTaskDisplayFilter({})}>清除筛选</m3e-button>
      </div>
    {/if}
    {#if store.calendarMode === 'month' || store.calendarMode === 'week'}
      <div class="cal-weekdays">
        {#each WEEK_HEADERS as wh (wh)}
          <div class="cal-weekday">{wh}</div>
        {/each}
      </div>
      <div class="cal-grid" class:week-mode={store.calendarMode === 'week'}>
        {#each projection.days as day (day.ymd)}
          <div
            class="cal-cell"
            class:out-month={!day.inCurrentMonth && store.calendarMode === 'month'}
            class:is-today={day.isToday}
            class:drop-inside={dragOverYmd === day.ymd}
            data-cal-day={day.ymd}
            ondragover={(e) => handleDayDragOver(e, day.ymd)}
            ondragleave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null) && dragOverYmd === day.ymd) {
                dragOverYmd = null;
              }
            }}
            ondrop={(e) => handleDayDrop(e, day.ymd)}
            role="region"
            aria-label={day.ymd}
          >
            <div class="cal-cell-head">
              <span class="cal-day-num" class:today-dot={day.isToday}>{day.dayOfMonth}</span>
              <m3e-icon-button
                class="cal-add-btn"
                size="extra-small"
                aria-label={`在 ${day.ymd} 新建待办`}
                onclick={() => (addingDayYmd = addingDayYmd === day.ymd ? null : day.ymd)}
              >
                <Icon name="add" size={15} />
              </m3e-icon-button>
            </div>

            {#if addingDayYmd === day.ymd}
              <QuickAdd
                compact
                autofocus
                status="active"
                defaultScheduledAt={day.ymd}
                placeholder="新增…"
                onDone={() => (addingDayYmd = null)}
                onCancel={() => (addingDayYmd = null)}
              />
            {/if}

            <div class="cal-entries">
              {#each day.entries as entry (entry.key)}
                <div
                  class="cal-chip"
                  class:due-marker={entry.kind === 'due-marker'}
                  class:is-done={isTaskClosed(entry.task.status)}
                  class:is-overdue={entry.overdue}
                  data-cal-entry={entry.task.id}
                  data-cal-kind={entry.kind}
                  data-prio={entry.effectivePriority}
                  draggable="true"
                  ondragstart={(e) => startEntryDrag(e, entry)}
                  ondragend={finishDrag}
                  onclick={() => (store.detailTaskId = entry.task.id)}
                  onkeydown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      store.detailTaskId = entry.task.id;
                    }
                  }}
                  role="button"
                  tabindex="0"
                >
                  {#if entry.kind === 'due-marker'}
                    <span class="cal-marker-tag">截止{entry.timeLabel ? ` ${entry.timeLabel}` : ''}</span>
                  {:else if entry.timeLabel}
                    <span class="cal-time">{entry.timeLabel}{entry.endTimeLabel ? `–${entry.endTimeLabel}` : ''}</span>
                  {/if}
                  <span class="cal-chip-title">{entry.task.title}</span>
                  {#if entry.sameDayExplicitDue}
                    <Icon name="event" size={11} />
                  {/if}
                </div>
              {/each}
              {#each externalByDay[day.ymd] ?? [] as ext (JSON.stringify([ext.calendarId, ext.instanceId]))}
                <div
                  class="cal-chip cal-chip-ext"
                  style={`--ext-cal-color: ${ext.colorHex};`}
                  title={`${ext.calendarName}（只读，点按复制为待办）`}
                  onclick={() => store.copyExternalCalendarEventToTask(ext)}
                  onkeydown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      store.copyExternalCalendarEventToTask(ext);
                    }
                  }}
                  role="button"
                  tabindex="0"
                >
                  {#if !ext.allDay && ext.startTimeHm}
                    <span class="cal-time">{ext.startTimeHm}</span>
                  {/if}
                  <span class="cal-chip-title">{ext.title}</span>
                </div>
              {/each}
            </div>
          </div>
        {/each}
      </div>
    {:else}
      <!-- Day & Agenda stacked list -->
      <div class="cal-agenda-list">
        {#each projection.days as day, i (day.ymd)}
          {#if store.calendarMode === 'day' || day.entries.length > 0 || (externalByDay[day.ymd]?.length ?? 0) > 0 || day.isToday || addingDayYmd === day.ymd || (emptyAgenda && i === 0)}
            <section
              role="group"
              aria-label={day.ymd}
              class="cal-agenda-day"
              class:drop-inside={dragOverYmd === day.ymd}
              data-cal-day={day.ymd}
              ondragover={(e) => handleDayDragOver(e, day.ymd)}
              ondragleave={() => {
                if (dragOverYmd === day.ymd) dragOverYmd = null;
              }}
              ondrop={(e) => handleDayDrop(e, day.ymd)}
            >
              <div class="cal-agenda-head">
                <div class="section-heading">
                  <span class:today-text={day.isToday}>{day.ymd}</span>
                  <span>{formatWeekdayShort(day.ymd)}</span>
                  {#if day.isToday}<span class="meta-pill progress-full">今天</span>{/if}
                </div>
                <m3e-button
                  variant="text"
                  size="extra-small"
                  onclick={() => (addingDayYmd = addingDayYmd === day.ymd ? null : day.ymd)}
                >
                  <Icon slot="icon" name="add" size={16} />
                  添加
                </m3e-button>
              </div>

              {#if addingDayYmd === day.ymd}
                <QuickAdd
                  compact
                  autofocus
                  status="active"
                  defaultScheduledAt={day.ymd}
                  placeholder={`添加到 ${day.ymd}…`}
                  onCancel={() => (addingDayYmd = null)}
                />
              {/if}

              {#if day.entries.length === 0 && (externalByDay[day.ymd]?.length ?? 0) === 0}
                {#if !store.taskDisplayMatches}
                  <div class="trash-meta" style="padding: 4px 8px;">
                    {emptyAgenda ? '本期暂无排期，可在这里添加待办，或切换到周视图选择日期。' : '当天暂无排期'}
                  </div>
                {/if}
              {:else}
                {#each day.entries as entry (entry.key)}
                  <div
                    role="listitem"
                    class="cal-agenda-row"
                    class:due-marker={entry.kind === 'due-marker'}
                    class:is-done={isTaskClosed(entry.task.status)}
                    draggable="true"
                    ondragstart={(e) => startEntryDrag(e, entry)}
                    ondragend={finishDrag}
                  >
                    {#if entry.task.nonCompletable || entry.task.status === 'abandoned'}
                      <span class="list-kind-icon" aria-label={entry.task.nonCompletable ? '持久清单' : '不再做'}>
                        <Icon name={entry.task.nonCompletable ? 'folder' : 'stopCircle'} size={16} />
                      </span>
                    {:else}
                      <m3e-checkbox
                        style:--m3e-checkbox-unselected-outline-color={entry.task.iconColor ?? 'var(--md-sys-color-on-surface-variant)'}
                        style:--m3e-checkbox-unselected-hover-outline-color={entry.task.iconColor ?? 'var(--md-sys-color-on-surface-variant)'}
                        style:--m3e-checkbox-selected-container-color={entry.task.iconColor ?? 'var(--md-sys-color-on-surface-variant)'}
                        style:--m3e-checkbox-selected-icon-color={entry.task.iconColor ? checkmarkColor(entry.task.iconColor) : 'var(--md-sys-color-surface)'}
                        checked={entry.task.status === 'done'}
                        aria-label={`${entry.task.status === 'done' ? '重新打开' : '完成'} ${entry.task.title}`}
                        onchange={(e: Event) => {
                          const box = e.currentTarget as HTMLElement & { checked: boolean };
                          const task = entry.task;
                          store.toggleDone(task.id);
                          if (task.recurrence) queueMicrotask(() => {
                            box.checked = store.state.tasks[task.id]?.status === 'done';
                          });
                        }}
                      ></m3e-checkbox>
                    {/if}
                    <span class="cal-agenda-time">
                      {#if entry.kind === 'due-marker'}
                        截止 {entry.timeLabel ?? '全天'}
                      {:else}
                        {entry.timeLabel ? `${entry.timeLabel}${entry.endTimeLabel ? `–${entry.endTimeLabel}` : ''}` : '全天'}
                      {/if}
                    </span>
                    <button type="button" class="row-title" onclick={() => (store.detailTaskId = entry.task.id)}>
                      {entry.task.title}
                    </button>
                    {#if entry.sameDayExplicitDue}
                      <span class="meta-pill">截止 {entry.task.dueHasTime ? entry.task.dueAt?.slice(11, 16) : '当天'}</span>
                    {/if}
                    {#if entry.effectivePriority !== 'none'}
                      <span class="meta-pill prio-pill" data-prio={entry.effectivePriority}>
                        <Icon name={EFFECTIVE_PRIORITY_META[entry.effectivePriority].icon} size={12} />
                        {EFFECTIVE_PRIORITY_META[entry.effectivePriority].label}
                      </span>
                    {/if}
                  </div>
                {/each}
                {#each externalByDay[day.ymd] ?? [] as ext (JSON.stringify([ext.calendarId, ext.instanceId]))}
                  <div
                    role="listitem"
                    class="cal-agenda-row cal-agenda-row-ext"
                    style={`--ext-cal-color: ${ext.colorHex};`}
                  >
                    <span class="cal-color-dot" style={`background: ${ext.colorHex};`}></span>
                    <span class="cal-agenda-time">
                      {ext.allDay
                        ? '全天'
                        : ext.startTimeHm
                          ? `${ext.startTimeHm}${ext.endTimeHm ? `–${ext.endTimeHm}` : ''}`
                          : '全天'}
                    </span>
                    <span class="row-title">{ext.title}</span>
                    <span class="meta-pill">{ext.calendarName || '系统日历'}</span>
                    <m3e-button
                      variant="text"
                      size="extra-small"
                      onclick={() => store.copyExternalCalendarEventToTask(ext)}
                    >
                      复制为待办
                    </m3e-button>
                  </div>
                {/each}
              {/if}
            </section>
          {/if}
        {/each}
      </div>
    {/if}
  </div>

  {#if store.calendarSidebarOpen}
    <aside class="cal-sidebar" aria-label="无日期待办">
      <div class="detail-section-head">
        <span class="setting-label">无日期 ({projection.unscheduledCount})</span>
        <m3e-icon-button size="extra-small" aria-label="收起侧栏" onclick={() => (store.calendarSidebarOpen = false)}>
          <Icon name="close" size={16} />
        </m3e-icon-button>
      </div>
      {#if projection.unscheduledCount === 0}
        <p class="trash-meta" style="margin: 8px 0;">{store.taskDisplayMatches ? '没有符合筛选条件的无日期待办。' : '全部活跃待办均已安排日期。'}</p>
      {:else}
        <div class="cal-unsched-list" class:long-list={projection.unscheduledCount > 50}>
          {#each projection.unscheduled as row (row.rowKey)}
            <div
              role="listitem"
              class="cal-unsched-item"
              draggable="true"
              ondragstart={(e) => startUnscheduledDrag(e, row.task.id)}
              ondragend={finishDrag}
            >
              <button type="button" class="cal-unsched-title" onclick={() => (store.detailTaskId = row.task.id)}>
                {row.task.title}
              </button>
              <m3e-button
                variant="text"
                size="extra-small"
                onclick={() => store.rescheduleOnCalendar(row.task.id, 'primary', store.todayYmd)}
              >
                排今日
              </m3e-button>
            </div>
          {/each}
        </div>
      {/if}
    </aside>
  {/if}
</div>

<style>
  button.row-title, button.cal-unsched-title {
    padding: 0;
    min-block-size: 24px;
    text-align: start;
    color: inherit;
    background: transparent;
    border: 0;
  }

  .long-list > .cal-unsched-item {
    content-visibility: auto;
    contain-intrinsic-block-size: auto 40px;
  }
</style>
