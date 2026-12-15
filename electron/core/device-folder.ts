import { packageInfo,exchangeVersions, type DeviceVersions } from '../../src/shared/device-version';
import {PersonalSync} from './personal-library';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { HealthStore } from './store';
import { atomicWrite } from './store';
import {
  heads,
  recoveryParts,
  type SyncSettings,
  type SyncReport,
  type PhotoRef,
} from '../../src/shared/device-sync';
import { publishInsights } from './phone-insights';
import { calendarDay } from '../../src/shared/dates';
import { exchange, type ExchangeFolder } from '../../src/shared/device-exchange';
import {
  cleanOrphanSyncMedia,
  executeSyncRedundancyCleanup,
  planSyncRedundancy,
  syncPurgeManifests,
  type StorageSummary,
  type SyncCleanupResult,
  type SyncFolderEntry,
  type TrashPurgeResult,
} from '../../src/shared/storage-cleanup';
import type { InboxSync } from './inbox';

// The installer records only the project folder on this Mac. Never send the
// path, build machine details or arbitrary build.json fields to the peer.
export function availableBuild(profile:string) {
  try {
    const dir=readFileSync(path.join(profile,'installer-folder.txt'),'utf8').trim();
    if(!path.isAbsolute(dir))return;
    const info=packageInfo.parse(JSON.parse(readFileSync(path.join(dir,'release','build.json'),'utf8')));
    if(!existsSync(path.join(dir,'release','身体手记-mac-arm64.zip')) || !existsSync(path.join(dir,'release','BodyJournal-iPhone.ipa')))return;
    return info;
  } catch {return;}
}
type Prefs = { lastSuccess?:{archive:string;at:string}; versions?: DeviceVersions; device: string; enabled: boolean; folder?: string; archive?: string };
type Secrets = { read: () => Promise<string>; write: (code: string) => Promise<void> };
export class NativeFolder implements ExchangeFolder {
  private sessionProc?: ReturnType<typeof spawn>;
  private pendingLine?: {
    resolve: (v: any) => void;
    reject: (e: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  };
  constructor(
    private binary: string,
    private args: { code: string; folder: string; local: string },
    private active = () => true,
  ) {}
  async openSession() {
    if (this.sessionProc) return;
    const child = spawn(this.binary, ['--session'], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.sessionProc = child;
    let buf = '',
      err = '';
    child.stderr.setEncoding('utf8').on('data', (v) => (err += v));
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      buf += chunk;
      let idx: number;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        if (!line.trim() || !this.pendingLine) continue;
        const current = this.pendingLine;
        this.pendingLine = undefined;
        clearTimeout(current.timer);
        try {
          const parsed = JSON.parse(line);
          if (parsed.ok) current.resolve(parsed.value ?? {});
          else current.reject(Error(parsed.error || '目录操作未完成，请重试。'));
        } catch {
          current.reject(Error('目录读取未完成，请重试。'));
        }
      }
    });
    const cleanup = (reason?: Error) => {
      this.sessionProc = undefined;
      if (this.pendingLine) {
        const current = this.pendingLine;
        this.pendingLine = undefined;
        clearTimeout(current.timer);
        current.reject(reason ?? Error(err || '目录操作未完成，请重新选择共享目录。'));
      }
    };
    child.once('error', (e) => cleanup(e instanceof Error ? e : Error(String(e))));
    child.once('close', (code) => {
      if (code !== 0) cleanup();
      else cleanup(Error('同步连接已关闭'));
    });
    child.stdin.on('error', () => {});
    await this.sendSessionLine(this.args);
  }
  closeSession() {
    if (!this.sessionProc) return;
    const proc = this.sessionProc;
    this.sessionProc = undefined;
    try {
      proc.stdin?.end();
    } catch {}
  }
  private sendSessionLine(payload: Record<string, unknown>, timeoutMs = 45000): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.sessionProc?.stdin) return reject(Error('同步连接未就绪'));
      const timer = setTimeout(() => {
        this.pendingLine = undefined;
        try {
          this.sessionProc?.kill();
        } catch {}
        this.sessionProc = undefined;
        reject(Error('访问共享目录超时，请检查 iCloud 状态后重试。'));
      }, timeoutMs);
      this.pendingLine = { resolve, reject, timer };
      this.sessionProc.stdin.write(JSON.stringify(payload) + '\n');
    });
  }
  call(command: string, args: Record<string, unknown> = {}): Promise<any> {
    if (!this.active()) throw Error('同步已暂停，待发修改保留在本机。');
    if (this.sessionProc) return this.sendSessionLine({ command, ...args });
    return new Promise((resolve, reject) => {
      const child = spawn(this.binary, [], { stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '',
        err = '',
        settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          child.kill();
        } catch {}
        reject(Error('访问共享目录超时，请检查 iCloud 状态后重试。'));
      }, 45000);
      child.stdout.setEncoding('utf8').on('data', (v) => (out += v));
      child.stderr.setEncoding('utf8').on('data', (v) => (err += v));
      child.once('error', (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(e);
      });
      child.stdin.on('error', () => {});
      child.once('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code !== 0) return reject(Error(err || '目录操作未完成，请重新选择共享目录。'));
        try {
          resolve(JSON.parse(out));
        } catch {
          reject(Error('目录读取未完成，请重试。'));
        }
      });
      child.stdin.end(JSON.stringify({ ...this.args, command, ...args }));
    });
  }
  async list(): Promise<string[]> {
    return (await this.call('list')).names;
  }
  async inspect(): Promise<SyncFolderEntry[]> {
    return (await this.call('inspect')).entries ?? [];
  }
  async read(name: string): Promise<string> {
    return (await this.call('read', { name })).text;
  }
  async write(name: string, text: string) {
    await this.call('write', { name, text });
  }
  async remove(name: string) {
    await this.call('remove', { name });
  }
  async photo(record: string, photo: PhotoRef, upload: boolean) {
    await this.call('photo', { record, photo, upload });
  }
}
export class MacDeviceSync {
  private prefs: Prefs;
  private personal:PersonalSync;
  private report?: SyncReport;
  private running?: Promise<SyncSettings>;
  private timer?: ReturnType<typeof setTimeout>;
  private binding = false;
  private insightStamp = '';
  private requestedWhileRunning = false;
  constructor(
    private store: HealthStore,
    private file: string,
    private binary: string,
    private secrets: Secrets,
    private changed: () => void,
    private appVersion?: string,
  ) {
    this.personal=new PersonalSync(store);
    this.prefs = existsSync(file)
      ? JSON.parse(readFileSync(file, 'utf8'))
      : { device: randomUUID(), enabled: false };
    this.store.deviceRecords.device = this.prefs.device;
    if (this.prefs.archive !== this.store.deviceRecords.archive) this.prefs.enabled = false;
    this.save();
  }
  private save() {
    atomicWrite(this.file, JSON.stringify(this.prefs));
  }
  status(): SyncSettings {
    const replicas = this.store.deviceRecords.all();
    return {
      ...this.prefs,
      archive: this.store.deviceRecords.archive,
      report: this.report,
      available: availableBuild(path.dirname(this.file)),
      lastSuccess: this.prefs.lastSuccess?.archive===this.store.deviceRecords.archive?this.prefs.lastSuccess?.at:undefined,
      selfReportAt:this.prefs.versions?.sent?.archive===this.store.deviceRecords.archive?this.prefs.versions?.sent?.at:undefined,
      peerVersion: this.prefs.versions?.peer?.archive === this.store.deviceRecords.archive
        ? this.prefs.versions?.peer : undefined,
      conflicts: replicas.filter((r) => heads(r).length > 1).map((r) => r.ops[0].record.id),
      pending: replicas.reduce(
        (n, r) => n + r.ops.filter((o) => o.device === this.prefs.device && !r.written.includes(o.id)).length,
        0,
      ),
    };
  }
  async recovery() {
    const code = await this.secrets.read();
    if (!code || recoveryParts(code).archive !== this.store.deviceRecords.archive)
      throw Error('本机没有该档案的恢复码，请从配对设备取回。');
    return code;
  }
  async configure(folder: string, mode: 'create' | 'join' | 'reconnect', input?: string) {
    if (this.binding) throw Error('正在配对，请稍候。');
    this.binding = true;
    try {
      if (this.running) await this.running;
      const selected = realpathSync(folder);
      const overlaps = (target: string) => {
        if (!target) return false;
        const full = existsSync(target) ? realpathSync(target) : path.resolve(target);
        return (
          selected === full || selected.startsWith(full + path.sep) || full.startsWith(selected + path.sep)
        );
      };
      if (overlaps(this.store.root) || overlaps(this.store.getSettings().inbox))
        throw Error('请选择独立的共享目录，与本地档案和快捷指令收件箱分开。');
      const bound = this.store.deviceRecords.archive;
      if (mode === 'create' && bound) throw Error('请重新选择原目录或输入原档案恢复码。');
      if (mode === 'create' && this.prefs.archive) throw Error('此设备已有配对记录，请用原恢复码连接。');
      const staged = mode === 'create' ? await this.secrets.read() : '';
      const code =
        mode === 'join'
          ? input?.trim()
          : mode === 'reconnect'
            ? await this.recovery()
            : staged || 'BJ1.' + randomUUID() + '.' + randomBytes(32).toString('base64');
      const { archive } = recoveryParts(code ?? '');
      if (bound && bound !== archive) throw Error('恢复码属于另一个档案，请核对后重新选择。');
      const dir = new NativeFolder(this.binary, {
        folder: selected,
        code: code!,
        local: path.join(this.store.root, 'attachments'),
      });
      // Save a new key before the first encrypted marker is committed.
      if (mode === 'create') await this.secrets.write(code!);
      await dir.call(mode === 'create' ? 'create' : 'bind');
      if (mode === 'join') await this.secrets.write(code!);
      if(mode==='join'&&!this.store.records(true).length)this.store.setConfig('personalRestoreReader',true);
      this.store.deviceRecords.bind(archive);
      this.prefs = { ...this.prefs, archive, folder: selected, enabled: true };
      this.save();
      this.report = undefined;
    } finally {
      this.binding = false;
    }
    return this.sync();
  }
  async pause() {
    this.prefs.enabled = false;
    this.save();
    clearTimeout(this.timer);
    if (this.running) await this.running;
    return this.status();
  }
  request(delay = 250) {
    if (!this.prefs.enabled || this.binding) return;
    if (this.running) {
      this.requestedWhileRunning = true;
      return;
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.sync().catch(() => {});
    }, delay);
  }
  sync(): Promise<SyncSettings> {
    if (this.running) return this.running;
    if (!this.prefs.enabled || this.binding) return Promise.resolve(this.status());
    this.running = this.run().finally(() => {
      this.running = undefined;
      if (this.requestedWhileRunning) {
        this.requestedWhileRunning = false;
        this.request();
      }
    });
    return this.running;
  }
  private async run() {
    const { folder, archive, device } = this.prefs;
    try {
      if (!folder || !archive || this.store.deviceRecords.archive !== archive)
        throw Error('请核对恢复的档案并重新配对。');
      const dir = new NativeFolder(
        this.binary,
        { folder, code: await this.recovery(), local: path.join(this.store.root, 'attachments') },
        () => this.prefs.enabled,
      );
      await dir.openSession();
      try {
        this.store.deviceRecords.backfill();
        let files = await dir.list();
        const purgeSync = await syncPurgeManifests(
          { archive, device },
          dir,
          files,
          this.store.purgedRecords(),
        );
        if (purgeSync.changed) {
          this.store.setConfig('purgedRecords', purgeSync.merged);
          files = await dir.list();
        }
        // Retry cached purges too, including interrupted cleanup from older releases.
        const pending = this.store.db.prepare(
          "SELECT r.id FROM json_each((SELECT value FROM config WHERE key='purgedRecords')) p JOIN records r ON r.id=p.key",
        ).all().map(row => String(row.id));
        const removed = pending.length ? this.store.purgeDeletedRecords(pending).purgedIds.length : 0;
        this.report = await exchange(
          { archive, device },
          this.store.deviceRecords.forExchange(files),
          dir,
          files,
          this.store.purgedRecords(),
        );
        this.report.changed += removed;
        try {
          if (await this.personal.exchange({ archive, device }, dir, files)) {
            this.requestedWhileRunning = true;
            this.changed();
          }
        } catch (e) {
          this.report.issues.push('历史档案：' + (e as Error).message);
        }
        if (this.appVersion) {
          try {
            const previous = this.prefs.versions;
            const {writeFailed,readFailed,...versions} = await exchangeVersions({ archive, device, platform: 'mac', version: this.appVersion,
              available:availableBuild(path.dirname(this.file)) }, dir, files, previous);
            if(writeFailed)this.report.issues.push('本机版本写入失败，请检查共享目录权限和空间，再点立即同步。');
            if(readFailed)this.report.issues.push('未能读取对方版本，请等 iCloud 文件下载后重试。');
            if (versions.sent !== previous?.sent || versions.peer !== previous?.peer) {
              this.prefs.versions = versions;
              this.save();
            }
          } catch { this.report.issues.push('设备版本信息等待同步。'); }
        }
        const now = new Date();
        const revSeq = this.store.db.prepare('SELECT coalesce(max(seq),0) AS s, count(*) AS c FROM revisions').get()!;
        const recCnt = this.store.db.prepare('SELECT count(*) AS c FROM records').get()!;
        const stamp = [
          archive,
          revSeq.s,
          revSeq.c,
          recCnt.c,
          JSON.stringify(this.store.exerciseRules()),
          JSON.stringify(this.store.energy.export()),
          this.store.energy.today(now),
          calendarDay(now.toISOString(), this.store.getSettings().timezone),
        ].join('/');
        if (stamp !== this.insightStamp || !files.includes('overview-' + device)) {
          try {
            await publishInsights(this.store, { archive, device }, dir, files, now);
            this.insightStamp = stamp;
          } catch (e) {
            this.report.issues.push('能量和趋势等待更新：' + (e instanceof Error ? e.message : String(e)));
          }
        }
        if (!this.report.issues.length && !this.report.waiting) {
          this.prefs.lastSuccess={archive,at:this.report.at};
          this.save();
        }
      } finally {
        dir.closeSession();
      }
    } catch (e) {
      this.report = {
        at: new Date().toISOString(),
        waiting: 0,
        changed: 0,
        issues: [
          (e instanceof Error ? e.message : String(e)) + ' 请检查目录授权或可用空间，再点「立即同步」。',
        ],
      };
    }
    this.changed();
    return this.status();
  }
  async storageSummary(inboxSync?: InboxSync): Promise<StorageSummary> {
    if (this.running) await this.running.catch(() => {});
    const local = this.store.localStorageStats();
    const inbox = inboxSync ? inboxSync.inspectStorage() : { inboxBytes: 0, cleanableCount: 0, cleanableBytes: 0 };
    const { folder, archive, device, enabled } = this.prefs;
    const syncConfigured = !!(enabled && folder && archive && this.store.deviceRecords.archive === archive);
    let syncBytes = 0,
      syncRedundantCount = 0,
      syncRedundantBytes = 0;
    if (syncConfigured) {
      try {
        const dir = new NativeFolder(this.binary, {
          folder: folder!,
          code: await this.recovery(),
          local: path.join(this.store.root, 'attachments'),
        });
        await dir.openSession();
        try {
          const entries = await dir.inspect();
          syncBytes = entries.reduce((sum, e) => sum + e.bytes, 0);
          const { removable } = await planSyncRedundancy({
            id: { archive: archive!, device },
            folder: dir,
            entries,
            replicas: this.store.deviceRecords.all(),
            purged: this.store.purgedRecords(),
          });
          syncRedundantCount = removable.length;
          syncRedundantBytes = removable.reduce((sum, e) => sum + e.bytes, 0);
        } finally {
          dir.closeSession();
        }
      } catch {
        /* Folder temporarily unavailable; still return local & inbox stats. */
      }
    }
    return {
      ...local,
      inboxBytes: inbox.inboxBytes,
      inboxCleanableCount: inbox.cleanableCount,
      inboxCleanableBytes: inbox.cleanableBytes,
      syncConfigured,
      syncBytes,
      syncRedundantCount,
      syncRedundantBytes,
    };
  }
  async cleanSyncFolder(inboxSync?: InboxSync): Promise<SyncCleanupResult> {
    if (this.running) await this.running.catch(() => {});
    const inboxRes = inboxSync ? inboxSync.cleanProcessed() : { removedFiles: 0, freedBytes: 0 };
    let removedSyncFiles = 0,
      syncFreedBytes = 0;
    const { folder, archive, device, enabled } = this.prefs;
    if (enabled && folder && archive && this.store.deviceRecords.archive === archive) {
      const dir = new NativeFolder(this.binary, {
        folder,
        code: await this.recovery(),
        local: path.join(this.store.root, 'attachments'),
      });
      await dir.openSession();
      try {
        const entries = await dir.inspect();
        const res = await executeSyncRedundancyCleanup({
          id: { archive, device },
          folder: dir,
          entries,
          replicas: this.store.deviceRecords.all(),
          purged: this.store.purgedRecords(),
        });
        removedSyncFiles = res.removedFiles;
        syncFreedBytes = res.freedBytes;
      } finally {
        dir.closeSession();
      }
    }
    return {
      removedSyncFiles,
      removedInboxFiles: inboxRes.removedFiles,
      freedBytes: inboxRes.freedBytes + syncFreedBytes,
    };
  }
  async purgeTrash(): Promise<TrashPurgeResult> {
    if (this.running) await this.running.catch(() => {});
    const localRes = this.store.purgeDeletedRecords();
    let removedSyncFiles = 0,
      syncFreedBytes = 0;
    const { folder, archive, device, enabled } = this.prefs;
    if (enabled && folder && archive && this.store.deviceRecords.archive === archive) {
      try {
        const dir = new NativeFolder(this.binary, {
          folder,
          code: await this.recovery(),
          local: path.join(this.store.root, 'attachments'),
        });
        await dir.openSession();
        try {
          const files = await dir.list();
          await syncPurgeManifests({ archive, device }, dir, files, this.store.purgedRecords());
          if (this.store.getConfig('personalLibraryEnabled')) {
            await this.personal.exchange({ archive, device }, dir, await dir.list());
          }
          const entries = await dir.inspect();
          const mediaRes = await cleanOrphanSyncMedia({
            id: { archive, device },
            folder: dir,
            entries,
            replicas: this.store.deviceRecords.all(),
            purged: this.store.purgedRecords(),
            keepPhotoHashes: this.store.activePhotoHashes(),
          });
          removedSyncFiles = mediaRes.removedFiles;
          syncFreedBytes = mediaRes.freedBytes;
        } finally {
          dir.closeSession();
        }
      } catch {
        /* Sync folder cleanup will retry automatically on next sync via purged-<device>. */
      }
    }
    this.changed();
    return {
      purgedRecords: localRes.purgedIds.length,
      removedPhotos: localRes.removedPhotos,
      removedSyncFiles,
      freedBytes: localRes.freedBytes + syncFreedBytes,
    };
  }
}
