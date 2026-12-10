import { formatRrule } from './interop';
import {
  addDaysYmd,
  addMinutesToLocalIso,
  combineDateAndTime,
  diffDaysYmd,
  extractTimeHm,
  resolveDue,
} from './time';
import { isTaskClosed } from './tree';
import type { AppState, Task } from './types';

const DEFAULT_TIMED_DURATION_MIN = 60;
const MIN_TIMED_DURATION_SEC = 300;

export interface CalendarPushItem {
  taskId: string;
  title: string;
  note: string;
  allDay: boolean;
  startYmd: string;
  startTimeHm: string | null;
  /** Exclusive YYYY-MM-DD end date for all-day CalendarContract events. */
  endExclusiveYmd: string;
  /** Inclusive YYYY-MM-DD end date for timed CalendarContract events. */
  endYmd: string;
  endTimeHm: string | null;
  /** RFC 5545 duration string required by Android CalendarContract when `rrule` is non-null. */
  durationIso: string;
  /** Only emitted for scheduled-basis recurrence; completion-basis pushes only the active instance. */
  rrule: string | null;
  fingerprint: string;
}

export interface WidgetSummaryItem {
  id: string;
  title: string;
  meta: string;
  isFocused: boolean;
}

export interface WidgetSummary {
  focusCount: number;
  inboxCount: number;
  items: WidgetSummaryItem[];
}

function hmToMinutes(hm: string): number {
  const [h, m] = hm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

function buildPushItem(
  task: Task,
  rawStart: string,
  rawEnd: string | null,
  hasTime: boolean,
): CalendarPushItem {
  const startYmd = rawStart.slice(0, 10);
  const rrule =
    task.recurrence && task.recurrence.basis === 'scheduled' ? formatRrule(task.recurrence) : null;

  let allDay = !hasTime;
  const startTimeHm = hasTime ? extractTimeHm(rawStart, true) : null;
  if (hasTime && !startTimeHm) {
    allDay = true;
  }

  let endExclusiveYmd: string;
  let endYmd: string;
  let endTimeHm: string | null;
  let durationIso: string;

  if (allDay) {
    const rawEndYmd = rawEnd ? rawEnd.slice(0, 10) : startYmd;
    const inclusiveEndYmd = rawEndYmd >= startYmd ? rawEndYmd : startYmd;
    const spanDays = Math.max(1, diffDaysYmd(startYmd, inclusiveEndYmd) + 1);
    endYmd = inclusiveEndYmd;
    endExclusiveYmd = addDaysYmd(startYmd, spanDays);
    endTimeHm = null;
    durationIso = `P${spanDays}D`;
  } else {
    const startHm = startTimeHm!;
    const fallbackEndIso = addMinutesToLocalIso(
      combineDateAndTime(startYmd, startHm),
      DEFAULT_TIMED_DURATION_MIN,
    );
    const candidateEndYmd = rawEnd ? rawEnd.slice(0, 10) : fallbackEndIso.slice(0, 10);
    const candidateEndHm = rawEnd ? (extractTimeHm(rawEnd, true) ?? fallbackEndIso.slice(11, 16)) : fallbackEndIso.slice(11, 16);
    const deltaDays = diffDaysYmd(startYmd, candidateEndYmd);
    const deltaMinutes = deltaDays * 1440 + (hmToMinutes(candidateEndHm) - hmToMinutes(startHm));
    if (deltaMinutes > 0) {
      endYmd = candidateEndYmd;
      endTimeHm = candidateEndHm;
      durationIso = `PT${Math.max(MIN_TIMED_DURATION_SEC, deltaMinutes * 60)}S`;
    } else {
      endYmd = fallbackEndIso.slice(0, 10);
      endTimeHm = fallbackEndIso.slice(11, 16);
      durationIso = `PT${DEFAULT_TIMED_DURATION_MIN * 60}S`;
    }
    endExclusiveYmd = addDaysYmd(endYmd, 1);
  }

  const fingerprint = JSON.stringify([
    task.title,
    task.note,
    allDay,
    startYmd,
    startTimeHm,
    endExclusiveYmd,
    endYmd,
    endTimeHm,
    durationIso,
    rrule,
  ]);

  return {
    taskId: task.id,
    title: task.title,
    note: task.note,
    allDay,
    startYmd,
    startTimeHm,
    endExclusiveYmd,
    endYmd,
    endTimeHm,
    durationIso,
    rrule,
    fingerprint,
  };
}

/**
 * Selects tasks eligible for one-way App -> Android Managed Calendar push (ADR-0005):
 * active/inbox non-deleted tasks carrying `scheduledAt`, or explicitly opted-in tasks with a resolved due date.
 */
export function projectCalendarPushItems(tasks: Readonly<Record<string, Task>>): CalendarPushItem[] {
  const items: CalendarPushItem[] = [];
  for (const task of Object.values(tasks)) {
    if (task.deletedAt !== null || isTaskClosed(task.status)) continue;
    if (task.scheduledAt !== null) {
      items.push(buildPushItem(task, task.scheduledAt, task.scheduledEndAt, task.scheduledHasTime));
      continue;
    }
    if (task.syncToDeviceCalendar === true) {
      const due = resolveDue(task);
      if (due) {
        items.push(buildPushItem(task, due.value, null, due.hasTime));
      }
    }
  }
  items.sort((a, b) => a.taskId.localeCompare(b.taskId));
  return items;
}

function formatWidgetMeta(task: Task, todayYmd: string): string {
  const parts: string[] = [];
  if (task.isFocused && task.focusedDate && task.focusedDate < todayYmd) {
    parts.push('延续');
  }
  const due = resolveDue(task);
  if (due) {
    const ymd = due.value.slice(0, 10);
    const shortDate = ymd === todayYmd ? '今天' : ymd.slice(5);
    const hm = due.hasTime ? extractTimeHm(due.value, true) : null;
    parts.push(hm ? `${shortDate} ${hm}` : shortDate);
  }
  return parts.join(' · ');
}

/** Builds a compact snapshot persisted for the native Android home-screen widget (zero background WebView). */
export function projectWidgetSummary(
  state: AppState,
  todayYmd: string,
  maxItems = 5,
): WidgetSummary {
  const live = Object.values(state.tasks).filter((t) => t.deletedAt === null);
  const inboxCount = live.filter((t) => t.status === 'inbox').length;
  const focused = live
    .filter((t) => !isTaskClosed(t.status) && t.isFocused)
    .sort(
      (a, b) =>
        (a.focusOrder ?? Number.MAX_SAFE_INTEGER) - (b.focusOrder ?? Number.MAX_SAFE_INTEGER) ||
        a.order - b.order ||
        a.id.localeCompare(b.id),
    );

  const picked: Task[] = [];
  const seen = new Set<string>();
  const pushUnique = (list: Task[]) => {
    for (const t of list) {
      if (picked.length >= maxItems) break;
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      picked.push(t);
    }
  };

  pushUnique(focused);

  if (picked.length < maxItems) {
    const activeRoots = live
      .filter((t) => t.status === 'active' && t.parentId === null)
      .sort((a, b) => {
        if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
        if (a.isPinned && b.isPinned) {
          return (
            (a.pinnedOrder ?? Number.MAX_SAFE_INTEGER) - (b.pinnedOrder ?? Number.MAX_SAFE_INTEGER) ||
            a.order - b.order ||
            a.id.localeCompare(b.id)
          );
        }
        return a.order - b.order || a.id.localeCompare(b.id);
      });
    pushUnique(activeRoots);
  }

  return {
    focusCount: focused.length,
    inboxCount,
    items: picked.map((t) => ({
      id: t.id,
      title: t.title,
      meta: formatWidgetMeta(t, todayYmd),
      isFocused: t.isFocused,
    })),
  };
}
