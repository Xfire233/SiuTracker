import type { IdGenerator } from './ports';
import { formatRecurrenceLabel } from './recurrence';
import { utf8Encode } from './syncCrypto';
import { createTag } from './tags';
import { addDaysYmd, formatLocalYmd, pad2, parseYmd } from './time';
import { isDescendant } from './tree';
import type {
  AppState,
  ExplicitPriority,
  IcsExportMode,
  IcsImportPreview,
  IcsImportResult,
  IcsPreviewWarning,
  RecurrenceRule,
  Task,
} from './types';

interface IcsProp {
  name: string;
  params: Record<string, string>;
  value: string;
}

interface ParsedIcsComponent {
  kind: 'VEVENT' | 'VTODO';
  index: number;
  uid: string | null;
  recurrenceId: string | null;
  relatedParentUid: string | null;
  summary: string;
  description: string;
  status: string;
  priority: ExplicitPriority;
  categories: string[];
  scheduledAt: string | null;
  scheduledEndAt: string | null;
  scheduledHasTime: boolean;
  dueAt: string | null;
  dueHasTime: boolean;
  recurrence: RecurrenceRule | null;
  warning: string | null;
}

const ICS_WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;

function unfoldIcsLines(raw: string): string[] {
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const out: string[] = [];
  for (const line of lines) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && out.length > 0) {
      out[out.length - 1] += line.slice(1);
    } else if (line.length > 0) {
      out.push(line);
    }
  }
  return out;
}

function unescapeIcsText(raw: string): string {
  return raw
    .replace(/\\[nN]/g, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\');
}

function escapeIcsText(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/\r\n?/g, '\n')
    .replace(/\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

/** Folds a single RFC 5545 content line at 75 UTF-8 octets using CRLF + single space. */
function foldIcsLine(line: string): string {
  if (utf8Encode(line).length <= 75) return line;
  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;
  const maxFirst = 75;
  const maxCont = 74;
  for (const ch of line) {
    const chBytes = utf8Encode(ch).length;
    const limit = chunks.length === 0 ? maxFirst : maxCont;
    if (currentBytes + chBytes > limit && current.length > 0) {
      chunks.push(current);
      current = ch;
      currentBytes = chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks.join('\r\n ');
}

function parseIcsLine(line: string): IcsProp | null {
  let inQuotes = false;
  let colonIdx = -1;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ':' && !inQuotes) {
      colonIdx = i;
      break;
    }
  }
  if (colonIdx <= 0) return null;
  const head = line.slice(0, colonIdx);
  const value = line.slice(colonIdx + 1);
  const parts: string[] = [];
  let seg = '';
  inQuotes = false;
  for (let i = 0; i < head.length; i += 1) {
    const ch = head[i]!;
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ';' && !inQuotes) {
      parts.push(seg);
      seg = '';
    } else {
      seg += ch;
    }
  }
  parts.push(seg);
  const name = (parts[0] ?? '').trim().toUpperCase();
  if (!name) return null;
  const params: Record<string, string> = {};
  for (let i = 1; i < parts.length; i += 1) {
    const eq = parts[i]!.indexOf('=');
    if (eq > 0) {
      const k = parts[i]!.slice(0, eq).trim().toUpperCase();
      const v = parts[i]!.slice(eq + 1).trim();
      params[k] = v;
    }
  }
  return { name, params, value };
}

function parseIcsDateValue(
  raw: string,
  params: Record<string, string>,
): { value: string; hasTime: boolean } | { invalid: true } {
  const trimmed = raw.trim();
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed);
  if (dateOnly || params.VALUE?.toUpperCase() === 'DATE') {
    if (!dateOnly) return { invalid: true };
    const ymd = `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}`;
    if (!parseYmd(ymd)) return { invalid: true };
    return { value: ymd, hasTime: false };
  }
  const dt = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/i.exec(trimmed);
  if (!dt) return { invalid: true };
  const year = Number(dt[1]);
  const month = Number(dt[2]);
  const day = Number(dt[3]);
  const hour = Number(dt[4]);
  const minute = Number(dt[5]);
  const second = dt[6] ? Number(dt[6]) : 0;
  if (!parseYmd(`${dt[1]}-${dt[2]}-${dt[3]}`) || hour > 23 || minute > 59 || second > 60) {
    return { invalid: true };
  }
  if (dt[7]?.toUpperCase() === 'Z') {
    const d = new Date(Date.UTC(year, month - 1, day, hour, minute, Math.min(59, second)));
    return {
      value: `${formatLocalYmd(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`,
      hasTime: true,
    };
  }
  return {
    value: `${dt[1]}-${dt[2]}-${dt[3]}T${dt[4]}:${dt[5]}`,
    hasTime: true,
  };
}

function mapIcsPriority(raw: string | undefined): ExplicitPriority {
  if (!raw) return 'inherit';
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n <= 0) return 'inherit';
  if (n <= 3) return 'urgent';
  if (n <= 5) return 'high';
  if (n <= 7) return 'medium';
  return 'low';
}

function toIcsPriority(priority: ExplicitPriority): number | null {
  switch (priority) {
    case 'urgent':
      return 1;
    case 'high':
      return 4;
    case 'medium':
      return 6;
    case 'low':
      return 9;
    default:
      return null;
  }
}

function parseRrule(raw: string, anchorDate: string | null): RecurrenceRule | null {
  const parts = new Map<string, string>();
  for (const seg of raw.split(';')) {
    const eq = seg.indexOf('=');
    if (eq > 0) parts.set(seg.slice(0, eq).trim().toUpperCase(), seg.slice(eq + 1).trim().toUpperCase());
  }
  const freq = parts.get('FREQ');
  const intervalRaw = Number(parts.get('INTERVAL') ?? '1');
  const interval = Number.isInteger(intervalRaw) && intervalRaw >= 1 ? intervalRaw : 1;
  if (freq === 'DAILY') {
    return { freq: 'daily', interval, basis: 'scheduled', resetChildrenOnRepeat: false };
  }
  if (freq === 'WEEKLY') {
    const byDay = parts.get('BYDAY');
    const weekdays = byDay
      ? byDay
          .split(',')
          .map((tok) => ICS_WEEKDAYS.indexOf(tok.slice(-2) as (typeof ICS_WEEKDAYS)[number]))
          .filter((n) => n >= 0)
      : undefined;
    return {
      freq: 'weekly',
      interval,
      ...(weekdays && weekdays.length > 0 ? { weekdays: [...new Set(weekdays)].sort((a, b) => a - b) } : {}),
      basis: 'scheduled',
      resetChildrenOnRepeat: false,
    };
  }
  if (freq === 'MONTHLY') {
    const anchorDay = anchorDate ? parseYmd(anchorDate.slice(0, 10))?.day : undefined;
    return {
      freq: 'monthly',
      interval,
      ...(anchorDay ? { anchorDay } : {}),
      basis: 'scheduled',
      resetChildrenOnRepeat: false,
    };
  }
  return null;
}

export function formatRrule(rule: RecurrenceRule): string {
  const parts: string[] = [];
  if (rule.freq === 'daily' || rule.freq === 'interval_days') {
    parts.push('FREQ=DAILY');
  } else if (rule.freq === 'weekly') {
    parts.push('FREQ=WEEKLY');
    if (rule.weekdays && rule.weekdays.length > 0) {
      parts.push(`BYDAY=${rule.weekdays.map((d) => ICS_WEEKDAYS[d] ?? 'MO').join(',')}`);
    }
  } else if (rule.freq === 'monthly') {
    parts.push('FREQ=MONTHLY');
  }
  if (rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
  return parts.join(';');
}

function parseIcsComponents(rawText: string): { items: ParsedIcsComponent[]; warnings: IcsPreviewWarning[] } {
  const lines = unfoldIcsLines(rawText);
  const items: ParsedIcsComponent[] = [];
  const warnings: IcsPreviewWarning[] = [];
  let activeKind: 'VEVENT' | 'VTODO' | null = null;
  let props: IcsProp[] = [];
  let nestedAlarm = false;
  let index = 0;

  for (const line of lines) {
    const upper = line.trim().toUpperCase();
    if (upper === 'BEGIN:VALARM') {
      nestedAlarm = true;
      continue;
    }
    if (upper === 'END:VALARM') {
      nestedAlarm = false;
      continue;
    }
    if (nestedAlarm) continue;

    if (upper === 'BEGIN:VEVENT' || upper === 'BEGIN:VTODO') {
      activeKind = upper === 'BEGIN:VEVENT' ? 'VEVENT' : 'VTODO';
      props = [];
      continue;
    }
    if ((upper === 'END:VEVENT' || upper === 'END:VTODO') && activeKind) {
      index += 1;
      const find = (name: string) => props.find((p) => p.name === name);
      const summary = unescapeIcsText(find('SUMMARY')?.value ?? '').trim() || '（无标题）';
      const description = unescapeIcsText(find('DESCRIPTION')?.value ?? '').trim();
      const uid = find('UID')?.value.trim() || null;
      const recIdProp = find('RECURRENCE-ID');
      const recurrenceId = recIdProp?.value.trim() || null;
      const relatedParent = props.find(
        (p) => p.name === 'RELATED-TO' && (!p.params.RELTYPE || p.params.RELTYPE.toUpperCase() === 'PARENT'),
      );
      const relatedParentUid = relatedParent?.value.trim() || null;
      const status = (find('STATUS')?.value ?? '').trim().toUpperCase();
      const priority = mapIcsPriority(find('PRIORITY')?.value);
      const categories = props
        .filter((p) => p.name === 'CATEGORIES')
        .flatMap((p) => p.value.split(','))
        .map((c) => unescapeIcsText(c).trim())
        .filter(Boolean);

      let scheduledAt: string | null = null;
      let scheduledEndAt: string | null = null;
      let scheduledHasTime = false;
      let dueAt: string | null = null;
      let dueHasTime = false;
      let warning: string | null = null;

      const dtStart = find('DTSTART');
      if (dtStart) {
        const parsed = parseIcsDateValue(dtStart.value, dtStart.params);
        if ('invalid' in parsed) {
          warning = `DTSTART 格式无法识别（${dtStart.value}），已忽略日期`;
        } else {
          scheduledAt = parsed.value;
          scheduledHasTime = parsed.hasTime;
        }
      }

      const dtEnd = find('DTEND');
      if (dtEnd) {
        const parsed = parseIcsDateValue(dtEnd.value, dtEnd.params);
        if ('invalid' in parsed) {
          warning = warning ? `${warning}；DTEND 无效` : `DTEND 格式无法识别（${dtEnd.value}）`;
        } else if (!parsed.hasTime && scheduledAt && !scheduledHasTime) {
          // RFC 5545 all-day DTEND is exclusive; subtract one day for inclusive local span.
          const inclusiveEnd = addDaysYmd(parsed.value, -1);
          if (inclusiveEnd > scheduledAt) scheduledEndAt = inclusiveEnd;
        } else if (scheduledAt && parsed.value > scheduledAt) {
          scheduledEndAt = parsed.value;
        }
      }

      const due = find('DUE');
      if (due) {
        const parsed = parseIcsDateValue(due.value, due.params);
        if ('invalid' in parsed) {
          warning = warning ? `${warning}；DUE 无效` : `DUE 格式无法识别（${due.value}）`;
        } else {
          dueAt = parsed.value;
          dueHasTime = parsed.hasTime;
        }
      }

      if (activeKind === 'VEVENT' && scheduledAt === null) {
        warning = warning ?? 'VEVENT 缺少 DTSTART，已按无日期导入（未编造日期）';
      }

      const rruleProp = find('RRULE');
      const recurrence = rruleProp ? parseRrule(rruleProp.value, scheduledAt ?? dueAt) : null;

      if (warning) {
        warnings.push({ index, summary, reason: warning });
      }
      items.push({
        kind: activeKind,
        index,
        uid,
        recurrenceId,
        relatedParentUid,
        summary,
        description,
        status,
        priority,
        categories,
        scheduledAt,
        scheduledEndAt,
        scheduledHasTime,
        dueAt,
        dueHasTime,
        recurrence,
        warning,
      });
      activeKind = null;
      props = [];
      continue;
    }
    if (activeKind) {
      const parsed = parseIcsLine(line);
      if (parsed) props.push(parsed);
    }
  }

  return { items, warnings };
}

function dedupKey(uid: string, recurrenceId: string | null): string {
  return `${uid}\u0000${recurrenceId ?? ''}`;
}

function buildExistingUidMap(state: AppState): {
  byKey: Map<string, Task>;
  byUid: Map<string, Task>;
} {
  const byKey = new Map<string, Task>();
  const byUid = new Map<string, Task>();
  for (const task of Object.values(state.tasks)) {
    if (task.deletedAt !== null || !task.externalIcsUid) continue;
    byKey.set(dedupKey(task.externalIcsUid, task.externalIcsRecurrenceId ?? null), task);
    if (!task.externalIcsRecurrenceId || !byUid.has(task.externalIcsUid)) {
      byUid.set(task.externalIcsUid, task);
    }
  }
  return { byKey, byUid };
}

export function previewIcsImport(rawText: string, existingState: AppState): IcsImportPreview {
  const { items, warnings } = parseIcsComponents(rawText);
  const { byKey, byUid } = buildExistingUidMap(existingState);
  const seenKeys = new Set<string>(byKey.keys());
  const availableUids = new Set<string>(byUid.keys());
  for (const item of items) {
    if (item.uid) availableUids.add(item.uid);
  }
  let toCreate = 0;
  let toUpdate = 0;
  let linkedChildren = 0;
  for (const item of items) {
    if (item.uid) {
      const key = dedupKey(item.uid, item.recurrenceId);
      if (seenKeys.has(key)) {
        toUpdate += 1;
      } else {
        seenKeys.add(key);
        toCreate += 1;
      }
    } else {
      toCreate += 1;
    }
    if (item.relatedParentUid && item.relatedParentUid !== item.uid && availableUids.has(item.relatedParentUid)) {
      linkedChildren += 1;
    }
  }
  return { totalFound: items.length, toCreate, toUpdate, linkedChildren, warnings };
}

export function applyIcsImport(
  initialState: AppState,
  rawText: string,
  nowIso: string,
  nextId: IdGenerator,
  defaultStatus: 'active' | 'inbox' = 'active',
): IcsImportResult {
  const { items, warnings } = parseIcsComponents(rawText);
  let state: AppState = { ...initialState, tasks: { ...initialState.tasks }, tags: { ...initialState.tags } };
  const { byKey, byUid } = buildExistingUidMap(state);

  let maxOrder = 0;
  for (const t of Object.values(state.tasks)) {
    if (t.parentId === null && t.order > maxOrder) maxOrder = t.order;
  }

  let created = 0;
  let updated = 0;
  const pendingLinks: Array<{ taskId: string; parentUid: string }> = [];

  for (const item of items) {
    const tagIds: string[] = [];
    for (const cat of item.categories) {
      const tagRes = createTag(state, cat, null, nowIso, nextId);
      state = tagRes.state;
      if (tagRes.tag && !tagIds.includes(tagRes.tag.id)) {
        tagIds.push(tagRes.tag.id);
      }
    }

    const isDone = item.status === 'COMPLETED';
    const key = item.uid ? dedupKey(item.uid, item.recurrenceId) : null;
    const existing = key ? byKey.get(key) : undefined;

    if (existing) {
      const mergedTags = [...new Set([...existing.tagIds, ...tagIds])];
      const nextTask: Task = {
        ...existing,
        title: item.summary,
        note: item.description || existing.note,
        status: isDone ? 'done' : existing.status === 'done' ? 'active' : existing.status,
        completedAt: isDone ? existing.completedAt ?? nowIso : null,
        priority: item.priority !== 'inherit' ? item.priority : existing.priority,
        scheduledAt: item.scheduledAt,
        scheduledEndAt: item.scheduledEndAt,
        scheduledHasTime: item.scheduledHasTime,
        dueAt: item.dueAt,
        dueHasTime: item.dueHasTime,
        recurrence: item.recurrence ?? existing.recurrence,
        tagIds: mergedTags,
        updatedAt: nowIso,
        rev: existing.rev + 1,
      };
      if (item.dueAt !== null) delete nextTask.clearDue;
      state.tasks[existing.id] = nextTask;
      if (key) byKey.set(key, nextTask);
      if (item.uid && !item.recurrenceId) byUid.set(item.uid, nextTask);
      if (item.relatedParentUid) pendingLinks.push({ taskId: existing.id, parentUid: item.relatedParentUid });
      updated += 1;
      continue;
    }

    maxOrder += 1000;
    const id = nextId();
    const task: Task = {
      id,
      parentId: null,
      order: maxOrder,
      title: item.summary,
      note: item.description,
      status: isDone ? 'done' : defaultStatus,
      completedAt: isDone ? nowIso : null,
      priority: item.priority,
      isPinned: false,
      pinnedOrder: null,
      isFocused: false,
      focusedDate: null,
      focusOrder: null,
      scheduledAt: item.scheduledAt,
      scheduledEndAt: item.scheduledEndAt,
      scheduledHasTime: item.scheduledHasTime,
      dueAt: item.dueAt,
      dueHasTime: item.dueHasTime,
      recurrence: item.recurrence,
      tagIds,
      childSortOverride: null,
      ...(item.uid ? { externalIcsUid: item.uid } : {}),
      ...(item.recurrenceId ? { externalIcsRecurrenceId: item.recurrenceId } : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
      deletedAt: null,
      rev: 1,
    };
    state.tasks[id] = task;
    if (key) byKey.set(key, task);
    if (item.uid && (!item.recurrenceId || !byUid.has(item.uid))) byUid.set(item.uid, task);
    if (item.relatedParentUid) pendingLinks.push({ taskId: id, parentUid: item.relatedParentUid });
    created += 1;
  }

  let linkedChildren = 0;
  for (const link of pendingLinks) {
    const parent = byUid.get(link.parentUid);
    const child = state.tasks[link.taskId];
    if (!parent || !child || parent.id === child.id) continue;
    if (isDescendant(state.tasks, child.id, parent.id)) continue;
    state.tasks[child.id] = { ...child, parentId: parent.id };
    linkedChildren += 1;
  }

  return { state, created, updated, linkedChildren, warnings };
}

function formatIcsDateProp(propName: string, value: string, hasTime: boolean): string {
  const digits = value.slice(0, 10).replace(/-/g, '');
  if (!hasTime || value.length < 16) {
    return `${propName};VALUE=DATE:${digits}`;
  }
  const hm = value.slice(11, 16).replace(':', '');
  return `${propName}:${digits}T${hm}00`;
}

function formatUtcStamp(nowIso: string): string {
  const d = new Date(nowIso);
  if (Number.isNaN(d.getTime())) return '19700101T000000Z';
  return (
    `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}` +
    `T${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}Z`
  );
}

export function exportIcs(state: AppState, mode: IcsExportMode, nowIso: string): string {
  const stamp = formatUtcStamp(nowIso);
  const liveTasks = Object.values(state.tasks)
    .filter((t) => t.deletedAt === null)
    .sort((a, b) => (a.createdAt !== b.createdAt ? (a.createdAt < b.createdAt ? -1 : 1) : a.id < b.id ? -1 : 1));
  const uidById = new Map<string, string>();
  for (const t of liveTasks) {
    uidById.set(t.id, t.externalIcsUid || `${t.id}@siutracker.local`);
  }

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SiuTracker//SiuTracker//EN',
    'CALSCALE:GREGORIAN',
  ];

  const comp = mode === 'vtodo' ? 'VTODO' : 'VEVENT';
  for (const task of liveTasks) {
    if (mode === 'vevent' && !task.scheduledAt && !task.dueAt) continue;
    lines.push(`BEGIN:${comp}`);
    lines.push(`UID:${uidById.get(task.id)!}`);
    if (task.externalIcsRecurrenceId) {
      lines.push(`RECURRENCE-ID:${task.externalIcsRecurrenceId}`);
    }
    lines.push(`DTSTAMP:${stamp}`);
    lines.push(`SUMMARY:${escapeIcsText(task.title)}`);
    if (task.note) lines.push(`DESCRIPTION:${escapeIcsText(task.note)}`);

    if (mode === 'vtodo') {
      lines.push(`STATUS:${task.status === 'done' ? 'COMPLETED' : 'NEEDS-ACTION'}`);
      if (task.completedAt && task.status === 'done') {
        lines.push(`COMPLETED:${formatUtcStamp(task.completedAt)}`);
      }
      if (task.scheduledAt) {
        lines.push(formatIcsDateProp('DTSTART', task.scheduledAt, task.scheduledHasTime));
      }
      if (task.dueAt) {
        lines.push(formatIcsDateProp('DUE', task.dueAt, task.dueHasTime));
      }
    } else {
      const start = task.scheduledAt ?? task.dueAt!;
      const hasTime = task.scheduledAt ? task.scheduledHasTime : task.dueHasTime;
      lines.push(formatIcsDateProp('DTSTART', start, hasTime));
      if (!hasTime) {
        const endInclusive = task.scheduledEndAt ? task.scheduledEndAt.slice(0, 10) : start.slice(0, 10);
        lines.push(`DTEND;VALUE=DATE:${addDaysYmd(endInclusive, 1).replace(/-/g, '')}`);
      } else if (task.scheduledEndAt) {
        lines.push(formatIcsDateProp('DTEND', task.scheduledEndAt, true));
      }
      lines.push('STATUS:CONFIRMED');
    }

    const prio = toIcsPriority(task.priority);
    if (prio !== null) lines.push(`PRIORITY:${prio}`);

    const tagNames = task.tagIds
      .map((tid) => state.tags[tid])
      .filter((t): t is NonNullable<typeof t> => Boolean(t && t.deletedAt === null))
      .map((t) => escapeIcsText(t.name));
    if (tagNames.length > 0) lines.push(`CATEGORIES:${tagNames.join(',')}`);

    if (task.parentId && uidById.has(task.parentId)) {
      lines.push(`RELATED-TO;RELTYPE=PARENT:${uidById.get(task.parentId)!}`);
    }
    if (task.recurrence) {
      lines.push(`RRULE:${formatRrule(task.recurrence)}`);
    }
    lines.push(`END:${comp}`);
  }

  lines.push('END:VCALENDAR');
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function buildBreadcrumbPath(tasks: Readonly<Record<string, Task>>, task: Task): string {
  const parts: string[] = [];
  const seen = new Set<string>([task.id]);
  let cur = task.parentId;
  while (cur && !seen.has(cur)) {
    const p = tasks[cur];
    if (!p) break;
    parts.unshift(p.title);
    seen.add(cur);
    cur = p.parentId;
  }
  return parts.join(' / ');
}

function sortChildren(list: Task[]): Task[] {
  return list.sort((a, b) => (a.order !== b.order ? a.order - b.order : a.id < b.id ? -1 : 1));
}

function buildLiveChildrenMap(state: AppState): Map<string | null, Task[]> {
  const map = new Map<string | null, Task[]>();
  for (const task of Object.values(state.tasks)) {
    if (task.deletedAt !== null) continue;
    const key = task.parentId && state.tasks[task.parentId]?.deletedAt === null ? task.parentId : null;
    const bucket = map.get(key) ?? [];
    bucket.push(task);
    map.set(key, bucket);
  }
  for (const bucket of map.values()) sortChildren(bucket);
  return map;
}

/** Exports live (non-trashed) tasks as UTF-8 BOM RFC 4180 CSV for read-only archiving. */
export function exportCsv(state: AppState): string {
  const header = [
    'id',
    'parentId',
    'path',
    'title',
    'status',
    'priority',
    'isPinned',
    'isFocused',
    'scheduledAt',
    'scheduledEndAt',
    'dueAt',
    'recurrence',
    'tags',
    'note',
    'createdAt',
    'updatedAt',
    'completedAt',
  ];
  const rows: string[] = [header.join(',')];
  const children = buildLiveChildrenMap(state);
  const visited = new Set<string>();

  const walk = (parentId: string | null): void => {
    for (const task of children.get(parentId) ?? []) {
      if (visited.has(task.id)) continue;
      visited.add(task.id);
      const tags = task.tagIds
        .map((id) => state.tags[id])
        .filter((t): t is NonNullable<typeof t> => Boolean(t && t.deletedAt === null))
        .map((t) => t.name)
        .join('; ');
      rows.push(
        [
          task.id,
          task.parentId ?? '',
          buildBreadcrumbPath(state.tasks, task),
          task.title,
          task.status,
          task.priority,
          task.isPinned ? 'true' : 'false',
          task.isFocused ? 'true' : 'false',
          task.scheduledAt ?? '',
          task.scheduledEndAt ?? '',
          task.dueAt ?? '',
          task.recurrence ? formatRecurrenceLabel(task.recurrence) : '',
          tags,
          task.note,
          task.createdAt,
          task.updatedAt,
          task.completedAt ?? '',
        ]
          .map(csvCell)
          .join(','),
      );
      walk(task.id);
    }
  };
  walk(null);
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}

/** Exports live tasks as a readable indented Markdown checklist archive grouped by Inbox and Tasks. */
export function exportMarkdown(state: AppState): string {
  const children = buildLiveChildrenMap(state);
  const roots = children.get(null) ?? [];
  const inboxRoots = roots.filter((t) => t.status === 'inbox');
  const mainRoots = roots.filter((t) => t.status !== 'inbox');
  const lines: string[] = ['# SiuTracker 导出', ''];
  const visited = new Set<string>();

  const renderTask = (task: Task, depth: number): void => {
    if (visited.has(task.id)) return;
    visited.add(task.id);
    const indent = '  '.repeat(depth);
    const box = task.status === 'done' ? '[x]' : '[ ]';
    const meta: string[] = [];
    if (task.priority !== 'inherit' && task.priority !== 'none') meta.push(`!${task.priority}`);
    if (task.isPinned) meta.push('置顶');
    if (task.isFocused) meta.push('焦点');
    if (task.scheduledAt) {
      meta.push(task.scheduledEndAt ? `计划:${task.scheduledAt}–${task.scheduledEndAt}` : `计划:${task.scheduledAt}`);
    }
    if (task.dueAt) meta.push(`截止:${task.dueAt}`);
    if (task.recurrence) meta.push(`重复:${formatRecurrenceLabel(task.recurrence)}`);
    for (const tid of task.tagIds) {
      const tag = state.tags[tid];
      if (tag && tag.deletedAt === null) meta.push(`#${tag.name}`);
    }
    const suffix = meta.length > 0 ? ` _(${meta.join(' · ')})_` : '';
    lines.push(`${indent}- ${box} ${task.title}${suffix}`);
    if (task.note.trim()) {
      for (const noteLine of task.note.replace(/\r\n?/g, '\n').split('\n')) {
        lines.push(`${indent}  > ${noteLine}`);
      }
    }
    for (const child of children.get(task.id) ?? []) {
      renderTask(child, depth + 1);
    }
  };

  if (mainRoots.length > 0) {
    lines.push('## 待办', '');
    for (const t of mainRoots) renderTask(t, 0);
    lines.push('');
  }
  if (inboxRoots.length > 0) {
    lines.push('## 收集箱', '');
    for (const t of inboxRoots) renderTask(t, 0);
    lines.push('');
  }
  return lines.join('\n');
}
