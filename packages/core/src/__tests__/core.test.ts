import { describe, expect, it } from 'vitest';
import {
  addDaysYmd,
  applyIcsImport,
  applyUndo,
  clearFocus,
  buildCustomPageFromTemplate,
  compareDue,
  completeAllChildren,
  countOutlineNodes,
  countTasksByStatus,
  createEmptyState,
  createDefaultViewConfig,
  createTag,
  createTask,
  CUSTOM_PAGE_TEMPLATES,
  createTasksFromOutline,
  createUndoEntry,
  deleteTag,
  emptyTrash,
  exportSnapshot,
  isDueOverdue,
  moveTask,
  parseOutlineText,
  normalizeIcsSubscriptionUrl,
  normalizeViewConfig,
  parseSnapshotToState,
  previewSnapshot,
  projectFocusRows,
  projectBoardColumns,
  projectTagGroups,
  projectTrashItems,
  projectTreeRows,
  purgeTask,
  reorderFocusTask,
  resolveDue,
  resolveNavEntryTarget,
  resolveSectionSource,
  resolveEffectivePriority,
  restoreTask,
  setTaskAbandoned,
  softDeleteTask,
  toggleTaskDone,
  triageInboxTask,
  updateViewConfig,
  updateTask,
  type AppSnapshot,
  type AppState,
  type OutlineNode,
  type ProjectedTaskRow,
} from '../index';

const NOW = '2026-12-10T09:00:00.000Z';
const TODAY = '2026-12-10';
const NOW_LOCAL = '2026-12-10T09:00:00';

function makeIdGen() {
  let seq = 0;
  return () => `id_${++seq}`;
}

function addTask(
  state: AppState,
  nextId: () => string,
  input: Parameters<typeof createTask>[1],
  now = NOW,
) {
  const res = createTask(state, input, now, TODAY, nextId);
  if (!res.task) throw new Error(`Expected task created for ${input.title}`);
  return { state: res.state, id: res.task.id };
}

function taskIds(rows: ReturnType<typeof projectTreeRows>): string[] {
  return rows.filter((r): r is ProjectedTaskRow => r.kind === 'task').map((r) => r.task.id);
}

describe('priority inheritance & strict priority sorting', () => {
  it('inherits nearest ancestor priority, allows explicit none override, and guards cycles', () => {
    const id = makeIdGen();
    let s = createEmptyState();
    const root = addTask(s, id, { title: 'Root', status: 'active', priority: 'high' });
    s = root.state;
    const mid = addTask(s, id, { title: 'Mid', parentId: root.id });
    s = mid.state;
    const leafNone = addTask(s, id, { title: 'LeafNone', parentId: mid.id, priority: 'none' });
    s = leafNone.state;
    const underNone = addTask(s, id, { title: 'UnderNone', parentId: leafNone.id });
    s = underNone.state;

    expect(resolveEffectivePriority(root.id, s.tasks)).toEqual({ value: 'high', inherited: false });
    expect(resolveEffectivePriority(mid.id, s.tasks)).toEqual({ value: 'high', inherited: true });
    expect(resolveEffectivePriority(leafNone.id, s.tasks)).toEqual({ value: 'none', inherited: false });
    expect(resolveEffectivePriority(underNone.id, s.tasks)).toEqual({ value: 'none', inherited: true });

    // Restore inheritance by writing 'inherit'
    s = updateTask(s, leafNone.id, { priority: 'inherit' }, NOW, TODAY);
    expect(resolveEffectivePriority(underNone.id, s.tasks)).toEqual({ value: 'high', inherited: true });

    // Cycle guard
    s = {
      ...s,
      tasks: {
        ...s.tasks,
        [root.id]: { ...s.tasks[root.id]!, parentId: mid.id, priority: 'inherit' },
      },
    };
    expect(resolveEffectivePriority(root.id, s.tasks)).toEqual({ value: 'none', inherited: false });
  });

  it('sorts strictly by effective priority without leaking due dates', () => {
    const id = makeIdGen();
    let s = updateViewConfig(createEmptyState(), { defaultSort: 'priority' });
    const highToday = addTask(s, id, {
      title: 'High due today',
      status: 'active',
      priority: 'high',
      dueAt: TODAY,
      dueHasTime: false,
    });
    s = highToday.state;
    const urgentNoDate = addTask(s, id, {
      title: 'Urgent dateless',
      status: 'active',
      priority: 'urgent',
    });
    s = urgentNoDate.state;

    const rows = projectTreeRows(s, {
      scope: 'active',
      expandedIds: new Set(),
      expandedDoneGroupKeys: new Set(),
      showCompleted: true,
      todayYmd: TODAY,
      nowLocalIso: NOW_LOCAL,
    });
    expect(taskIds(rows)).toEqual([urgentNoDate.id, highToday.id]);
  });
});

describe('due time fallback, clearDue, and pure-date semantics', () => {
  it('defaults due to scheduledEndAt ?? scheduledAt unless clearDue is set', () => {
    const id = makeIdGen();
    let s = createEmptyState();
    const ranged = addTask(s, id, {
      title: 'Workshop',
      status: 'active',
      scheduledAt: '2026-12-11T10:00',
      scheduledEndAt: '2026-12-11T12:00',
      scheduledHasTime: true,
    });
    s = ranged.state;
    expect(resolveDue(s.tasks[ranged.id]!)).toEqual({
      value: '2026-12-11T12:00',
      hasTime: true,
      fromSchedule: true,
    });

    // Clearing due silences fallback without touching scheduledAt
    s = updateTask(s, ranged.id, { clearDue: true }, NOW, TODAY);
    expect(resolveDue(s.tasks[ranged.id]!)).toBeNull();
    expect(s.tasks[ranged.id]!.scheduledAt).toBe('2026-12-11T10:00');
    expect(s.tasks[ranged.id]!.clearDue).toBe(true);

    // Explicit due overrides fallback and drops clearDue without altering scheduledAt
    s = updateTask(s, ranged.id, { dueAt: '2026-12-12', dueHasTime: false }, NOW, TODAY);
    expect(resolveDue(s.tasks[ranged.id]!)).toEqual({
      value: '2026-12-12',
      hasTime: false,
      fromSchedule: false,
    });
    expect(s.tasks[ranged.id]!.clearDue).toBeUndefined();
    expect(s.tasks[ranged.id]!.scheduledAt).toBe('2026-12-11T10:00');
  });

  it('treats pure date as valid all day and sorts timed same-day before date-only', () => {
    const fridayDate = { value: '2026-12-11', hasTime: false, fromSchedule: false };
    const fridayNoon = { value: '2026-12-11T12:00', hasTime: true, fromSchedule: false };

    expect(isDueOverdue(fridayDate, '2026-12-11', '2026-12-11T23:59:00')).toBe(false);
    expect(isDueOverdue(fridayDate, '2026-12-12', '2026-12-12T00:00:00')).toBe(true);
    expect(isDueOverdue(fridayNoon, '2026-12-11', '2026-12-11T11:59:00')).toBe(false);
    expect(isDueOverdue(fridayNoon, '2026-12-11', '2026-12-11T12:01:00')).toBe(true);
    expect(compareDue(fridayNoon, fridayDate)).toBeLessThan(0);
    expect(compareDue(fridayDate, null)).toBeLessThan(0);
  });
});

describe('tree completion, pin persistence, auto-sort boundary, and inbox triage', () => {
  it('keeps child scope consistent even with a stale destination, and refuses ID collisions', () => {
    const id = makeIdGen();
    const parent = addTask(createEmptyState(), id, { title: 'Inbox', status: 'inbox' });
    const child = addTask(parent.state, id, {
      title: 'Child', parentId: parent.id, status: 'active', scheduledEndAt: TODAY,
      scheduledHasTime: true, dueAt: TODAY, dueHasTime: true, clearDue: true,
    });
    expect(child.state.tasks[child.id]).toMatchObject({
      status: 'inbox', scheduledEndAt: null, scheduledHasTime: false, dueAt: null, dueHasTime: false,
    });
    const collision = createTask(child.state, { title: 'Overwrite', parentId: child.id }, NOW, TODAY, () => parent.id);
    expect(collision.task).toBeNull();
    expect(collision.state).toBe(child.state);
    const closed = toggleTaskDone(child.state, child.id, NOW).state;
    const list = updateTask(closed, child.id, { nonCompletable: true }, NOW, TODAY);
    expect(list.tasks[child.id]).toMatchObject({ status: 'inbox', completedAt: null, isList: true });
  });

  it('moves a pin before another list’s pin and restores a trashed branch into its new scope', () => {
    const id = makeIdGen();
    const inbox = addTask(createEmptyState(), id, { title: 'Inbox', status: 'inbox' });
    const pin = addTask(inbox.state, id, { title: 'Pin', parentId: inbox.id, isPinned: true });
    const branch = addTask(pin.state, id, { title: 'Branch', status: 'active', isPinned: true });
    const child = addTask(branch.state, id, { title: 'Child', parentId: branch.id });
    const leaf = addTask(child.state, id, { title: 'Leaf', parentId: child.id });
    const retired = addTask(leaf.state, id, { title: 'Dropped', parentId: child.id, status: 'abandoned' });
    const deleted = softDeleteTask(retired.state, child.id, NOW);
    const moved = moveTask(deleted, branch.id, inbox.id, { beforeId: pin.id }, NOW);
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.state.tasks[branch.id]!.pinnedOrder!).toBeLessThan(moved.state.tasks[pin.id]!.pinnedOrder!);
    expect(moved.state.tasks[child.id]).toBe(deleted.tasks[child.id]);
    const restored = restoreTask(moved.state, child.id, NOW);
    expect(restored.tasks[child.id]).toMatchObject({ parentId: branch.id, status: 'inbox' });
    expect(restored.tasks[leaf.id]!.status).toBe('inbox');
    expect(restored.tasks[retired.id]).toMatchObject({ status: 'abandoned', abandonedAt: NOW });
    const reopened = setTaskAbandoned(restored, retired.id, false, NOW);
    expect(reopened.state.tasks[retired.id]).toMatchObject({ status: 'inbox', abandonedAt: null });
  });

  it('does not file an item with a stale tag, into another inbox list, or from outside the inbox', () => {
    const id = makeIdGen();
    const tag = createTag(createEmptyState(), 'Work', null, NOW, id);
    const one = addTask(tag.state, id, { title: 'One', status: 'inbox' });
    const two = addTask(one.state, id, { title: 'Two', status: 'inbox' });
    const active = addTask(two.state, id, { title: 'Filed', status: 'active' });
    const state = deleteTag(active.state, tag.tag!.id, NOW);
    const missing = { ok: false, reason: 'NOT_FOUND' };
    expect(triageInboxTask(state, one.id, { parentId: active.id, addTagId: tag.tag!.id }, NOW, TODAY)).toEqual(missing);
    expect(triageInboxTask(state, one.id, { parentId: two.id }, NOW, TODAY)).toEqual(missing);
    expect(triageInboxTask(state, active.id, { parentId: null }, NOW, TODAY)).toEqual(missing);
  });

  it('keeps parent/child completion independent, flags last done child, and supports completeAllChildren', () => {
    const id = makeIdGen();
    let s = createEmptyState();
    const p = addTask(s, id, { title: 'Parent', status: 'active' });
    s = p.state;
    const c1 = addTask(s, id, { title: 'Child 1', parentId: p.id });
    s = c1.state;
    const c2 = addTask(s, id, { title: 'Child 2', parentId: p.id });
    s = c2.state;

    const r1 = toggleTaskDone(s, c1.id, NOW);
    expect(r1.allSiblingsDoneParentId).toBeNull();
    const r2 = toggleTaskDone(r1.state, c2.id, NOW);
    expect(r2.allSiblingsDoneParentId).toBe(p.id);
    expect(r2.state.tasks[p.id]!.status).toBe('active');

    // Toggling parent leaves children untouched; completeAllChildren completes descendants only
    const r3 = toggleTaskDone(r1.state, p.id, NOW);
    expect(r3.state.tasks[p.id]!.status).toBe('done');
    expect(r3.state.tasks[c2.id]!.status).toBe('active');

    const completedSubs = completeAllChildren(r1.state, p.id, NOW);
    expect(completedSubs.tasks[p.id]!.status).toBe('active');
    expect(completedSubs.tasks[c2.id]!.status).toBe('done');
  });

  it('retains pin across completion/reopen and blocks manual sibling reorder only under auto-sort for unpinned', () => {
    const id = makeIdGen();
    let s = createEmptyState();
    const a = addTask(s, id, { title: 'A', status: 'active', isPinned: true });
    s = a.state;
    const b = addTask(s, id, { title: 'B', status: 'active', isPinned: true });
    s = b.state;
    const c = addTask(s, id, { title: 'C', status: 'active' });
    s = c.state;
    const d = addTask(s, id, { title: 'D', status: 'active' });
    s = d.state;

    // Complete pinned A → moves to done, retains isPinned; reopen restores top pinned position
    s = toggleTaskDone(s, a.id, NOW).state;
    expect(s.tasks[a.id]!.isPinned).toBe(true);
    s = toggleTaskDone(s, a.id, NOW).state;
    expect(s.tasks[a.id]!.isPinned).toBe(true);
    expect(
      taskIds(
        projectTreeRows(s, {
          scope: 'active',
          expandedIds: new Set(),
          expandedDoneGroupKeys: new Set(),
          showCompleted: true,
          todayYmd: TODAY,
          nowLocalIso: NOW_LOCAL,
        }),
      ),
    ).toEqual([a.id, b.id, c.id, d.id]);

    // Enable priority sort: regular same-level move rejected, pinned reorder allowed, reparenting allowed
    s = updateViewConfig(s, { defaultSort: 'priority' });
    expect(moveTask(s, d.id, null, { beforeId: c.id }, NOW)).toEqual({
      ok: false,
      reason: 'AUTO_SORT_ACTIVE',
    });

    const pinMove = moveTask(s, b.id, null, { beforeId: a.id }, NOW);
    expect(pinMove.ok).toBe(true);
    if (pinMove.ok) {
      expect(
        taskIds(
          projectTreeRows(pinMove.state, {
            scope: 'active',
            expandedIds: new Set(),
            expandedDoneGroupKeys: new Set(),
            showCompleted: true,
            todayYmd: TODAY,
            nowLocalIso: NOW_LOCAL,
          }),
        ).slice(0, 2),
      ).toEqual([b.id, a.id]);
    }

    const reparent = moveTask(s, d.id, c.id, {}, NOW);
    expect(reparent.ok).toBe(true);
    if (reparent.ok) {
      expect(moveTask(reparent.state, c.id, d.id, {}, NOW)).toEqual({ ok: false, reason: 'CYCLE' });
    }
  });

  it('triages inbox subtree to active without reopening done descendants', () => {
    const id = makeIdGen();
    let s = createEmptyState();
    const target = addTask(s, id, { title: 'Target', status: 'active' });
    s = target.state;
    const inboxRoot = addTask(s, id, { title: 'Trip', status: 'inbox' });
    s = inboxRoot.state;
    const openChild = addTask(s, id, { title: 'Pack', parentId: inboxRoot.id });
    s = openChild.state;
    const doneChild = addTask(s, id, { title: 'Book flight', parentId: inboxRoot.id });
    s = toggleTaskDone(doneChild.state, doneChild.id, '2026-12-09T10:00:00.000Z').state;

    const moved = triageInboxTask(s, inboxRoot.id, { parentId: target.id }, NOW, TODAY);
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.state.tasks[inboxRoot.id]!.status).toBe('active');
    expect(moved.state.tasks[openChild.id]!.status).toBe('active');
    expect(moved.state.tasks[doneChild.id]!.status).toBe('done');
    expect(moved.state.tasks[doneChild.id]!.completedAt).toBe('2026-12-09T10:00:00.000Z');
    expect(moved.state.viewConfig.recentTargets).toEqual([{ kind: 'parent', id: target.id }]);
  });
});

describe('projections: collapsed pruning, context-only done parent, focus, tags, trash', () => {
  it('omits collapsed descendants and keeps done parents with live descendants when showCompleted is false', () => {
    const id = makeIdGen();
    let s = createEmptyState();
    const doneParent = addTask(s, id, { title: 'Done Parent', status: 'active' });
    s = doneParent.state;
    const liveChild = addTask(s, id, { title: 'Live Child', parentId: doneParent.id });
    s = liveChild.state;
    const pureDone = addTask(s, id, { title: 'Pure Done', status: 'active' });
    s = pureDone.state;
    s = toggleTaskDone(s, doneParent.id, NOW).state;
    s = toggleTaskDone(s, pureDone.id, NOW).state;

    // Collapsed: only context-only doneParent rendered, liveChild NOT emitted
    const collapsed = projectTreeRows(s, {
      scope: 'active',
      expandedIds: new Set(),
      expandedDoneGroupKeys: new Set(),
      showCompleted: false,
      todayYmd: TODAY,
      nowLocalIso: NOW_LOCAL,
    });
    expect(collapsed).toHaveLength(1);
    const parentRow = collapsed[0] as ProjectedTaskRow;
    expect(parentRow.task.id).toBe(doneParent.id);
    expect(parentRow.isContextOnlyDone).toBe(true);

    // Expanded: liveChild emitted right under context-only doneParent
    const expanded = projectTreeRows(s, {
      scope: 'active',
      expandedIds: new Set([doneParent.id]),
      expandedDoneGroupKeys: new Set(),
      showCompleted: false,
      todayYmd: TODAY,
      nowLocalIso: NOW_LOCAL,
    });
    expect(taskIds(expanded)).toEqual([doneParent.id, liveChild.id]);

    // Done parent with live descendant is NOT counted as undone active
    expect(countTasksByStatus(s.tasks).active).toBe(1);
  });

  it('tracks carried-over daily focus, reorders focus items, and clears carried vs all', () => {
    const id = makeIdGen();
    let s = createEmptyState();
    const oldF = addTask(s, id, {
      title: 'Yesterday',
      status: 'active',
      isFocused: true,
      focusedDate: '2026-12-09',
    });
    s = oldF.state;
    const todayF = addTask(s, id, {
      title: 'Today',
      status: 'active',
      isFocused: true,
      focusedDate: TODAY,
    });
    s = todayF.state;

    s = reorderFocusTask(s, todayF.id, oldF.id, NOW);
    const rows = projectFocusRows(s, new Set(), new Set(), true, TODAY, NOW_LOCAL);
    expect(taskIds(rows)).toEqual([todayF.id, oldF.id]);
    expect((rows[1] as ProjectedTaskRow).isCarriedFocus).toBe(true);

    const filtered = clearFocus(s, 'all', TODAY, NOW, (task) => task.id === todayF.id);
    expect(filtered.tasks[todayF.id]!.isFocused).toBe(false);
    expect(filtered.tasks[oldF.id]).toBe(s.tasks[oldF.id]);
    expect(clearFocus(s, 'carried', TODAY, NOW, (task) => task.id === todayF.id)).toBe(s);

    const afterCarried = clearFocus(s, 'carried', TODAY, NOW);
    expect(afterCarried.tasks[oldF.id]!.isFocused).toBe(false);
    expect(afterCarried.tasks[todayF.id]!.isFocused).toBe(true);

    const afterAll = clearFocus(afterCarried, 'all', TODAY, NOW);
    expect(afterAll.tasks[todayF.id]!.isFocused).toBe(false);
  });

  it('groups multi-tag items under every tag and untagged separately, and promotes orphan on restore', () => {
    const id = makeIdGen();
    let s = createEmptyState();
    const t1 = createTag(s, '#Work', null, NOW, id);
    s = t1.state;
    const t2 = createTag(s, 'Home', null, NOW, id);
    s = t2.state;
    const dup = createTag(s, 'work', null, NOW, id);
    expect(dup.tag?.id).toBe(t1.tag?.id);

    const both = addTask(s, id, { title: 'Both', status: 'active', tagIds: [t1.tag!.id, t2.tag!.id] });
    s = both.state;
    const child = addTask(s, id, { title: 'Sub', parentId: both.id });
    s = child.state;

    const groups = projectTagGroups(s, new Set([`tag:${t1.tag!.id}:${both.id}`]), new Set(), true, TODAY, NOW_LOCAL);
    expect(groups.find((g) => g.tag?.id === t1.tag!.id)?.rows).toHaveLength(2);
    expect(groups.find((g) => g.tag?.id === t2.tag!.id)?.rows).toHaveLength(1);
    expect(groups.find((g) => g.tag === null)?.directCount).toBe(1);

    // Deleting tag strips references cleanly
    s = deleteTag(s, t2.tag!.id, NOW);
    expect(s.tasks[both.id]!.tagIds).toEqual([t1.tag!.id]);

    // Soft delete child separately, then soft delete parent, then purge parent, then restore child → promoted to root
    s = softDeleteTask(s, child.id, '2026-12-10T09:01:00.000Z');
    s = softDeleteTask(s, both.id, '2026-12-10T09:02:00.000Z');
    expect(projectTrashItems(s)).toHaveLength(2);
    s = purgeTask(s, both.id);
    s = restoreTask(s, child.id, '2026-12-10T09:03:00.000Z');
    expect(s.tasks[child.id]!.deletedAt).toBeNull();
    expect(s.tasks[child.id]!.parentId).toBeNull();

    s = softDeleteTask(s, child.id, NOW);
    s = emptyTrash(s);
    expect(Object.keys(s.tasks)).toHaveLength(0);
  });

  it('respects contiguous deletion groups when a timestamp occurs twice on the same path', () => {
    const id = makeIdGen();
    const root = addTask(createEmptyState(), id, { title: 'Root' });
    const branch = addTask(root.state, id, { title: 'Branch', parentId: root.id });
    const leaf = addTask(branch.state, id, { title: 'Leaf', parentId: branch.id });
    const first = softDeleteTask(leaf.state, leaf.id, NOW);
    const second = softDeleteTask(first, branch.id, '2026-12-10T09:01:00.000Z');
    const trash = softDeleteTask(second, root.id, NOW);
    const restored = restoreTask(trash, root.id, NOW);
    expect(restored.tasks[root.id]!.deletedAt).toBeNull();
    expect(restored.tasks[leaf.id]).toBe(trash.tasks[leaf.id]);
    const purged = purgeTask(trash, root.id);
    expect(purged.tasks[root.id]).toBeUndefined();
    expect(purged.tasks[branch.id]!.parentId).toBeNull();
    expect(purged.tasks[leaf.id]).toBe(trash.tasks[leaf.id]);
    expect(createUndoEntry('Purge', trash, purged, id)).toBeNull();
  });

  it('detaches a live child introduced by sync instead of losing it when trash is cleared', () => {
    const id = makeIdGen();
    const parent = addTask(createEmptyState(), id, { title: 'Parent' });
    const child = addTask(parent.state, id, { title: 'Live', parentId: parent.id });
    const deleted = softDeleteTask(child.state, parent.id, NOW);
    const mixed = { ...deleted, tasks: { ...deleted.tasks, [child.id]: child.state.tasks[child.id]! } };
    for (const state of [emptyTrash(mixed), purgeTask(mixed, parent.id)]) {
      expect(state.tasks[parent.id]).toBeUndefined();
      expect(state.tasks[child.id]).toMatchObject({ parentId: null, title: 'Live', deletedAt: null });
    }
  });
});

describe('outline paste parser, conflict-safe undo, and versioned backup', () => {
  it('parses indented markdown lists and checkboxes into nested outline tasks', () => {
    expect(parseOutlineText('Single line only')).toBeNull();
    const nodes = parseOutlineText('- Launch\n  - [x] Build\n  - [ ] Verify\n2. Celebrate');
    expect(nodes).toHaveLength(2);
    expect(nodes![0]!.children).toEqual([
      { title: 'Build', done: true, children: [] },
      { title: 'Verify', done: false, children: [] },
    ]);

    const id = makeIdGen();
    const { state, createdIds } = createTasksFromOutline(
      createEmptyState(),
      nodes!,
      { status: 'active' },
      NOW,
      TODAY,
      id,
    );
    expect(createdIds).toHaveLength(4);
    expect(state.tasks[createdIds[1]!]!.parentId).toBe(createdIds[0]);
    expect(state.tasks[createdIds[1]!]!.status).toBe('done');
  });

  it('ignores empty list markers and inserts deep outlines without recursive stack limits', () => {
    expect(parseOutlineText('- [ ]\n  - [x]\n1. Only real item')).toBeNull();
    let node: OutlineNode = { title: 'Leaf', done: false, children: [] };
    const depth = 12_000;
    for (let i = 1; i < depth; i++) node = { title: `Level ${i}`, done: false, children: [node] };
    expect(countOutlineNodes([node])).toBe(depth);
    const result = createTasksFromOutline(createEmptyState(), [node], { status: 'inbox' }, NOW, TODAY, makeIdGen());
    expect(result.createdIds).toHaveLength(depth);
    expect(result.state.tasks[result.createdIds[depth - 1]!]).toMatchObject({
      parentId: result.createdIds[depth - 2], title: 'Leaf', status: 'inbox',
    });
  });

  it('keeps pasted roots ordered after existing siblings and rolls back a duplicate generated ID', () => {
    const id = makeIdGen();
    const existing = addTask(createEmptyState(), id, { title: 'Before', isFocused: true, isPinned: true });
    const nodes = parseOutlineText('A\n  [x] Child\nB')!;
    const result = createTasksFromOutline(existing.state, nodes, { isPinned: true, isFocused: true }, NOW, TODAY, id);
    const [a, child, b] = result.createdIds.map((key) => result.state.tasks[key]!);
    expect(a).toMatchObject({ title: 'A', isList: true });
    expect(child).toMatchObject({ parentId: a!.id, isPinned: false, isFocused: false, status: 'done' });
    expect(a!.order).toBeGreaterThan(existing.state.tasks[existing.id]!.order);
    expect(b!.pinnedOrder!).toBeGreaterThan(a!.pinnedOrder!);
    expect(b!.focusOrder!).toBeGreaterThan(a!.focusOrder!);
    const duplicate = createTasksFromOutline(existing.state, nodes, {}, NOW, TODAY, () => 'repeat');
    expect(duplicate.createdIds).toEqual([]);
    expect(duplicate.state).toBe(existing.state);
  });

  it('reverts changes when revs match and returns CONFLICT when record diverged', () => {
    const id = makeIdGen();
    const s0 = createEmptyState();
    const created = addTask(s0, id, { title: 'Draft', status: 'active' });
    const s1 = created.state;
    const s2 = updateTask(s1, created.id, { title: 'Edited' }, NOW, TODAY);
    const entry = createUndoEntry('重命名', s1, s2, id)!;

    const undone = applyUndo(s2, entry, NOW);
    expect(undone.ok).toBe(true);
    if (undone.ok) expect(undone.state.tasks[created.id]!.title).toBe('Draft');

    const s3 = updateTask(s2, created.id, { title: 'Edited again' }, NOW, TODAY);
    expect(applyUndo(s3, entry, NOW)).toEqual({ ok: false, reason: 'CONFLICT' });
  });

  it('allows successive local undos without rolling back rev or accepting same-rev remote edits', () => {
    const id = makeIdGen();
    const created = addTask(createEmptyState(), id, { title: 'Initial' });
    const one = updateTask(created.state, created.id, { title: 'First' }, NOW, TODAY);
    const two = updateTask(one, created.id, { title: 'Second' }, NOW, TODAY);
    const undoFirst = createUndoEntry('First', created.state, one, id)!;
    const undoSecond = createUndoEntry('Second', one, two, id)!;
    const remote = { ...two.tasks[created.id]!, note: 'Concurrent edit' };
    expect(applyUndo({ ...two, tasks: { [created.id]: remote } }, undoSecond, NOW).ok).toBe(false);
    const first = applyUndo(two, undoSecond, NOW);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const final = applyUndo(first.state, undoFirst, '2026-12-10T09:02:00.000Z');
    expect(final.ok).toBe(true);
    if (!final.ok) return;
    expect(final.state.tasks[created.id]!.title).toBe('Initial');
    expect(final.state.tasks[created.id]!.rev).toBeGreaterThan(first.state.tasks[created.id]!.rev);
  });

  it('refuses inverses that would orphan newer tasks, restore under a deleted parent or form a cycle', () => {
    const id = makeIdGen();
    const empty = createEmptyState();
    const parent = addTask(empty, id, { title: 'Parent', isList: true, status: 'active' });
    const child = addTask(parent.state, id, { title: 'Child', isList: true, parentId: parent.id });
    const createParent = createUndoEntry('Parent', empty, parent.state, id)!;
    expect(applyUndo(child.state, createParent, NOW).ok).toBe(false);
    const out = moveTask(child.state, child.id, null, {}, NOW);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const undo = createUndoEntry('Move', child.state, out.state, id)!;
    const deleted = softDeleteTask(out.state, parent.id, NOW);
    expect(applyUndo(deleted, undo, NOW).ok).toBe(false);
    const inverted = moveTask(out.state, parent.id, child.id, {}, NOW);
    expect(inverted.ok).toBe(true);
    if (inverted.ok) expect(applyUndo(inverted.state, undo, NOW).ok).toBe(false);
  });

  it('checks tag references and normalized name reuse before undoing tag lifecycle changes', () => {
    const id = makeIdGen();
    const empty = createEmptyState();
    const tag = createTag(empty, '# #Work', null, NOW, id);
    const tagId = tag.tag!.id;
    expect(createTag(tag.state, 'work', null, NOW, id).tag?.id).toBe(tagId);
    expect(createTag(tag.state, 'Other', null, NOW, () => tagId).tag).toBeNull();
    const item = addTask(tag.state, id, { title: 'Task', tagIds: [tagId] });
    expect(applyUndo(item.state, createUndoEntry('Tag', empty, tag.state, id)!, NOW).ok).toBe(false);
    const deleted = deleteTag(item.state, tagId, NOW);
    const undoDelete = createUndoEntry('Delete', item.state, deleted, id)!;
    const reused = createTag(deleted, 'WORK', null, NOW, id);
    expect(applyUndo(reused.state, undoDelete, NOW).ok).toBe(false);
    const restored = applyUndo(updateViewConfig(deleted, { theme: 'dark' }), undoDelete, NOW);
    expect(restored.ok).toBe(true);
    if (restored.ok) {
      expect(restored.state.tasks[item.id]!.tagIds).toEqual([tagId]);
      expect(restored.state.viewConfig.theme).toBe('dark');
    }
  });

  it('allows equivalent rehydrated config but rejects changed config when undoing triage', () => {
    const id = makeIdGen();
    const target = addTask(createEmptyState(), id, { title: 'Filed', status: 'active' });
    const item = addTask(target.state, id, { title: 'Inbox', status: 'inbox' });
    const filed = triageInboxTask(item.state, item.id, { parentId: target.id }, NOW, TODAY);
    expect(filed.ok).toBe(true);
    if (!filed.ok) return;
    const undo = createUndoEntry('File', item.state, filed.state, id)!;
    const current = updateViewConfig(filed.state, { theme: 'dark' });
    const reverted = applyUndo(current, undo, NOW);
    expect(reverted.ok).toBe(true);
    if (reverted.ok) {
      expect(reverted.state.tasks[item.id]).toMatchObject({ status: 'inbox', parentId: null });
      expect(reverted.state.viewConfig.recentTargets).toEqual([]);
      expect(reverted.state.viewConfig.theme).toBe('dark');
    }
    expect(applyUndo(updateViewConfig(current, { recentTargets: [] }), undo, NOW).ok).toBe(false);
  });

  it('exports, previews, and restores snapshots while rejecting invalid or newer schema versions', () => {
    const id = makeIdGen();
    let s = createEmptyState();
    const t = createTag(s, 'Focus', '#2e6b5e', NOW, id);
    s = t.state;
    s = addTask(s, id, { title: 'Ship M1', status: 'active', tagIds: [t.tag!.id] }).state;
    s = addTask(s, id, { title: 'Capture', status: 'inbox' }).state;

    const raw = exportSnapshot(s, NOW);
    const preview = previewSnapshot(raw);
    expect(preview).toEqual({
      ok: true,
      schemaVersion: 2,
      exportedAt: NOW,
      counts: { active: 1, inbox: 1, done: 0, abandoned: 0, trash: 0, tags: 1, customPages: 0 },
    });

    const restored = parseSnapshotToState(raw);
    expect(restored.ok).toBe(true);
    if (restored.ok) {
      expect(Object.keys(restored.state.tasks)).toHaveLength(2);
      expect(Object.keys(restored.state.tags)).toHaveLength(1);
    }

    expect(previewSnapshot('{broken')).toMatchObject({ ok: false, reason: 'INVALID_JSON' });
    expect(previewSnapshot(JSON.stringify({ schemaVersion: 99, tasks: [], tags: [] }))).toMatchObject({
      ok: false,
      reason: 'UNSUPPORTED_VERSION',
    });
  });

  it('round-trips custom and reset icon colors, and treats legacy and invalid backup colors as neutral', () => {
    const nextId = makeIdGen();
    const empty = createEmptyState();
    expect(createTask(empty, { title: 'Bad color', iconColor: '#aabbcc\n' }, NOW, TODAY, nextId)).toEqual({ state: empty, task: null });

    const colored = addTask(empty, nextId, { title: 'Colored', iconColor: '#aabbcc' });
    const reset = addTask(colored.state, nextId, { title: 'Reset', iconColor: '#AABBCC' });
    const state = updateTask(reset.state, reset.id, { iconColor: null }, NOW, TODAY);
    const legacy = addTask(state, nextId, { title: 'Legacy' });
    const invalid = addTask(legacy.state, nextId, { title: 'Invalid' });
    expect(updateTask(invalid.state, colored.id, { note: 'Must not apply', iconColor: 'red' }, NOW, TODAY)).toBe(invalid.state);

    const configured = updateViewConfig(invalid.state, { theme: 'dark', themeColor: '#bfddd1' });
    expect(configured.tasks[colored.id]?.iconColor).toBe('#AABBCC');
    const backup = JSON.parse(exportSnapshot(configured, NOW)) as AppSnapshot;
    backup.tasks.find((task) => task.id === colored.id)!.iconColor = '#aabbcc';
    backup.tasks.find((task) => task.id === invalid.id)!.iconColor = '#abc';
    const restored = parseSnapshotToState(JSON.stringify(backup));
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.state.tasks[colored.id]?.iconColor).toBe('#AABBCC');
    expect(restored.state.tasks[reset.id]?.iconColor).toBeNull();
    expect(restored.state.tasks[legacy.id]?.iconColor).toBeUndefined();
    expect(restored.state.tasks[invalid.id]?.iconColor).toBeUndefined();
    expect(restored.state.viewConfig).toMatchObject({ theme: 'dark', themeColor: '#BFDDD1' });
    expect(updateViewConfig(configured, { themeColor: '#abc' }).viewConfig.themeColor).toBe('#BFDDD1');
    expect(normalizeViewConfig({ theme: 'dark' })).toMatchObject({ theme: 'dark', themeColor: '#2A6558' });
    expect(normalizeViewConfig({ themeColor: '#12345678' }).themeColor).toBe('#2A6558');
  });

  it('uses list icons for empty colored lists but ordinary task icons for leaves', () => {
    const nextId = makeIdGen();
    const list = addTask(createEmptyState(), nextId, { title: 'Empty list', isList: true, iconColor: '#fbbc84' });
    const task = addTask(list.state, nextId, { title: 'Ordinary task' });
    expect(resolveNavEntryTarget({ kind: 'task', id: 'nav-list', taskId: list.id, label: 'Pinned' }, task.state)).toMatchObject({
      status: 'ok', label: 'Pinned', icon: 'layers', iconColor: '#FBBC84', isLeafTask: false,
    });
    expect(resolveSectionSource({ kind: 'parent', parentId: list.id }, task.state)).toMatchObject({
      status: 'ok', label: 'Empty list', icon: 'layers', iconColor: '#FBBC84',
    });
    expect(resolveNavEntryTarget({ kind: 'task', id: 'nav-task', taskId: task.id }, task.state)).toMatchObject({
      status: 'ok', icon: 'notes', isLeafTask: true,
    });
  });
});

describe('ICS subscription URL, parented ICS import, ViewConfig normalization, templates, and overdue board defaults', () => {
  it('normalizes webcal/http/https subscription URLs and rejects invalid schemes', () => {
    expect(normalizeIcsSubscriptionUrl('  webcal://Example.COM/Path/Feed.ics  ')).toBe(
      'https://example.com/Path/Feed.ics',
    );
    expect(normalizeIcsSubscriptionUrl('WEBCALS://Cal.Example.org/a?k=V')).toBe('https://cal.example.org/a?k=V');
    expect(normalizeIcsSubscriptionUrl('http://localhost:8080/cal.ics')).toBe('http://localhost:8080/cal.ics');
    expect(normalizeIcsSubscriptionUrl('   ')).toBeNull();
    expect(normalizeIcsSubscriptionUrl('ftp://example.com/cal.ics')).toBeNull();
    expect(normalizeIcsSubscriptionUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeIcsSubscriptionUrl('https://')).toBeNull();
  });

  it('attaches newly imported root ICS items under defaultParentId, marks parent isList, and keeps reorganized items in place on re-sync', () => {
    const id = makeIdGen();
    let s = createEmptyState();
    const calRoot = addTask(s, id, { title: '课程日历', status: 'active' });
    s = calRoot.state;
    const userFolder = addTask(s, id, { title: '个人整理', status: 'active' });
    s = userFolder.state;
    expect(s.tasks[calRoot.id]!.isList).toBeUndefined();

    const ics1 = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:ev-root',
      'SUMMARY:周会',
      'DTSTART;VALUE=DATE:20261211',
      'END:VEVENT',
      'BEGIN:VTODO',
      'UID:todo-parent',
      'SUMMARY:期末复习',
      'END:VTODO',
      'BEGIN:VTODO',
      'UID:todo-child',
      'RELATED-TO:todo-parent',
      'SUMMARY:整理笔记',
      'END:VTODO',
      'END:VCALENDAR',
    ].join('\r\n');

    const first = applyIcsImport(s, ics1, NOW, id, 'active', calRoot.id);
    expect(first.created).toBe(3);
    s = first.state;

    const ev = Object.values(s.tasks).find((t) => t.externalIcsUid === 'ev-root')!;
    const pTodo = Object.values(s.tasks).find((t) => t.externalIcsUid === 'todo-parent')!;
    const cTodo = Object.values(s.tasks).find((t) => t.externalIcsUid === 'todo-child')!;
    expect(ev.parentId).toBe(calRoot.id);
    expect(pTodo.parentId).toBe(calRoot.id);
    expect(cTodo.parentId).toBe(pTodo.id);
    expect(s.tasks[calRoot.id]!.isList).toBe(true);
    expect(s.tasks[calRoot.id]!.rev).toBe(2);

    // Reorganize ev under userFolder, then re-sync with updated summary -> updates in place without moving ev back
    const moved = moveTask(s, ev.id, userFolder.id, {}, '2026-12-10T09:05:00.000Z');
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    s = moved.state;

    const ics2 = ics1.replace('SUMMARY:周会', 'SUMMARY:周会（改期）');
    const second = applyIcsImport(s, ics2, '2026-12-10T10:00:00.000Z', id, 'active', calRoot.id);
    expect(second.created).toBe(0);
    expect(second.updated).toBe(3);
    expect(second.state.tasks[ev.id]!.title).toBe('周会（改期）');
    expect(second.state.tasks[ev.id]!.parentId).toBe(userFolder.id);
  });

  it('defaults and sanitizes ViewConfig.icsSubscriptions cleanly', () => {
    expect(createDefaultViewConfig().icsSubscriptions).toEqual([]);
    expect(normalizeViewConfig({}).icsSubscriptions).toEqual([]);

    const many = Array.from({ length: 35 }, (_, i) => ({
      id: `sub-${i}`,
      name: '',
      url: `webcal://Calendar.Example.org/feed/${i}.ics`,
    }));

    const normalized = normalizeViewConfig({
      icsSubscriptions: [
        { id: '', name: 'blank id', url: 'https://a.com/1.ics' },
        { id: 'bad-url', name: 'bad url', url: 'ftp://a.com/1.ics' },
        {
          id: 'sub-0',
          name: '  团队日历  ',
          url: 'webcal://Team.Example.COM/Feed.ics',
          targetStatus: 'inbox',
          parentId: '  ',
          enabled: false,
          lastSyncedAt: '2026-12-10T08:00:00.000Z',
          lastError: 'timeout',
          lastCount: -3,
        },
        ...many,
      ],
    });

    expect(normalized.icsSubscriptions).toHaveLength(30);
    expect(normalized.icsSubscriptions[0]).toEqual({
      id: 'sub-0',
      name: '团队日历',
      url: 'https://team.example.com/Feed.ics',
      targetStatus: 'inbox',
      parentId: null,
      enabled: false,
      lastSyncedAt: '2026-12-10T08:00:00.000Z',
      lastError: 'timeout',
      lastCount: 0,
      mode: 'import',
      color: '#2b5f8a',
    });
    expect(normalized.icsSubscriptions[1]!.name).toBe('calendar.example.org');
    expect(normalized.icsSubscriptions[1]!.targetStatus).toBe('active');
    expect(normalized.icsSubscriptions[1]!.enabled).toBe(true);
  });

  it('builds valid custom page configs for all 7 template IDs', () => {
    expect(CUSTOM_PAGE_TEMPLATES).toHaveLength(7);
    const id = makeIdGen();
    const source = { kind: 'parent', parentId: 'list-1' } as const;
    for (const meta of CUSTOM_PAGE_TEMPLATES) {
      const built = buildCustomPageFromTemplate(meta.id, source, id);
      expect(built.title).toBe(meta.title);
      expect(built.icon).toBe(meta.icon);
      expect(built.layout).toBe(meta.layout);
      expect(built.sections).toHaveLength(meta.previewSections.length);
      if (meta.supportsSource) {
        for (const sec of built.sections) {
          expect(sec.source).toEqual(source);
        }
      }
    }
    expect(buildCustomPageFromTemplate('blank', { kind: 'all-active' }, id).sections).toEqual([]);
  });

  it('sets overdue column createDefaults.dueAt to yesterday so new tasks stay visible in overdue', () => {
    const id = makeIdGen();
    const s0 = createEmptyState();
    const board0 = projectBoardColumns(s0, {
      dimension: 'due-bucket',
      sortField: 'manual',
      expandedIds: new Set(),
      expandedDoneGroupKeys: new Set(),
      showCompleted: false,
      todayYmd: TODAY,
      nowLocalIso: NOW_LOCAL,
    });
    const overdueCol0 = board0.columns.find((c) => c.id === 'overdue')!;
    expect(overdueCol0.createDefaults).toEqual({
      status: 'active',
      dueAt: addDaysYmd(TODAY, -1),
      dueHasTime: false,
    });

    const created = addTask(s0, id, { title: '补交材料', ...overdueCol0.createDefaults });
    const board1 = projectBoardColumns(created.state, {
      dimension: 'due-bucket',
      sortField: 'manual',
      expandedIds: new Set(),
      expandedDoneGroupKeys: new Set(),
      showCompleted: false,
      todayYmd: TODAY,
      nowLocalIso: NOW_LOCAL,
    });
    const overdueCol1 = board1.columns.find((c) => c.id === 'overdue')!;
    expect(overdueCol1.rows.some((r) => r.kind === 'task' && r.task.id === created.id)).toBe(true);
  });
});
