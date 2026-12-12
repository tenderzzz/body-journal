import { useEffect, useState } from 'react';
import {
  formatStorageBytes,
  type StorageSummary,
  type SyncCleanupResult,
  type TrashPurgePreview,
  type TrashPurgeResult,
} from '../shared/storage-cleanup';
import { Modal } from './common';

type Run = <T = unknown>(action: string, payload?: unknown) => Promise<T>;

export function BackupSaveModal({
  run,
  onClose,
  onSaved,
}: {
  run: Run;
  onClose: () => void;
  onSaved: (notice: string) => void;
}) {
  const [password, setPassword] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const hasPassword = password.trim().length > 0;
  const mismatch = hasPassword && password !== confirmPwd;

  const submit = async () => {
    if (mismatch) return;
    setBusy(true);
    setError('');
    try {
      const savedPath = await run<string | undefined>('backup:save', {
        password: hasPassword ? password : '',
      });
      if (savedPath) {
        onSaved(hasPassword ? '已导出带密码保护的加密完整备份。' : '已保存完整备份。');
      }
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '备份没有完成，请重试。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="保存完整备份" onClose={onClose}>
      <div className="modal-body">
        <p className="small muted">
          完整备份包含全部记录、修改历史、对话、记忆、能量目标与原图。可选设置备份密码；不填写密码则导出普通备份。
        </p>
        <label className="field">
          备份密码（可选，存入网盘建议填写）
          <input
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="留空则不加密；填写后全包加密锁死"
          />
        </label>
        {hasPassword && (
          <>
            <label className="field">
              再次输入备份密码
              <input
                type="password"
                autoComplete="new-password"
                value={confirmPwd}
                onChange={(e) => setConfirmPwd(e.target.value)}
                placeholder="请再次输入以防手误"
              />
            </label>
            {mismatch && (
              <p className="inline-error" role="alert">
                两次输入的密码不一致，请核对。
              </p>
            )}
            <div className="callout-warning" role="note" style={{ padding: '10px 12px', borderRadius: 8, background: 'rgba(180, 83, 9, 0.08)', border: '1px solid rgba(180, 83, 9, 0.25)' }}>
              <p className="small" style={{ margin: 0, color: '#92400e' }}>
                <strong>重要提醒：</strong>此备份在本地使用高强度加密，没有任何后台服务器能帮你找回密码。请务必把密码记在备忘录或密码本里，遗忘密码将无法恢复该备份。
              </p>
            </div>
          </>
        )}
        {error && (
          <p className="inline-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer className="modal-footer">
        <button className="button secondary" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button className="button primary" disabled={busy || mismatch} onClick={submit}>
          {busy ? '正在生成备份…' : hasPassword ? '加密并选择保存位置' : '选择位置保存普通备份'}
        </button>
      </footer>
    </Modal>
  );
}

export function BackupRestoreModal({
  picked,
  run,
  onClose,
  onRestored,
}: {
  picked: { ticket: string; name: string; encrypted: boolean };
  run: Run;
  onClose: () => void;
  onRestored: (notice: string) => void;
}) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    if (picked.encrypted && !password.trim()) {
      setError('请输入该备份的密码。');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await run('backup:restore', {
        ticket: picked.ticket,
        password: picked.encrypted ? password : '',
      });
      onRestored(`已从「${picked.name}」恢复档案（原档案已自动留底备份）。`);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '恢复未完成，现有档案未受影响。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="恢复完整备份" onClose={onClose}>
      <div className="modal-body">
        <p>
          所选备份：<strong>{picked.name}</strong>
          {picked.encrypted ? '（已加密）' : '（未加密）'}
        </p>
        <p className="small muted">
          恢复前会先在临时区完整校验密码与文件摘要，随后先自动备份当前档案再切换；即使输错密码，也绝不会损坏你现有的档案。账号密钥不会被覆盖。
        </p>
        {picked.encrypted && (
          <label className="field">
            备份密码
            <input
              type="password"
              autoComplete="current-password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="输入保存该备份时设置的密码"
            />
          </label>
        )}
        {error && (
          <p className="inline-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer className="modal-footer">
        <button className="button secondary" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button
          className="button primary"
          disabled={busy || (picked.encrypted && !password.trim())}
          onClick={submit}
        >
          {busy ? '正在校验并恢复…' : '确认恢复备份'}
        </button>
      </footer>
    </Modal>
  );
}

export function StorageCleanupSection({ run }: { run: Run }) {
  const [summary, setSummary] = useState<StorageSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [purgePreview, setPurgePreview] = useState<TrashPurgePreview | null>(null);

  const loadSummary = async () => {
    setLoading(true);
    try {
      const s = await run<StorageSummary>('storage:summary');
      setSummary(s);
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取空间占用失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSummary();
  }, []);

  const handleCleanSync = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await run<SyncCleanupResult>('storage:cleanSync');
      await loadSummary();
      if (res.removedSyncFiles === 0 && res.removedInboxFiles === 0) {
        setNotice('同步目录与收件箱很干净，当前没有可清理的过期冗余文件。');
      } else {
        setNotice(
          `整理完成：清理同步冗余文件 ${res.removedSyncFiles} 个、超过 30 天已入库收件箱文件 ${res.removedInboxFiles} 项，释放约 ${formatStorageBytes(res.freedBytes)}。`,
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '整理未完成，请重试。');
    } finally {
      setBusy(false);
    }
  };

  const handleOpenPurgePreview = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const p = await run<TrashPurgePreview>('storage:purgePreview');
      setPurgePreview(p);
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取回收站清单失败。');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmPurge = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await run<TrashPurgeResult>('storage:purgeTrash');
      setPurgePreview(null);
      await loadSummary();
      setNotice(
        `已彻底清空回收站：移除 ${res.purgedRecords} 条已删除记录、${res.removedPhotos} 张废照片及 ${res.removedSyncFiles} 个关联同步文件，释放约 ${formatStorageBytes(res.freedBytes)}。`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : '清空回收站未完成，请重试。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="settings-section" aria-label="存储空间整理">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <h2 style={{ margin: 0 }}>存储空间整理</h2>
        <button className="text-button" disabled={loading || busy} onClick={() => void loadSummary()}>
          {loading ? '统计中…' : '刷新统计'}
        </button>
      </div>
      <p className="muted small">
        分开清理同步冗余和回收站废图，不会触碰任何正式健康记录或正在使用的原照片。
      </p>
      {summary && (
        <div className="memory-meta" style={{ display: 'grid', gap: 6, marginBottom: 12 }}>
          <span>
            本机档案库：{formatStorageBytes(summary.dbBytes)} · 原照片 {summary.photoCount} 张（
            {formatStorageBytes(summary.photoBytes)}）
          </span>
          <span>
            iCloud 同步目录：
            {summary.syncConfigured
              ? `${formatStorageBytes(summary.syncBytes)}（可清理已确认旧回执与过期快照 ${summary.syncRedundantCount} 项 · ${formatStorageBytes(summary.syncRedundantBytes)}）`
              : '尚未启用双向同步'}
          </span>
          <span>
            手机快捷指令收件箱：{formatStorageBytes(summary.inboxBytes ?? 0)}（超过 30 天且已入库旧文件{' '}
            {summary.inboxCleanableCount ?? 0} 项 · {formatStorageBytes(summary.inboxCleanableBytes ?? 0)}）
          </span>
          <span>
            回收站与未引用照片：{summary.trashRecordCount} 条已删除记录 · {summary.trashOrphanPhotoCount} 张废照片（预计可释放{' '}
            {formatStorageBytes(summary.trashReclaimableBytes)}）
          </span>
          {summary.trashConflictCount > 0 && (
            <span>另有 {summary.trashConflictCount} 条删除记录存在同步冲突，清空时会保留这些记录和照片。请先在同步详情中核对。</span>
          )}
        </div>
      )}
      <div className="button-row wrap">
        <button className="button secondary" disabled={busy || loading} onClick={handleCleanSync}>
          整理 iCloud 同步目录
        </button>
        <button
          className="button secondary"
          disabled={
            busy ||
            loading ||
            (!!summary && summary.trashRecordCount === 0 && summary.trashOrphanPhotoCount === 0)
          }
          onClick={handleOpenPurgePreview}
        >
          彻底清空回收站
        </button>
      </div>
      {notice && (
        <div className="success-box" role="status">
          {notice}
        </div>
      )}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {purgePreview && (
        <Modal title="确认彻底清空回收站？" onClose={() => !busy && setPurgePreview(null)}>
          <div className="modal-body">
            <p>
              即将彻底粉碎 <strong>{purgePreview.recordCount}</strong> 条「已删除记录」和{' '}
              <strong>{purgePreview.orphanPhotoCount}</strong> 张不再被任何记录引用的废照片，预计释放本机空间约{' '}
              <strong>{formatStorageBytes(purgePreview.reclaimableBytes)}</strong>（配对设备的同步目录也会同步清理）。
            </p>
            <p className="small muted">彻底清空后无法再从「最近删除」恢复这些废记录。正式记录和正常照片不受任何影响。</p>
          </div>
          <footer className="modal-footer">
            <button className="button secondary" disabled={busy} onClick={() => setPurgePreview(null)}>
              取消
            </button>
            <button
              className="button primary"
              disabled={busy || (purgePreview.recordCount === 0 && purgePreview.orphanPhotoCount === 0)}
              onClick={handleConfirmPurge}
            >
              {busy ? '正在清理…' : '确认彻底粉碎'}
            </button>
          </footer>
        </Modal>
      )}
    </section>
  );
}
