import { describe, expect, it } from 'vitest';
import {
  addDaysYmd,
  addMenuItem,
  addMonthsClamped,
  addNavEntry,
  applyBoardDrop,
  applyIcsImport,
  compareDue,
  convertZonedDateTimeToLocal,
  clearNavEntries,
  computeNextReminder,
  createDefaultViewConfig,
  createEmptyState,
  createTag,
  createTask,
  deriveContextFromFilter,
  ensurePersistentMenu,
  exportCsv,
  exportIcs,
  exportMarkdown,
  exportSnapshot,
  findDueReminders,
  formatLocalIso,
  matchesTaskFilter,
  parseIcsOverlayEvents,
  parseMarkdown,
  parseQuickCapture,
  parseSnapshotToState,
  previewIcsImport,
  previewSnapshot,
  projectBoardColumns,
  projectCalendar,
  projectFilteredTasks,
  removeNavEntry,
  rescheduleCalendarEntry,
  resolveDue,
  resolveEffectivePriority,
  resolveNavEntryTarget,
  resolveSectionSource,
  restoreTask,
  sanitizeHref,
  softDeleteTask,
  stripMarkdownSummary,
  toggleTaskDone,
  UNTAGGED_COLUMN_ID,
  updateTask,
  type AppState,
} from '../index';

const NOW = '2026-12-10T09:00:00.000Z';
const TODAY = '2026-12-10'; // Thursday
const NOW_LOCAL = '2026-12-10T09:00:00';

function makeIdGen() {
  let seq = 0;
  return () => `m2_${++seq}`;
}

function addTask(
  state: AppState,
  nextId: () => string,
  input: Parameters<typeof createTask>[1],
) {
  const res = createTask(state, input, NOW, TODAY, nextId);
  if (!res.task) throw new Error(`Failed creating ${input.title}`);
  return { state: res.state, id: res.task.id };
}

describe('recurrence advancement with month-end clamping and child reset toggle', () => {
  it('clamps monthly 31st across February and rebounds to 31st in March', () => {
    expect(addMonthsClamped('2026-01-31', 1, 31)).toBe('2026-02-28');
    expect(addMonthsClamped('2026-02-28', 1, 31)).toBe('2026-03-31');
    expect(addMonthsClamped('2024-01-31', 1, 31)).toBe('2024-02-29');

    const id = makeIdGen();
    let s = createEmptyState();
    const r = addTask(s, id, {
      title: '房租转账',
      status: 'active',
      scheduledAt: '2026-01-31T09:00',
      scheduledEndAt: '2026-01-31T10:00',
      scheduledHasTime: true,
      dueAt: '2026-02-01',
      dueHasTime: false,
      recurrence: { freq: 'monthly', interval: 1, basis: 'scheduled', resetChildrenOnRepeat: false },
    });
    s = r.state;
    const child = addTask(s, id, { title: '截图留档', parentId: r.id });
    s = toggleTaskDone(child.state, child.id, NOW, '2026-01-31').state;

    const step1 = toggleTaskDone(s, r.id, NOW, '2026-01-31');
    expect(step1.repeatedNextDate).toBe('2026-02-28');
    expect(step1.state.tasks[r.id]!.status).toBe('active');
    expect(step1.state.tasks[r.id]!.scheduledAt).toBe('2026-02-28T09:00');
    expect(step1.state.tasks[r.id]!.scheduledEndAt).toBe('2026-02-28T10:00');
    expect(step1.state.tasks[r.id]!.dueAt).toBe('2026-03-01');
    expect(step1.state.tasks[r.id]!.recurrence?.anchorDay).toBe(31);
    // Default resetChildrenOnRepeat is false → done child stays done.
    expect(step1.state.tasks[child.id]!.status).toBe('done');

    // Step 2 rebounds to March 31.
    const step2 = toggleTaskDone(step1.state, r.id, NOW, '2026-02-28');
    expect(step2.repeatedNextDate).toBe('2026-03-31');
    expect(step2.state.tasks[r.id]!.scheduledAt).toBe('2026-03-31T09:00');
  });

  it('supports completion-basis deferral, optional resetChildrenOnRepeat, and stopRecurrence', () => {
    const id = makeIdGen();
    let s = createEmptyState();
    const r = addTask(s, id, {
      title: '换滤芯',
      status: 'active',
      scheduledAt: '2026-12-01',
      recurrence: { freq: 'interval_days', interval: 10, basis: 'completion', resetChildrenOnRepeat: true },
    });
    s = r.state;
    const sub = addTask(s, id, { title: '冲洗外壳', parentId: r.id });
    s = toggleTaskDone(sub.state, sub.id, NOW, TODAY).state;

    const repeated = toggleTaskDone(s, r.id, NOW, '2026-12-10');
    expect(repeated.repeatedNextDate).toBe('2026-12-20');
    expect(repeated.state.tasks[sub.id]!.status).toBe('active');

    const retired = toggleTaskDone(repeated.state, r.id, NOW, '2026-12-10', { stopRecurrence: true });
    expect(retired.repeatedNextDate).toBeNull();
    expect(retired.state.tasks[r.id]!.status).toBe('done');
    expect(retired.state.tasks[r.id]!.recurrence).toBeNull();
  });

  it('advances weekly rule across configured weekdays', () => {
    const id = makeIdGen();
    const s = addTask(createEmptyState(), id, {
      title: '站会',
      status: 'active',
      scheduledAt: '2026-12-09', // Wednesday
      recurrence: { freq: 'weekly', interval: 1, weekdays: [1, 3, 5], basis: 'scheduled', resetChildrenOnRepeat: false },
    });
    const fri = toggleTaskDone(s.state, s.id, NOW, '2026-12-09');
    expect(fri.repeatedNextDate).toBe('2026-12-11'); // Friday
    const mon = toggleTaskDone(fri.state, s.id, NOW, '2026-12-11');
    expect(mon.repeatedNextDate).toBe('2026-12-14'); // Next Monday
  });
});

describe('backup integrity and local calendar boundaries', () => {
  it('rejects partial or ambiguous replacements in preview and restore alike', () => {
    const task = { id: 'first', title: '保留', status: 'active' };
    const tag = { id: 'tag', name: '工作' };
    for (const broken of [
      { tasks: [task, { ...task, title: '覆盖' }] },
      { tags: [tag, tag] },
      { tasks: [task, { ...task, id: '__proto__' }] },
      { tasks: [task, { ...task, id: 'bad', status: 'constructor' }] },
      { tasks: [task, { ...task, id: 'bad', dueAt: '2026-02-29' }] },
      { tasks: [task, { ...task, id: 'bad', scheduledAt: '2026-12-01T24:01' }] },
      { tasks: [task, { ...task, id: 'bad', parentId: 'missing' }] },
      { tasks: [{ ...task, parentId: 'b' }, { ...task, id: 'b', parentId: task.id }] },
    ]) {
      const raw = JSON.stringify({ schemaVersion: 2, tasks: [task], tags: [tag], ...broken });
      expect(previewSnapshot(raw)).toMatchObject({ ok: false, reason: 'INVALID_SHAPE' });
      expect(parseSnapshotToState(raw)).toMatchObject({ ok: false, reason: 'INVALID_SHAPE' });
    }
  });

  it('restores a BOM-prefixed backup with child first, deduped tags and a cleared deadline', () => {
    const raw = '\uFEFF' + JSON.stringify({
      schemaVersion: 1,
      tasks: [
        { id: 'c', parentId: 'p', title: '子项', status: 'active', scheduledAt: `${TODAY}T08:30`, clearDue: true,
          tagIds: ['a', 'missing', 'a', 'deleted'] },
        { id: 'p', title: '计划', status: 'active' },
      ],
      tags: [{ id: 'a', name: '唯一' }, { id: 'deleted', name: '旧', deletedAt: NOW }],
    });
    expect(previewSnapshot(raw)).toMatchObject({ ok: true, counts: { active: 2, tags: 1 } });
    const result = parseSnapshotToState(raw);
    if (!result.ok) throw new Error(result.message);
    expect(result.state.tasks.p?.isList).toBe(true);
    expect(result.state.tasks.c).toMatchObject({ scheduledHasTime: true, tagIds: ['a'] });
    expect(resolveDue(result.state.tasks.c!)).toBeNull();
  });

  it('keeps four-digit calendar years and compares equivalent local time precision equally', () => {
    expect(addDaysYmd('0099-12-31', 1)).toBe('0100-01-01');
    const due = { value: `${TODAY}T10:00`, hasTime: true, fromSchedule: false };
    expect(compareDue(due, { ...due, value: `${TODAY}T10:00:00` })).toBe(0);
  });
});

describe('calendar interchange boundaries', () => {
  it('uses one winning revision per occurrence, links forward references once and prevents cycles in preview', () => {
    const raw = [
      'BEGIN:VTODO', 'UID:c', 'SUMMARY:更新', 'SEQUENCE:2', 'RELATED-TO:p', 'END:VTODO',
      'BEGIN:VTODO', 'UID:c', 'SUMMARY:过期', 'SEQUENCE:1', 'CATEGORIES:旧', 'END:VTODO',
      'BEGIN:VTODO', 'UID:p', 'SUMMARY:父项', 'RELATED-TO:c', 'END:VTODO',
      'BEGIN:VTODO', 'UID:c', 'RECURRENCE-ID;VALUE=DATE:20261212', 'SUMMARY:单期', 'END:VTODO',
    ].join('\r\n');
    const nextId = makeIdGen();
    const empty = createEmptyState();
    expect(previewIcsImport(raw, empty)).toMatchObject({ toCreate: 3, toUpdate: 0, linkedChildren: 1 });
    const imported = applyIcsImport(empty, raw, NOW, nextId);
    expect(imported).toMatchObject({ created: 3, updated: 0, linkedChildren: 1 });
    const tasks = Object.values(imported.state.tasks);
    const parent = tasks.find((t) => t.title === '父项')!;
    expect(parent).toMatchObject({ isList: true, parentId: null });
    expect(tasks.find((t) => t.title === '更新')?.parentId).toBe(parent.id);
    expect(tasks.find((t) => t.title === '单期')?.parentId).toBeNull();
    expect(Object.values(imported.state.tags)).toEqual([]);
    expect(applyIcsImport(imported.state, raw, NOW, nextId)).toMatchObject({ created: 0, updated: 3 });
  });

  it('round-trips escaped text, categories, completed dates and cleared schedule ranges without duplicating local IDs', () => {
    const id = makeIdGen();
    const tag = createTag(createEmptyState(), 'a,b', null, NOW, id);
    const task = addTask(tag.state, id, {
      title: '核对', status: 'done', note: 'C:\\new\\note\n第二行', tagIds: [tag.tag!.id],
      scheduledAt: `${TODAY}T08:00`, scheduledEndAt: `${TODAY}T09:30`, scheduledHasTime: true, clearDue: true,
    });
    const text = exportIcs(task.state, 'vtodo', NOW);
    expect(previewIcsImport(text, task.state)).toMatchObject({ toCreate: 0, toUpdate: 1 });
    const imported = applyIcsImport(createEmptyState(), text, '2026-12-13T00:00:00.000Z', id);
    const restored = Object.values(imported.state.tasks)[0]!;
    expect(restored).toMatchObject({ note: task.state.tasks[task.id]!.note, completedAt: NOW,
      scheduledEndAt: `${TODAY}T09:30`, clearDue: true });
    expect(resolveDue(restored)).toBeNull();
    expect(Object.values(imported.state.tags).map((t) => t.name)).toEqual(['a,b']);
  });

  it('does not erase dates on a malformed update or revive a cleared deadline without a valid DUE', () => {
    const id = makeIdGen();
    const raw = 'BEGIN:VTODO\nUID:t\nSUMMARY:计划\nDTSTART:20261210T090000\nEND:VTODO';
    const first = applyIcsImport(createEmptyState(), raw, NOW, id);
    const key = Object.keys(first.state.tasks)[0]!;
    const cleared = updateTask(first.state, key, { clearDue: true }, NOW, TODAY);
    const broken = raw.replace('20261210T090000', '20260230T090000\nDUE:20261210T256000');
    const update = applyIcsImport(cleared, broken, NOW, id);
    expect(update.warnings[0]?.reason).toContain('DTSTART');
    expect(update.state.tasks[key]?.scheduledAt).toBe(`${TODAY}T09:00`);
    expect(resolveDue(update.state.tasks[key]!)).toBeNull();
    const valid = applyIcsImport(update.state, raw.replace('END:', 'DUE;VALUE=DATE:20261212\nEND:'), NOW, id);
    expect(resolveDue(valid.state.tasks[key]!)).toEqual({ value: '2026-12-12', hasTime: false, fromSchedule: false });
  });

  it('preserves source wall time through DST, including RFC gap and overlap rules', () => {
    const local = (iso: string) => formatLocalIso(new Date(iso)).slice(0, 16);
    const zone = 'America/New_York';
    const gap = convertZonedDateTimeToLocal(2026, 3, 8, 2, 30, 0, zone)!;
    expect(`${gap.ymd}T${gap.hm}`).toBe(local('2026-03-08T07:30:00Z'));
    const overlap = convertZonedDateTimeToLocal(2026, 11, 1, 1, 30, 0, zone)!;
    expect(`${overlap.ymd}T${overlap.hm}`).toBe(local('2026-11-01T05:30:00Z'));
    const raw = [
      'BEGIN:VEVENT', 'UID:dst', 'DTSTART;TZID=America/New_York:20260307T090000',
      'RRULE:FREQ=DAILY;COUNT=2', 'END:VEVENT',
    ].join('\n');
    const events = parseIcsOverlayEvents(raw, { id: 'a', name: '日历' }, '2026-03-06', '2026-03-10');
    expect(events.map((e) => `${e.startYmd}T${e.startTime}`)).toEqual([
      local('2026-03-07T14:00:00Z'), local('2026-03-08T13:00:00Z'),
    ]);
  });

  it('shows long-running series once per day and treats midnight DTEND as exclusive in the overlay', () => {
    const series = 'BEGIN:VEVENT\nUID:old\nDTSTART:20000101T230000\nDTEND:20000102T000000\nRRULE:FREQ=DAILY\nEND:VEVENT';
    const events = parseIcsOverlayEvents(`${series}\n${series}`, { id: 'a', name: '日历' }, TODAY, TODAY);
    expect(events.map(({ startYmd, endYmd }) => [startYmd, endYmd])).toEqual([[TODAY, '2026-12-11']]);
  });

  it('preserves due-only VEVENT round trips and keeps group and path context in both archives', () => {
    const id = makeIdGen();
    const root = addTask(createEmptyState(), id, { title: '父,项', status: 'active' });
    const child = addTask(root.state, id, { title: '子项', parentId: root.id, dueAt: TODAY });
    const state = addTask(child.state, id, { title: '待整理', status: 'inbox' }).state;
    const text = exportIcs(state, 'vevent', NOW);
    expect(text).not.toContain('RELATED-TO');
    const restored = applyIcsImport(createEmptyState(), text, NOW, id);
    expect(Object.values(restored.state.tasks)[0]).toMatchObject({ dueAt: TODAY, scheduledAt: null });
    expect(exportCsv(state)).toContain(`\r\n${child.id},${root.id},"父,项",子项,`);
    const markdown = exportMarkdown(state);
    expect(markdown).toContain('- [ ] 父,项\n  - [ ] 子项');
    expect(markdown).toContain('## 收集箱\n\n- [ ] 待整理');
  });
});

describe('quick capture rule parser', () => {
  it('keeps invalid dates literal, resolves leap dates and does not retain superseded end times', () => {
    expect(parseQuickCapture('复盘 @2-29', TODAY).scheduledAt).toBe('2028-02-29');
    expect(parseQuickCapture('核对2026年2月29日', TODAY)).toMatchObject({ title: '核对2026年2月29日', scheduledAt: null });
    expect(parseQuickCapture('复盘 每周日', TODAY)).toMatchObject({ title: '复盘', scheduledAt: '2026-12-13' });
    expect(parseQuickCapture('开会 09:00-10:30', TODAY)).toMatchObject({ title: '开会', scheduledEndAt: `${TODAY}T10:30` });
    expect(parseQuickCapture('开会 @09:00-10:30 @14:00', TODAY)).toMatchObject({
      scheduledAt: `${TODAY}T14:00`, scheduledEndAt: null,
    });
  });

  it('parses Chinese relative dates, times, priorities, and tags defaulting dates to scheduledAt', () => {
    const a = parseQuickCapture('写发布说明 @明天 @15:00 !高 #发布 #后端', TODAY);
    expect(a.title).toBe('写发布说明');
    expect(a.scheduledAt).toBe('2026-12-11T15:00');
    expect(a.scheduledHasTime).toBe(true);
    expect(a.priority).toBe('high');
    expect(a.tagNames).toEqual(['发布', '后端']);

    // 2026-12-10 is Thursday → @周五 = 2026-12-11, @下周一 = 2026-12-14, @3天后 = 2026-12-13
    expect(parseQuickCapture('评审 @周五', TODAY).scheduledAt).toBe('2026-12-11');
    expect(parseQuickCapture('例会 @下周一09:30 !p1', TODAY)).toMatchObject({
      title: '例会',
      scheduledAt: '2026-12-14T09:30',
      scheduledHasTime: true,
      priority: 'urgent',
    });
    expect(parseQuickCapture('回访 @3天后', TODAY).scheduledAt).toBe('2026-12-13');
    expect(parseQuickCapture('开会 @18:30', TODAY).scheduledAt).toBe('2026-12-10T18:30');

    // Only tokens → keep raw text as title instead of wiping it empty.
    const onlyTokens = parseQuickCapture('@明天 !高', TODAY);
    expect(onlyTokens.title).toBe('@明天 !高');
    expect(onlyTokens.scheduledAt).toBeNull();
  });
});

describe('safe Markdown AST parser', () => {
  it('truncates the summary at a character boundary even for supplementary Chinese characters', () => {
    expect(stripMarkdownSummary('**𠀀中文**', 2)).toBe('𠀀…');
    expect(stripMarkdownSummary('标题', 0)).toBe('');
  });

  it('blocks unsafe link schemes, preserves plain text without HTML execution, and strips summaries', () => {
    expect(sanitizeHref('https://example.com')).toBe('https://example.com');
    expect(sanitizeHref('mailto:a@b.com')).toBe('mailto:a@b.com');
    expect(sanitizeHref('javascript:alert(1)')).toBeNull();
    expect(sanitizeHref('data:text/html,<script>alert(1)</script>')).toBeNull();

    const blocks = parseMarkdown('# 标题\n\n点 [安全](https://example.com) 和 [危险](javascript:alert(1)) <script>x</script>');
    expect(blocks[0]).toMatchObject({ type: 'heading', level: 1 });
    expect(blocks[1]).toEqual({
      type: 'paragraph',
      inlines: [
        { type: 'text', text: '点 ' },
        { type: 'link', label: '安全', href: 'https://example.com' },
        { type: 'text', text: ' 和 ' },
        { type: 'text', text: '危险' },
        { type: 'text', text: ' <script>x</script>' },
      ],
    });
    expect(stripMarkdownSummary('- [ ] 查看 **发布清单** [文档](https://example.com)')).toBe('查看 发布清单 文档');
  });
});

describe('Dynamic Board 4 dimensions & drop semantics', () => {
  it('enforces explicit none on priority drop, source-only tag swap, clearDue without mutating schedule, and parent cycle/soft-delete', () => {
    const id = makeIdGen();
    let s = createEmptyState();
    const tA = createTag(s, '工作', null, NOW, id);
    s = tA.state;
    const tB = createTag(s, '紧急跟进', null, NOW, id);
    s = tB.state;
    const tKeep = createTag(s, '后端', null, NOW, id);
    s = tKeep.state;

    const parent = addTask(s, id, { title: '上线', status: 'active', priority: 'urgent' });
    s = parent.state;
    const col1 = addTask(s, id, { title: '进行中', parentId: parent.id });
    s = col1.state;
    const col2 = addTask(s, id, { title: '待验收', parentId: parent.id });
    s = col2.state;
    const item = addTask(s, id, {
      title: '迁移脚本',
      parentId: col1.id,
      tagIds: [tA.tag!.id, tKeep.tag!.id],
      scheduledAt: '2026-12-10',
    });
    s = item.state;

    // 1. Priority board: inherits urgent, drop to 'none' sets explicit none blocking inheritance.
    const prioBoard = projectBoardColumns(s, {
      dimension: 'priority',
      sortField: 'manual',
      expandedIds: new Set(),
      expandedDoneGroupKeys: new Set(),
      showCompleted: false,
      todayYmd: TODAY,
      nowLocalIso: NOW_LOCAL,
    });
    expect(prioBoard.columns.find((c) => c.id === 'urgent')?.rows.some((r) => r.kind === 'task' && r.task.id === item.id)).toBe(true);
    const droppedNone = applyBoardDrop(
      s,
      { dimension: 'priority', taskId: item.id, sourceColumnId: 'urgent', targetColumnId: 'none' },
      NOW,
      TODAY,
    );
    expect(droppedNone.ok).toBe(true);
    if (droppedNone.ok) {
      expect(droppedNone.state.tasks[item.id]!.priority).toBe('none');
      expect(resolveEffectivePriority(item.id, droppedNone.state.tasks).value).toBe('none');
    }

    // 2. Tag board: swap only source tag A -> B, retain tagKeep.
    const swappedTag = applyBoardDrop(
      s,
      { dimension: 'tag', taskId: item.id, sourceColumnId: tA.tag!.id, targetColumnId: tB.tag!.id },
      NOW,
      TODAY,
    );
    expect(swappedTag.ok).toBe(true);
    if (swappedTag.ok) {
      expect(swappedTag.state.tasks[item.id]!.tagIds).toEqual([tKeep.tag!.id, tB.tag!.id]);
    }
    const strippedOne = applyBoardDrop(
      s,
      { dimension: 'tag', taskId: item.id, sourceColumnId: tA.tag!.id, targetColumnId: UNTAGGED_COLUMN_ID },
      NOW,
      TODAY,
    );
    expect(strippedOne).toMatchObject({ ok: true, state: { tasks: { [item.id]: { tagIds: [tKeep.tag!.id] } } } });

    // 3. Due-bucket board: dropping to 'none' clears due via clearDue without touching scheduledAt; 'week' requests explicit date.
    const clearedDue = applyBoardDrop(
      s,
      { dimension: 'due-bucket', taskId: item.id, sourceColumnId: 'today', targetColumnId: 'none' },
      NOW,
      TODAY,
    );
    expect(clearedDue.ok).toBe(true);
    if (clearedDue.ok) {
      expect(resolveDue(clearedDue.state.tasks[item.id]!)).toBeNull();
      expect(clearedDue.state.tasks[item.id]!.scheduledAt).toBe('2026-12-10');
    }
    const needsPick = applyBoardDrop(
      s,
      { dimension: 'due-bucket', taskId: item.id, sourceColumnId: 'today', targetColumnId: 'week' },
      NOW,
      TODAY,
    );
    expect(needsPick).toMatchObject({ ok: false, reason: 'NEEDS_DATE_PICK', bucket: 'week' });

    // 4. Parent board: reparent col1 -> col2, and missingParent when parent soft-deleted.
    const reparented = applyBoardDrop(
      s,
      { dimension: 'parent', taskId: item.id, sourceColumnId: col1.id, targetColumnId: col2.id },
      NOW,
      TODAY,
    );
    expect(reparented.ok).toBe(true);
    if (reparented.ok) expect(reparented.state.tasks[item.id]!.parentId).toBe(col2.id);

    const deletedParent = softDeleteTask(s, parent.id, NOW);
    const parentBoard = projectBoardColumns(deletedParent, {
      dimension: 'parent',
      parentId: parent.id,
      sortField: 'manual',
      expandedIds: new Set(),
      expandedDoneGroupKeys: new Set(),
      showCompleted: false,
      todayYmd: TODAY,
      nowLocalIso: NOW_LOCAL,
    });
    expect(parentBoard.missingParent).toBe(true);
    expect(parentBoard.columns).toHaveLength(0);
  });
});

describe('Calendar placement and drag reschedule', () => {
  it('places primary entry on scheduledAt, separate due-marker on dueAt, keeps dateless in unscheduled, and reschedules independently', () => {
    const id = makeIdGen();
    let s = createEmptyState();
    const both = addTask(s, id, {
      title: '写报告',
      status: 'active',
      scheduledAt: '2026-12-10T10:00',
      scheduledEndAt: '2026-12-10T11:30',
      scheduledHasTime: true,
      dueAt: '2026-12-12',
      dueHasTime: false,
    });
    s = both.state;
    const unsched = addTask(s, id, { title: '随时阅读', status: 'active' });
    s = unsched.state;

    const proj = projectCalendar(s, {
      mode: 'week',
      anchorYmd: TODAY,
      todayYmd: TODAY,
      nowLocalIso: NOW_LOCAL,
      showCompleted: false,
    });
    expect(proj.days).toHaveLength(7);
    expect(proj.days.find((d) => d.ymd === '2026-12-10')?.entries.map((e) => e.kind)).toEqual(['primary']);
    expect(proj.days.find((d) => d.ymd === '2026-12-12')?.entries.map((e) => e.kind)).toEqual(['due-marker']);
    expect(proj.unscheduled.map((r) => r.task.id)).toEqual([unsched.id]);

    // Reschedule primary entry preserves times and does not move explicit dueAt.
    const movedPrimary = rescheduleCalendarEntry(s, both.id, 'primary', '2026-12-11', NOW, TODAY);
    expect(movedPrimary.tasks[both.id]!.scheduledAt).toBe('2026-12-11T10:00');
    expect(movedPrimary.tasks[both.id]!.scheduledEndAt).toBe('2026-12-11T11:30');
    expect(movedPrimary.tasks[both.id]!.dueAt).toBe('2026-12-12');

    // Reschedule due-marker updates only dueAt.
    const movedDue = rescheduleCalendarEntry(movedPrimary, both.id, 'due-marker', '2026-12-13', NOW, TODAY);
    expect(movedDue.tasks[both.id]!.scheduledAt).toBe('2026-12-11T10:00');
    expect(movedDue.tasks[both.id]!.dueAt).toBe('2026-12-13');
  });
});

describe('ViewConfig persistent menu invariant, soft-delete protection, search filter, reminders, and v1 migration', () => {
  it('enforces single undeletable persistent-menu independently for desktop and mobile and restores deleted pinned refs automatically', () => {
    const id = makeIdGen();
    let cfg = createDefaultViewConfig();
    cfg = clearNavEntries(cfg, 'mobile');
    expect(cfg.nav.mobile).toHaveLength(1);
    expect(cfg.nav.mobile[0]!.kind).toBe('persistent-menu');
    // Desktop remains unaffected.
    expect(cfg.nav.desktop.length).toBeGreaterThan(1);
    cfg = removeNavEntry(cfg, 'mobile', cfg.nav.mobile[0]!.id);
    expect(cfg.nav.mobile[0]!.kind).toBe('persistent-menu');
    expect(
      ensurePersistentMenu([
        { id: 'm1', kind: 'persistent-menu' },
        { id: 'm2', kind: 'persistent-menu' },
      ]),
    ).toHaveLength(1);

    let s: AppState = { ...createEmptyState(), viewConfig: cfg };
    const project = addTask(s, id, { title: '季度计划', status: 'active' });
    s = project.state;
    const pinnedRef = { id: 'pin-1', kind: 'task' as const, taskId: project.id, label: '季度计划' };
    s = { ...s, viewConfig: addNavEntry(addMenuItem(s.viewConfig, 'group-views', pinnedRef), 'desktop', pinnedRef) };
    expect(resolveNavEntryTarget(pinnedRef, s).status).toBe('ok');

    const trashed = softDeleteTask(s, project.id, NOW);
    expect(resolveNavEntryTarget(pinnedRef, trashed).status).toBe('deleted');
    expect(resolveSectionSource({ kind: 'parent', parentId: project.id }, trashed).status).toBe('deleted');
    const secProj = projectFilteredTasks(trashed, {
      source: { kind: 'parent', parentId: project.id },
      filter: {},
      sortField: 'manual',
      expandedIds: new Set(),
      expandedDoneGroupKeys: new Set(),
      showCompleted: false,
      todayYmd: TODAY,
      nowLocalIso: NOW_LOCAL,
      keyPrefix: 'sec:',
    });
    expect(secProj.missingSource).toBe(true);
    expect(secProj.rows).toHaveLength(0);

    const restored = restoreTask(trashed, project.id, NOW);
    expect(resolveNavEntryTarget(pinnedRef, restored)).toMatchObject({ status: 'ok', label: '季度计划' });
  });

  it('filters orthogonally, derives unique section create defaults, schedules reminders, and migrates v1 snapshot to v2', () => {
    const id = makeIdGen();
    let s = createEmptyState();
    const tag = createTag(s, '深度', null, NOW, id);
    s = tag.state;
    const datelessUrgent = addTask(s, id, {
      title: '架构评审',
      note: '检查依赖边界',
      status: 'active',
      priority: 'urgent',
      tagIds: [tag.tag!.id],
    });
    s = datelessUrgent.state;
    const dateOnly = addTask(s, id, {
      title: '交税',
      status: 'active',
      dueAt: '2026-12-10',
      dueHasTime: false,
    });
    s = dateOnly.state;

    expect(
      matchesTaskFilter(
        s.tasks[datelessUrgent.id]!,
        { query: '依赖边界', priorities: ['urgent'], dateState: 'no-date', tagIds: [tag.tag!.id] },
        s,
        TODAY,
        NOW_LOCAL,
      ),
    ).toBe(true);

    expect(
      deriveContextFromFilter(
        { kind: 'tag', tagId: tag.tag!.id },
        { priorities: ['high'], dueState: 'today', focusedOnly: true },
        TODAY,
      ),
    ).toEqual({
      status: 'active',
      isFocused: true,
      priority: 'high',
      dueAt: TODAY,
      dueHasTime: false,
      tagIds: [tag.tag!.id],
    });

    // Reminders: pure date fires only when defaultDateReminderTime or per-task reminderTime is set.
    const morning = new Date(2026, 11, 10, 8, 30, 0).getTime();
    const afterNine = new Date(2026, 11, 10, 9, 5, 0).getTime();
    expect(computeNextReminder(s.tasks, null, morning)).toBeNull();
    expect(computeNextReminder(s.tasks, '09:00', morning)?.taskId).toBe(dateOnly.id);
    expect(findDueReminders(s.tasks, '09:00', morning, afterNine).map((r) => r.taskId)).toEqual([dateOnly.id]);

    s = updateTask(s, dateOnly.id, { reminderTime: '14:00' }, NOW, TODAY);
    expect(findDueReminders(s.tasks, '09:00', morning, afterNine)).toHaveLength(0);

    // v1 snapshot migration
    const v1Json = JSON.stringify({
      schemaVersion: 1,
      exportedAt: NOW,
      tasks: [{ id: 'old1', parentId: null, order: 1000, title: '旧任务', status: 'active', rev: 1 }],
      tags: [],
      prefs: { defaultSort: 'priority', priorityTint: true, showCompleted: false },
    });
    expect(previewSnapshot(v1Json)).toMatchObject({ ok: true, schemaVersion: 1, counts: { active: 1, customPages: 0 } });
    const migrated = parseSnapshotToState(v1Json);
    expect(migrated.ok).toBe(true);
    if (migrated.ok) {
      expect(migrated.state.viewConfig.defaultSort).toBe('priority');
      expect(migrated.state.viewConfig.rowDisplay.priorityTint).toBe(true);
      expect(migrated.state.viewConfig.nav.desktop.some((n) => n.kind === 'persistent-menu')).toBe(true);
      expect(migrated.state.tasks['old1']!.recurrence).toBeNull();
    }

    const v2Json = exportSnapshot(s, NOW);
    expect(JSON.parse(v2Json).schemaVersion).toBe(2);
  });
});
