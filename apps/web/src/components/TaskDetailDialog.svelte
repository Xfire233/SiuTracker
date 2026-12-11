<script lang="ts">
  import {
    CN_HOLIDAY_YEARS,
    addDaysYmd,
    addMinutesToLocalIso,
    combineDateAndTime,
    diffDaysYmd,
    extractTimeHm,
    formatRecurrenceLabel,
    getLunarDateParts,
    isTaskClosed,
    normalizeReminderOffsets,
    parseYmd,
    type MonthDayNth,
    type RecurrenceBasis,
    type RecurrenceFreq,
    type RecurrenceHolidayMode,
    type RecurrenceRule,
  } from '@siutracker/core';
  import { formatDueLabel, formatDurationLabel, getQuickDatePresets } from '../lib/dateFormat';
  import { EFFECTIVE_PRIORITY_META } from '../lib/priorityMeta';
  import { store } from '../lib/store.svelte';
  import { aiController } from '../lib/aiController.svelte';
  import Icon from './Icon.svelte';
  import MarkdownView from './MarkdownView.svelte';

  const ICON_COLOR_PRESETS = [
    { label: '灰色', color: '#6B7280' },
    { label: '红色', color: '#C04F55' },
    { label: '橙色', color: '#B2672D' },
    { label: '绿色', color: '#27816D' },
    { label: '蓝色', color: '#3E74C1' },
    { label: '紫色', color: '#8362B7' },
  ] as const;

  const WEEKDAYS: readonly { value: number; label: string }[] = [
    { value: 1, label: '一' },
    { value: 2, label: '二' },
    { value: 3, label: '三' },
    { value: 4, label: '四' },
    { value: 5, label: '五' },
    { value: 6, label: '六' },
    { value: 0, label: '日' },
  ];

  const REMINDER_OFFSET_PRESETS: readonly { minutes: number; label: string }[] = [
    { minutes: 0, label: '准点' },
    { minutes: 10, label: '提前 10 分钟' },
    { minutes: 15, label: '提前 15 分钟' },
    { minutes: 30, label: '提前 30 分钟' },
    { minutes: 60, label: '提前 1 小时' },
    { minutes: 1440, label: '提前 1 天' },
  ];
  const PRESET_OFFSET_MINUTES = [0, 10, 15, 30, 60, 1440];

  const LUNAR_MONTH_OPTIONS = [
    '正月',
    '二月',
    '三月',
    '四月',
    '五月',
    '六月',
    '七月',
    '八月',
    '九月',
    '十月',
    '冬月',
    '腊月',
  ] as const;
  const LUNAR_DIGITS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'] as const;
  const MONTH_NTH_WEEKS: readonly { value: MonthDayNth['week']; label: string }[] = [
    { value: 1, label: '第 1 个' },
    { value: 2, label: '第 2 个' },
    { value: 3, label: '第 3 个' },
    { value: 4, label: '第 4 个' },
    { value: -1, label: '最后一个' },
  ];

  function formatLunarDayOption(day: number): string {
    if (day <= 10) return `初${LUNAR_DIGITS[day - 1]!}`;
    if (day < 20) return `十${LUNAR_DIGITS[day - 11]!}`;
    if (day === 20) return '二十';
    if (day < 30) return `廿${LUNAR_DIGITS[day - 21]!}`;
    return '三十';
  }

  function formatOffsetChipLabel(minutes: number): string {
    const preset = REMINDER_OFFSET_PRESETS.find((p) => p.minutes === minutes);
    if (preset) return preset.label;
    if (minutes <= 0) return '准点';
    if (minutes < 60) return `提前 ${minutes} 分钟`;
    if (minutes % 1440 === 0) return `提前 ${minutes / 1440} 天`;
    if (minutes % 60 === 0) return `提前 ${minutes / 60} 小时`;
    return `提前 ${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
  }

  function uniqueValidWeekdays(raw: readonly number[] | undefined): number[] {
    const out: number[] = [];
    for (const d of raw ?? []) {
      if (Number.isInteger(d) && d >= 0 && d <= 6 && !out.includes(d)) {
        out.push(d);
      }
    }
    return out;
  }

  function uniqueValidYmds(raw: readonly string[] | undefined): string[] {
    const out: string[] = [];
    for (const d of raw ?? []) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && !out.includes(d)) {
        out.push(d);
      }
    }
    return out.sort();
  }

  let task = $derived(
    store.detailTaskId && store.state.tasks[store.detailTaskId]?.deletedAt === null
      ? store.state.tasks[store.detailTaskId]!
      : null,
  );

  let hasLiveChildren = $derived(
    task ? Object.values(store.state.tasks).some((t) => t.deletedAt === null && t.parentId === task.id) : false,
  );

  let loadedTaskId = $state<string | null>(null);
  let titleDraft = $state('');
  let noteDraft = $state('');
  let notePreview = $state(false);
  let iconColorDraft = $state<string | null>(null);
  let nonCompletableDraft = $state(false);
  let isListDraft = $state(false);

  let schedDate = $state('');
  let schedStart = $state('');
  let schedEnd = $state('');
  let schedEndDayOffset = $state(0);
  let schedEndDate = $derived(schedDate && schedEndDayOffset ? addDaysYmd(schedDate, schedEndDayOffset) : schedDate);
  let invalidScheduleEnd = $derived(Boolean(
    schedDate &&
      (schedEndDayOffset < 0 || (schedStart && schedEnd && schedEndDayOffset === 0 && schedEnd <= schedStart)),
  ));
  let dueDate = $state('');
  let dueTime = $state('');
  let clearDueFlag = $state(false);
  let reminderTime = $state('');
  let reminderOffsetsDraft = $state<number[]>([]);
  let syncToDeviceCalendar = $state(false);

  let recEnabled = $state(false);
  let recFreq = $state<RecurrenceFreq>('daily');
  let recInterval = $state(1);
  let recWeekdays = $state<number[]>([]);
  let recAnchorDay = $state<number | undefined>(undefined);
  let recCalendar = $state<'gregorian' | 'lunar'>('gregorian');
  let recLunarMonth = $state(1);
  let recLunarDay = $state(1);
  let recLunarLeap = $state(false);
  let hasInitLunar = $state(false);
  let recMonthlyMode = $state<'day' | 'nth'>('day');
  let recMonthNthWeek = $state<MonthDayNth['week']>(1);
  let recMonthNthWeekday = $state(1);
  let recHolidayMode = $state<RecurrenceHolidayMode>('none');
  let recEndDate = $state('');
  let recMaxCount = $state('');
  let recBasis = $state<RecurrenceBasis>('scheduled');
  let recResetChildren = $state(false);
  let recSkipWeekdays = $state<number[]>([]);
  let recSkipDates = $state<string[]>([]);
  let skipDateInput = $state('');

  $effect(() => {
    const nextId = task ? task.id : null;
    if (nextId === loadedTaskId) return;
    loadedTaskId = nextId;
    if (!task) return;
    titleDraft = task.title;
    noteDraft = task.note;
    notePreview = false;
    iconColorDraft = task.iconColor ?? null;
    const hasKids = Object.values(store.state.tasks).some((t) => t.deletedAt === null && t.parentId === task.id);
    nonCompletableDraft = Boolean(task.nonCompletable);
    isListDraft = Boolean(task.isList || task.nonCompletable || hasKids);
    schedDate = task.scheduledAt ? task.scheduledAt.slice(0, 10) : '';
    schedStart = extractTimeHm(task.scheduledAt, task.scheduledHasTime) ?? '';
    schedEnd = extractTimeHm(task.scheduledEndAt, task.scheduledHasTime) ?? '';
    schedEndDayOffset = task.scheduledEndAt && schedDate
      ? diffDaysYmd(schedDate, task.scheduledEndAt.slice(0, 10))
      : 0;
    dueDate = task.dueAt ? task.dueAt.slice(0, 10) : '';
    dueTime = extractTimeHm(task.dueAt, task.dueHasTime) ?? '';
    clearDueFlag = Boolean(task.clearDue);
    reminderTime = task.reminderTime ?? '';
    reminderOffsetsDraft = normalizeReminderOffsets(task.reminderOffsets);
    syncToDeviceCalendar = Boolean(task.syncToDeviceCalendar);

    if (task.recurrence) {
      recEnabled = true;
      recFreq = task.recurrence.freq;
      recInterval = task.recurrence.interval;
      recWeekdays = task.recurrence.weekdays ? [...task.recurrence.weekdays] : [];
      recAnchorDay = task.recurrence.anchorDay;
      recCalendar = task.recurrence.calendar === 'lunar' ? 'lunar' : 'gregorian';
      const fallbackLunar = getLunarDateParts(schedDate || dueDate || store.todayYmd);
      recLunarMonth = task.recurrence.lunarMonth ?? fallbackLunar?.month ?? 1;
      recLunarDay = task.recurrence.lunarDay ?? fallbackLunar?.day ?? 1;
      recLunarLeap = Boolean(task.recurrence.lunarLeap);
      hasInitLunar = recCalendar === 'lunar';
      if (task.recurrence.monthDayNth) {
        recMonthlyMode = 'nth';
        recMonthNthWeek = task.recurrence.monthDayNth.week;
        recMonthNthWeekday = task.recurrence.monthDayNth.weekday;
      } else {
        recMonthlyMode = 'day';
        recMonthNthWeek = 1;
        recMonthNthWeekday = 1;
      }
      recHolidayMode = task.recurrence.holidayMode ?? 'none';
      recEndDate = task.recurrence.endDate ?? '';
      recMaxCount = task.recurrence.maxCount !== undefined ? String(task.recurrence.maxCount) : '';
      recBasis = task.recurrence.basis;
      recResetChildren = task.recurrence.resetChildrenOnRepeat;
      const rawSkipWeekdays = uniqueValidWeekdays(task.recurrence.skipWeekdays);
      recSkipWeekdays = rawSkipWeekdays.length >= 7 ? [] : rawSkipWeekdays;
      recSkipDates = uniqueValidYmds(task.recurrence.skipDates);
      skipDateInput = '';
    } else {
      recEnabled = false;
      recFreq = 'daily';
      recInterval = 1;
      recWeekdays = [];
      recAnchorDay = undefined;
      recCalendar = 'gregorian';
      recLunarMonth = 1;
      recLunarDay = 1;
      recLunarLeap = false;
      hasInitLunar = false;
      recMonthlyMode = 'day';
      recMonthNthWeek = 1;
      recMonthNthWeekday = 1;
      recHolidayMode = 'none';
      recEndDate = '';
      recMaxCount = '';
      recBasis = 'scheduled';
      recResetChildren = false;
      recSkipWeekdays = [];
      recSkipDates = [];
      skipDateInput = '';
    }
  });

  let presets = $derived(getQuickDatePresets(store.todayYmd, store.createDefaults.quickDateDays));
  let durations = $derived(store.createDefaults.quickDurationsMin);
  let hasCustomOffsets = $derived(
    reminderOffsetsDraft.length > 0 && !(reminderOffsetsDraft.length === 1 && reminderOffsetsDraft[0] === 0),
  );
  let extraOffsets = $derived(reminderOffsetsDraft.filter((m) => !PRESET_OFFSET_MINUTES.includes(m)));
  let hasAdvancedTime = $derived(
    Boolean(
      schedStart ||
        schedEnd ||
        schedEndDayOffset ||
        dueTime ||
        reminderTime ||
        hasCustomOffsets ||
        (store.android.isNative && syncToDeviceCalendar),
    ),
  );
  let effectiveCalendar = $derived<'gregorian' | 'lunar'>(
    recFreq === 'yearly' || recFreq === 'monthly' ? recCalendar : 'gregorian',
  );

  function isOffsetSelected(minutes: number): boolean {
    if (reminderOffsetsDraft.length === 0) return minutes === 0;
    return reminderOffsetsDraft.includes(minutes);
  }

  function toggleReminderOffset(minutes: number): void {
    if (reminderOffsetsDraft.includes(minutes)) {
      reminderOffsetsDraft = reminderOffsetsDraft.filter((m) => m !== minutes);
      return;
    }
    if (reminderOffsetsDraft.length >= 6) return;
    reminderOffsetsDraft = [...reminderOffsetsDraft, minutes].sort((a, b) => a - b);
  }

  function setRecCalendar(next: 'gregorian' | 'lunar'): void {
    if (next === recCalendar) return;
    recCalendar = next;
    if (next === 'lunar' && !hasInitLunar) {
      const parts = getLunarDateParts(schedDate || dueDate || store.todayYmd);
      if (parts) {
        recLunarMonth = parts.month;
        recLunarDay = parts.day;
        recLunarLeap = parts.isLeap;
      }
      hasInitLunar = true;
    }
  }

  function applyDuration(minutes: number): void {
    const baseDate = schedDate || store.todayYmd;
    const baseStart = schedStart || '09:00';
    schedDate = baseDate;
    schedStart = baseStart;
    const endIso = addMinutesToLocalIso(`${baseDate}T${baseStart}`, minutes);
    schedEnd = endIso.slice(11, 16);
    schedEndDayOffset = diffDaysYmd(baseDate, endIso.slice(0, 10));
  }

  function clearSchedule(): void {
    schedDate = '';
    schedStart = '';
    schedEnd = '';
    schedEndDayOffset = 0;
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

  function toggleSkipWeekday(day: number): void {
    if (recSkipWeekdays.includes(day)) {
      recSkipWeekdays = recSkipWeekdays.filter((d) => d !== day);
    } else if (recSkipWeekdays.length < 6) {
      recSkipWeekdays = [...recSkipWeekdays, day];
    }
  }

  function addSkipDate(): void {
    const ymd = skipDateInput.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd) || !parseYmd(ymd)) return;
    if (!recSkipDates.includes(ymd)) {
      recSkipDates = [...recSkipDates, ymd].sort();
    }
    skipDateInput = '';
  }

  function removeSkipDate(ymd: string): void {
    recSkipDates = recSkipDates.filter((d) => d !== ymd);
  }

  function buildRecurrenceRule(): RecurrenceRule {
    const baseForAnchor = schedDate || dueDate || store.todayYmd;
    const parsedAnchor = parseYmd(baseForAnchor)?.day;
    const interval = Math.max(1, Math.min(365, Math.floor(Number(recInterval) || 1)));
    const isLunar = (recFreq === 'yearly' || recFreq === 'monthly') && effectiveCalendar === 'lunar';
    const rawMax = Number(recMaxCount);
    const maxCount =
      recMaxCount.trim() !== '' && Number.isFinite(rawMax) && rawMax >= 1
        ? Math.max(1, Math.min(999, Math.trunc(rawMax)))
        : undefined;
    const trimmedEndDate = recEndDate.trim();
    const endDate =
      /^\d{4}-\d{2}-\d{2}$/.test(trimmedEndDate) && parseYmd(trimmedEndDate) ? trimmedEndDate : undefined;
    const preserveCompleted =
      task?.recurrence?.completedCount !== undefined &&
      task.recurrence.completedCount > 0 &&
      task.recurrence.freq === recFreq &&
      task.recurrence.interval === interval &&
      (task.recurrence.calendar ?? 'gregorian') === effectiveCalendar
        ? task.recurrence.completedCount
        : undefined;

    return {
      freq: recFreq,
      interval,
      ...(recFreq === 'weekly' && recWeekdays.length > 0 ? { weekdays: [...recWeekdays] } : {}),
      ...(recFreq === 'monthly' && !isLunar && recMonthlyMode === 'nth'
        ? { monthDayNth: { week: recMonthNthWeek, weekday: recMonthNthWeekday } }
        : {}),
      ...(((recFreq === 'monthly' && recMonthlyMode === 'day') || recFreq === 'yearly') && !isLunar
        ? { anchorDay: recAnchorDay ?? parsedAnchor }
        : {}),
      ...(isLunar
        ? {
            calendar: 'lunar' as const,
            lunarDay: recLunarDay,
            ...(recFreq === 'yearly' ? { lunarMonth: recLunarMonth } : {}),
            ...(recFreq === 'yearly' && recLunarLeap ? { lunarLeap: true } : {}),
          }
        : {}),
      ...(!isLunar && recFreq !== 'yearly' && recHolidayMode !== 'none'
        ? { holidayMode: recHolidayMode }
        : {}),
      ...(endDate ? { endDate } : {}),
      ...(maxCount !== undefined ? { maxCount } : {}),
      ...(preserveCompleted !== undefined ? { completedCount: preserveCompleted } : {}),
      basis: recBasis,
      resetChildrenOnRepeat: recResetChildren,
      ...(recFreq !== 'weekly' && recSkipWeekdays.length > 0 ? { skipWeekdays: [...recSkipWeekdays] } : {}),
      ...(recSkipDates.length > 0 ? { skipDates: [...recSkipDates] } : {}),
    };
  }

  let recSummaryLabel = $derived(recEnabled ? formatRecurrenceLabel(buildRecurrenceRule()) : '');

  function save(): void {
    if (!task) return;
    const trimmed = titleDraft.trim();
    if (!trimmed) return;

    const nextNonCompletable = isListDraft ? nonCompletableDraft : false;

    if (nextNonCompletable) {
      store.patchTask(
        task.id,
        {
          title: trimmed,
          note: noteDraft,
          iconColor: iconColorDraft,
          isList: isListDraft,
          nonCompletable: true,
          scheduledAt: null,
          scheduledEndAt: null,
          scheduledHasTime: false,
          dueAt: null,
          dueHasTime: false,
          clearDue: false,
          recurrence: null,
          reminderTime: null,
          reminderOffsets: [],
          syncToDeviceCalendar: false,
        },
        `更新「${trimmed}」`,
      );
      store.detailTaskId = null;
      return;
    }

    if (invalidScheduleEnd) return;

    const scheduledHasTime = Boolean(schedDate && schedStart);
    const scheduledAt = schedDate ? combineDateAndTime(schedDate, scheduledHasTime ? schedStart : null) : null;
    const scheduledEndAt = !schedDate
      ? null
      : scheduledHasTime
        ? (schedEnd ? combineDateAndTime(schedEndDate, schedEnd) : null)
        : (schedEndDayOffset > 0 ? schedEndDate : null);

    const dueHasTime = Boolean(dueDate && dueTime);
    const dueAt = dueDate ? combineDateAndTime(dueDate, dueHasTime ? dueTime : null) : null;

    const recurrence = recEnabled ? buildRecurrenceRule() : null;
    const nextReminderOffsets =
      reminderOffsetsDraft.length === 1 && reminderOffsetsDraft[0] === 0 ? [] : [...reminderOffsetsDraft];

    store.patchTask(
      task.id,
      {
        title: trimmed,
        note: noteDraft,
        iconColor: iconColorDraft,
        isList: isListDraft,
        nonCompletable: nextNonCompletable,
        scheduledAt,
        scheduledEndAt,
        scheduledHasTime,
        dueAt,
        dueHasTime,
        clearDue: dueAt !== null ? false : clearDueFlag,
        recurrence,
        reminderTime: reminderTime.trim() || null,
        reminderOffsets: nextReminderOffsets,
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
  <span slot="header">{nonCompletableDraft ? '持久清单设置' : isListDraft ? '清单详情' : '待办详情'}</span>
  {#if task}
    <div class="detail-body">
      <input
        type="text"
        class="bare-input detail-title-input"
        bind:value={titleDraft}
        placeholder={isListDraft ? '清单名称' : '待办标题'}
        aria-label={isListDraft ? '清单名称' : '待办标题'}
      />

      {#if task.status === 'abandoned'}
        <div>
          <span class="meta-pill abandoned-pill">
            <Icon name="stopCircle" size={12} />
            已标为不再做
          </span>
        </div>
      {/if}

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
            ? '优先级：跟随上级'
            : task.priority === 'none'
              ? '优先级：无（不随上级）'
              : `优先级：${EFFECTIVE_PRIORITY_META[task.priority].label}`}
        </m3e-assist-chip>

        <m3e-assist-chip onclick={() => (store.tagDialogTaskId = task.id)}>
          <Icon slot="icon" name="label" size={16} />
          {task.tagIds.length > 0 ? `标签 (${task.tagIds.length})` : '标签'}
        </m3e-assist-chip>
      </m3e-chip-set>

      <m3e-divider></m3e-divider>

      <div class="detail-section" role="group" aria-label="图标颜色">
        <div class="detail-section-head">
          <span class="icon-color-heading">
            <span class="icon-color-preview" style:color={iconColorDraft ?? undefined}>
              <Icon name={isListDraft ? 'folder' : 'notes'} size={22} />
            </span>
            <span class="setting-label">图标颜色</span>
          </span>
          <m3e-button variant="text" size="small" disabled={iconColorDraft === null} onclick={() => (iconColorDraft = null)}>
            使用默认色
          </m3e-button>
        </div>
        <div class="icon-color-presets">
          {#each ICON_COLOR_PRESETS as preset (preset.color)}
            <m3e-icon-button
              variant={iconColorDraft === preset.color ? 'tonal' : 'standard'}
              size="medium"
              aria-label={preset.label}
              title={preset.label}
              aria-pressed={iconColorDraft === preset.color}
              onclick={() => (iconColorDraft = preset.color)}
            >
              <span
                class="icon-color-swatch"
                class:is-selected={iconColorDraft === preset.color}
                style:background-color={preset.color}
                aria-hidden="true"
              ></span>
            </m3e-icon-button>
          {/each}
        </div>
        <label class="custom-icon-color">
          <input
            type="color"
            class="native-input"
            value={iconColorDraft ?? ICON_COLOR_PRESETS[0].color}
            onchange={(e) => (iconColorDraft = e.currentTarget.value.toUpperCase())}
          />
          <span>自定义颜色</span>
        </label>
      </div>

      <m3e-divider></m3e-divider>

      {#if task.status !== 'done'}
        <div class="setting-row">
          <div class="setting-copy">
            <span class="setting-label">设为清单</span>
            <span class="setting-desc">
              {hasLiveChildren
                ? '请先移走或删除子项后再取消清单'
                : '开启后可添加子项，并出现在「移到清单」列表中'}
            </span>
          </div>
          <m3e-switch
            checked={isListDraft}
            disabled={hasLiveChildren}
            aria-label="设为清单"
            onchange={(e: Event) => {
              const el = e.currentTarget as HTMLElement & { checked?: boolean };
              const next = Boolean(el.checked);
              if (!next && hasLiveChildren) {
                el.checked = true;
                return;
              }
              isListDraft = next;
              if (!next) nonCompletableDraft = false;
            }}
          ></m3e-switch>
        </div>

        {#if isListDraft}
          <div class="detail-sub-toggle">
            <div class="setting-row">
              <div class="setting-copy">
                <span class="setting-label">持久清单（不允许完成）</span>
                <span class="setting-desc">隐藏复选框、日期与重复，适合长期分组</span>
              </div>
              <m3e-switch
                checked={nonCompletableDraft}
                aria-label="持久清单（不允许完成）"
                onchange={(e: Event) => {
                  const el = e.currentTarget as HTMLElement & { checked?: boolean };
                  const next = Boolean(el.checked);
                  nonCompletableDraft = next;
                  if (next) isListDraft = true;
                }}
              ></m3e-switch>
            </div>
          </div>
        {/if}
      {/if}

      {#if !nonCompletableDraft}
        <!-- Core Dates -->
        <div class="detail-section">
          <div class="detail-section-head">
            <span class="setting-label">时间</span>
          </div>
          <m3e-chip-set>
            {#each presets as p (p.ymd)}
              <m3e-assist-chip
                onclick={() => (schedDate = p.ymd)}
              >
                {p.label}
              </m3e-assist-chip>
            {/each}
          </m3e-chip-set>
          <div class="time-grid-2">
            <div class="field-group">
              <div class="detail-field-head">
                <label for="detail-sched-date">计划日期</label>
                {#if schedDate}
                  <button type="button" class="inline-clear-link" onclick={clearSchedule}>清除</button>
                {/if}
              </div>
              <input
                id="detail-sched-date"
                class="native-input"
                type="date"
                value={schedDate}
                oninput={(e) => {
                  if (e.currentTarget.value) schedDate = e.currentTarget.value;
                  else clearSchedule();
                }}
              />
            </div>
            <div class="field-group">
              <div class="detail-field-head">
                <label for="detail-due-date">截止日期</label>
                {#if dueDate || (schedDate && !clearDueFlag)}
                  <button type="button" class="inline-clear-link" onclick={clearDue}>清除</button>
                {/if}
              </div>
              <input
                id="detail-due-date"
                class="native-input"
                type="date"
                value={dueDate}
                oninput={(e) => {
                  if (e.currentTarget.value) {
                    dueDate = e.currentTarget.value;
                    clearDueFlag = false;
                  } else {
                    clearDue();
                  }
                }}
              />
            </div>
          </div>
          {#if !dueDate && schedDate}
            <span class="setting-desc">
              {#if !clearDueFlag}
                未单独设截止日期时，默认沿用计划日期。
              {:else}
                已设为无截止（保留计划日期）。
                <button type="button" class="inline-clear-link" onclick={() => (clearDueFlag = false)}>
                  恢复沿用
                </button>
              {/if}
            </span>
          {/if}

          {#if !isTaskClosed(task.status) && (schedDate || dueDate || task.snoozedUntil)}
            <div class="snooze-row">
              {#if task.snoozedUntil}
                <span class="meta-pill">
                  <Icon name="schedule" size={12} />
                  已推迟至 {formatDueLabel({ value: task.snoozedUntil, hasTime: true, fromSchedule: false }, store.todayYmd)}
                </span>
                <m3e-button
                  variant="text"
                  size="extra-small"
                  onclick={() => store.patchTask(task.id, { snoozedUntil: null }, '取消推迟提醒')}
                >
                  取消推迟
                </m3e-button>
              {/if}
              <m3e-button variant="outlined" size="extra-small" onclick={() => store.snoozeTask(task.id, '15m')}>
                推迟 15 分
              </m3e-button>
              <m3e-button variant="outlined" size="extra-small" onclick={() => store.snoozeTask(task.id, '1h')}>
                推迟 1 小时
              </m3e-button>
              <m3e-button variant="outlined" size="extra-small" onclick={() => store.snoozeTask(task.id, 'tomorrow')}>
                明天 9:00
              </m3e-button>
            </div>
          {/if}
        </div>

        <!-- Collapsible specific time & reminders -->
        <details class="detail-disclosure" open={hasAdvancedTime}>
          <summary>{store.android.isNative ? '具体时刻、提醒与日历' : '具体时刻与提醒'}</summary>
          <div class="detail-disclosure-body">
            <m3e-chip-set>
              {#each durations as min (min)}
                <m3e-assist-chip onclick={() => applyDuration(min)}>
                  +{formatDurationLabel(min)}
                </m3e-assist-chip>
              {/each}
            </m3e-chip-set>
            <div class="time-grid-2">
              <label class="field-group">
                <span>开始</span>
                <input class="native-input" type="time" bind:value={schedStart} disabled={!schedDate} />
              </label>
              <label class="field-group">
                <span>结束</span>
                <input
                  class="native-input"
                  type="time"
                  value={schedEnd}
                  disabled={!schedDate || !schedStart}
                  oninput={(e) => {
                    schedEnd = e.currentTarget.value;
                    if (!schedEnd) schedEndDayOffset = 0;
                  }}
                />
              </label>
              {#if schedDate && ((schedStart && schedEnd) || schedEndDayOffset !== 0)}
                <label class="field-group">
                  <span>结束日期</span>
                  <input
                    class="native-input"
                    type="date"
                    min={schedDate}
                    value={schedEndDate}
                    oninput={(e) => (schedEndDayOffset = e.currentTarget.value
                      ? diffDaysYmd(schedDate, e.currentTarget.value)
                      : 0)}
                  />
                </label>
              {/if}
              <label class="field-group">
                <span>截止时刻</span>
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
            {#if invalidScheduleEnd}
              <span class="schedule-range-error" role="status">结束时间必须晚于开始时间。</span>
            {/if}

            {#if !isTaskClosed(task.status)}
              <div class="field-group">
                <span>提前提醒</span>
                <m3e-filter-chip-set multi class="offset-chip-row" aria-label="提前提醒">
                  {#each REMINDER_OFFSET_PRESETS as preset (preset.minutes)}
                    <m3e-filter-chip
                      value={String(preset.minutes)}
                      selected={isOffsetSelected(preset.minutes)}
                      onbeforeinput={(e: Event) => e.preventDefault()}
                      onclick={() => toggleReminderOffset(preset.minutes)}
                    >
                      {preset.label}
                    </m3e-filter-chip>
                  {/each}
                  {#each extraOffsets as extra (extra)}
                    <m3e-filter-chip
                      value={String(extra)}
                      selected={true}
                      onbeforeinput={(e: Event) => e.preventDefault()}
                      onclick={() => toggleReminderOffset(extra)}
                    >
                      {formatOffsetChipLabel(extra)}
                    </m3e-filter-chip>
                  {/each}
                </m3e-filter-chip-set>
              </div>
            {/if}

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
          </div>
        </details>

        <!-- Collapsible recurrence (hidden for inbox tasks) -->
        {#if task.status !== 'inbox'}
          <details class="detail-disclosure" open={recEnabled}>
            <summary>
              <span>重复</span>
              {#if recEnabled}
                <span class="detail-disclosure-tag">{recSummaryLabel}</span>
              {/if}
            </summary>
            <div class="detail-disclosure-body">
              <div class="setting-row">
                <span class="setting-label">启用重复</span>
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
                      <option value="yearly">每年</option>
                      <option value="interval_days">每隔几天</option>
                    </select>
                  </label>
                  <label class="field-group">
                    <span>间隔</span>
                    <input class="native-input" type="number" min="1" max="365" bind:value={recInterval} />
                  </label>
                </div>

                {#if recFreq === 'yearly' || recFreq === 'monthly'}
                  <div class="field-group">
                    <span>历法</span>
                    <m3e-segmented-button aria-label="历法">
                      <m3e-button-segment
                        value="gregorian"
                        checked={recCalendar === 'gregorian'}
                        onclick={() => setRecCalendar('gregorian')}
                      >
                        公历
                      </m3e-button-segment>
                      <m3e-button-segment
                        value="lunar"
                        checked={recCalendar === 'lunar'}
                        onclick={() => setRecCalendar('lunar')}
                      >
                        农历
                      </m3e-button-segment>
                    </m3e-segmented-button>
                  </div>
                {/if}

                {#if (recFreq === 'yearly' || recFreq === 'monthly') && effectiveCalendar === 'lunar'}
                  <div class="time-grid-2">
                    {#if recFreq === 'yearly'}
                      <label class="field-group">
                        <span>农历月份</span>
                        <select class="native-input" bind:value={recLunarMonth}>
                          {#each LUNAR_MONTH_OPTIONS as label, idx (idx)}
                            <option value={idx + 1}>{label}</option>
                          {/each}
                        </select>
                      </label>
                    {/if}
                    <label class="field-group">
                      <span>农历日期</span>
                      <select class="native-input" bind:value={recLunarDay}>
                        {#each Array.from({ length: 30 }, (_, idx) => idx + 1) as dayNum (dayNum)}
                          <option value={dayNum}>{formatLunarDayOption(dayNum)}</option>
                        {/each}
                      </select>
                    </label>
                  </div>
                  {#if recFreq === 'yearly'}
                    <label class="setting-row">
                      <span class="setting-desc">闰月</span>
                      <input type="checkbox" bind:checked={recLunarLeap} />
                    </label>
                  {/if}
                {/if}

                {#if recFreq === 'monthly' && effectiveCalendar === 'gregorian'}
                  <label class="field-group">
                    <span>每月方式</span>
                    <select class="native-input" bind:value={recMonthlyMode}>
                      <option value="day">按日期（每月第几天）</option>
                      <option value="nth">按星期（如每月最后一个周五）</option>
                    </select>
                  </label>
                  {#if recMonthlyMode === 'nth'}
                    <div class="time-grid-2">
                      <label class="field-group">
                        <span>第几个</span>
                        <select class="native-input" bind:value={recMonthNthWeek}>
                          {#each MONTH_NTH_WEEKS as w (w.value)}
                            <option value={w.value}>{w.label}</option>
                          {/each}
                        </select>
                      </label>
                      <label class="field-group">
                        <span>星期</span>
                        <select class="native-input" bind:value={recMonthNthWeekday}>
                          {#each WEEKDAYS as wd (wd.value)}
                            <option value={wd.value}>周{wd.label}</option>
                          {/each}
                        </select>
                      </label>
                    </div>
                  {/if}
                {/if}

                {#if effectiveCalendar === 'gregorian' && recFreq !== 'yearly'}
                  <div class="field-group">
                    <span>节假日规则</span>
                    <select class="native-input" bind:value={recHolidayMode}>
                      <option value="none">不按节假日调整</option>
                      <option value="cn-workday">仅中国法定工作日（含调休补班）</option>
                      <option value="cn-holiday">仅中国法定节假日</option>
                    </select>
                    <span class="detail-hint-note">
                      已内置 {CN_HOLIDAY_YEARS.join('、')} 年国务院放假与调休表；其他年份自动按周一至周五推算。
                    </span>
                  </div>
                {/if}

                {#if recFreq === 'weekly'}
                  <div class="field-group">
                    <div class="detail-section-head">
                      <span>重复星期</span>
                      <div class="section-heading-actions">
                        <m3e-button
                          variant="text"
                          size="extra-small"
                          onclick={() => (recWeekdays = [1, 2, 3, 4, 5])}
                        >
                          工作日
                        </m3e-button>
                        <m3e-button
                          variant="text"
                          size="extra-small"
                          onclick={() => (recWeekdays = [6, 0])}
                        >
                          周末
                        </m3e-button>
                      </div>
                    </div>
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
                {:else}
                  <div class="field-group">
                    <div class="detail-section-head">
                      <span>自定义跳过星期</span>
                      <div class="section-heading-actions">
                        <m3e-button
                          variant="text"
                          size="extra-small"
                          onclick={() => (recSkipWeekdays = [6, 0])}
                        >
                          跳过周末
                        </m3e-button>
                        <m3e-button
                          variant="text"
                          size="extra-small"
                          onclick={() => (recSkipWeekdays = [1, 2, 3, 4, 5])}
                        >
                          跳过工作日
                        </m3e-button>
                        {#if recSkipWeekdays.length > 0}
                          <m3e-button
                            variant="text"
                            size="extra-small"
                            onclick={() => (recSkipWeekdays = [])}
                          >
                            清空
                          </m3e-button>
                        {/if}
                      </div>
                    </div>
                    <m3e-filter-chip-set multi>
                      {#each WEEKDAYS as wd (wd.value)}
                        {@const selected = recSkipWeekdays.includes(wd.value)}
                        <m3e-filter-chip
                          value={String(wd.value)}
                          {selected}
                          disabled={!selected && recSkipWeekdays.length >= 6}
                          onclick={() => toggleSkipWeekday(wd.value)}
                        >
                          {wd.label}
                        </m3e-filter-chip>
                      {/each}
                    </m3e-filter-chip-set>
                  </div>
                {/if}

                <div class="field-group">
                  <span>跳过指定日期（如节假日）</span>
                  <div class="skip-date-picker-row">
                    <input
                      class="native-input"
                      type="date"
                      bind:value={skipDateInput}
                      aria-label="选择要跳过的日期"
                      onkeydown={(e) => {
                        if (e.key === 'Enter' && skipDateInput) {
                          e.preventDefault();
                          addSkipDate();
                        }
                      }}
                    />
                    <m3e-button variant="tonal" size="small" disabled={!skipDateInput} onclick={addSkipDate}>
                      添加
                    </m3e-button>
                  </div>
                  {#if recSkipDates.length > 0}
                    <div class="skip-date-chips">
                      {#each recSkipDates as d (d)}
                        <m3e-assist-chip aria-label={`移除跳过日期 ${d}`} onclick={() => removeSkipDate(d)}>
                          {d} ×
                        </m3e-assist-chip>
                      {/each}
                    </div>
                  {/if}
                </div>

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

                <div class="field-group">
                  <span>结束条件（可选）</span>
                  <div class="detail-inline-grid">
                    <div class="field-group">
                      <div class="detail-field-head">
                        <label for="detail-rec-end-date">结束日期</label>
                        {#if recEndDate}
                          <button type="button" class="inline-clear-link" onclick={() => (recEndDate = '')}>清除</button>
                        {/if}
                      </div>
                      <input id="detail-rec-end-date" class="native-input" type="date" bind:value={recEndDate} />
                    </div>
                    <label class="field-group">
                      <span>最多重复次数</span>
                      <input
                        class="native-input"
                        type="number"
                        min="1"
                        max="999"
                        placeholder="不限"
                        value={recMaxCount}
                        oninput={(e) => {
                          recMaxCount = (e.currentTarget as HTMLInputElement).value;
                        }}
                      />
                    </label>
                  </div>
                  {#if (task.recurrence?.completedCount ?? 0) > 0}
                    <span class="detail-hint-note">已完成 {task.recurrence?.completedCount} 次</span>
                  {/if}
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
          </details>
        {/if}

      {/if}

      <m3e-divider></m3e-divider>

      <!-- Markdown Note -->
      <div class="detail-section">
        <div class="detail-section-head">
          <span class="setting-label">备注</span>
          <m3e-button variant="text" size="extra-small" onclick={() => (notePreview = !notePreview)}>
            {notePreview ? '编辑' : '预览'}
          </m3e-button>
        </div>

        {#if notePreview}
          <div class="note-preview-pane">
            <MarkdownView source={noteDraft} />
          </div>
        {:else}
          <textarea
            class="native-input note-textarea"
            bind:value={noteDraft}
            rows="4"
            placeholder="支持标题、列表、复选框、引用、代码块与安全链接（https/http/mailto）…"
            aria-label="Markdown 备注"
          ></textarea>
        {/if}
      </div>
      <div class="detail-action-grid">
        <m3e-button
          variant="outlined"
          size="extra-small"
          onclick={() => {
            const id = task.id;
            store.detailTaskId = null;
            store.moveDialogTaskId = id;
          }}
        >
          <Icon slot="icon" name="driveFileMove" size={16} />
          移到清单
        </m3e-button>
        {#if !isTaskClosed(task.status)}
          <m3e-button variant="outlined" size="extra-small" onclick={() => store.togglePin(task.id)}>
            <Icon slot="icon" name={task.isPinned ? 'keep' : 'keepOutline'} size={16} />
            {task.isPinned ? '取消置顶' : '置顶'}
          </m3e-button>
          {#if !task.nonCompletable}
            <m3e-button variant="outlined" size="extra-small" onclick={() => store.toggleFocus(task.id)}>
              <Icon slot="icon" name={task.isFocused ? 'star' : 'starOutline'} size={16} />
              {task.isFocused ? '移出今日焦点' : '加入今日焦点'}
            </m3e-button>
          {/if}
        {/if}
        <m3e-button
          variant="outlined"
          size="extra-small"
          onclick={() => (store.saveTemplateTaskId = task.id)}
        >
          <Icon slot="icon" name="layers" size={16} />
          存为模板
        </m3e-button>
        {#if !nonCompletableDraft}
          <m3e-button
            variant="outlined"
            size="extra-small"
            onclick={() => {
              store.setAbandoned(task.id, task.status !== 'abandoned');
              store.detailTaskId = null;
            }}
          >
            <Icon slot="icon" name={task.status === 'abandoned' ? 'restoreFromTrash' : 'stopCircle'} size={16} />
            {task.status === 'abandoned' ? '恢复待办' : '不再做'}
          </m3e-button>
        {/if}
        <m3e-button
          variant="outlined"
          size="extra-small"
          onclick={() => {
            const id = task.id;
            store.detailTaskId = null;
            store.softDelete(id);
          }}
        >
          <Icon slot="icon" name="delete" size={16} />
          移入回收站
        </m3e-button>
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
    <m3e-button variant="filled" disabled={!titleDraft.trim() || (!nonCompletableDraft && invalidScheduleEnd)} onclick={save}>
      保存
    </m3e-button>
  </div>
</m3e-dialog>

<style>
  .detail-action-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .detail-action-grid m3e-button {
    flex: 1 0 max-content;
    max-width: 100%;
    min-height: 48px;
  }

  .icon-color-heading,
  .icon-color-preview,
  .custom-icon-color {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }

  .icon-color-preview {
    color: var(--md-sys-color-on-surface-variant);
  }

  .icon-color-presets {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }

  .icon-color-swatch {
    display: block;
    width: 20px;
    height: 20px;
    border-radius: 50%;
  }

  .icon-color-swatch.is-selected {
    outline: 2px solid var(--md-sys-color-on-surface);
    outline-offset: 2px;
  }

  .custom-icon-color {
    align-self: flex-start;
    cursor: pointer;
  }

  .custom-icon-color input {
    width: 48px;
    height: 48px;
    padding: 8px;
  }

  .schedule-range-error {
    color: var(--md-sys-color-error);
  }
</style>
