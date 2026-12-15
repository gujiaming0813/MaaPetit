import { describe, expect, it } from 'vitest';
import { defaultExternalNotificationSettings } from '@/types/config';
import { captureFeedback, feedbackUrl, formatFeedback } from '@/utils/feedbackReport';
import { STARTUP_FREE_NOTICE_LOG_ID } from '@/utils/runtimeLogPersistence';

const log = (id: string, message: string, type: 'error' | 'warning' | 'info' = 'error') => ({
  id, message, type, timestamp: new Date(2026, 11, 14, 9, 5, 2),
});
const state: Parameters<typeof captureFeedback>[0] = {
  activeInstanceId: 'one',
  instances: [{
    id: 'one', name: 'private tab', isRunning: false,
    selectedTasks: ['fishing_coastal', 'daily'].map((taskName) => ({
      id: taskName, taskName, enabled: true, expanded: false, optionValues: {}, customName: 'private alias',
    })),
  }],
  instanceTaskRunStatus: { one: { fishing_coastal: 'failed', daily: 'succeeded' } },
  instanceLogs: { one: [], two: [log('other', 'private message')] },
  externalNotification: defaultExternalNotificationSettings,
};
const draft = { problem: 'timeout', steps: '1. Start\n2. Wait', expected: 'continue', display: '1080p', phase: 'reel' };
const t = (key: string) => key.split('.').pop()!;

describe('feedback report', () => {
  it('uses allowlisted environment fields, selected task IDs and stable section order', () => {
    const snapshot = captureFeedback(state, { entries: [
      { key: 'projectVersion', value: '1.2.3' },
      { key: 'os', value: 'Windows' },
      { key: 'arch', value: 'x64' },
      { key: 'elevated', value: 'false' },
      { key: 'currentLogFile', value: 'private.log' },
    ] });
    expect(formatFeedback(draft, snapshot, true, t)).toBe([
      '[problem] timeout', '[steps] 1. Start\n2. Wait', '[expected] continue',
      '[environment] MaaPetit: 1.2.3 · OS: Windows x64 · Elevated: false\ndisplay: 1080p',
      '[tasks] fishing_coastal (failed)\nphase: reel', '[logs]\nnoLogs',
    ].join('\n\n'));
  });

  it('keeps the latest 21 warnings and errors from this tab, excluding the startup notice', () => {
    const one = Array.from({ length: 22 }, (_, i) => log(String(i), 'failure ' + i));
    one.push(log('warn', 'retry', 'warning'), log('skip', 'info', 'info'),
      log(STARTUP_FREE_NOTICE_LOG_ID, 'notice', 'warning'));
    const snapshot = captureFeedback({ ...state, instanceLogs: { ...state.instanceLogs, one } }, { entries: [] });
    one.push(log('new', 'later'));
    expect(snapshot.logs).toHaveLength(21);
    expect(snapshot.logs[0]).toBe('[2026-12-14 09:05:02] [error] failure 2');
    expect(snapshot.logs[20]).toContain('[warning] retry');
    expect(formatFeedback(draft, snapshot, false, t)).not.toContain('[logs]');
  });

  it('redacts common credentials, paths, URLs and account IDs before previewing', () => {
    const one = [
      log('secret', 'uid=123456 token=hidden https://example.com/secret'),
      log('path', 'file C:\\Users\\private\\data'),
      log('long', 'x'.repeat(450)),
    ];
    const snapshot = captureFeedback({ ...state, instanceLogs: { one } }, { entries: [] });
    const report = formatFeedback({ ...draft, problem: 'CDK=secret ghp_hidden' }, snapshot, true, t);
    expect(report).not.toMatch(/123456|hidden|example|private|secret|x{300}/);
    expect(report).toContain('***');
  });

  it('keeps Python frames and the final error in both outputs without exposing local paths', () => {
    const trace = [
      'Traceback (most recent call last):',
      '  File "C:\\Users\\private\\我的 项目\\registration.py", line 106, in guarded',
      '    result = run(self, context, argv)',
      '  File "/Users/private/测试 (1)/runtime.py", line 212, in _foreground_input',
      '    read(token="hidden")',
      '  File "\\\\private\\share\\controller.py", line 381, in __init__',
      '    ' + '^'.repeat(120),
      "FileNotFoundError: [Errno 2] '/Users/private/测试 (1)/config.json'",
    ].join('\r\n');
    const snapshot = captureFeedback(state, { entries: [] }, {
      taskName: 'fishing_inland_lake',
      logs: [{ ...log('trace', trace), type: 'agent' }],
    });
    const report = formatFeedback(draft, snapshot, true, t);
    expect(report).toContain(snapshot.archiveLogs.join('\n'));
    expect(report).toContain('\n  File "registration.py", line 106, in guarded\n    result = run');
    expect(report).toContain('\n  File "runtime.py", line 212, in _foreground_input');
    expect(report).toContain('\n  File "controller.py", line 381, in __init__\n    ^');
    expect(report).toContain('\nFileNotFoundError: [Errno 2]');
    expect(report).not.toMatch(/Users|private|项目|测试|share|config\.json|hidden|…/);
  });

  it('recognizes a separately batched frame and keeps ordinary agent messages bounded', () => {
    const messages = [
      'Traceback (most recent call last):',
      '  File "D:/private/run.py", line 1, in run\n    raise ValueError()',
      'module.ValueError: ' + 'x'.repeat(350) + ' invalid path /Users/private/(Client Secret)/config.json',
      'RuntimeError: invalid path [/Users/private/(Client Secret)/config.json]',
      'x'.repeat(450),
    ];
    const snapshot = captureFeedback(state, { entries: [] }, {
      taskName: 'fishing_inland_lake',
      logs: messages.map((message, i) => ({ ...log(String(i), message), type: 'agent' })),
    });
    expect(snapshot.logs[1]).toContain('File "run.py", line 1, in run\n    raise ValueError()');
    expect(snapshot.logs[2]).toMatch(/invalid path \*{3}$/);
    expect(snapshot.logs[3]).toMatch(/invalid path \[\*{3}$/);
    expect(snapshot.logs[4]).toMatch(/ x{299}…$/);
  });

  it('does not expose credentials split across lines of the same traceback', () => {
    const snapshot = captureFeedback(state, { entries: [] }, {
      taskName: 'daily',
      logs: [{ ...log('trace', 'Traceback (most recent call last):\nValueError: token=\n  private'), type: 'agent' }],
    });
    expect(snapshot.archiveLogs[0]).not.toContain('private');
    expect(snapshot.archiveLogs[0]).toContain('ValueError: token= ***');
  });

  it('masks structured account IDs and complete notification secrets before partial replacements', () => {
    const snapshot = captureFeedback({
      ...state,
      externalNotification: {
        ...defaultExternalNotificationSettings,
        configs: [{ id: 'bot', type: 'qqBot', appId: '', userOpenid: '', appSecret: 'top secret' }],
      },
      instanceLogs: { one: [log('bot', 'token=top secret'), log('json', '{"uid":"123456789","account":"user123"}')] },
    }, { entries: [] });
    const report = formatFeedback({ ...draft, problem: '{"uid": 987654321}' }, snapshot, true, t);
    expect(report).not.toMatch(/top|secret|123456789|user123|987654321/);
  });

  it('still produces a local report without a selected tab or system data', () => {
    const snapshot = captureFeedback({ ...state, activeInstanceId: null }, { entries: [] });
    expect(snapshot).toEqual({ tasks: [], logs: [], archiveLogs: [], environment: [] });
    expect(formatFeedback(draft, snapshot, true, t)).toContain('[environment] display: 1080p');
    expect(feedbackUrl).toBe('https://github.com/architect9331/MaaPetit/issues/new?template=bug_report.yml');
  });
});
