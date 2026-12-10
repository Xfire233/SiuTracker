import type { IdGenerator } from './ports';
import { advanceDateByRule, formatRecurrenceLabel, normalizeRecurrenceExclusions } from './recurrence';
import { utf8Encode } from './syncCrypto';
import { createTag } from './tags';
import { addDaysYmd, buildYmd, daysInMonth, diffDaysYmd, formatLocalYmd, pad2, parseYmd, weekdayOfYmd } from './time';
import { isDescendant } from './tree';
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
  uid: string | null;
  recurrenceId: string | null;
  recurrenceIdYmd: string | null;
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
  exdates: string[];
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

  const candidate = WINDOWS_TO_IANA_TZ[cleaned] ?? cleaned;
  let resolved: string | null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate });
    resolved = candidate;
  } catch {
    resolved = null;
  }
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
      hour12: false,
    });
    if (zonedFormatterCache.size < 200) zonedFormatterCache.set(ianaTz, fmt);
    return fmt;
  } catch {
    return null;
  }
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
  const fmt = getZonedFormatter(ianaTz);
  if (!fmt) return null;
  const targetUtcMs = Date.UTC(year, month - 1, day, hour, minute, Math.min(59, second));
  if (!Number.isFinite(targetUtcMs)) return null;

  let epochMs = targetUtcMs;
  for (let iter = 0; iter < 2; iter += 1) {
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
    if (h === 24) h = 0;
    const observedUtcMs = Date.UTC(y, m - 1, d, h, min, s);
    const diff = targetUtcMs - observedUtcMs;
    if (diff === 0) break;
    epochMs += diff;
  }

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
): { value: string; hasTime: boolean; unknownTzid?: string } | { invalid: true } {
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
  const rawTzid = params.TZID?.trim().replace(/^"+|"+$/g, '').trim();
  if (rawTzid) {
    const ianaTz = resolveIcsTimeZone(rawTzid);
    if (ianaTz) {
      const converted = convertZonedDateTimeToLocal(year, month, day, hour, minute, second, ianaTz);
      if (converted) {
        return {
          value: `${converted.ymd}T${converted.hm}`,
          hasTime: true,
        };
      }
    }
    return {
      value: `${dt[1]}-${dt[2]}-${dt[3]}T${dt[4]}:${dt[5]}`,
      hasTime: true,
      unknownTzid: rawTzid,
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

interface ParsedRruleMeta {
  rule: RecurrenceRule;
  bySetPos?: number;
  byDayList?: number[];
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
  const interval = Number.isInteger(intervalRaw) && intervalRaw >= 1 ? intervalRaw : 1;

  const untilRaw = parts.get('UNTIL');
  let endDate: string | undefined;
  if (untilRaw) {
    const parsedUntil = parseIcsDateValue(untilRaw, {});
    if (!('invalid' in parsedUntil)) {
      endDate = parsedUntil.value.slice(0, 10);
    }
  }

  const countRaw = parts.get('COUNT');
  let maxCount: number | undefined;
  if (countRaw !== undefined) {
    const n = Number(countRaw);
    if (Number.isInteger(n) && n >= 1 && n <= 999) {
      maxCount = n;
    } else if (Number.isInteger(n) && n > 999) {
      maxCount = 999;
    }
  }

  const byDayRaw = parts.get('BYDAY');
  const byDayTokens: Array<{ nth?: number; weekday: number }> = [];
  if (byDayRaw) {
    for (const rawTok of byDayRaw.split(',')) {
      const tok = rawTok.trim().toUpperCase();
      const m = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(tok);
      if (!m) continue;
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

  if (freq === 'DAILY') {
    return {
      rule: { freq: 'daily', interval, ...sharedLimits, basis: 'scheduled', resetChildrenOnRepeat: false },
    };
  }
  if (freq === 'WEEKLY') {
    return {
      rule: {
        freq: 'weekly',
        interval,
        ...(byDayList && byDayList.length > 0 ? { weekdays: byDayList } : {}),
        ...sharedLimits,
        basis: 'scheduled',
        resetChildrenOnRepeat: false,
      },
    };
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
        interval,
        ...(monthDayNth ? { monthDayNth } : {}),
        ...(anchorDay !== undefined ? { anchorDay } : {}),
        ...sharedLimits,
        basis: 'scheduled',
        resetChildrenOnRepeat: false,
      },
      ...(bySetPos !== undefined ? { bySetPos } : {}),
      ...(byDayList !== undefined ? { byDayList } : {}),
    };
  }
  const anchorDay = anchorDate ? parseYmd(anchorDate.slice(0, 10))?.day : undefined;
  return {
    rule: {
      freq: 'yearly',
      interval,
      ...(anchorDay !== undefined ? { anchorDay } : {}),
      ...sharedLimits,
      basis: 'scheduled',
      resetChildrenOnRepeat: false,
    },
  };
}

export function formatRrule(rule: RecurrenceRule): string | null {
  if (rule.calendar === 'lunar') return null;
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
    if (rule.monthDayNth) {
      const code = ICS_WEEKDAYS[rule.monthDayNth.weekday] ?? 'MO';
      parts.push(`BYDAY=${rule.monthDayNth.week}${code}`);
    }
  } else if (rule.freq === 'yearly') {
    parts.push('FREQ=YEARLY');
  }
  if (rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.endDate) parts.push(`UNTIL=${rule.endDate.replace(/-/g, '')}`);
  if (rule.maxCount !== undefined && rule.maxCount >= 1) parts.push(`COUNT=${Math.trunc(rule.maxCount)}`);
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
      const unknownTzids = new Set<string>();

      let recurrenceIdYmd: string | null = null;
      if (recIdProp) {
        const parsedRecId = parseIcsDateValue(recIdProp.value, recIdProp.params);
        if (!('invalid' in parsedRecId)) {
          recurrenceIdYmd = parsedRecId.value.slice(0, 10);
          if (parsedRecId.unknownTzid) unknownTzids.add(parsedRecId.unknownTzid);
        }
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
        }
      }

      const dtEnd = find('DTEND');
      if (dtEnd) {
        const parsed = parseIcsDateValue(dtEnd.value, dtEnd.params);
        if ('invalid' in parsed) {
          warning = warning ? `${warning}；DTEND 无效` : `DTEND 格式无法识别（${dtEnd.value}）`;
        } else {
          if (parsed.unknownTzid) unknownTzids.add(parsed.unknownTzid);
          if (!parsed.hasTime && scheduledAt && !scheduledHasTime) {
            // RFC 5545 all-day DTEND is exclusive; subtract one day for inclusive local span.
            const inclusiveEnd = addDaysYmd(parsed.value, -1);
            if (inclusiveEnd > scheduledAt) scheduledEndAt = inclusiveEnd;
          } else if (scheduledAt && parsed.value > scheduledAt) {
            scheduledEndAt = parsed.value;
          }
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
          if (parsed.unknownTzid) unknownTzids.add(parsed.unknownTzid);
        }
      }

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
      const exdates = [...exdateSet].sort();

      if (activeKind === 'VEVENT' && scheduledAt === null && !(status === 'CANCELLED' && recurrenceIdYmd !== null)) {
        warning = warning ?? 'VEVENT 缺少 DTSTART，已按无日期导入（未编造日期）';
      }
      for (const tz of unknownTzids) {
        const msg = `未能识别的时区（${tz}），已按本地时间解析`;
        warning = warning ? `${warning}；${msg}` : msg;
      }

      const rruleProp = find('RRULE');
      const parsedRrule = rruleProp ? parseRruleInternal(rruleProp.value, scheduledAt ?? dueAt) : null;
      const recurrence = parsedRrule
        ? normalizeRecurrenceExclusions({
            ...parsedRrule.rule,
            ...(exdates.length > 0 ? { skipDates: [...(parsedRrule.rule.skipDates ?? []), ...exdates] } : {}),
          })
        : null;

      if (warning) {
        warnings.push({ index, summary, reason: warning });
      }
      items.push({
        kind: activeKind,
        index,
        uid,
        recurrenceId,
        recurrenceIdYmd,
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
        exdates,
        ...(parsedRrule?.bySetPos !== undefined ? { rruleBySetPos: parsedRrule.bySetPos } : {}),
        ...(parsedRrule?.byDayList !== undefined ? { rruleByDayList: parsedRrule.byDayList } : {}),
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
  defaultParentId: string | null = null,
): IcsImportResult {
  const { items, warnings } = parseIcsComponents(rawText);
  let state: AppState = { ...initialState, tasks: { ...initialState.tasks }, tags: { ...initialState.tags } };
  const { byKey, byUid } = buildExistingUidMap(state);

  const defaultParent =
    defaultParentId !== null && state.tasks[defaultParentId] && state.tasks[defaultParentId]!.deletedAt === null
      ? state.tasks[defaultParentId]!
      : null;
  const resolvedDefaultParentId = defaultParent ? defaultParent.id : null;

  let maxOrder = 0;
  for (const t of Object.values(state.tasks)) {
    if (t.parentId === resolvedDefaultParentId && t.order > maxOrder) maxOrder = t.order;
  }

  let created = 0;
  let updated = 0;
  const createdIds: string[] = [];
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
    const isAbandoned = item.status === 'CANCELLED';
    const key = item.uid ? dedupKey(item.uid, item.recurrenceId) : null;
    const existing = key ? byKey.get(key) : undefined;

    if (existing) {
      const mergedTags = [...new Set([...existing.tagIds, ...tagIds])];
      const nextStatus: Task['status'] = isDone
        ? 'done'
        : isAbandoned
          ? 'abandoned'
          : existing.status === 'done' || existing.status === 'abandoned'
            ? 'active'
            : existing.status;
      const nextTask: Task = {
        ...existing,
        title: item.summary,
        note: item.description || existing.note,
        status: nextStatus,
        completedAt: isDone ? (existing.completedAt ?? nowIso) : null,
        abandonedAt: isAbandoned ? (existing.abandonedAt ?? nowIso) : null,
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
      parentId: resolvedDefaultParentId,
      order: maxOrder,
      title: item.summary,
      note: item.description,
      status: isDone ? 'done' : isAbandoned ? 'abandoned' : defaultStatus,
      completedAt: isDone ? nowIso : null,
      abandonedAt: isAbandoned ? nowIso : null,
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
    createdIds.push(id);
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
  if (
    resolvedDefaultParentId !== null &&
    createdIds.some((id) => state.tasks[id]?.parentId === resolvedDefaultParentId)
  ) {
    const parent = state.tasks[resolvedDefaultParentId];
    if (parent && parent.deletedAt === null && parent.isList !== true) {
      state.tasks[resolvedDefaultParentId] = {
        ...parent,
        isList: true,
        updatedAt: nowIso,
        rev: parent.rev + 1,
      };
    }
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
      lines.push(`STATUS:${task.status === 'abandoned' ? 'CANCELLED' : 'CONFIRMED'}`);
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
      const rrule = formatRrule(task.recurrence);
      if (rrule) {
        lines.push(`RRULE:${rrule}`);
        if (task.recurrence.skipDates && task.recurrence.skipDates.length > 0) {
          lines.push(`EXDATE;VALUE=DATE:${task.recurrence.skipDates.map((d) => d.replace(/-/g, '')).join(',')}`);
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
    if (task.recurrence) meta.push(`重复:${formatRecurrenceLabel(task.recurrence)}`);
    for (const tid of task.tagIds) {
      const tag = state.tags[tid];
      if (tag && tag.deletedAt === null) meta.push(`#${tag.name}`);
    }
    const suffix = meta.length > 0 ? ` _(${meta.join(' · ')})_` : '';
    const displayTitle = isAbandoned ? `~~${task.title}~~` : task.title;
    lines.push(`${indent}- ${box} ${displayTitle}${suffix}`);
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
  if (!parseYmd(rangeStartYmd) || !parseYmd(rangeEndYmd) || rangeStartYmd > rangeEndYmd) {
    return [];
  }
  const { items } = parseIcsComponents(rawText);
  const color = meta.color?.trim() || '#2b5f8a';

  const overriddenKeys = new Set<string>();
  for (const item of items) {
    if (item.kind === 'VEVENT' && item.uid && item.recurrenceIdYmd) {
      overriddenKeys.add(dedupKey(item.uid, item.recurrenceIdYmd));
    }
  }

  const events: IcsOverlayEvent[] = [];
  const seenInstanceIds = new Set<string>();

  for (const item of items) {
    if (item.kind !== 'VEVENT') continue;
    if (item.status === 'CANCELLED') continue;
    if (!item.scheduledAt) continue;

    const baseStartYmd = item.scheduledAt.slice(0, 10);
    const baseEndYmd = item.scheduledEndAt ? item.scheduledEndAt.slice(0, 10) : baseStartYmd;
    const spanDays = Math.max(0, diffDaysYmd(baseStartYmd, baseEndYmd));
    const allDay = !item.scheduledHasTime;
    const startTime =
      item.scheduledHasTime && item.scheduledAt.length >= 16 ? item.scheduledAt.slice(11, 16) : null;
    const endTime =
      item.scheduledHasTime && item.scheduledEndAt && item.scheduledEndAt.length >= 16
        ? item.scheduledEndAt.slice(11, 16)
        : null;
    const eventId = item.uid ?? `ev-${item.index}`;

    const emitInstance = (occStartYmd: string, occEndYmd: string): void => {
      let instanceId = `${meta.id}:${eventId}:${occStartYmd}`;
      if (seenInstanceIds.has(instanceId)) {
        instanceId = `${instanceId}:${item.index}`;
      }
      seenInstanceIds.add(instanceId);
      events.push({
        instanceId,
        eventId,
        subscriptionId: meta.id,
        calendarName: meta.name,
        color,
        title: item.summary,
        description: item.description,
        allDay,
        startYmd: occStartYmd,
        endYmd: occEndYmd,
        startTime,
        endTime,
      });
    };

    if (!item.recurrence) {
      if (baseEndYmd >= rangeStartYmd && baseStartYmd <= rangeEndYmd) {
        emitInstance(baseStartYmd, baseEndYmd);
      }
      continue;
    }

    const rule = item.recurrence;
    const effectiveEndYmd = rule.endDate && rule.endDate < rangeEndYmd ? rule.endDate : rangeEndYmd;
    if (baseStartYmd > effectiveEndYmd) continue;

    const exdateSet = new Set(item.exdates);
    const maxSteps = rule.freq === 'daily' || rule.freq === 'interval_days' ? 2000 : 400;
    const useMonthlyBySetPos =
      rule.freq === 'monthly' &&
      !rule.monthDayNth &&
      item.rruleBySetPos !== undefined &&
      item.rruleByDayList !== undefined &&
      item.rruleByDayList.length > 0;

    const rawRule: RecurrenceRule = {
      ...rule,
      skipDates: undefined,
      skipWeekdays: undefined,
      holidayMode: undefined,
    };

    let zeroMonth: number | null = null;
    if (useMonthlyBySetPos) {
      const parsedBase = parseYmd(baseStartYmd);
      if (parsedBase) zeroMonth = parsedBase.year * 12 + (parsedBase.month - 1);
    }

    let cursor: string | null = baseStartYmd;
    let occCount = 0;
    let steps = 0;

    while (cursor !== null && cursor <= effectiveEndYmd && steps < maxSteps) {
      steps += 1;
      occCount += 1;
      if (rule.maxCount !== undefined && occCount > rule.maxCount) break;

      const occEndYmd = spanDays > 0 ? addDaysYmd(cursor, spanDays) : cursor;
      const isExcluded = exdateSet.has(cursor);
      const isOverridden = item.uid !== null && overriddenKeys.has(dedupKey(item.uid, cursor));
      if (!isExcluded && !isOverridden && occEndYmd >= rangeStartYmd && cursor <= rangeEndYmd) {
        emitInstance(cursor, occEndYmd);
      }

      if (rule.maxCount !== undefined && occCount >= rule.maxCount) break;

      if (useMonthlyBySetPos && zeroMonth !== null) {
        let nextFound: string | null = null;
        for (let jump = 0; jump < 24; jump += 1) {
          zeroMonth += Math.max(1, rule.interval);
          const nextYear = Math.floor(zeroMonth / 12);
          const nextMonth = ((zeroMonth % 12) + 12) % 12 + 1;
          const picked = pickMonthlyBySetPos(nextYear, nextMonth, item.rruleByDayList!, item.rruleBySetPos!);
          if (picked && picked > cursor) {
            nextFound = picked;
            break;
          }
        }
        cursor = nextFound;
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
