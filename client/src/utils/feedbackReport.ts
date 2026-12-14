import type { FailureFeedback } from './taskFailureFeedback';
import type { AppState } from '@/stores/types';
import type { ClientConfigDiagnosticSnapshot } from './diagnosticContext';
import { formatLocalDateTime, redactSensitiveText } from './logFormatter';
import { notificationSecrets, sanitizeNotificationText } from './notificationText';
import { STARTUP_FREE_NOTICE_LOG_ID } from './runtimeLogPersistence';

export const feedbackUrl =
  'https://github.com/architect9331/MaaPetit/issues/new?template=bug_report.yml';

export type FeedbackDraft = Record<'problem' | 'steps' | 'expected' | 'display' | 'phase', string>;

// 先在同一份原文上识别已配置的完整密钥、路径和 URL，以免局部替换后只遮住密钥前半段。
function cleanFeedbackLine(text: string, maxLength: number, secrets?: string[]) {
  const cleaned = sanitizeNotificationText(text, maxLength, secrets);
  return redactSensitiveText(cleaned).replace(
    /\b(?:uid|account|user[_-]?name|open[_-]?id|app[_-]?(?:id|secret)|auth|session|token|password|secret|api[_-]?key|cookie|authorization)["']\s*[:=：]\s*(?:"(?:\\.|[^"\\])*"|'[^']*'|[^,;}\]]+)/gi,
    '***',
  );
}

// 只在打开或刷新时读取当前页签。复制时不再读取实时日志，确保复制内容与预览一致。
export function captureFeedback(
  state: Pick<
    AppState,
    'activeInstanceId' | 'instances' | 'instanceTaskRunStatus' | 'instanceLogs' | 'externalNotification'
  >,
  context: ClientConfigDiagnosticSnapshot,
  failure?: FailureFeedback,
) {
  const id = state.activeInstanceId;
  const active = state.instances.find((item) => item.id === id);
  const secrets = notificationSecrets(state.externalNotification.configs);
  const clean = (text: string) => cleanFeedbackLine(text, 300, secrets);
  const tasks = failure
    ? [{ name: clean(failure.taskName), status: 'failed' }]
    : active?.selectedTasks.flatMap((task) => {
        const status = state.instanceTaskRunStatus[active.id]?.[task.id];
        return status === 'failed' || status === 'running'
          ? [{ name: clean(task.taskName), status }]
          : [];
      }) ?? [];

  const logs: string[] = [];
  const entries = failure ? failure.logs : active ? state.instanceLogs[active.id] ?? [] : [];
  for (let i = entries.length - 1; i >= 0 && logs.length < 5; i--) {
    if (entries[i].id === STARTUP_FREE_NOTICE_LOG_ID) continue;
    const { type, timestamp, message, taskEvent } = entries[i];
    if (type !== 'error' && type !== 'warning') continue;
    // 失败行的展示名可能是用户自定义别名。报告只使用任务标识及框架返回的错误。
    const text = taskEvent?.kind === 'failed'
      ? ['Tasker.Task.Failed', taskEvent.name, taskEvent.error].filter(Boolean).join(' ')
      : message;
    logs.push(`[${formatLocalDateTime(timestamp)}] [${type}] ${clean(text)}`);
  }

  const values = new Map(context.entries.map(({ key, value }) => [key, value]));
  const system = ['os', 'osVersion', 'arch'].map((key) => values.get(key)).filter(Boolean).join(' ');
  const environment = [
    ['MaaPetit', values.get('projectVersion')],
    ['MXU', values.get('clientVersion')],
    ['MaaFramework', values.get('maafwVersion')],
    ['OS', system],
    ['Elevated', values.get('elevated')],
    ['HDR capture', values.get('hdrCaptureMode')],
  ].flatMap(([key, value]) => value ? [`${key}: ${clean(value)}`] : []);
  const execution = failure && {
    taskId: failure.taskId,
    start: failure.startedAt && formatLocalDateTime(failure.startedAt),
    end: failure.failedAt && formatLocalDateTime(failure.failedAt),
  };
  return { environment, tasks, logs: logs.reverse(), execution };
}

export function formatFeedback(
  draft: FeedbackDraft,
  snapshot: ReturnType<typeof captureFeedback>,
  includeLogs: boolean,
  t: (key: string) => string,
) {
  const block = (key: string, body: string) => `[${t('feedback.' + key)}] ${body.trim() || '—'}`;
  const clean = (text: string) => text.split(/\r?\n/)
    .map((line) => cleanFeedbackLine(line, 2000)).join('\n');
  const tasks = snapshot.tasks.map(({ name, status }) => `${name} (${t('taskItem.status.' + status)})`);
  const run = snapshot.execution;
  const sections = [
    block('problem', clean(draft.problem)),
    block('steps', clean(draft.steps)),
    block('expected', clean(draft.expected)),
    block('environment', [
      snapshot.environment.join(' · '),
      `${t('feedback.display')}: ${clean(draft.display).trim() || '—'}`,
    ].filter(Boolean).join('\n')),
    block('tasks', [
      tasks.join(' · '),
      run?.taskId !== undefined && `task_id: ${run.taskId}`,
      run?.start && `${t('feedback.startedAt')}: ${run.start}`,
      run?.end && `${t('feedback.failedAt')}: ${run.end}`,
      run && !run.start && t('feedback.incomplete'),
      `${t('feedback.phase')}: ${clean(draft.phase).trim() || '—'}`,
    ].filter(Boolean).join('\n')),
  ];
  if (includeLogs) {
    sections.push([`[${t('feedback.logs')}]`, snapshot.logs.join('\n') || (run ? '—' : t('feedback.noLogs'))].join('\n'));
  }
  return sections.join('\n\n');
}
