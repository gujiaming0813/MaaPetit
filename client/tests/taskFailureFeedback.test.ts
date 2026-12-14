import { describe, expect, it } from 'vitest';
import type { LogEntry } from '@/stores/types';
import { defaultExternalNotificationSettings } from '@/types/config';
import { captureFeedback, formatFeedback } from '@/utils/feedbackReport';
import { mergeRuntimeLogs } from '@/utils/runtimeLogPersistence';
import { selectTaskFailure, taskCallbackOwner } from '@/utils/taskFailureFeedback';

function row(id: string, taskEvent?: LogEntry['taskEvent']): LogEntry {
  return {
    id, timestamp: new Date(2026, 11, 14, 10, 0, Number(id)),
    type: taskEvent?.kind === 'failed' ? 'error' : 'warning',
    message: taskEvent ? 'private alias' : 'warning ' + id,
    taskEvent,
  };
}

const detail = { selectedTaskId: 'a', taskName: 'fishing' };
const first = row('3', { kind: 'failed', taskId: 81, name: 'fishing', error: 'timeout uid=123456' });
const second = row('7', { kind: 'failed', taskId: 82, name: 'fishing' });
const rows = [
  row('1', { kind: 'started', taskId: 81 }), row('2'), first,
  row('4'), row('5', { kind: 'started', taskId: 82 }), row('6'), second, row('8'),
];
const state = {
  instanceLogs: { one: rows, two: [row('9')] },
  maaTaskIdMapping: { one: { 82: 'a' } },
};

describe('report a specific failure', () => {
  it('does not assign missing or ambiguous callbacks to the active tab', () => {
    const mapping = { one: { 82: 'a', 83: 'b' }, two: { 82: 'c' } };
    expect(taskCallbackOwner(mapping, undefined)).toBeUndefined();
    expect(taskCallbackOwner(mapping, 81)).toBeUndefined();
    expect(taskCallbackOwner(mapping, 82)).toBeUndefined();
    expect(taskCallbackOwner(mapping, 83)).toBe('one');
    expect(selectTaskFailure({ ...state, maaTaskIdMapping: mapping }, 'one', detail).logs).toEqual([]);
  });

  it('separates repeated runs and resolves the latest run from the selected task', () => {
    const failure = selectTaskFailure(state, 'one', detail);
    expect(failure).toEqual(selectTaskFailure(state, 'one', { log: second }));
    expect(failure.logs.map((entry) => entry.id)).toEqual(['6', '7']);
    expect(failure.startedAt).toEqual(rows[4].timestamp);
    expect(failure.failedAt).toEqual(second.timestamp);
    expect(selectTaskFailure(state, 'one', { log: first }).logs.map((e) => e.id)).toEqual(['2', '3']);
    expect(selectTaskFailure(state, 'two', { log: first }).logs).toEqual([]);
  });

  it('pins a historical failure even after switching tabs, sanitizes its error and honors opt-out', () => {
    const failure = selectTaskFailure(state, 'one', { log: first });
    const snapshot = captureFeedback({
      ...state, activeInstanceId: 'two', instances: [], instanceTaskRunStatus: {},
      externalNotification: defaultExternalNotificationSettings,
    }, { entries: [] }, failure);
    const draft = { problem: '', steps: '', expected: '', display: '', phase: '' };
    const report = formatFeedback(draft, snapshot, true, (key) => key);
    expect(report).toContain('task_id: 81');
    expect(report).toContain('10:00:03');
    expect(report).toContain('timeout ***');
    expect(report).not.toMatch(/123456|private alias|warning [469]/);
    expect(formatFeedback(draft, snapshot, false, (key) => key)).not.toContain('timeout');
  });

  it('never substitutes recent errors when the mapping or failure record is missing', () => {
    expect(selectTaskFailure(state, 'two', detail).logs).toEqual([]);
    expect(selectTaskFailure({ ...state, maaTaskIdMapping: { one: { 81: 'a', 82: 'a' } } }, 'one', detail).logs).toEqual([]);
    expect(selectTaskFailure({ ...state, instanceLogs: {} }, 'one', detail).logs).toEqual([]);
    const restart = row('9', { kind: 'started', taskId: 82 });
    expect(selectTaskFailure({ ...state, instanceLogs: { one: [...rows, restart] } }, 'one', detail).logs).toEqual([]);
  });

  it('keeps just the clicked error for truncated, interleaved or unnumbered executions', () => {
    for (const entries of [
      [row('2'), first],
      [rows[0], rows[4], row('2'), first],
      [rows[0], row('2', { kind: 'unassigned' }), first],
      [rows[0], row('2'), row('3', { kind: 'failed' })],
    ]) {
      const log = entries[entries.length - 1];
      const result = selectTaskFailure({ ...state, instanceLogs: { one: entries } }, 'one', { log });
      expect(result.logs).toEqual([log]);
      expect(result.startedAt).toBeUndefined();
    }
  });

  it('preserves live event markers when loading a second copy of the same log', () => {
    const merged = mergeRuntimeLogs(500, state.instanceLogs, {
      one: rows.map(({ taskEvent: _, ...entry }) => entry),
    });
    expect(selectTaskFailure({ ...state, instanceLogs: merged }, 'one', detail).logs).toEqual([rows[5], second]);
  });
});
