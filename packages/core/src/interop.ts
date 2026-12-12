import type { IdGenerator } from './ports';
import { advanceDateByRule, formatRecurrenceLabel, normalizeRecurrenceExclusions } from './recurrence';
import { utf8Encode } from './syncCrypto';
import { createTag } from './tags';
import { addDaysYmd, buildYmd, daysInMonth, diffDaysYmd, formatLocalIso, formatLocalYmd, pad2, parseYmd, weekdayOfYmd } from './time';
import { isInInboxScope, isTaskClosed } from './tree';
import type {
  AppState,
  ExplicitPriority,
  IcsExportMode,
  IcsImportPreview,
  IcsImportResult,
  IcsOverlayEvent,
  IcsPreviewWarning,
  MonthDayNth,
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
  sequence: number;
  uid: string | null;
  recurrenceId: string | null;
  legacyRecurrenceId?: string;
  recurrenceIdYmd: string | null;
  relatedParentUid: string | null;
  summary: string;
  description: string;
  status: string;
  completedAt: string | null;
  priority: ExplicitPriority;
  categories: string[];
  scheduledAt: string | null;
  scheduledEndAt: string | null;
  scheduledHasTime: boolean;
  dueAt: string | null;
  clearDue: boolean;
  dueOnly: boolean;
  invalidEnd: boolean;
  zonedStart?: { ymd: string; suffix: string; params: Record<string, string>; durationMs?: number };
  recurrence: RecurrenceRule | null;
  rruleCount?: number;
  rruleUntil?: string;
  rruleBySetPos?: number;
  rruleByDayList?: number[];
  warning: string | null;
}

const ICS_WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;

const WINDOWS_TO_IANA_TZ: Readonly<Record<string, string>> = {
  UTC: 'UTC',
  'Etc/UTC': 'Etc/UTC',
  'GMT Standard Time': 'Europe/London',
  'Greenwich Standard Time': 'Atlantic/Reykjavik',
  'China Standard Time': 'Asia/Shanghai',
  'Taipei Standard Time': 'Asia/Taipei',
  'Singapore Standard Time': 'Asia/Singapore',
  'Tokyo Standard Time': 'Asia/Tokyo',
  'Korea Standard Time': 'Asia/Seoul',
  'SE Asia Standard Time': 'Asia/Bangkok',
  'India Standard Time': 'Asia/Kolkata',
  'Arabian Standard Time': 'Asia/Dubai',
  'Eastern Standard Time': 'America/New_York',
  'Central Standard Time': 'America/Chicago',
  'Mountain Standard Time': 'America/Denver',
  'Pacific Standard Time': 'America/Los_Angeles',
  'Alaskan Standard Time': 'America/Anchorage',
  'Hawaiian Standard Time': 'Pacific/Honolulu',
  'Atlantic Standard Time': 'America/Halifax',
  'E. South America Standard Time': 'America/Sao_Paulo',
  'W. Europe Standard Time': 'Europe/Berlin',
  'Central Europe Standard Time': 'Europe/Budapest',
  'Central European Standard Time': 'Europe/Warsaw',
  'Romance Standard Time': 'Europe/Paris',
  'E. Europe Standard Time': 'Europe/Chisinau',
  'FLE Standard Time': 'Europe/Kiev',
  'Russian Standard Time': 'Europe/Moscow',
  'AUS Eastern Standard Time': 'Australia/Sydney',
  'New Zealand Standard Time': 'Pacific/Auckland',
};

const resolvedTzCache = new Map<string, string | null>();
const zonedFormatterCache = new Map<string, Intl.DateTimeFormat>();

export function resolveIcsTimeZone(tzid: string | undefined): string | null {
  if (!tzid) return null;
  const cleaned = tzid.trim().replace(/^"+|"+$/g, '').trim();
  if (!cleaned) return null;
  if (resolvedTzCache.has(cleaned)) return resolvedTzCache.get(cleaned) ?? null;

  const candidate = Object.hasOwn(WINDOWS_TO_IANA_TZ, cleaned) ? WINDOWS_TO_IANA_TZ[cleaned]! : cleaned;
  const resolved = getZonedFormatter(candidate) ? candidate : null;
  if (resolvedTzCache.size < 500) resolvedTzCache.set(cleaned, resolved);
  return resolved;
}

function getZonedFormatter(ianaTz: string): Intl.DateTimeFormat | null {
  const cached = zonedFormatterCache.get(ianaTz);
  if (cached) return cached;
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: ianaTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    if (zonedFormatterCache.size < 200) zonedFormatterCache.set(ianaTz, fmt);
    return fmt;
  } catch {
    return null;
  }
}

function wallEpoch(year: number, month: number, day: number, hour: number, minute: number, second: number): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, Math.min(59, second));
  return date.getTime();
}

function zonedEpoch(targetUtcMs: number, ianaTz: string): number | null {
  const fmt = getZonedFormatter(ianaTz);
  if (!fmt) return null;
  const offsetAt = (epochMs: number): number => {
    const parts = fmt.formatToParts(new Date(epochMs));
    let y = 0;
    let m = 0;
    let d = 0;
    let h = 0;
    let min = 0;
    let s = 0;
    for (const part of parts) {
      if (part.type === 'year') y = Number(part.value);
      else if (part.type === 'month') m = Number(part.value);
      else if (part.type === 'day') d = Number(part.value);
      else if (part.type === 'hour') h = Number(part.value);
      else if (part.type === 'minute') min = Number(part.value);
      else if (part.type === 'second') s = Number(part.value);
    }
    return wallEpoch(y, m, d, h, min, s) - epochMs;
  };

  // RFC 5545 §3.3.5: prefer the first instant in an overlap, and use the
  // pre-transition offset for a wall time in a gap (rather than oscillating).
  const before = offsetAt(targetUtcMs - 86_400_000);
  const first = targetUtcMs - before;
  const actual = offsetAt(first);
  if (actual === before) return first;
  const adjusted = targetUtcMs - actual;
  return offsetAt(adjusted) === actual ? adjusted : first;
}

export function convertZonedDateTimeToLocal(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  ianaTz: string,
): { ymd: string; hm: string } | null {
  if (![year, month, day, hour, minute, second].every(Number.isInteger) || year < 1 || year > 9999 ||
      month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month) ||
      hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 60) {
    return null;
  }
  const epochMs = zonedEpoch(wallEpoch(year, month, day, hour, minute, second), ianaTz);
  if (epochMs === null) return null;
  const local = new Date(epochMs);
  if (Number.isNaN(local.getTime())) return null;
  return {
    ymd: formatLocalYmd(local),
    hm: `${pad2(local.getHours())}:${pad2(local.getMinutes())}`,
  };
}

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
  return raw.replace(/\\([nN,;\\])/g, (_, token: string) => token === 'n' || token === 'N' ? '\n' : token);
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
): { value: string; hasTime: boolean; unknownTzid?: string; epochMs?: number } | { invalid: true } {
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
  const value = `${dt[1]}-${dt[2]}-${dt[3]}T${dt[4]}:${dt[5]}`;
  const tzid = params.TZID?.trim();
  if (!dt[7] && !tzid) return { value, hasTime: true };
  const utc = wallEpoch(year, month, day, hour, minute, second);
  const zone = dt[7] ? 'UTC' : resolveIcsTimeZone(tzid);
  const epochMs = zone === 'UTC' ? utc : zone && zonedEpoch(utc, zone);
  if (typeof epochMs !== 'number') return { value, hasTime: true, unknownTzid: tzid };
  return {
    value: formatLocalIso(new Date(epochMs)).slice(0, 16),
    hasTime: true,
    epochMs,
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

interface ParsedRruleMeta {
  rule: RecurrenceRule;
  bySetPos?: number;
  byDayList?: number[];
  until?: string;
}

function isMonthDayNthWeek(n: number): n is MonthDayNth['week'] {
  return n === 1 || n === 2 || n === 3 || n === 4 || n === -1;
}

function parseRruleInternal(raw: string, anchorDate: string | null): ParsedRruleMeta | null {
  const parts = new Map<string, string>();
  for (const seg of raw.split(';')) {
    const eq = seg.indexOf('=');
    if (eq > 0) parts.set(seg.slice(0, eq).trim().toUpperCase(), seg.slice(eq + 1).trim().toUpperCase());
  }
  const freq = parts.get('FREQ');
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') {
    return null;
  }
  const intervalRaw = Number(parts.get('INTERVAL') ?? '1');
  if (!Number.isSafeInteger(intervalRaw) || intervalRaw < 1 || intervalRaw > 365) return null;
  const interval = intervalRaw;

  const untilRaw = parts.get('UNTIL');
  let endDate: string | undefined;
  let until: string | undefined;
  if (untilRaw !== undefined) {
    const parsedUntil = parseIcsDateValue(untilRaw, {});
    if ('invalid' in parsedUntil) return null;
    endDate = parsedUntil.value.slice(0, 10);
    until = parsedUntil.value;
  }

  const countRaw = parts.get('COUNT');
  let maxCount: number | undefined;
  if (countRaw !== undefined) {
    const n = Number(countRaw);
    if (!Number.isSafeInteger(n) || n < 1) return null;
    maxCount = n;
  }

  const byDayRaw = parts.get('BYDAY');
  const byDayTokens: Array<{ nth?: number; weekday: number }> = [];
  if (byDayRaw) {
    for (const rawTok of byDayRaw.split(',')) {
      const tok = rawTok.trim().toUpperCase();
      const m = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(tok);
      if (!m) return null;
      const weekday = ICS_WEEKDAYS.indexOf(m[2] as (typeof ICS_WEEKDAYS)[number]);
      if (weekday < 0) continue;
      const nth = m[1] !== undefined ? Number(m[1]) : undefined;
      byDayTokens.push({
        ...(nth !== undefined && Number.isInteger(nth) ? { nth } : {}),
        weekday,
      });
    }
  }
  const byDayList =
    byDayTokens.length > 0 ? [...new Set(byDayTokens.map((t) => t.weekday))].sort((a, b) => a - b) : undefined;

  const bySetPosRaw = parts.get('BYSETPOS');
  const bySetPosNum = bySetPosRaw !== undefined ? Number(bySetPosRaw) : undefined;
  const bySetPos =
    bySetPosNum !== undefined && Number.isInteger(bySetPosNum) && bySetPosNum !== 0 ? bySetPosNum : undefined;

  const sharedLimits = {
    ...(endDate !== undefined ? { endDate } : {}),
    ...(maxCount !== undefined ? { maxCount } : {}),
  };
  const limits = { interval, ...sharedLimits, basis: 'scheduled', resetChildrenOnRepeat: false } as const;

  if (freq === 'DAILY' && !byDayList) return { rule: { freq: 'daily', ...limits }, until };
  if (freq === 'DAILY' && interval > 1) return null;
  if (freq === 'WEEKLY' || freq === 'DAILY') {
    return { rule: { freq: 'weekly', ...limits, ...(byDayList ? { weekdays: byDayList } : {}) }, until };
  }
  if (freq === 'MONTHLY') {
    let monthDayNth: MonthDayNth | undefined;
    if (byDayTokens.length === 1) {
      const tok = byDayTokens[0]!;
      if (tok.nth !== undefined && isMonthDayNthWeek(tok.nth)) {
        monthDayNth = { week: tok.nth, weekday: tok.weekday };
      } else if (tok.nth === undefined && bySetPos !== undefined && isMonthDayNthWeek(bySetPos)) {
        monthDayNth = { week: bySetPos, weekday: tok.weekday };
      }
    }
    const byMonthDayRaw = parts.get('BYMONTHDAY');
    const byMonthDayNum = byMonthDayRaw !== undefined ? Number(byMonthDayRaw) : undefined;
    const explicitMonthDay =
      byMonthDayNum !== undefined && Number.isInteger(byMonthDayNum) && byMonthDayNum >= 1 && byMonthDayNum <= 31
        ? byMonthDayNum
        : undefined;
    const useMultiBySetPos = !monthDayNth && byDayList !== undefined && bySetPos !== undefined;
    const anchorDay =
      !monthDayNth && !useMultiBySetPos
        ? (explicitMonthDay ?? (anchorDate ? parseYmd(anchorDate.slice(0, 10))?.day : undefined))
        : undefined;
    return {
      rule: {
        freq: 'monthly',
        ...limits,
        ...(monthDayNth ? { monthDayNth } : {}),
        ...(anchorDay !== undefined ? { anchorDay } : {}),
      },
      until,
      ...(bySetPos !== undefined ? { bySetPos } : {}),
      ...(byDayList !== undefined ? { byDayList } : {}),
    };
  }
  const anchorDay = anchorDate ? parseYmd(anchorDate.slice(0, 10))?.day : undefined;
  return {
    rule: {
      freq: 'yearly',
      ...limits,
      ...(anchorDay !== undefined ? { anchorDay } : {}),
    },
    until,
  };
}

export function formatRrule(rule: RecurrenceRule): string | null {
  if (rule.calendar === 'lunar') return null;
  const parts: string[] = [];
  if (rule.freq === 'daily' || rule.freq === 'interval_days') {
    parts.push('FREQ=DAILY');
    if (rule.interval === 1 && rule.skipWeekdays?.length) {
      const allowed = ICS_WEEKDAYS.filter((_, day) => !rule.skipWeekdays!.includes(day));
      if (allowed.length) parts.push(`BYDAY=${allowed.join(',')}`);
    }
  } else if (rule.freq === 'weekly') {
    parts.push('FREQ=WEEKLY');
    if (rule.weekdays && rule.weekdays.length > 0) {
      parts.push(`BYDAY=${rule.weekdays.map((d) => ICS_WEEKDAYS[d] ?? 'MO').join(',')}`);
    }
  } else if (rule.freq === 'monthly') {
    parts.push('FREQ=MONTHLY');
    if (rule.monthDayNth) {
      const code = ICS_WEEKDAYS[rule.monthDayNth.weekday] ?? 'MO';
      parts.push(`BYDAY=${rule.monthDayNth.week}${code}`);
    } else if (rule.anchorDay) {
      parts.push(`BYMONTHDAY=${rule.anchorDay}`);
    }
  } else if (rule.freq === 'yearly') {
    parts.push('FREQ=YEARLY');
  }
  if (rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.endDate) parts.push(`UNTIL=${rule.endDate.replace(/-/g, '')}`);
  if (rule.maxCount !== undefined && rule.maxCount >= 1) {
    parts.push(`COUNT=${Math.max(1, Math.trunc(rule.maxCount) - (rule.completedCount ?? 0))}`);
  }
  return parts.join(';');
}

function parseIcsComponents(rawText: string): { items: ParsedIcsComponent[]; warnings: IcsPreviewWarning[] } {
  const lines = unfoldIcsLines(rawText);
  const items: ParsedIcsComponent[] = [];
  const warnings: IcsPreviewWarning[] = [];
  const positionByKey = new Map<string, number>();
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
    if (activeKind && upper === `END:${activeKind}`) {
      index += 1;
      const find = (name: string) => props.find((p) => p.name === name);
      const summary = unescapeIcsText(find('SUMMARY')?.value ?? '').trim();
      const description = unescapeIcsText(find('DESCRIPTION')?.value ?? '');
      const uid = find('UID')?.value.trim() || null;
      const sequence = Number(find('SEQUENCE')?.value ?? 0);
      const recIdProp = find('RECURRENCE-ID');
      const rawRecurrenceId = recIdProp?.value.trim();
      let recurrenceId = rawRecurrenceId?.toUpperCase() || null;
      const relatedParent = props.find(
        (p) => p.name === 'RELATED-TO' && (!p.params.RELTYPE || p.params.RELTYPE.toUpperCase() === 'PARENT'),
      );
      const relatedParentUid = relatedParent?.value.trim() || null;
      const status = (find('STATUS')?.value ?? '').trim().toUpperCase();
      const priority = mapIcsPriority(find('PRIORITY')?.value);
      const categories = props
        .filter((p) => p.name === 'CATEGORIES')
        .flatMap((p) => p.value.match(/(?:\\.|[^,\\])+/g) ?? [])
        .map((c) => unescapeIcsText(c).trim())
        .filter(Boolean);

      let scheduledAt: string | null = null;
      let scheduledEndAt: string | null = null;
      let scheduledHasTime = false;
      let dueAt: string | null = null;
      let invalidEnd = false;
      let zonedStart: ParsedIcsComponent['zonedStart'];
      let startMs: number | undefined;
      let warning: string | null = null;
      const unknownTzids = new Set<string>();

      let recurrenceIdYmd: string | null = null;
      if (recIdProp) {
        const parsedRecId = parseIcsDateValue(recIdProp.value, recIdProp.params);
        if ('invalid' in parsedRecId) {
          warnings.push({ index, summary, reason: 'RECURRENCE-ID 无效，已跳过该条目，避免覆盖主项' });
          activeKind = null;
          continue;
        }
        recurrenceIdYmd = parsedRecId.value.slice(0, 10);
        if (parsedRecId.epochMs !== undefined) recurrenceId = formatUtcStamp(new Date(parsedRecId.epochMs).toISOString());
        if (parsedRecId.unknownTzid) unknownTzids.add(parsedRecId.unknownTzid);
      }

      const dtStart = find('DTSTART');
      if (dtStart) {
        const parsed = parseIcsDateValue(dtStart.value, dtStart.params);
        if ('invalid' in parsed) {
          warning = `DTSTART 格式无法识别（${dtStart.value}），已忽略日期`;
        } else {
          scheduledAt = parsed.value;
          scheduledHasTime = parsed.hasTime;
          if (parsed.unknownTzid) unknownTzids.add(parsed.unknownTzid);
          if (parsed.epochMs !== undefined && find('RRULE')) {
            const raw = dtStart.value.trim();
            startMs = parsed.epochMs;
            zonedStart = { ymd: `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`,
              suffix: raw.slice(8), params: dtStart.params };
          }
        }
      }

      const dtEnd = find('DTEND') ?? find('X-SIUTRACKER-SCHEDULED-END');
      if (dtEnd) {
        const parsed = parseIcsDateValue(dtEnd.value, dtEnd.params);
        if ('invalid' in parsed || !scheduledAt || parsed.hasTime !== scheduledHasTime || parsed.value <= scheduledAt) {
          invalidEnd = true;
          warning = warning ? `${warning}；DTEND 无效` : `结束时间无效（${dtEnd.value}），已忽略`;
        } else {
          if (parsed.unknownTzid) unknownTzids.add(parsed.unknownTzid);
          const end = dtEnd.name === 'DTEND' && !scheduledHasTime ? addDaysYmd(parsed.value, -1) : parsed.value;
          if (end > scheduledAt) scheduledEndAt = end;
          if (zonedStart && startMs !== undefined && parsed.epochMs !== undefined) {
            zonedStart.durationMs = parsed.epochMs - startMs;
          }
        }
      }

      const due = find('DUE') ?? find('X-SIUTRACKER-DUE');
      if (due) {
        const parsed = parseIcsDateValue(due.value, due.params);
        if ('invalid' in parsed) {
          warning = warning ? `${warning}；DUE 无效` : `DUE 格式无法识别（${due.value}）`;
        } else {
          dueAt = parsed.value;
          if (parsed.unknownTzid) unknownTzids.add(parsed.unknownTzid);
        }
      }
      const clearDue = !due && find('X-SIUTRACKER-CLEAR-DUE')?.value.trim().toUpperCase() === 'TRUE';
      const dueOnly = !!dueAt && activeKind === 'VEVENT' && find('X-SIUTRACKER-DUE-ONLY')?.value.trim().toUpperCase() === 'TRUE';
      const completedProp = find('COMPLETED');
      const completed = completedProp && parseIcsDateValue(completedProp.value, completedProp.params);
      const completedAt = completed && !('invalid' in completed) && completed.epochMs !== undefined
        ? new Date(completed.epochMs).toISOString() : null;

      const exdateSet = new Set<string>();
      for (const exProp of props) {
        if (exProp.name !== 'EXDATE') continue;
        for (const rawTok of exProp.value.split(',')) {
          if (!rawTok.trim()) continue;
          const parsedEx = parseIcsDateValue(rawTok, exProp.params);
          if (!('invalid' in parsedEx)) {
            exdateSet.add(parsedEx.value.slice(0, 10));
            if (parsedEx.unknownTzid) unknownTzids.add(parsedEx.unknownTzid);
          }
        }
      }

      if (activeKind === 'VEVENT' && scheduledAt === null && !(status === 'CANCELLED' && recurrenceIdYmd !== null)) {
        warning = warning ?? 'VEVENT 缺少 DTSTART，已按无日期导入（未编造日期）';
      }
      for (const tz of unknownTzids) {
        const msg = `未能识别的时区（${tz}），已按本地时间解析`;
        warning = warning ? `${warning}；${msg}` : msg;
      }

      const rruleProp = find('RRULE');
      const parsedRrule = rruleProp ? parseRruleInternal(rruleProp.value, zonedStart?.ymd ?? scheduledAt ?? dueAt) : null;
      if (rruleProp && !parsedRrule) warning = [warning, '重复规则无效或暂不支持，已忽略'].filter(Boolean).join('；');
      const recurrence = parsedRrule
        ? normalizeRecurrenceExclusions({
            ...parsedRrule.rule,
            ...(exdateSet.size ? { skipDates: [...exdateSet] } : {}),
          })
        : null;

      const item: ParsedIcsComponent = {
        kind: activeKind,
        index,
        sequence: Number.isSafeInteger(sequence) && sequence > 0 ? sequence : 0,
        uid,
        recurrenceId,
        legacyRecurrenceId: rawRecurrenceId !== recurrenceId ? rawRecurrenceId : undefined,
        recurrenceIdYmd,
        relatedParentUid,
        summary,
        description,
        status,
        completedAt,
        priority,
        categories,
        scheduledAt,
        scheduledEndAt,
        scheduledHasTime,
        dueAt,
        recurrence,
        clearDue,
        dueOnly,
        invalidEnd,
        zonedStart,
        rruleCount: parsedRrule?.rule.maxCount,
        rruleUntil: parsedRrule?.until,
        ...(parsedRrule?.bySetPos !== undefined ? { rruleBySetPos: parsedRrule.bySetPos } : {}),
        ...(parsedRrule?.byDayList !== undefined ? { rruleByDayList: parsedRrule.byDayList } : {}),
        warning,
      };
      // Collapse revisions before creating tags or links. UID-less entries are independent.
      const key = uid ? dedupKey(uid, recurrenceId) : null;
      const position = key ? positionByKey.get(key) : undefined;
      if (position === undefined) {
        if (key) positionByKey.set(key, items.length);
        items.push(item);
      } else if (item.sequence >= items[position]!.sequence) {
        items[position] = item;
      }
      activeKind = null;
      props = [];
      continue;
    }
    if (activeKind) {
      const parsed = parseIcsLine(line);
      if (parsed) props.push(parsed);
    }
  }

  for (const item of items) {
    if (item.warning) warnings.push({ index: item.index, summary: item.summary || '（无标题）', reason: item.warning });
  }
  return { items, warnings };
}

function dedupKey(uid: string, recurrenceId: string | null): string {
  return `${uid.length}:${uid}${recurrenceId ?? ''}`;
}

export function normalizeIcsSubscriptionUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const rewritten = trimmed.replace(/^webcals?:\/\//i, 'https://');
  const g: unknown = globalThis;
  if (typeof g !== 'object' || g === null || !('URL' in g) || typeof g.URL !== 'function') return null;
  try {
    const parsed: unknown = Reflect.construct(g.URL, [rewritten]);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'protocol' in parsed &&
      'hostname' in parsed &&
      'href' in parsed &&
      typeof parsed.protocol === 'string' &&
      typeof parsed.hostname === 'string' &&
      typeof parsed.href === 'string' &&
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.hostname.length > 0
    ) {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function taskUid(task: Task): string {
  return (task.externalIcsUid || `${task.id}@siutracker.local`).replace(/[\r\n]/g, '');
}

function planIcsImport(rawText: string, state: AppState, nextId?: IdGenerator, defaultParentId: string | null = null) {
  const { items, warnings } = parseIcsComponents(rawText);
  const byKey = new Map<string, Task>();
  const masterIds = new Map<string, string>();
  let maxOrder = 0;
  for (const task of Object.values(state.tasks)) {
    if (task.deletedAt !== null) continue;
    if (task.parentId === defaultParentId) maxOrder = Math.max(maxOrder, task.order);
    const uid = taskUid(task);
    const key = dedupKey(uid, task.externalIcsRecurrenceId ?? null);
    if (byKey.has(key)) continue;
    byKey.set(key, task);
    if (!task.externalIcsRecurrenceId) masterIds.set(uid, task.id);
  }
  const entries: { id: string; item: ParsedIcsComponent; existing?: Task }[] = [];
  const parents = new Map<string, string | null>();
  let created = 0;
  let previewId = 0;
  // Earlier imports stored the original TZID wall value without its zone.
  // Only migrate an unclaimed record; a floating exception may exist separately.
  const incoming = new Set<string>();
  for (const item of items) {
    if (item.uid && item.recurrenceId) incoming.add(dedupKey(item.uid, item.recurrenceId));
  }
  for (const item of items) {
    let existing = item.uid ? byKey.get(dedupKey(item.uid, item.recurrenceId)) : undefined;
    if (!existing && item.uid && item.legacyRecurrenceId) {
      const legacyKey = dedupKey(item.uid, item.legacyRecurrenceId);
      const previous = byKey.get(legacyKey);
      if (previous && !incoming.has(legacyKey) && !parents.has(previous.id)) existing = previous;
    }
    let id = existing?.id;
    if (!id) {
      if (nextId) {
        id = nextId();
        if (!id.trim() || id in state.tasks || parents.has(id)) {
          warnings.push({ index: item.index, summary: item.summary, reason: '待办编号冲突，已跳过该条目' });
          continue;
        }
      } else {
        do { id = `preview-${++previewId}`; } while (id in state.tasks);
      }
      created += 1;
    }
    entries.push({ id, item, existing });
    parents.set(id, existing ? existing.parentId : defaultParentId);
    if (item.uid && !item.recurrenceId) masterIds.set(item.uid, id);
  }

  let linkedChildren = 0;
  for (const { id, item } of entries) {
    if (!item.relatedParentUid || item.relatedParentUid === item.uid) continue;
    const parent = masterIds.get(item.relatedParentUid);
    if (!parent) continue;
    let cursor: string | null = parent;
    const seen = new Set<string>([id]);
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      cursor = parents.has(cursor) ? parents.get(cursor)! : state.tasks[cursor]?.parentId ?? null;
    }
    if (cursor) continue;
    parents.set(id, parent);
    linkedChildren += 1;
  }
  return { entries, parents, maxOrder, created, updated: entries.length - created, linkedChildren, warnings };
}

export function previewIcsImport(rawText: string, existingState: AppState): IcsImportPreview {
  const { entries, created, updated, linkedChildren, warnings } = planIcsImport(rawText, existingState);
  return { totalFound: entries.length, toCreate: created, toUpdate: updated, linkedChildren, warnings };
}

export function applyIcsImport(
  initialState: AppState,
  rawText: string,
  nowIso: string,
  nextId: IdGenerator,
  defaultStatus: 'active' | 'inbox' = 'active',
  defaultParentId: string | null = null,
): IcsImportResult {
  const target = defaultParentId && initialState.tasks[defaultParentId]?.deletedAt === null ? defaultParentId : null;
  const plan = planIcsImport(rawText, initialState, nextId, target);
  const { entries, parents, created, updated, linkedChildren, warnings } = plan;
  if (!entries.length) return { state: initialState, created, updated, linkedChildren, warnings };
  let state: AppState = { ...initialState, tasks: { ...initialState.tasks } };
  let maxOrder = plan.maxOrder;
  for (const { id, item, existing } of entries) {
    const tagIds = new Set(existing?.tagIds);
    for (const category of item.categories) {
      const result = createTag(state, category, null, nowIso, nextId);
      state = result.state;
      if (result.tag) tagIds.add(result.tag.id);
    }
    let status = existing?.status ?? defaultStatus;
    if (!existing?.nonCompletable) {
      if (item.status === 'COMPLETED' || (!item.status && item.completedAt)) status = 'done';
      else if (item.status === 'CANCELLED') status = 'abandoned';
      else if (isTaskClosed(status) && (item.status === 'NEEDS-ACTION' || item.status === 'IN-PROCESS' ||
          (item.status === 'CONFIRMED' && status === 'abandoned'))) status = 'active';
    }
    // Missing or malformed dates in a partial refresh must not erase local edits.
    const scheduledAt = item.dueOnly ? null : item.scheduledAt ?? existing?.scheduledAt ?? null;
    const scheduledEndAt = item.dueOnly ? null : !item.scheduledAt || (item.invalidEnd && scheduledAt === existing?.scheduledAt)
      ? existing?.scheduledEndAt ?? null : item.scheduledEndAt;
    const dueAt = item.clearDue ? null : item.dueAt ?? existing?.dueAt ?? null;
    let recurrence = item.recurrence ?? existing?.recurrence ?? null;
    if (item.zonedStart && item.scheduledAt && item.recurrence) {
      const shift = diffDaysYmd(item.zonedStart.ymd, item.scheduledAt);
      if (shift && item.recurrence.weekdays) {
        recurrence = { ...item.recurrence, weekdays: item.recurrence.weekdays.map((d) => (d + shift + 7) % 7) };
      }
    }
    const task: Task = {
      ...(existing ?? {
        id, order: (maxOrder += 1000), createdAt: nowIso, deletedAt: null,
        isPinned: false, pinnedOrder: null, isFocused: false, focusedDate: null, focusOrder: null,
        childSortOverride: null,
        ...(item.uid ? { externalIcsUid: item.uid } : {}),
      }),
      ...(item.recurrenceId ? { externalIcsRecurrenceId: item.recurrenceId } : {}),
      parentId: parents.get(id)!,
      title: item.summary || existing?.title || '（无标题）',
      note: item.description || existing?.note || '',
      status,
      completedAt: status === 'done' ? item.completedAt ?? existing?.completedAt ?? nowIso : null,
      abandonedAt: status === 'abandoned' ? existing?.abandonedAt ?? nowIso : null,
      priority: item.priority === 'inherit' ? existing?.priority ?? 'inherit' : item.priority,
      scheduledAt,
      scheduledEndAt,
      scheduledHasTime: !!scheduledAt && scheduledAt.length > 10,
      dueAt,
      dueHasTime: !!dueAt && dueAt.length > 10,
      recurrence: existing?.nonCompletable ? null : recurrence,
      tagIds: [...tagIds],
      updatedAt: nowIso,
      rev: (existing?.rev ?? 0) + 1,
    };
    if (dueAt) delete task.clearDue;
    else if (item.clearDue) task.clearDue = true;
    if (isTaskClosed(status) || scheduledAt !== existing?.scheduledAt || scheduledEndAt !== existing?.scheduledEndAt || dueAt !== existing?.dueAt) {
      task.snoozedUntil = null;
    }
    if (status === 'abandoned') {
      task.isFocused = false;
      task.focusedDate = null;
      task.focusOrder = null;
    }
    state.tasks[id] = task;
  }

  // Resolve scope only after forward references and the complete parent chain exist.
  for (const { id } of entries) {
    const task = state.tasks[id]!;
    if (!task.parentId) continue;
    const parent = state.tasks[task.parentId];
    if (!parent || parent.deletedAt !== null) continue;
    if (!parent.isList) {
      if (parents.has(parent.id)) parent.isList = true;
      else state.tasks[parent.id] = { ...parent, isList: true, updatedAt: nowIso, rev: parent.rev + 1 };
    }
    if (!isTaskClosed(task.status)) task.status = isInInboxScope(state.tasks, parent.id) ? 'inbox' : 'active';
  }
  return { state, created, updated, linkedChildren, warnings };
}

function formatIcsDateProp(propName: string, value: string, hasTime: boolean): string {
  const digits = value.slice(0, 10).replace(/-/g, '');
  if (!hasTime || value.length < 16) {
    return `${propName};VALUE=DATE:${digits}`;
  }
  const time = value.slice(11, 19).replace(/:/g, '').padEnd(6, '0');
  return `${propName}:${digits}T${time}`;
}

function formatUtcStamp(nowIso: string): string {
  const d = new Date(nowIso);
  if (Number.isNaN(d.getTime())) return '19700101T000000Z';
  return d.toISOString().slice(0, 19).replace(/[-:]/g, '') + 'Z';
}

export function exportIcs(state: AppState, mode: IcsExportMode, nowIso: string): string {
  const stamp = formatUtcStamp(nowIso);
  const liveTasks = Object.values(state.tasks)
    .filter((t) => t.deletedAt === null && (mode === 'vtodo' || t.scheduledAt || t.dueAt))
    .sort((a, b) => (a.createdAt !== b.createdAt ? (a.createdAt < b.createdAt ? -1 : 1) : a.id < b.id ? -1 : 1));
  const uidById = new Map<string, string>();
  for (const t of liveTasks) {
    uidById.set(t.id, taskUid(t));
  }

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SiuTracker//SiuTracker//EN',
    'CALSCALE:GREGORIAN',
  ];

  const comp = mode === 'vtodo' ? 'VTODO' : 'VEVENT';
  for (const task of liveTasks) {
    lines.push(`BEGIN:${comp}`);
    lines.push(`UID:${uidById.get(task.id)!}`);
    if (task.externalIcsRecurrenceId) {
      const recId = task.externalIcsRecurrenceId.replace(/[\r\n]/g, '');
      lines.push(`RECURRENCE-ID${/^\d{8}$/.test(recId) ? ';VALUE=DATE' : ''}:${recId}`);
    }
    lines.push(`DTSTAMP:${stamp}`);
    lines.push(`SUMMARY:${escapeIcsText(task.title)}`);
    if (task.note) lines.push(`DESCRIPTION:${escapeIcsText(task.note)}`);
    if (task.clearDue && !task.dueAt) lines.push('X-SIUTRACKER-CLEAR-DUE:TRUE');

    if (mode === 'vtodo') {
      const icsStatus =
        task.status === 'done'
          ? 'COMPLETED'
          : task.status === 'abandoned'
            ? 'CANCELLED'
            : 'NEEDS-ACTION';
      lines.push(`STATUS:${icsStatus}`);
      if (task.completedAt && task.status === 'done') {
        lines.push(`COMPLETED:${formatUtcStamp(task.completedAt)}`);
      }
      if (task.scheduledAt) {
        lines.push(formatIcsDateProp('DTSTART', task.scheduledAt, task.scheduledHasTime));
        if (task.scheduledEndAt) {
          lines.push(formatIcsDateProp('X-SIUTRACKER-SCHEDULED-END', task.scheduledEndAt, task.scheduledHasTime));
        }
      }
      if (task.dueAt) {
        lines.push(formatIcsDateProp('DUE', task.dueAt, task.dueHasTime));
      }
    } else {
      const start = task.scheduledAt ?? task.dueAt!;
      const hasTime = task.scheduledAt ? task.scheduledHasTime : task.dueHasTime;
      lines.push(formatIcsDateProp('DTSTART', start, hasTime));
      if (task.dueAt) {
        lines.push(formatIcsDateProp('X-SIUTRACKER-DUE', task.dueAt, task.dueHasTime));
        if (!task.scheduledAt) lines.push('X-SIUTRACKER-DUE-ONLY:TRUE');
      }
      if (!hasTime) {
        const endInclusive = task.scheduledEndAt ? task.scheduledEndAt.slice(0, 10) : start.slice(0, 10);
        lines.push(`DTEND;VALUE=DATE:${addDaysYmd(endInclusive, 1).replace(/-/g, '')}`);
      } else if (task.scheduledEndAt) {
        lines.push(formatIcsDateProp('DTEND', task.scheduledEndAt, true));
      }
      lines.push(`STATUS:${task.status === 'abandoned' ? 'CANCELLED' : 'CONFIRMED'}`);
    }

    const prio = toIcsPriority(task.priority);
    if (prio !== null) lines.push(`PRIORITY:${prio}`);

    const tagNames = liveTagNames(state, task).map(escapeIcsText);
    if (tagNames.length > 0) lines.push(`CATEGORIES:${tagNames.join(',')}`);

    if (task.parentId && uidById.has(task.parentId)) {
      lines.push(`RELATED-TO;RELTYPE=PARENT:${uidById.get(task.parentId)!}`);
    }
    if (task.recurrence) {
      const rrule = formatRrule(task.recurrence);
      if (rrule) {
        lines.push(`RRULE:${rrule}`);
        if (task.recurrence.skipDates && task.recurrence.skipDates.length > 0) {
          const start = task.scheduledAt ?? task.dueAt;
          const time = start?.slice(11, 19).replace(/:/g, '');
          const suffix = time ? `T${time.padEnd(6, '0')}` : '';
          const dates = task.recurrence.skipDates.map((d) => d.replace(/-/g, '') + suffix);
          lines.push(`${time ? 'EXDATE' : 'EXDATE;VALUE=DATE'}:${dates.join(',')}`);
        }
      }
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

function liveTagNames(state: AppState, task: Task): string[] {
  const names: string[] = [];
  for (const id of task.tagIds) {
    const tag = state.tags[id];
    if (tag?.deletedAt === null) names.push(tag.name);
  }
  return names;
}

/** Iterative pre-order traversal keeps both archive formats safe for deep outlines. */
function* archiveRows(state: AppState, groupInbox = false) {
  const map = new Map<string | null, Task[]>();
  for (const task of Object.values(state.tasks)) {
    if (task.deletedAt !== null) continue;
    const key = task.parentId && state.tasks[task.parentId]?.deletedAt === null ? task.parentId : null;
    const bucket = map.get(key) ?? [];
    bucket.push(task);
    map.set(key, bucket);
  }
  for (const bucket of map.values()) {
    bucket.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  const roots = map.get(null) ?? [];
  if (groupInbox) roots.sort((a, b) => Number(a.status === 'inbox') - Number(b.status === 'inbox'));
  const stack = [{ items: roots, index: 0 }];
  while (stack.length) {
    const frame = stack[stack.length - 1]!;
    const task = frame.items[frame.index++];
    if (!task) {
      stack.pop();
      continue;
    }
    yield { task, depth: stack.length - 1 };
    const children = map.get(task.id);
    if (children) stack.push({ items: children, index: 0 });
  }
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
  const path: string[] = [];
  for (const { task, depth } of archiveRows(state)) {
    path.length = depth;
    const fields = [
      task.id, task.parentId ?? '', path.join(' / '), task.title, task.status, task.priority,
      String(task.isPinned), String(task.isFocused), task.scheduledAt ?? '', task.scheduledEndAt ?? '',
      task.dueAt ?? '', task.recurrence ? formatRecurrenceLabel(task.recurrence) : '',
      liveTagNames(state, task).join('; '), task.note, task.createdAt, task.updatedAt, task.completedAt ?? '',
    ];
    rows.push(fields.map(csvCell).join(','));
    path.push(task.title);
  }
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}

/** Exports live tasks as a readable indented Markdown checklist archive grouped by Inbox and Tasks. */
export function exportMarkdown(state: AppState): string {
  const lines: string[] = ['# SiuTracker 导出', ''];
  let inbox: boolean | undefined;
  for (const { task, depth } of archiveRows(state, true)) {
    if (depth === 0 && inbox !== (task.status === 'inbox')) {
      if (inbox !== undefined) lines.push('');
      inbox = task.status === 'inbox';
      lines.push(inbox ? '## 收集箱' : '## 待办', '');
    }
    const indent = '  '.repeat(depth);
    const isAbandoned = task.status === 'abandoned';
    const box = task.status === 'done' ? '[x]' : isAbandoned ? '[-]' : '[ ]';
    const meta: string[] = [];
    if (task.priority !== 'inherit' && task.priority !== 'none') meta.push(`!${task.priority}`);
    if (task.isPinned) meta.push('置顶');
    if (task.isFocused) meta.push('焦点');
    if (task.scheduledAt) {
      meta.push(task.scheduledEndAt ? `计划:${task.scheduledAt}–${task.scheduledEndAt}` : `计划:${task.scheduledAt}`);
    }
    if (task.dueAt) meta.push(`截止:${task.dueAt}`);
    else if (task.clearDue && task.scheduledAt) meta.push('无截止');
    if (task.recurrence) meta.push(`重复:${formatRecurrenceLabel(task.recurrence)}`);
    for (const name of liveTagNames(state, task)) meta.push(`#${name}`);
    const suffix = meta.length > 0 ? ` _(${meta.join(' · ')})_` : '';
    const title = task.title.replace(/\r\n?|\n/g, ' ');
    const displayTitle = isAbandoned ? `~~${title}~~` : title;
    lines.push(`${indent}- ${box} ${displayTitle}${suffix}`);
    if (task.note.trim()) {
      for (const noteLine of task.note.replace(/\r\n?/g, '\n').split('\n')) {
        lines.push(`${indent}  > ${noteLine}`);
      }
    }
  }
  if (inbox !== undefined) lines.push('');
  return lines.join('\n');
}

function pickMonthlyBySetPos(
  year: number,
  month1To12: number,
  weekdays: readonly number[],
  bySetPos: number,
): string | null {
  if (bySetPos === 0 || weekdays.length === 0) return null;
  const wdSet = new Set(weekdays);
  const totalDays = daysInMonth(year, month1To12);
  const matches: number[] = [];
  for (let d = 1; d <= totalDays; d += 1) {
    const ymd = buildYmd(year, month1To12, d);
    if (wdSet.has(weekdayOfYmd(ymd))) matches.push(d);
  }
  if (matches.length === 0) return null;
  const idx = bySetPos > 0 ? bySetPos - 1 : matches.length + bySetPos;
  if (idx < 0 || idx >= matches.length) return null;
  return buildYmd(year, month1To12, matches[idx]!);
}

export function parseIcsOverlayEvents(
  rawText: string,
  meta: { id: string; name: string; color?: string },
  rangeStartYmd: string,
  rangeEndYmd: string,
): IcsOverlayEvent[] {
  if (rangeStartYmd.length !== 10 || rangeEndYmd.length !== 10 || !parseYmd(rangeStartYmd) ||
      !parseYmd(rangeEndYmd) || rangeStartYmd > rangeEndYmd) {
    return [];
  }
  const { items } = parseIcsComponents(rawText);
  const color = meta.color?.trim() || '#2b5f8a';

  const overriddenKeys = new Set<string>();
  for (const item of items) {
    if (item.kind === 'VEVENT' && item.uid && item.recurrenceIdYmd && (item.scheduledAt || item.status === 'CANCELLED')) {
      overriddenKeys.add(dedupKey(item.uid, item.recurrenceIdYmd));
    }
  }

  const events: IcsOverlayEvent[] = [];
  const seenInstanceIds = new Set<string>();

  for (const item of items) {
    if (item.kind !== 'VEVENT' || item.status === 'CANCELLED' || !item.scheduledAt) continue;
    const start = item.scheduledAt;
    const baseDay = start.slice(0, 10);
    const span = item.scheduledEndAt ? diffDaysYmd(baseDay, item.scheduledEndAt) : 0;
    const eventId = item.uid ?? `ev-${item.index}`;
    const zone = item.zonedStart;
    const rule = item.recurrence;
    const excluded = new Set(rule?.skipDates);
    const until = item.rruleUntil;

    // Expand on the source calendar. The same wall time can have a different
    // local day and offset after either zone moves into or out of DST.
    const emit = (day: string): void => {
      let startYmd = day;
      let startTime = item.scheduledHasTime ? start.slice(11, 16) : null;
      let endTime = item.scheduledHasTime && item.scheduledEndAt ? item.scheduledEndAt.slice(11, 16) : null;
      let endYmd: string | undefined;
      if (zone) {
        const parsed = parseIcsDateValue(day.replace(/-/g, '') + zone.suffix, zone.params);
        if ('invalid' in parsed || parsed.epochMs === undefined) return;
        startYmd = parsed.value.slice(0, 10);
        startTime = parsed.value.slice(11, 16);
        if (zone.durationMs !== undefined) {
          const end = formatLocalIso(new Date(parsed.epochMs + zone.durationMs));
          endYmd = end.slice(0, 10);
          endTime = end.slice(11, 16);
        }
      }
      endYmd ??= span ? addDaysYmd(startYmd, span) : startYmd;
      if (startYmd > rangeEndYmd || endYmd < rangeStartYmd) return;
      // Keep the true endpoint for copying into a task, but do not count a
      // midnight finish as occupying the following day.
      if (endYmd === rangeStartYmd && startYmd < endYmd && endTime === '00:00') return;
      if (until && (until.length === 10 ? day : `${startYmd}T${startTime ?? '00:00'}`) > until) return;
      if (excluded.has(startYmd) || (!item.recurrenceId && item.uid && overriddenKeys.has(dedupKey(item.uid, startYmd)))) return;
      let instanceId = `${meta.id}:${eventId}:${startYmd}`;
      if (seenInstanceIds.has(instanceId)) {
        instanceId += `:${item.index}:${day}`;
      }
      seenInstanceIds.add(instanceId);
      events.push({
        instanceId,
        eventId,
        subscriptionId: meta.id,
        calendarName: meta.name,
        color,
        title: item.summary || '（无标题）',
        description: item.description,
        allDay: !item.scheduledHasTime,
        startYmd,
        endYmd,
        startTime,
        endTime,
      });
    };

    let cursor = zone?.ymd ?? baseDay;
    if (!rule) {
      emit(cursor);
      continue;
    }
    const endDay = until && until.slice(0, 10) < rangeEndYmd ? until.slice(0, 10) : rangeEndYmd;
    const last = zone && endDay < '9999-12-30' ? addDaysYmd(endDay, 2) : endDay;
    if (cursor > last) continue;
    // Skip whole cycles instead of dropping series older than a fixed step cap.
    // COUNT includes EXDATEs and overridden instances, not invalid calendar days.
    const elapsed = diffDaysYmd(cursor, rangeStartYmd) - span - (zone ? 2 : 0);
    let count = 0;
    if (elapsed > 0 && (rule.freq === 'daily' || rule.freq === 'weekly')) {
      const period = rule.interval * (rule.freq === 'weekly' ? 7 : 1);
      const cycles = Math.floor(elapsed / period);
      if (cycles > 0 && (!rule.weekdays || rule.weekdays.includes(weekdayOfYmd(cursor)))) {
        cursor = addDaysYmd(cursor, cycles * period);
        count = cycles * (rule.weekdays?.length ?? 1);
      }
    }
    const rawRule = { ...rule, skipDates: undefined };
    const bySetPos = rule.freq === 'monthly' && !rule.monthDayNth ? item.rruleBySetPos : undefined;
    const byDay = item.rruleByDayList;
    while (cursor.length === 10 && cursor <= last && (item.rruleCount === undefined || count < item.rruleCount)) {
      const clamped = (rule.freq === 'yearly' || rule.freq === 'monthly') && rule.anchorDay &&
        Number(cursor.slice(8)) !== rule.anchorDay && cursor !== (zone?.ymd ?? baseDay);
      if (!clamped) {
        count += 1;
        emit(cursor);
      }
      if (item.rruleCount !== undefined && count >= item.rruleCount) break;
      if (bySetPos && byDay) {
        const date = parseYmd(cursor)!;
        let monthIndex = date.year * 12 + date.month - 1;
        let next: string | null = null;
        while (!next) {
          monthIndex += rule.interval;
          const year = Math.floor(monthIndex / 12);
          const month = monthIndex % 12 + 1;
          if (year > 9999 || buildYmd(year, month, 1) > last) break;
          next = pickMonthlyBySetPos(year, month, byDay, bySetPos);
        }
        if (!next) break;
        cursor = next;
      } else {
        const nextCursor = advanceDateByRule(cursor, rawRule);
        if (nextCursor <= cursor) break;
        cursor = nextCursor;
      }
    }
  }

  events.sort((a, b) => {
    if (a.startYmd !== b.startYmd) return a.startYmd < b.startYmd ? -1 : 1;
    const allDayDiff = (a.allDay ? 0 : 1) - (b.allDay ? 0 : 1);
    if (allDayDiff !== 0) return allDayDiff;
    const stA = a.startTime ?? '';
    const stB = b.startTime ?? '';
    if (stA !== stB) return stA < stB ? -1 : 1;
    if (a.title !== b.title) return a.title < b.title ? -1 : 1;
    return a.instanceId < b.instanceId ? -1 : a.instanceId > b.instanceId ? 1 : 0;
  });
  return events;
}
