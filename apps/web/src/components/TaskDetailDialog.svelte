<script lang="ts">
  import {
    addMinutesToLocalIso,
    combineDateAndTime,
    extractTimeHm,
    parseYmd,
    resolveDue,
    type RecurrenceBasis,
    type RecurrenceFreq,
    type RecurrenceRule,
  } from '@siutracker/core';
  import { formatDurationLabel, getQuickDatePresets } from '../lib/dateFormat';
  import { EFFECTIVE_PRIORITY_META } from '../lib/priorityMeta';
  import { generateId, store } from '../lib/store.svelte';
  import { aiController } from '../lib/aiController.svelte';
  import Icon from './Icon.svelte';
  import MarkdownView from './MarkdownView.svelte';

  const WEEKDAYS: readonly { value: number; label: string }[] = [
    { value: 1, label: '一' },
    { value: 2, label: '二' },
    { value: 3, label: '三' },
    { value: 4, label: '四' },
    { value: 5, label: '五' },
    { value: 6, label: '六' },
    { value: 0, label: '日' },
  ];

  let task = $derived(
    store.detailTaskId && store.state.tasks[store.detailTaskId]?.deletedAt === null
      ? store.state.tasks[store.detailTaskId]!
      : null,
  );

  let loadedKey = $state('');
  let titleDraft = $state('');
  let noteDraft = $state('');
  let noteMode = $state<'edit' | 'preview' | 'split'>('edit');

  let schedDate = $state('');
  let schedStart = $state('');
  let schedEnd = $state('');
  let dueDate = $state('');
  let dueTime = $state('');
  let clearDueFlag = $state(false);
  let reminderTime = $state('');
  let syncToDeviceCalendar = $state(false);

  let recEnabled = $state(false);
  let recFreq = $state<RecurrenceFreq>('daily');
  let recInterval = $state(1);
  let recWeekdays = $state<number[]>([]);
  let recAnchorDay = $state<number | undefined>(undefined);
  let recBasis = $state<RecurrenceBasis>('scheduled');
  let recResetChildren = $state(false);

  $effect(() => {
    const key = task ? `${task.id}:${task.rev}` : '';
    if (key === loadedKey) return;
    loadedKey = key;
    if (!task) return;
    titleDraft = task.title;
    noteDraft = task.note;
    schedDate = task.scheduledAt ? task.scheduledAt.slice(0, 10) : '';
    schedStart = extractTimeHm(task.scheduledAt, task.scheduledHasTime) ?? '';
    schedEnd = extractTimeHm(task.scheduledEndAt, task.scheduledHasTime) ?? '';
    dueDate = task.dueAt ? task.dueAt.slice(0, 10) : '';
    dueTime = extractTimeHm(task.dueAt, task.dueHasTime) ?? '';
    clearDueFlag = Boolean(task.clearDue);
    reminderTime = task.reminderTime ?? '';
    syncToDeviceCalendar = Boolean(task.syncToDeviceCalendar);

    if (task.recurrence) {
      recEnabled = true;
      recFreq = task.recurrence.freq;
      recInterval = task.recurrence.interval;
      recWeekdays = task.recurrence.weekdays ? [...task.recurrence.weekdays] : [];
      recAnchorDay = task.recurrence.anchorDay;
      recBasis = task.recurrence.basis;
      recResetChildren = task.recurrence.resetChildrenOnRepeat;
    } else {
      recEnabled = false;
      recFreq = 'daily';
      recInterval = 1;
      recWeekdays = [];
      recAnchorDay = undefined;
      recBasis = 'scheduled';
      recResetChildren = false;
    }
  });

  let presets = $derived(getQuickDatePresets(store.todayYmd, store.createDefaults.quickDateDays));
  let durations = $derived(store.createDefaults.quickDurationsMin);
  let previewDue = $derived(
    resolveDue({
      dueAt: dueDate ? combineDateAndTime(dueDate, dueTime || null) : null,
      dueHasTime: Boolean(dueDate && dueTime),
      clearDue: clearDueFlag,
      scheduledAt: schedDate ? combineDateAndTime(schedDate, schedStart || null) : null,
      scheduledEndAt: schedDate && schedStart && schedEnd ? combineDateAndTime(schedDate, schedEnd) : null,
      scheduledHasTime: Boolean(schedDate && schedStart),
    }),
  );

  function applyDuration(minutes: number): void {
    const baseDate = schedDate || store.todayYmd;
    const baseStart = schedStart || '09:00';
    schedDate = baseDate;
    schedStart = baseStart;
    const endIso = addMinutesToLocalIso(`${baseDate}T${baseStart}`, minutes);
    schedEnd = endIso.slice(11, 16);
  }

  function clearSchedule(): void {
    schedDate = '';
    schedStart = '';
    schedEnd = '';
  }

  function clearDue(): void {
    dueDate = '';
    dueTime = '';
    clearDueFlag = true;
  }

  function toggleWeekday(day: number): void {
    if (recWeekdays.includes(day)) {
      recWeekdays = recWeekdays.filter((d) => d !== day);
    } else {
      recWeekdays = [...recWeekdays, day];
    }
  }

  function save(): void {
    if (!task) return;
    const trimmed = titleDraft.trim();
    if (!trimmed) return;

    const scheduledHasTime = Boolean(schedDate && schedStart);
    const scheduledAt = schedDate ? combineDateAndTime(schedDate, scheduledHasTime ? schedStart : null) : null;
    const scheduledEndAt =
      scheduledAt && scheduledHasTime && schedEnd ? combineDateAndTime(schedDate, schedEnd) : null;

    const dueHasTime = Boolean(dueDate && dueTime);
    const dueAt = dueDate ? combineDateAndTime(dueDate, dueHasTime ? dueTime : null) : null;

    let recurrence: RecurrenceRule | null = null;
    if (recEnabled) {
      const baseForAnchor = schedDate || dueDate || store.todayYmd;
      const parsedAnchor = parseYmd(baseForAnchor)?.day;
      recurrence = {
        freq: recFreq,
        interval: Math.max(1, Math.min(365, Math.floor(Number(recInterval) || 1))),
        ...(recFreq === 'weekly' && recWeekdays.length > 0 ? { weekdays: [...recWeekdays] } : {}),
        ...(recFreq === 'monthly' ? { anchorDay: recAnchorDay ?? parsedAnchor } : {}),
        basis: recBasis,
        resetChildrenOnRepeat: recResetChildren,
      };
    }

    store.patchTask(
      task.id,
      {
        title: trimmed,
        note: noteDraft,
        scheduledAt,
        scheduledEndAt,
        scheduledHasTime,
        dueAt,
        dueHasTime,
        clearDue: dueAt !== null ? false : clearDueFlag,
        recurrence,
        reminderTime: reminderTime.trim() || null,
        syncToDeviceCalendar,
      },
      `更新「${trimmed}」`,
    );
    store.detailTaskId = null;
  }
</script>

<m3e-dialog
  class="detail-dialog"
  open={task !== null}
  onclosed={() => (store.detailTaskId = null)}
>
  <span slot="header">待办详情</span>
  {#if task}
    <div class="detail-body">
      <input
        type="text"
        class="bare-input detail-title-input"
        bind:value={titleDraft}
        placeholder="待办标题"
        aria-label="待办标题"
      />

      <m3e-chip-set>
        <m3e-assist-chip
          onclick={(e: MouseEvent) => store.openPriorityMenu(task.id, e.currentTarget as HTMLElement)}
        >
          <Icon
            slot="icon"
            name={task.priority === 'inherit' ? 'flag' : EFFECTIVE_PRIORITY_META[task.priority].icon}
            size={16}
          />
          {task.priority === 'inherit'
            ? '优先级：继承'
            : task.priority === 'none'
              ? '优先级：显式无'
              : `优先级：${EFFECTIVE_PRIORITY_META[task.priority].label}`}
        </m3e-assist-chip>

        <m3e-assist-chip onclick={() => (store.tagDialogTaskId = task.id)}>
          <Icon slot="icon" name="label" size={16} />
          {task.tagIds.length > 0 ? `标签 (${task.tagIds.length})` : '标签'}
        </m3e-assist-chip>

        <m3e-assist-chip onclick={() => store.toggleFocus(task.id)}>
          <Icon slot="icon" name={task.isFocused ? 'wbSunny' : 'wbSunnyOutline'} size={16} />
          {task.isFocused ? '已设焦点' : '今日焦点'}
        </m3e-assist-chip>

        <m3e-assist-chip onclick={() => store.togglePin(task.id)}>
          <Icon slot="icon" name={task.isPinned ? 'keep' : 'keepOutline'} size={16} />
          {task.isPinned ? '已置顶' : '置顶'}
        </m3e-assist-chip>

        <m3e-assist-chip
          onclick={() =>
            store.pinEntryToNav('desktop', {
              id: generateId(),
              kind: 'task',
              taskId: task.id,
              label: task.title,
            })}
        >
          <Icon slot="icon" name="layers" size={16} />
          固定到侧栏
        </m3e-assist-chip>
      </m3e-chip-set>

      <m3e-divider></m3e-divider>

      <!-- Scheduled Time -->
      <div class="detail-section">
        <div class="detail-section-head">
          <span class="setting-label">计划时间</span>
          {#if schedDate}
            <m3e-button variant="text" size="extra-small" onclick={clearSchedule}>清除计划</m3e-button>
          {/if}
        </div>
        <m3e-chip-set>
          {#each presets as p (p.ymd)}
            <m3e-assist-chip
              onclick={() => {
                schedDate = p.ymd;
                if (!dueDate) clearDueFlag = false;
              }}
            >
              {p.label}
            </m3e-assist-chip>
          {/each}
          {#each durations as min (min)}
            <m3e-assist-chip onclick={() => applyDuration(min)}>
              +{formatDurationLabel(min)}
            </m3e-assist-chip>
          {/each}
        </m3e-chip-set>
        <div class="time-grid-3">
          <label class="field-group">
            <span>日期</span>
            <input
              class="native-input"
              type="date"
              bind:value={schedDate}
              onchange={() => {
                if (schedDate && !dueDate) clearDueFlag = false;
              }}
            />
          </label>
          <label class="field-group">
            <span>开始（可选）</span>
            <input class="native-input" type="time" bind:value={schedStart} disabled={!schedDate} />
          </label>
          <label class="field-group">
            <span>结束（可选）</span>
            <input class="native-input" type="time" bind:value={schedEnd} disabled={!schedDate || !schedStart} />
          </label>
        </div>
      </div>

      <!-- Due Time -->
      <div class="detail-section">
        <div class="detail-section-head">
          <span class="setting-label">截止时间</span>
          {#if dueDate || previewDue}
            <m3e-button variant="text" size="extra-small" aria-label="清除截止时间" onclick={clearDue}>
              清除 ×
            </m3e-button>
          {/if}
        </div>
        {#if !dueDate && schedDate && !clearDueFlag}
          <span class="setting-desc">默认沿用计划时间（{schedEnd ? `${schedDate} ${schedEnd}` : schedStart ? `${schedDate} ${schedStart}` : schedDate}）；点「清除 ×」可设为无截止且不动计划时间。</span>
        {:else if !dueDate && schedDate && clearDueFlag}
          <span class="setting-desc">
            已设为无截止（计划时间保留）。
            <m3e-button variant="text" size="extra-small" onclick={() => (clearDueFlag = false)}>
              恢复沿用计划
            </m3e-button>
          </span>
        {/if}
        <div class="time-grid-3">
          <label class="field-group">
            <span>截止日期</span>
            <input
              class="native-input"
              type="date"
              bind:value={dueDate}
              onchange={() => {
                if (dueDate) clearDueFlag = false;
              }}
            />
          </label>
          <label class="field-group">
            <span>时刻（可选）</span>
            <input class="native-input" type="time" bind:value={dueTime} disabled={!dueDate} />
          </label>
          <label class="field-group">
            <span>纯日期提醒时刻</span>
            <input
              class="native-input"
              type="time"
              bind:value={reminderTime}
              placeholder={store.createDefaults.defaultDateReminderTime ?? ''}
            />
          </label>
        </div>
      </div>

      {#if store.android.isNative}
        <div class="setting-row">
          <div class="setting-copy">
            <span class="setting-label">推送到设备日历</span>
            <span class="setting-desc">
              {schedDate
                ? '已设计划时间，开启系统日历写入时会自动单向推送。'
                : '仅设截止时间时，开启此项也会单向推送到系统日历。'}
            </span>
          </div>
          <m3e-switch
            checked={syncToDeviceCalendar}
            aria-label="推送到设备日历"
            onchange={(e: Event) => {
              const el = e.currentTarget as HTMLElement & { checked?: boolean };
              syncToDeviceCalendar = Boolean(el.checked);
            }}
          ></m3e-switch>
        </div>
      {/if}

      <m3e-divider></m3e-divider>

      <!-- Recurrence -->
      <div class="detail-section">
        <div class="detail-section-head">
          <span class="setting-label">重复</span>
          <m3e-switch
            checked={recEnabled}
            aria-label="启用重复"
            onchange={(e: Event) => {
              const el = e.currentTarget as HTMLElement & { checked?: boolean };
              recEnabled = Boolean(el.checked);
            }}
          ></m3e-switch>
        </div>

        {#if recEnabled}
          <div class="time-grid-2">
            <label class="field-group">
              <span>周期</span>
              <select class="native-input" bind:value={recFreq}>
                <option value="daily">每天</option>
                <option value="weekly">每周</option>
                <option value="monthly">每月</option>
                <option value="interval_days">自定义天数</option>
              </select>
            </label>
            <label class="field-group">
              <span>间隔</span>
              <input class="native-input" type="number" min="1" max="365" bind:value={recInterval} />
            </label>
          </div>

          {#if recFreq === 'weekly'}
            <div class="field-group">
              <span>重复星期</span>
              <m3e-filter-chip-set multi>
                {#each WEEKDAYS as wd (wd.value)}
                  <m3e-filter-chip
                    value={String(wd.value)}
                    selected={recWeekdays.includes(wd.value)}
                    onclick={() => toggleWeekday(wd.value)}
                  >
                    {wd.label}
                  </m3e-filter-chip>
                {/each}
              </m3e-filter-chip-set>
            </div>
          {/if}

          <label class="field-group">
            <span>推进方式</span>
            <select class="native-input" bind:value={recBasis}>
              <option value="scheduled">按原计划 / 截止日推进</option>
              <option value="completion">按完成日顺延</option>
            </select>
          </label>

          <div class="setting-row">
            <span class="setting-desc">重复时重置子项为未完成</span>
            <m3e-switch
              checked={recResetChildren}
              aria-label="重复时重置子项为未完成"
              onchange={(e: Event) => {
                const el = e.currentTarget as HTMLElement & { checked?: boolean };
                recResetChildren = Boolean(el.checked);
              }}
            ></m3e-switch>
          </div>

          {#if task.recurrence}
            <div>
              <m3e-button
                variant="outlined"
                size="extra-small"
                onclick={() => {
                  store.toggleDone(task.id, { stopRecurrence: true });
                  store.detailTaskId = null;
                }}
              >
                <Icon slot="icon" name="stopCircle" size={16} />
                停止重复并完成
              </m3e-button>
            </div>
          {/if}
        {/if}
      </div>

      <m3e-divider></m3e-divider>

      <!-- Markdown Note -->
      <div class="detail-section">
        <div class="detail-section-head">
          <span class="setting-label">备注（Markdown）</span>
          <m3e-segmented-button aria-label="备注视图模式">
            <m3e-button-segment value="edit" checked={noteMode === 'edit'} onclick={() => (noteMode = 'edit')}>
              编辑
            </m3e-button-segment>
            <m3e-button-segment value="preview" checked={noteMode === 'preview'} onclick={() => (noteMode = 'preview')}>
              预览
            </m3e-button-segment>
            <m3e-button-segment value="split" checked={noteMode === 'split'} onclick={() => (noteMode = 'split')}>
              分栏
            </m3e-button-segment>
          </m3e-segmented-button>
        </div>

        <div class="note-editor-grid" class:split={noteMode === 'split'}>
          {#if noteMode === 'edit' || noteMode === 'split'}
            <textarea
              class="native-input note-textarea"
              bind:value={noteDraft}
              rows="5"
              placeholder="支持标题、列表、复选框、引用、代码块与安全链接（https/http/mailto）…"
              aria-label="Markdown 备注"
            ></textarea>
          {/if}
          {#if noteMode === 'preview' || noteMode === 'split'}
            <div class="note-preview-pane">
              <MarkdownView source={noteDraft} />
            </div>
          {/if}
        </div>
      </div>
    </div>
  {/if}
  <div slot="actions">
    {#if aiController.enabled && task}
      <m3e-button
        class="ai-detail-action"
        variant="tonal"
        onclick={() => {
          const id = task.id;
          store.detailTaskId = null;
          aiController.openDialog('capture-breakdown', { targetTaskId: id });
        }}
      >
        <Icon slot="icon" name="autoAwesome" size={18} />
        AI 拆解子项
      </m3e-button>
    {/if}
    <m3e-button variant="text" onclick={() => (store.detailTaskId = null)}>取消</m3e-button>
    <m3e-button variant="filled" disabled={!titleDraft.trim()} onclick={save}>保存</m3e-button>
  </div>
</m3e-dialog>
