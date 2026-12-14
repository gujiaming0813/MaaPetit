import { STARTUP_FREE_NOTICE_LOG_ID } from './runtimeLogPersistence';
import type { AppState, LogEntry } from '@/stores/types';

type FailureState = Pick<AppState, 'instanceLogs' | 'maaTaskIdMapping'>;

export type FailureSource = { log: LogEntry } | { selectedTaskId: string; taskName: string };

export interface FailureFeedback {
  taskName: string;
  taskId?: number;
  startedAt?: Date;
  failedAt?: Date;
  logs: LogEntry[];
}

// 任务回调可能早于映射刷新。只认框架编号的唯一归属，不能用当前选中的页签猜测。
export function taskCallbackOwner(
  mapping: AppState['maaTaskIdMapping'],
  taskId: number | undefined,
): string | undefined {
  if (taskId === undefined || !Number.isSafeInteger(taskId) || taskId <= 0) return;
  const owners = Object.keys(mapping).filter((id) => mapping[id][taskId]);
  return owners.length === 1 ? owners[0] : undefined;
}

// 详情只能通过本轮框架映射反查，不按显示名、任务顺序或最近错误猜测。
export function selectTaskFailure(
  state: FailureState,
  instanceId: string,
  source: FailureSource,
): FailureFeedback {
  const entries = state.instanceLogs[instanceId] ?? [];
  const mapping = state.maaTaskIdMapping[instanceId] ?? {};
  let end: number;
  let taskName: string;
  if ('log' in source) {
    end = entries.findIndex((item) => item.id === source.log.id);
    taskName = source.log.taskEvent?.name ?? '';
  } else {
    taskName = source.taskName;
    const ids = Object.keys(mapping).filter((id) => mapping[Number(id)] === source.selectedTaskId);
    if (ids.length !== 1 || taskCallbackOwner(state.maaTaskIdMapping, Number(ids[0])) !== instanceId) {
      return { taskName, logs: [] };
    }
    end = entries.length - 1;
    while (end >= 0 && entries[end].taskEvent?.taskId !== Number(ids[0])) end--;
  }

  const failed = entries[end];
  const event = failed?.taskEvent;
  if (event?.kind !== 'failed') return { taskName, logs: [] };

  const result: FailureFeedback = {
    taskName, taskId: event.taskId, failedAt: failed.timestamp, logs: [failed],
  };
  if (!Number.isSafeInteger(event.taskId)) return result;

  // 同一页签的相邻开始和失败事件必须配对。日志被截断或任务交错时只附失败本身。
  const recent: LogEntry[] = [];
  for (let i = end - 1; i >= 0; i--) {
    const item = entries[i];
    if (item.taskEvent) {
      if (item.taskEvent.kind === 'started' && item.taskEvent.taskId === event.taskId) {
        result.startedAt = item.timestamp;
        result.logs = [...recent.reverse(), failed];
      }
      break;
    }
    if (item.id === STARTUP_FREE_NOTICE_LOG_ID) continue;
    if (recent.length < 4 && (item.type === 'warning' || item.type === 'error')) recent.push(item);
  }
  return result;
}
