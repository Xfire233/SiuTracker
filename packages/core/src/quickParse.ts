import { addDaysYmd, buildYmd, combineDateAndTime, parseYmd, startOfWeekYmd, weekdayOfYmd } from './time';
import type { ExplicitPriority, QuickParseResult, QuickTokenMatch } from './types';

const PRIORITY_TOKENS: Record<string, { value: ExplicitPriority; label: string }> = {
  '!紧急': { value: 'urgent', label: '紧急' },
  '!急': { value: 'urgent', label: '紧急' },
  '!p1': { value: 'urgent', label: '紧急' },
  '!高': { value: 'high', label: '高' },
  '!p2': { value: 'high', label: '高' },
  '!中': { value: 'medium', label: '中' },
  '!p3': { value: 'medium', label: '中' },
  '!低': { value: 'low', label: '低' },
  '!p4': { value: 'low', label: '低' },
  '!无': { value: 'none', label: '显式无' },
  '!p0': { value: 'none', label: '显式无' },
};

const WEEKDAY_CHAR: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  日: 0,
  天: 0,
};

const TIME_RE = /^(\d{1,2}):(\d{2})$/;
const FULL_DATE_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
const SHORT_DATE_RE = /^(\d{1,2})(?:-|月)(\d{1,2})[日号]?$/;
const REL_DAYS_RE = /^(\d{1,3})天后$/;
const REL_WEEKS_RE = /^(\d{1,2})周后$/;
const THIS_WEEKDAY_RE = /^(?:周|星期)([一二三四五六日天])$/;
const NEXT_WEEKDAY_RE = /^下(?:周|星期)([一二三四五六日天])$/;
const TAG_RE = /^#([\p{L}\p{N}_-]+)$/u;

function parseTimeSuffix(raw: string): string | null {
  const m = TIME_RE.exec(raw);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function parseDateWord(word: string, todayYmd: string): { ymd: string; label: string } | null {
  if (word === '今天' || word === '今日') return { ymd: todayYmd, label: '今天' };
  if (word === '明天' || word === '明日') return { ymd: addDaysYmd(todayYmd, 1), label: '明天' };
  if (word === '后天') return { ymd: addDaysYmd(todayYmd, 2), label: '后天' };
  if (word === '大后天') return { ymd: addDaysYmd(todayYmd, 3), label: '大后天' };

  const relDays = REL_DAYS_RE.exec(word);
  if (relDays) {
    const n = Number(relDays[1]);
    if (n >= 1 && n <= 365) return { ymd: addDaysYmd(todayYmd, n), label: `${n}天后` };
  }

  const relWeeks = REL_WEEKS_RE.exec(word);
  if (relWeeks) {
    const n = Number(relWeeks[1]);
    if (n >= 1 && n <= 52) return { ymd: addDaysYmd(todayYmd, n * 7), label: `${n}周后` };
  }

  const nextWd = NEXT_WEEKDAY_RE.exec(word);
  if (nextWd) {
    const target = WEEKDAY_CHAR[nextWd[1]!];
    if (target !== undefined) {
      const nextMon = addDaysYmd(startOfWeekYmd(todayYmd), 7);
      const offset = target === 0 ? 6 : target - 1;
      return { ymd: addDaysYmd(nextMon, offset), label: `下周${nextWd[1]}` };
    }
  }

  const thisWd = THIS_WEEKDAY_RE.exec(word);
  if (thisWd) {
    const target = WEEKDAY_CHAR[thisWd[1]!];
    if (target !== undefined) {
      const cur = weekdayOfYmd(todayYmd);
      const delta = (target - cur + 7) % 7;
      return { ymd: addDaysYmd(todayYmd, delta), label: `周${thisWd[1]}` };
    }
  }

  const full = FULL_DATE_RE.exec(word);
  if (full) {
    const candidate = buildYmd(Number(full[1]), Number(full[2]), Number(full[3]));
    if (parseYmd(candidate)) return { ymd: candidate, label: candidate };
  }

  const short = SHORT_DATE_RE.exec(word);
  if (short) {
    const month = Number(short[1]);
    const day = Number(short[2]);
    const year = Number(todayYmd.slice(0, 4));
    const thisYear = buildYmd(year, month, day);
    if (parseYmd(thisYear)) {
      const ymd = thisYear < todayYmd ? buildYmd(year + 1, month, day) : thisYear;
      if (parseYmd(ymd)) return { ymd, label: `${month}月${day}日` };
    }
  }

  return null;
}

/**
 * Pure rule-based quick-capture token parser.
 * Date/time tokens default to Scheduled Time (which also serves as default Due Time).
 */
export function parseQuickCapture(raw: string, todayYmd: string): QuickParseResult {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  const kept: string[] = [];
  const tokens: QuickTokenMatch[] = [];
  const tagNames: string[] = [];
  const seenTags = new Set<string>();
  let dateYmd: string | null = null;
  let timeHm: string | null = null;
  let priority: ExplicitPriority | null = null;

  for (const part of parts) {
    const normalizedBang = part.startsWith('！') ? `!${part.slice(1)}` : part;
    const prioHit = PRIORITY_TOKENS[normalizedBang.toLocaleLowerCase()];
    if (prioHit) {
      priority = prioHit.value;
      tokens.push({ kind: 'priority', raw: part, label: prioHit.label });
      continue;
    }

    const tagHit = TAG_RE.exec(part);
    if (tagHit) {
      const name = tagHit[1]!;
      const lower = name.toLocaleLowerCase();
      if (!seenTags.has(lower)) {
        seenTags.add(lower);
        tagNames.push(name);
      }
      tokens.push({ kind: 'tag', raw: part, label: `#${name}` });
      continue;
    }

    if (part.startsWith('@') && part.length > 1) {
      const body = part.slice(1);
      const timeOnly = parseTimeSuffix(body);
      if (timeOnly) {
        timeHm = timeOnly;
        tokens.push({ kind: 'time', raw: part, label: timeOnly });
        continue;
      }

      const dateOnly = parseDateWord(body, todayYmd);
      if (dateOnly) {
        dateYmd = dateOnly.ymd;
        tokens.push({ kind: 'date', raw: part, label: dateOnly.label });
        continue;
      }

      const combined = /^(.*?)(\d{1,2}:\d{2})$/.exec(body);
      if (combined && combined[1]) {
        const dHit = parseDateWord(combined[1], todayYmd);
        const tHit = parseTimeSuffix(combined[2]!);
        if (dHit && tHit) {
          dateYmd = dHit.ymd;
          timeHm = tHit;
          tokens.push({ kind: 'date', raw: part, label: `${dHit.label} ${tHit}` });
          continue;
        }
      }
    }

    kept.push(part);
  }

  const finalDate = dateYmd ?? (timeHm !== null ? todayYmd : null);
  const scheduledHasTime = timeHm !== null;
  const scheduledAt = finalDate !== null ? combineDateAndTime(finalDate, timeHm) : null;

  // Never erase the entire input into an empty title when the user typed only tokens.
  const title = kept.length > 0 ? kept.join(' ') : raw.trim();

  return {
    title,
    scheduledAt: kept.length > 0 ? scheduledAt : null,
    scheduledHasTime: kept.length > 0 ? scheduledHasTime : false,
    priority: kept.length > 0 ? priority : null,
    tagNames: kept.length > 0 ? tagNames : [],
    tokens: kept.length > 0 ? tokens : [],
  };
}
