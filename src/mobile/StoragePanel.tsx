import { useEffect, useState } from 'react';
import {
  formatStorageBytes,
  type StorageSummary,
  type TrashPurgePreview,
} from '../shared/storage-cleanup';
import type { PhoneJournalModel } from './journal';

export function StoragePanel({
  model,
  refresh,
  at,
}: {
  model: PhoneJournalModel;
  refresh: () => Promise<void>;
  at?: string;
}) {
  const [summary, setSummary] = useState<StorageSummary | null>(null);
  const [preview, setPreview] = useState<TrashPurgePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const load = async () => {
    try {
      setSummary(await model.storageSummary());
    } catch (e) {
      setError((e as Error).message);
    }
  };

  useEffect(() => {
    void load();
  }, [model, at]);

  const cleanSync = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await model.cleanSyncFolder();
      await load();
      setNotice(
        res.removedSyncFiles === 0
          ? 'iCloud 同步目录很干净，当前没有可清理的旧回执或过期快照。'
          : `已清理 ${res.removedSyncFiles} 个同步冗余文件，释放约 ${formatStorageBytes(res.freedBytes)}。`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const askPurge = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      setPreview(await model.previewTrashPurge());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const confirmPurge = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await model.purgeTrash();
      setPreview(null);
      await refresh();
      await load();
      setNotice(
        `已彻底清空回收站：粉碎 ${res.purgedRecords} 条已删除记录、${res.removedPhotos} 张废照片，释放约 ${formatStorageBytes(res.freedBytes)}。`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="phone-model">
      <summary>存储空间整理</summary>
      <fieldset disabled={busy}>
        {summary ? (
          <div>
            <p className="muted">
              本机数据：{formatStorageBytes(summary.dbBytes)} · 照片 {summary.photoCount} 张（
              {formatStorageBytes(summary.photoBytes)}）
            </p>
            <p className="muted">
              iCloud 同步目录：
              {summary.syncConfigured
                ? `${formatStorageBytes(summary.syncBytes)}（可清理冗余 ${summary.syncRedundantCount} 项 · ${formatStorageBytes(summary.syncRedundantBytes)}）`
                : '尚未配对启用'}
            </p>
            <p className="muted">
              回收站与废图：{summary.trashRecordCount} 条已删除记录 · {summary.trashOrphanPhotoCount}{' '}
              张未引用照片（可释放约 {formatStorageBytes(summary.trashReclaimableBytes)}）
            </p>
            {summary.trashConflictCount > 0 && (
              <p>另有 {summary.trashConflictCount} 条删除记录存在同步冲突，清空时会保留这些记录和照片。请先在同步详情中核对。</p>
            )}
          </div>
        ) : (
          <p className="muted">正在统计空间占用…</p>
        )}
        <div className="actions">
          <button
            type="button"
            className="secondary"
            disabled={!summary?.syncConfigured}
            onClick={() => void cleanSync()}
          >
            整理 iCloud 同步目录
          </button>
          <button
            type="button"
            className="secondary"
            disabled={
              !!summary && summary.trashRecordCount === 0 && summary.trashOrphanPhotoCount === 0
            }
            onClick={() => void askPurge()}
          >
            彻底清空回收站
          </button>
        </div>
        {preview && (
          <div className="panel" role="alertdialog" aria-label="确认彻底清空回收站">
            <p>
              即将彻底粉碎 <strong>{preview.recordCount}</strong> 条已删除记录和{' '}
              <strong>{preview.orphanPhotoCount}</strong> 张未引用照片（约{' '}
              <strong>{formatStorageBytes(preview.reclaimableBytes)}</strong>
              ），同步后电脑端回收站对应记录也会一并移除，且无法恢复。
            </p>
            <div className="actions">
              <button type="button" className="secondary" onClick={() => setPreview(null)}>
                取消
              </button>
              <button
                type="button"
                className="primary"
                disabled={preview.recordCount === 0 && preview.orphanPhotoCount === 0}
                onClick={() => void confirmPurge()}
              >
                确认彻底粉碎
              </button>
            </div>
          </div>
        )}
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
      </fieldset>
    </details>
  );
}
