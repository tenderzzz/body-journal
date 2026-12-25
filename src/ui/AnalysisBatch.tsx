import type { BatchAnalysisResult, HealthRecord } from '../shared/types';
import { useDateFormat, kinds } from './common';
export type AnalysisProgress = {
  id?: string;
  index: number;
  total: number;
  completed: number;
  failed: number;
  queued?: number;
};
export function AnalysisBatchNotice({
  busy,
  progress,
  result,
  records,
  onSource,
  onCancel,
  onRetry,
}: {
  busy: boolean;
  progress: AnalysisProgress | null;
  result: BatchAnalysisResult | null;
  records: HealthRecord[];
  onSource: (id: string) => void;
  onCancel: () => void;
  onRetry: () => void;
}) {
  const fmtDate = useDateFormat();
  const label = (id: string) => {
    const r = records.find((r) => r.id === id);
    return r
      ? `${fmtDate(r.occurredAt)} · ${kinds[r.kind].label} · ${r.text.split('\n')[0] || '照片记录'}`
      : '记录已变动';
  };
  const failed = result?.items.filter((i) => i.status === 'failed' || i.status === 'cancelled') ?? [],
    needsInfo =
      result?.items.filter((i) => i.status === 'completed' && i.record?.status === 'needs_info') ?? [];
  if (busy && progress)
    return (
      <section className="memory-receipt" role="status" aria-label="批量分析进度">
        <strong>
          {progress.index
            ? `正在分析第 ${progress.index}／${progress.total} 条`
            : `已加入分析队列，共 ${progress.total} 条`}
        </strong>
        <p>
          已完成 {progress.completed} 条{progress.failed ? `，失败 ${progress.failed} 条` : ''}
          {progress.queued ? `，排队 ${progress.queued} 条` : ''}。
        </p>
        {progress.id && <p>{label(progress.id)}</p>}
        <button className="text-button" onClick={onCancel}>
          取消剩余分析
        </button>
      </section>
    );
  if (!result) return null;
  return (
    <section className="memory-receipt" aria-label="本次分析结果" aria-live="polite">
      <strong>
        {result.cancelled ? '分析已取消' : result.remaining.length ? '本批分析已停止' : '本批分析完成'}
      </strong>
      <p>
        共 {result.total} 条，已完成 {result.completed} 条{result.failed ? `，失败 ${result.failed} 条` : ''}
        {result.skipped ? `，跳过 ${result.skipped} 条` : ''}
        {result.remaining.length ? `，尚有 ${result.remaining.length} 条未处理` : ''}。
      </p>
      {needsInfo.length > 0 && (
        <details>
          <summary>{needsInfo.length} 条已分析，还需要你补充</summary>
          {needsInfo.map((i) => (
            <p key={i.id}>
              <button className="text-button" onClick={() => onSource(i.id)}>
                {label(i.id)}
              </button>
            </p>
          ))}
        </details>
      )}
      {failed.length > 0 && (
        <details open>
          <summary>查看未完成原因</summary>
          {failed.map((i) => (
            <div key={i.id}>
              <button className="text-button" onClick={() => onSource(i.id)}>
                {label(i.id)}
              </button>
              <p>{i.error}</p>
            </div>
          ))}
        </details>
      )}
      {(failed.length > 0 || result.remaining.length > 0) && (
        <button className="text-button" disabled={busy} onClick={onRetry}>
          继续分析未完成记录
        </button>
      )}
      <p className="small muted">成功整理的记录会保留；需要补充的记录不会在未修改时反复调用模型。</p>
    </section>
  );
}
