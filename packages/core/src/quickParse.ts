import { findFirstMatchingRecurrenceDate, findNextLunarDate, formatRecurrenceLabel, normalizeRecurrenceExclusions } from './recurrence';
import { addDaysYmd, buildYmd, combineDateAndTime, daysInMonth, parseYmd, startOfWeekYmd, weekdayOfYmd } from './time';
import type {
  ExplicitPriority,
  FuzzyTimeConfig,
  FuzzyTimeSlotKey,
  QuickParseResult,
  QuickTokenMatch,
  RecurrenceRule,
} from './types';
import { createDefaultFuzzyTimes } from './viewConfig';

export interface QuickParseOptions {
  ignoreAutoDate?: boolean;
  ignoreAutoRecurrence?: boolean;
  fuzzyTimes?: FuzzyTimeConfig;
}

const DEFAULT_FUZZY_TIMES = createDefaultFuzzyTimes();

const FUZZY_PERIOD_SLOTS: ReadonlyArray<{ word: string; slot: FuzzyTimeSlotKey }> = [
  { word: '凌晨', slot: 'dawn' },
  { word: '早上', slot: 'earlyMorning' },
  { word: '早晨', slot: 'earlyMorning' },
  { word: '清晨', slot: 'earlyMorning' },
  { word: '上午', slot: 'morning' },
  { word: '中午', slot: 'noon' },
  { word: '下午', slot: 'afternoon' },
  { word: '傍晚', slot: 'evening' },
  { word: '晚上', slot: 'night' },
  { word: '夜里', slot: 'night' },
];

const FUZZY_PERIOD_FALSE_AFTER_RE = /^(?:茶|好|安|餐|场|市|报)/;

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

const CN_DIGIT: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const LUNAR_MONTH_MAP: Record<string, number> = {
  正: 1,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
  冬: 11,
  十一: 11,
  腊: 12,
  十二: 12,
};

const TIME_RE = /^(\d{1,2}):(\d{2})$/;
const TIME_RANGE_RE = /^(\d{1,2}:\d{2})\s*(?:[-~～至到])\s*(\d{1,2}:\d{2})$/;
const FULL_DATE_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
const SHORT_DATE_RE = /^(\d{1,2})(?:-|月)(\d{1,2})[日号]?$/;
const REL_DAYS_RE = /^(\d{1,3})天后$/;
const REL_WEEKS_RE = /^(\d{1,2})周后$/;
const THIS_WEEKDAY_RE = /^(?:周|星期)([一二三四五六日天])$/;
const NEXT_WEEKDAY_RE = /^下(?:周|星期)([一二三四五六日天])$/;
const TAG_RE = /^#([\p{L}\p{N}_-]+)$/u;
const ONLY_PUNCT_RE = /^[前\s,，.。!！?？;；:：、\-~～]+$/;

function parseChineseInt(raw: string): number | null {
  if (/^\d+$/.test(raw)) {
    return Number(raw);
  }
  if (raw.length === 1) {
    if (raw === '十') return 10;
    const d = CN_DIGIT[raw];
    return d !== undefined ? d : null;
  }
  const tenIdx = raw.indexOf('十');
  if (tenIdx >= 0) {
    const left = raw.slice(0, tenIdx);
    const right = raw.slice(tenIdx + 1);
    const tens = left === '' ? 1 : CN_DIGIT[left];
    const ones = right === '' ? 0 : CN_DIGIT[right];
    if (tens !== undefined && ones !== undefined) {
      return tens * 10 + ones;
    }
    return null;
  }
  return null;
}

function parseLunarMonth(raw: string): number | null {
  return LUNAR_MONTH_MAP[raw] ?? null;
}

function parseLunarDay(raw: string): number | null {
  if (raw === '二十' || raw === '廿') return 20;
  if (raw === '三十') return 30;
  if (raw.startsWith('初') && raw.length === 2) {
    const ch = raw[1]!;
    if (ch === '十') return 10;
    const d = CN_DIGIT[ch];
    return d !== undefined && d >= 1 && d <= 9 ? d : null;
  }
  if (raw.startsWith('十') && raw.length === 2) {
    const d = CN_DIGIT[raw[1]!];
    return d !== undefined && d >= 1 && d <= 9 ? 10 + d : null;
  }
  if (raw.startsWith('廿') && raw.length === 2) {
    const d = CN_DIGIT[raw[1]!];
    return d !== undefined && d >= 1 && d <= 9 ? 20 + d : null;
  }
  return null;
}

function parseWeekdayList(raw: string): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  for (const ch of raw) {
    const wd = WEEKDAY_CHAR[ch];
    if (wd !== undefined && !seen.has(wd)) {
      seen.add(wd);
      out.push(wd);
    }
  }
  return out;
}

function parseTimeSuffix(raw: string): string | null {
  const m = TIME_RE.exec(raw);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function formatHm(h: number, m: number): string {
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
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

function resolveUpcomingMonthDay(todayYmd: string, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const baseYear = Number(todayYmd.slice(0, 4));
  if (month === 2 && day === 29) {
    for (let y = baseYear; y <= baseYear + 8; y += 1) {
      const candidate = buildYmd(y, 2, 29);
      if (parseYmd(candidate) && candidate >= todayYmd) return candidate;
    }
    return null;
  }
  const thisYear = buildYmd(baseYear, month, day);
  if (!parseYmd(thisYear)) return null;
  if (thisYear >= todayYmd) return thisYear;
  const nextYear = buildYmd(baseYear + 1, month, day);
  return parseYmd(nextYear) ? nextYear : null;
}

interface RecurrenceMatch {
  rule: RecurrenceRule;
  start: number;
  end: number;
  matched: string;
  anchoredDateYmd: string | null;
}

const LUNAR_MONTH_PAT = '(正|冬|腊|十一|十二|[一二三四五六七八九十])';
const LUNAR_DAY_PAT = '(初[一二三四五六七八九十]|十[一二三四五六七八九]|廿[一二三四五六七八九]?|二十|三十)';

function matchRecurrenceInText(
  text: string,
  todayYmd: string,
  explicitAtMode: boolean,
): RecurrenceMatch | null {
  const patterns: Array<{
    re: RegExp;
    build: (m: RegExpExecArray) => { rule: RecurrenceRule; anchoredDateYmd?: string | null } | null;
  }> = [
    {
      re: new RegExp(
        `${explicitAtMode ? '(?:每年)?' : '每年'}农历(闰)?${LUNAR_MONTH_PAT}月${LUNAR_DAY_PAT}`,
      ),
      build: (m) => {
        const lunarMonth = parseLunarMonth(m[2]!);
        const lunarDay = parseLunarDay(m[3]!);
        if (!lunarMonth || !lunarDay) return null;
        const lunarLeap = Boolean(m[1]);
        return {
          rule: normalizeRecurrenceExclusions({
            freq: 'yearly',
            interval: 1,
            calendar: 'lunar',
            lunarMonth,
            lunarDay,
            ...(lunarLeap ? { lunarLeap: true } : {}),
            basis: 'scheduled',
            resetChildrenOnRepeat: false,
          }),
        };
      },
    },
    {
      re: new RegExp(`每月农历${LUNAR_DAY_PAT}(?:[号日])?`),
      build: (m) => {
        const lunarDay = parseLunarDay(m[1]!);
        if (!lunarDay) return null;
        return {
          rule: normalizeRecurrenceExclusions({
            freq: 'monthly',
            interval: 1,
            calendar: 'lunar',
            lunarDay,
            basis: 'scheduled',
            resetChildrenOnRepeat: false,
          }),
        };
      },
    },
    {
      re: /每年(\d{1,2})月(\d{1,2})[号日]/,
      build: (m) => {
        const month = Number(m[1]);
        const day = Number(m[2]);
        const anchored = resolveUpcomingMonthDay(todayYmd, month, day);
        if (!anchored) return null;
        return {
          rule: normalizeRecurrenceExclusions({
            freq: 'yearly',
            interval: 1,
            anchorDay: day,
            basis: 'scheduled',
            resetChildrenOnRepeat: false,
          }),
          anchoredDateYmd: anchored,
        };
      },
    },
    {
      re: /每隔?(\d{1,2}|[两二三四五六七八九十]{1,2})年|每年/,
      build: (m) => {
        const n = m[1] ? parseChineseInt(m[1]) : 1;
        if (!n || n < 1 || n > 99) return null;
        return {
          rule: normalizeRecurrenceExclusions({
            freq: 'yearly',
            interval: n,
            basis: 'scheduled',
            resetChildrenOnRepeat: false,
          }),
        };
      },
    },
    {
      re: /每月最后一个(?:周|星期)([一二三四五六日天])/,
      build: (m) => {
        const weekday = WEEKDAY_CHAR[m[1]!];
        if (weekday === undefined) return null;
        return {
          rule: normalizeRecurrenceExclusions({
            freq: 'monthly',
            interval: 1,
            monthDayNth: { week: -1, weekday },
            basis: 'scheduled',
            resetChildrenOnRepeat: false,
          }),
        };
      },
    },
    {
      re: /每月第([1-4一二三四])个?(?:周|星期)([一二三四五六日天])/,
      build: (m) => {
        const wRaw = m[1]!;
        const week = parseChineseInt(wRaw);
        const weekday = WEEKDAY_CHAR[m[2]!];
        if ((week !== 1 && week !== 2 && week !== 3 && week !== 4) || weekday === undefined) return null;
        return {
          rule: normalizeRecurrenceExclusions({
            freq: 'monthly',
            interval: 1,
            monthDayNth: { week, weekday },
            basis: 'scheduled',
            resetChildrenOnRepeat: false,
          }),
        };
      },
    },
    {
      re: /每月底/,
      build: () => ({
        rule: normalizeRecurrenceExclusions({
          freq: 'monthly',
          interval: 1,
          anchorDay: 31,
          basis: 'scheduled',
          resetChildrenOnRepeat: false,
        }),
      }),
    },
    {
      re: /每隔?(\d{1,2}|[两二三四五六七八九十]{1,2})?个?月(\d{1,2})(?:[号日]|(?!\d))/,
      build: (m) => {
        const interval = m[1] ? parseChineseInt(m[1]) : 1;
        const day = Number(m[2]);
        if (!interval || interval < 1 || interval > 99 || day < 1 || day > 31) return null;
        return {
          rule: normalizeRecurrenceExclusions({
            freq: 'monthly',
            interval,
            anchorDay: day,
            basis: 'scheduled',
            resetChildrenOnRepeat: false,
          }),
        };
      },
    },
    {
      re: /每隔?(\d{1,2}|[两二三四五六七八九十]{1,2})个月|每月/,
      build: (m) => {
        const interval = m[1] ? parseChineseInt(m[1]) : 1;
        if (!interval || interval < 1 || interval > 99) return null;
        return {
          rule: normalizeRecurrenceExclusions({
            freq: 'monthly',
            interval,
            basis: 'scheduled',
            resetChildrenOnRepeat: false,
          }),
        };
      },
    },
    {
      re: /每个?法定工作日|法定工作日(?!历)/,
      build: () => ({
        rule: normalizeRecurrenceExclusions({
          freq: 'daily',
          interval: 1,
          holidayMode: 'cn-workday',
          basis: 'scheduled',
          resetChildrenOnRepeat: false,
        }),
      }),
    },
    {
      re: /每个?法定节假日|法定节假日(?!历)/,
      build: () => ({
        rule: normalizeRecurrenceExclusions({
          freq: 'daily',
          interval: 1,
          holidayMode: 'cn-holiday',
          basis: 'scheduled',
          resetChildrenOnRepeat: false,
        }),
      }),
    },
    {
      re: explicitAtMode ? /每个?工作日|^工作日$/ : /每个?工作日/,
      build: () => ({
        rule: normalizeRecurrenceExclusions({
          freq: 'daily',
          interval: 1,
          skipWeekdays: [6, 0],
          basis: 'scheduled',
          resetChildrenOnRepeat: false,
        }),
      }),
    },
    {
      re: /每周末|每周六[、,，和与]?日/,
      build: () => ({
        rule: normalizeRecurrenceExclusions({
          freq: 'weekly',
          interval: 1,
          weekdays: [6, 0],
          basis: 'scheduled',
          resetChildrenOnRepeat: false,
        }),
      }),
    },
    {
      re: /每隔?(\d{1,2}|[两二三四])个?(?:周|星期)(?![一二三四五六]天)(?:(?:周|星期)?([一二三四五六日天](?:[、,，和与][一二三四五六日天])+|[一二三四五六日]{2,7}(?!天)|[一二三四五六](?!天)|天))?|每周(?![一二三四五六]天)([一二三四五六日天](?:[、,，和与][一二三四五六日天])+|[一二三四五六日]{2,7}(?!天)|[一二三四五六](?!天)|天)?/,
      build: (m) => {
        const interval = m[1] ? parseChineseInt(m[1]) : 1;
        if (!interval || interval < 1 || interval > 52) return null;
        const wdRaw = m[2] ?? m[3] ?? '';
        const weekdays = wdRaw ? parseWeekdayList(wdRaw) : [];
        return {
          rule: normalizeRecurrenceExclusions({
            freq: 'weekly',
            interval,
            ...(weekdays.length > 0 ? { weekdays } : {}),
            basis: 'scheduled',
            resetChildrenOnRepeat: false,
          }),
        };
      },
    },
    {
      re: /每隔?(\d{1,3}|[一二三四五六七八九十两]{1,2})[天日]/,
      build: (m) => {
        const n = parseChineseInt(m[1]!);
        if (!n || n < 1 || n > 365) return null;
        return {
          rule: normalizeRecurrenceExclusions({
            freq: n === 1 ? 'daily' : 'interval_days',
            interval: n,
            basis: 'scheduled',
            resetChildrenOnRepeat: false,
          }),
        };
      },
    },
    {
      re: /每[天日]/,
      build: () => ({
        rule: normalizeRecurrenceExclusions({
          freq: 'daily',
          interval: 1,
          basis: 'scheduled',
          resetChildrenOnRepeat: false,
        }),
      }),
    },
  ];

  for (const { re, build } of patterns) {
    const match = re.exec(text);
    if (!match) continue;
    if (explicitAtMode && match[0].length !== text.length) continue;
    const built = build(match);
    if (!built) continue;
    return {
      rule: built.rule,
      start: match.index,
      end: match.index + match[0].length,
      matched: match[0],
      anchoredDateYmd: built.anchoredDateYmd ?? null,
    };
  }
  return null;
}

interface BareDateMatch {
  ymd: string;
  label: string;
  periodHint: 'am' | 'pm' | null;
  fuzzySlot: FuzzyTimeSlotKey | null;
  start: number;
  end: number;
  matched: string;
}

function matchBareDate(text: string, todayYmd: string): BareDateMatch | null {
  const matchers: Array<{
    re: RegExp;
    resolve: (
      m: RegExpExecArray,
    ) => { ymd: string; label: string; periodHint?: 'am' | 'pm' | null; fuzzySlot?: FuzzyTimeSlotKey | null } | null;
  }> = [
    {
      re: /(?<![A-Za-z0-9/._-])(\d{4})-(\d{1,2})-(\d{1,2})(?![A-Za-z0-9/._-])/,
      resolve: (m) => {
        const ymd = buildYmd(Number(m[1]), Number(m[2]), Number(m[3]));
        return parseYmd(ymd) ? { ymd, label: ymd } : null;
      },
    },
    {
      re: /(\d{4})年(\d{1,2})月(\d{1,2})[日号]/,
      resolve: (m) => {
        const ymd = buildYmd(Number(m[1]), Number(m[2]), Number(m[3]));
        return parseYmd(ymd) ? { ymd, label: ymd } : null;
      },
    },
    {
      re: new RegExp(`(今年|明年)?农历(闰)?${LUNAR_MONTH_PAT}月${LUNAR_DAY_PAT}`),
      resolve: (m) => {
        const month = parseLunarMonth(m[3]!);
        const day = parseLunarDay(m[4]!);
        if (!month || !day) return null;
        const isLeap = Boolean(m[2]);
        let ymd = findNextLunarDate(todayYmd, month, day, isLeap, 'yearly', 1, true);
        if (m[1] === '明年') {
          ymd = findNextLunarDate(addDaysYmd(todayYmd, 365), month, day, isLeap, 'yearly', 1, false);
        }
        return { ymd, label: m[0] };
      },
    },
    {
      re: /(?<!\d)(\d{1,2})月(\d{1,2})[日号]/,
      resolve: (m) => {
        const month = Number(m[1]);
        const day = Number(m[2]);
        const ymd = resolveUpcomingMonthDay(todayYmd, month, day);
        return ymd ? { ymd, label: `${month}月${day}日` } : null;
      },
    },
    {
      re: /后天早[上晨]?|大后天|后晚|今早|今晨|今晚|明早|明晨|明晚|今天|今日|明天|明日|后天/,
      resolve: (m) => {
        const w = m[0];
        if (w === '今早' || w === '今晨') {
          return { ymd: todayYmd, label: '今天', periodHint: 'am', fuzzySlot: 'earlyMorning' };
        }
        if (w === '今晚') return { ymd: todayYmd, label: '今晚', periodHint: 'pm', fuzzySlot: 'night' };
        if (w === '明早' || w === '明晨') {
          return { ymd: addDaysYmd(todayYmd, 1), label: '明天', periodHint: 'am', fuzzySlot: 'earlyMorning' };
        }
        if (w === '明晚') return { ymd: addDaysYmd(todayYmd, 1), label: '明晚', periodHint: 'pm', fuzzySlot: 'night' };
        if (w.startsWith('后天早')) {
          return { ymd: addDaysYmd(todayYmd, 2), label: '后天', periodHint: 'am', fuzzySlot: 'earlyMorning' };
        }
        if (w === '后晚') return { ymd: addDaysYmd(todayYmd, 2), label: '后天', periodHint: 'pm', fuzzySlot: 'night' };
        if (w === '今天' || w === '今日') return { ymd: todayYmd, label: '今天' };
        if (w === '明天' || w === '明日') return { ymd: addDaysYmd(todayYmd, 1), label: '明天' };
        if (w === '后天') return { ymd: addDaysYmd(todayYmd, 2), label: '后天' };
        if (w === '大后天') return { ymd: addDaysYmd(todayYmd, 3), label: '大后天' };
        return null;
      },
    },
    {
      re: /(?<![\dA-Za-z])(\d{1,3}|[一二三四五六七八九十两]{1,2})天后/,
      resolve: (m) => {
        const n = parseChineseInt(m[1]!);
        if (!n || n < 1 || n > 365) return null;
        return { ymd: addDaysYmd(todayYmd, n), label: `${n}天后` };
      },
    },
    {
      re: /(?<![\dA-Za-z])(\d{1,2}|[一二三四五六七八九十两]{1,2})周后/,
      resolve: (m) => {
        const n = parseChineseInt(m[1]!);
        if (!n || n < 1 || n > 52) return null;
        return { ymd: addDaysYmd(todayYmd, n * 7), label: `${n}周后` };
      },
    },
    {
      re: /下(?:周|星期)([一二三四五六日天])(?![年岁刊边密旋全])/,
      resolve: (m) => {
        const target = WEEKDAY_CHAR[m[1]!];
        if (target === undefined) return null;
        const nextMon = addDaysYmd(startOfWeekYmd(todayYmd), 7);
        const offset = target === 0 ? 6 : target - 1;
        return { ymd: addDaysYmd(nextMon, offset), label: `下周${m[1]}` };
      },
    },
    {
      re: /(?:这|本)?(?:周|星期)([一二三四五六日天])(?![年岁刊边密旋全])/,
      resolve: (m) => {
        const target = WEEKDAY_CHAR[m[1]!];
        if (target === undefined) return null;
        const cur = weekdayOfYmd(todayYmd);
        const delta = (target - cur + 7) % 7;
        return { ymd: addDaysYmd(todayYmd, delta), label: `周${m[1]}` };
      },
    },
    {
      re: /(本|下)?月底/,
      resolve: (m) => {
        const parts = parseYmd(todayYmd);
        if (!parts) return null;
        if (m[1] === '下') {
          const ny = parts.month === 12 ? parts.year + 1 : parts.year;
          const nm = parts.month === 12 ? 1 : parts.month + 1;
          return { ymd: buildYmd(ny, nm, daysInMonth(ny, nm)), label: '下月底' };
        }
        return { ymd: buildYmd(parts.year, parts.month, daysInMonth(parts.year, parts.month)), label: '月底' };
      },
    },
  ];

  for (const { re, resolve } of matchers) {
    const m = re.exec(text);
    if (!m) continue;
    const res = resolve(m);
    if (!res) continue;
    let end = m.index + m[0].length;
    if (/^前(?![往提进排面方后端线任辈途程景人])/.test(text.slice(end))) {
      end += 1;
    }
    return {
      ymd: res.ymd,
      label: res.label,
      periodHint: res.periodHint ?? null,
      fuzzySlot: res.fuzzySlot ?? null,
      start: m.index,
      end,
      matched: text.slice(m.index, end),
    };
  }
  return null;
}

const PERIOD_RE = /^(凌晨|早上|早晨|清晨|上午|中午|下午|傍晚|晚上|夜里)/;
const CLOCK_COLON_RE = /^(\d{1,2})[:：](\d{2})(?![A-Za-z0-9:.])/;
const CLOCK_CN_RE =
  /^(\d{1,2}|[零〇一二两三四五六七八九十]{1,3})([点时])(?:(半(?!会|会儿)|一刻|三刻)|(\d{1,2}|[零〇一二两三四五六七八九十]{1,2})分?)?(?:钟|整)?/;
const CN_POINT_FALSE_AFTER_RE = /^(?:意见|建议|看法|要求|原因|问题|说明|区别|变化|体会|原则|核心|心|滴|击|赞|评|播|数|阵|面|位|状|线|子|头)/;

interface ParsedClockExpr {
  period: string | null;
  hour: number;
  minute: number;
  length: number;
}

function parseClockExprAt(text: string, index: number): ParsedClockExpr | null {
  const slice = text.slice(index);
  let cursor = 0;
  let period: string | null = null;
  const pMatch = PERIOD_RE.exec(slice);
  if (pMatch) {
    period = pMatch[1]!;
    cursor = period.length;
    while (cursor < slice.length && slice[cursor] === ' ') cursor += 1;
  }

  const rest = slice.slice(cursor);
  const colon = CLOCK_COLON_RE.exec(rest);
  if (colon) {
    const absStart = index + cursor;
    if (absStart > 0 && /[A-Za-z0-9:/.-]/.test(text[absStart - 1]!)) {
      return null;
    }
    const h = Number(colon[1]);
    const min = Number(colon[2]);
    if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
      return { period, hour: h, minute: min, length: cursor + colon[0].length };
    }
  }

  const cn = CLOCK_CN_RE.exec(rest);
  if (cn) {
    const absStart = index + cursor;
    if (absStart > 0 && /[第\dA-Za-z.]/.test(text[absStart - 1]!)) {
      return null;
    }
    const hRaw = cn[1]!;
    const unit = cn[2]!;
    const frac = cn[3];
    const minRaw = cn[4];
    const isNumericHour = /^\d+$/.test(hRaw);
    const hasExplicitMin = Boolean(frac || minRaw || cn[0].endsWith('钟') || cn[0].endsWith('整'));
    const afterMatch = rest.slice(cn[0].length);

    if (!period && !hasExplicitMin) {
      if (unit === '时' && !isNumericHour) return null;
      if (!isNumericHour && hRaw === '一') return null;
    }
    if (!period && CN_POINT_FALSE_AFTER_RE.test(afterMatch)) {
      return null;
    }

    const h = parseChineseInt(hRaw);
    if (h === null || h < 0 || h > 23) return null;
    let min = 0;
    if (frac === '半') min = 30;
    else if (frac === '一刻') min = 15;
    else if (frac === '三刻') min = 45;
    else if (minRaw) {
      const parsedMin = parseChineseInt(minRaw);
      if (parsedMin === null || parsedMin < 0 || parsedMin > 59) return null;
      min = parsedMin;
    }
    return { period, hour: h, minute: min, length: cursor + cn[0].length };
  }

  return null;
}

function applyPeriodToHour(hour: number, period: string | null, fallbackHint: 'am' | 'pm' | null): number {
  const effective = period ?? fallbackHint;
  if (!effective) return hour;
  if (effective === '下午' || effective === '傍晚' || effective === '晚上' || effective === '夜里' || effective === 'pm') {
    if (hour >= 1 && hour <= 11) return hour + 12;
    if (hour === 12 && (effective === '晚上' || effective === '夜里')) return 0;
    return hour;
  }
  if (effective === '中午') {
    return hour >= 1 && hour <= 5 ? hour + 12 : hour;
  }
  if (effective === '凌晨') {
    return hour === 12 ? 0 : hour;
  }
  return hour;
}

interface BareTimeMatch {
  startHm: string;
  endHm: string | null;
  start: number;
  end: number;
  matched: string;
  label: string;
}

function matchBareTime(text: string, periodHint: 'am' | 'pm' | null): BareTimeMatch | null {
  for (let i = 0; i < text.length; i += 1) {
    const startExpr = parseClockExprAt(text, i);
    if (!startExpr) continue;

    const startHour = applyPeriodToHour(startExpr.hour, startExpr.period, periodHint);
    const startHm = formatHm(startHour, startExpr.minute);
    let totalEnd = i + startExpr.length;
    let endHm: string | null = null;

    const afterStart = text.slice(totalEnd);
    const sepMatch = /^\s*(?:到|至|-|~|～)\s*/.exec(afterStart);
    if (sepMatch) {
      const endIdx = totalEnd + sepMatch[0].length;
      const endExpr = parseClockExprAt(text, endIdx);
      if (endExpr) {
        let endHour = applyPeriodToHour(endExpr.hour, endExpr.period, null);
        if (!endExpr.period) {
          if (endHour < startHour && endHour >= 1 && endHour <= 11 && startHour >= 12) {
            endHour += 12;
          } else if (
            periodHint === 'pm' &&
            endHour >= 1 &&
            endHour <= 11 &&
            endHour + 12 > startHour
          ) {
            endHour += 12;
          }
        }
        const candidateEnd = formatHm(endHour, endExpr.minute);
        if (candidateEnd > startHm) {
          endHm = candidateEnd;
          totalEnd = endIdx + endExpr.length;
        }
      }
    }

    if (/^前(?![往提进排面方后端线任辈途程景人])/.test(text.slice(totalEnd))) {
      totalEnd += 1;
    }

    return {
      startHm,
      endHm,
      start: i,
      end: totalEnd,
      matched: text.slice(i, totalEnd),
      label: endHm ? `${startHm}-${endHm}` : startHm,
    };
  }
  return null;
}

function removeSpan(text: string, start: number, end: number): string {
  const before = text.slice(0, start);
  const after = text.slice(end);
  if (
    before.length > 0 &&
    after.length > 0 &&
    /[A-Za-z0-9]/.test(before[before.length - 1]!) &&
    /[A-Za-z0-9]/.test(after[0]!)
  ) {
    return `${before} ${after}`;
  }
  return `${before}${after}`;
}

interface FuzzyTimeMatch {
  timeHm: string;
  label: string;
  start: number;
  end: number;
  matched: string;
}

function spansOverlap(
  start: number,
  end: number,
  excluded: { start: number; end: number } | null,
): boolean {
  return excluded !== null && start < excluded.end && end > excluded.start;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchCustomFuzzyTime(
  text: string,
  config: FuzzyTimeConfig,
  excluded: { start: number; end: number } | null,
): FuzzyTimeMatch | null {
  if (config.custom.length === 0) return null;
  const sorted = [...config.custom].sort((a, b) => b.keyword.length - a.keyword.length);
  for (const rule of sorted) {
    const kw = rule.keyword.trim();
    if (!kw || !rule.time) continue;
    const prefix = /^[A-Za-z0-9]/.test(kw) ? '(?<![A-Za-z0-9])' : '';
    const suffix = /[A-Za-z0-9]$/.test(kw) ? '(?![A-Za-z0-9])' : '';
    const re = new RegExp(`${prefix}${escapeRegExp(kw)}${suffix}`, 'gi');
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      if (spansOverlap(start, end, excluded)) continue;
      return { timeHm: rule.time, label: rule.time, start, end, matched: m[0] };
    }
  }
  return null;
}

function matchStandaloneFuzzyPeriod(
  text: string,
  config: FuzzyTimeConfig,
  anchors: readonly number[],
  excluded: { start: number; end: number } | null,
): FuzzyTimeMatch | null {
  const tryAt = (rawIdx: number): FuzzyTimeMatch | null => {
    let idx = rawIdx;
    while (idx < text.length && /\s/.test(text[idx]!)) idx += 1;
    if (idx >= text.length) return null;
    const slice = text.slice(idx);
    for (const { word, slot } of FUZZY_PERIOD_SLOTS) {
      const timeHm = config.slots[slot];
      if (!timeHm || !slice.startsWith(word)) continue;
      const end = idx + word.length;
      if (spansOverlap(idx, end, excluded)) continue;
      if (FUZZY_PERIOD_FALSE_AFTER_RE.test(text.slice(end))) continue;
      return { timeHm, label: timeHm, start: idx, end, matched: word };
    }
    return null;
  };

  for (const anchor of anchors) {
    const hit = tryAt(anchor);
    if (hit) return hit;
  }

  const headHit = tryAt(0);
  if (headHit) return headHit;

  const trimmedEnd = text.trimEnd();
  for (const { word, slot } of FUZZY_PERIOD_SLOTS) {
    const timeHm = config.slots[slot];
    if (!timeHm || !trimmedEnd.endsWith(word)) continue;
    const start = trimmedEnd.length - word.length;
    if (start > 0 && !/\s/.test(trimmedEnd[start - 1]!)) continue;
    if (spansOverlap(start, trimmedEnd.length, excluded)) continue;
    return { timeHm, label: timeHm, start, end: trimmedEnd.length, matched: word };
  }
  return null;
}

function matchExactFuzzyTime(text: string, config: FuzzyTimeConfig): string | null {
  if (!config.enabled) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  const lowered = trimmed.toLocaleLowerCase();
  for (const rule of config.custom) {
    if (rule.keyword.trim().toLocaleLowerCase() === lowered && rule.time) {
      return rule.time;
    }
  }
  for (const { word, slot } of FUZZY_PERIOD_SLOTS) {
    if (word === trimmed) return config.slots[slot] ?? null;
  }
  return null;
}

function spliceWithAnchors(
  text: string,
  start: number,
  end: number,
  anchors: number[],
): string {
  const next = removeSpan(text, start, end);
  const delta = text.length - next.length;
  for (let i = 0; i < anchors.length; i += 1) {
    const a = anchors[i]!;
    if (a > start) anchors[i] = Math.max(start, a - delta);
  }
  anchors.push(start);
  return next;
}

/**
 * Pure rule-based quick-capture token parser.
 * Date/time tokens default to Scheduled Time (which also serves as default Due Time).
 */
export function parseQuickCapture(
  raw: string,
  todayYmd: string,
  options?: QuickParseOptions,
): QuickParseResult {
  const fuzzyConfig = options?.fuzzyTimes ?? DEFAULT_FUZZY_TIMES;
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  const kept: string[] = [];
  const tokens: QuickTokenMatch[] = [];
  const tagNames: string[] = [];
  const seenTags = new Set<string>();
  let dateYmd: string | null = null;
  let timeHm: string | null = null;
  let endTimeHm: string | null = null;
  let priority: ExplicitPriority | null = null;
  let recurrence: RecurrenceRule | null = null;
  let hasExplicitDateOrTime = false;
  let hasExplicitRecurrence = false;

  for (const part of parts) {
    const normalizedBang = part.startsWith('！') ? `!${part.slice(1)}` : part;
    const prioHit = PRIORITY_TOKENS[normalizedBang.toLocaleLowerCase()];
    if (prioHit) {
      priority = prioHit.value;
      tokens.push({ kind: 'priority', raw: part, label: prioHit.label, auto: false });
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
      tokens.push({ kind: 'tag', raw: part, label: `#${name}`, auto: false });
      continue;
    }

    if (part.startsWith('@') && part.length > 1) {
      const body = part.slice(1);

      const timeRange = TIME_RANGE_RE.exec(body);
      if (timeRange) {
        const sHm = parseTimeSuffix(timeRange[1]!);
        const eHm = parseTimeSuffix(timeRange[2]!);
        if (sHm && eHm && eHm > sHm) {
          timeHm = sHm;
          endTimeHm = eHm;
          hasExplicitDateOrTime = true;
          tokens.push({ kind: 'time', raw: part, label: `${sHm}-${eHm}`, auto: false });
          continue;
        }
      }

      const timeOnly = parseTimeSuffix(body);
      if (timeOnly) {
        timeHm = timeOnly;
        hasExplicitDateOrTime = true;
        tokens.push({ kind: 'time', raw: part, label: timeOnly, auto: false });
        continue;
      }

      const recHit = matchRecurrenceInText(body, todayYmd, true);
      if (recHit) {
        recurrence = recHit.rule;
        hasExplicitRecurrence = true;
        if (recHit.anchoredDateYmd && dateYmd === null) {
          dateYmd = recHit.anchoredDateYmd;
        }
        tokens.push({
          kind: 'recurrence',
          raw: part,
          label: formatRecurrenceLabel(recHit.rule),
          auto: false,
        });
        continue;
      }

      const dateOnly = parseDateWord(body, todayYmd);
      if (dateOnly) {
        dateYmd = dateOnly.ymd;
        hasExplicitDateOrTime = true;
        tokens.push({ kind: 'date', raw: part, label: dateOnly.label, auto: false });
        continue;
      }

      const combinedRange = /^(.*?)(\d{1,2}:\d{2})(?:\s*(?:[-~～至到])\s*(\d{1,2}:\d{2}))?$/.exec(body);
      if (combinedRange && combinedRange[1]) {
        const dHit = parseDateWord(combinedRange[1], todayYmd);
        const tHit = parseTimeSuffix(combinedRange[2]!);
        const eHit = combinedRange[3] ? parseTimeSuffix(combinedRange[3]) : null;
        if (dHit && tHit && (!combinedRange[3] || (eHit && eHit > tHit))) {
          dateYmd = dHit.ymd;
          timeHm = tHit;
          endTimeHm = eHit && eHit > tHit ? eHit : null;
          hasExplicitDateOrTime = true;
          const label = endTimeHm ? `${dHit.label} ${tHit}-${endTimeHm}` : `${dHit.label} ${tHit}`;
          tokens.push({ kind: 'date', raw: part, label, auto: false });
          continue;
        }
      }

      const bareDateInAt = matchBareDate(body, todayYmd);
      if (bareDateInAt) {
        const restAfterDate = removeSpan(body, bareDateInAt.start, bareDateInAt.end).trim();
        if (restAfterDate.length === 0) {
          dateYmd = bareDateInAt.ymd;
          hasExplicitDateOrTime = true;
          const slotTime =
            fuzzyConfig.enabled && bareDateInAt.fuzzySlot
              ? fuzzyConfig.slots[bareDateInAt.fuzzySlot]
              : null;
          if (slotTime) {
            timeHm = slotTime;
            tokens.push({ kind: 'date', raw: part, label: `${bareDateInAt.label} ${slotTime}`, auto: false });
          } else {
            tokens.push({ kind: 'date', raw: part, label: bareDateInAt.label, auto: false });
          }
          continue;
        }
        const bareTimeInAt = matchBareTime(restAfterDate, bareDateInAt.periodHint);
        if (
          bareTimeInAt &&
          removeSpan(restAfterDate, bareTimeInAt.start, bareTimeInAt.end).trim().length === 0
        ) {
          dateYmd = bareDateInAt.ymd;
          timeHm = bareTimeInAt.startHm;
          endTimeHm = bareTimeInAt.endHm;
          hasExplicitDateOrTime = true;
          tokens.push({
            kind: 'date',
            raw: part,
            label: `${bareDateInAt.label} ${bareTimeInAt.label}`,
            auto: false,
          });
          continue;
        }
        const fuzzyInAt = matchExactFuzzyTime(restAfterDate, fuzzyConfig);
        if (fuzzyInAt) {
          dateYmd = bareDateInAt.ymd;
          timeHm = fuzzyInAt;
          hasExplicitDateOrTime = true;
          tokens.push({ kind: 'date', raw: part, label: `${bareDateInAt.label} ${fuzzyInAt}`, auto: false });
          continue;
        }
      }
      const customAtTime = matchExactFuzzyTime(body, fuzzyConfig);
      if (customAtTime) {
        timeHm = customAtTime;
        hasExplicitDateOrTime = true;
        tokens.push({ kind: 'time', raw: part, label: customAtTime, auto: false });
        continue;
      }
    }

    kept.push(part);
  }

  let workingTitle = kept.join(' ');
  let matchedAutoSpan = false;
  const removedAnchors: number[] = [];

  let ignoredRecSpan: { start: number; end: number } | null = null;
  if (workingTitle.length > 0 && !hasExplicitRecurrence) {
    const bareRec = matchRecurrenceInText(workingTitle, todayYmd, false);
    if (bareRec) {
      if (options?.ignoreAutoRecurrence) {
        ignoredRecSpan = { start: bareRec.start, end: bareRec.end };
      } else {
        recurrence = bareRec.rule;
        if (bareRec.anchoredDateYmd && dateYmd === null) {
          dateYmd = bareRec.anchoredDateYmd;
        }
        tokens.push({
          kind: 'recurrence',
          raw: bareRec.matched,
          label: formatRecurrenceLabel(bareRec.rule),
          auto: true,
        });
        workingTitle = spliceWithAnchors(workingTitle, bareRec.start, bareRec.end, removedAnchors);
        matchedAutoSpan = true;
      }
    }
  }

  if (workingTitle.length > 0 && !hasExplicitDateOrTime && !options?.ignoreAutoDate) {
    let periodHint: 'am' | 'pm' | null = null;
    let dateFuzzy: { slot: FuzzyTimeSlotKey; raw: string } | null = null;
    const bareDateRaw = matchBareDate(workingTitle, todayYmd);
    const bareDate =
      bareDateRaw &&
      ignoredRecSpan &&
      bareDateRaw.start < ignoredRecSpan.end &&
      bareDateRaw.end > ignoredRecSpan.start
        ? null
        : bareDateRaw;
    if (bareDate) {
      if (dateYmd === null) {
        dateYmd = bareDate.ymd;
      }
      periodHint = bareDate.periodHint;
      if (bareDate.fuzzySlot) {
        dateFuzzy = { slot: bareDate.fuzzySlot, raw: bareDate.matched };
      }
      tokens.push({
        kind: 'date',
        raw: bareDate.matched,
        label: bareDate.label,
        auto: true,
      });
      workingTitle = spliceWithAnchors(workingTitle, bareDate.start, bareDate.end, removedAnchors);
      matchedAutoSpan = true;
    }

    const bareTime = matchBareTime(workingTitle, periodHint);
    if (bareTime) {
      timeHm = bareTime.startHm;
      endTimeHm = bareTime.endHm;
      tokens.push({
        kind: 'time',
        raw: bareTime.matched,
        label: bareTime.label,
        auto: true,
      });
      workingTitle = removeSpan(workingTitle, bareTime.start, bareTime.end);
      matchedAutoSpan = true;
    }
    if (timeHm === null && fuzzyConfig.enabled) {
      const fuzzyHit =
        matchCustomFuzzyTime(workingTitle, fuzzyConfig, ignoredRecSpan) ??
        matchStandaloneFuzzyPeriod(workingTitle, fuzzyConfig, removedAnchors, ignoredRecSpan);
      if (fuzzyHit) {
        timeHm = fuzzyHit.timeHm;
        tokens.push({
          kind: 'time',
          raw: fuzzyHit.matched,
          label: fuzzyHit.label,
          auto: true,
        });
        workingTitle = removeSpan(workingTitle, fuzzyHit.start, fuzzyHit.end);
        matchedAutoSpan = true;
      } else if (dateFuzzy) {
        const slotTime = fuzzyConfig.slots[dateFuzzy.slot];
        if (slotTime) {
          timeHm = slotTime;
          tokens.push({
            kind: 'time',
            raw: dateFuzzy.raw,
            label: slotTime,
            auto: true,
          });
        }
      }
    }
  }

  let defaultedDateFromRecurrence = false;
  if (recurrence !== null && dateYmd === null && !options?.ignoreAutoDate) {
    dateYmd = findFirstMatchingRecurrenceDate(todayYmd, recurrence);
    defaultedDateFromRecurrence = true;
  }

  const finalDate = dateYmd ?? (timeHm !== null ? todayYmd : null);
  const scheduledHasTime = timeHm !== null && finalDate !== null;
  const scheduledAt = finalDate !== null ? combineDateAndTime(finalDate, timeHm) : null;
  const scheduledEndAt =
    finalDate !== null && endTimeHm !== null ? combineDateAndTime(finalDate, endTimeHm) : null;

  let cleanTitle = workingTitle.replace(/\s+/g, ' ').trim();
  if (matchedAutoSpan) {
    cleanTitle = cleanTitle.replace(/^[,，、\s]+|[,，、\s]+$/g, '');
  }

  // Never erase the entire input into an empty title when the user typed only tokens.
  if (kept.length === 0 || cleanTitle.length === 0 || ONLY_PUNCT_RE.test(cleanTitle)) {
    return {
      title: raw.trim(),
      scheduledAt: null,
      scheduledEndAt: null,
      scheduledHasTime: false,
      priority: null,
      tagNames: [],
      recurrence: null,
      defaultedDateFromRecurrence: false,
      tokens: [],
    };
  }

  return {
    title: cleanTitle,
    scheduledAt,
    scheduledEndAt,
    scheduledHasTime,
    priority,
    tagNames,
    recurrence,
    defaultedDateFromRecurrence,
    tokens,
  };
}
