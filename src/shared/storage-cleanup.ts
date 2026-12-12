import { z } from 'zod';
import { deviceId, heads, operationSchema, type Identity, type Operation, type Replica } from './device-sync';
import type { ExchangeFolder } from './device-exchange';
import { readHistoryFile } from './personal-library';
import { memoryInputSchema } from '../../electron/core/validation';
import type { Memory } from './types';

export type SyncFolderEntry = {
  name: string;
  bytes: number;
  downloaded: boolean;
};

export const purgedEntrySchema = z.strictObject({
  at: z.iso.datetime({ offset: true }),
  ops: z.array(deviceId).max(256).optional(),
});

export const purgedManifestSchema = z.strictObject({
  version: z.literal(1),
  archive: deviceId,
  device: deviceId,
  updated: z.iso.datetime({ offset: true }),
  records: z.record(z.string().regex(/^[A-Za-z0-9_-]{1,100}$/), purgedEntrySchema),
});

export type PurgedRecordEntry = z.infer<typeof purgedEntrySchema>;
export type PurgedRecordMap = Record<string, PurgedRecordEntry>;

// Deletions sort first in heads(). That display choice does not resolve a concurrent edit.
export function canEmptyTrash(deleted: boolean, replica: Replica | null) {
  if (!deleted || !replica) return deleted;
  const tips = heads(replica);
  return tips.length === 1 && tips[0].record.deleted;
}

// A peer can empty its trash before its delete operation ever reaches this device.
// Only the exact version covered by that purge is safe to discard automatically.
export function coveredByPurge(replica: Replica | null, entry: PurgedRecordEntry | undefined) {
  if (!replica || !entry?.ops?.length) return false;
  const tips = heads(replica);
  return tips.length === 1 && entry.ops.includes(tips[0].id);
}

export const foodsManifestSchema = z.strictObject({
  version: z.literal(1),
  archive: deviceId,
  device: deviceId,
  updated: z.iso.datetime({ offset: true }),
  foods: z.array(
    z.object({
      id: z.uuid(),
      revision: z.number().int().positive().optional(),
      updatedAt: z.iso.datetime({ offset: true }).optional(),
    }).passthrough(),
  ).max(1000),
});

export function parseSyncedFoodMemories(raw: unknown, archive: string, expectedDevice: string): Memory[] {
  const parsed = foodsManifestSchema.parse(raw);
  if (parsed.archive !== archive || parsed.device !== expectedDevice) {
    throw new Error('常用食物同步清单与当前档案不一致。');
  }
  const valid: Memory[] = [];
  for (const item of parsed.foods) {
    const check = memoryInputSchema.safeParse(item);
    if (check.success && check.data.kind === 'food' && check.data.food) {
      valid.push({
        ...(check.data as Memory),
        id: item.id,
        revision: item.revision ?? 1,
        updatedAt: item.updatedAt ?? check.data.startsAt,
        stale: false,
      });
    }
  }
  return valid;
}

export type StorageSummary = {
  dbBytes: number;
  photoBytes: number;
  photoCount: number;
  inboxBytes?: number;
  inboxCleanableCount?: number;
  inboxCleanableBytes?: number;
  syncConfigured: boolean;
  syncBytes: number;
  syncRedundantCount: number;
  syncRedundantBytes: number;
  trashRecordCount: number;
  trashConflictCount: number;
  trashOrphanPhotoCount: number;
  trashReclaimableBytes: number;
};

export type SyncCleanupResult = {
  removedSyncFiles: number;
  removedInboxFiles: number;
  freedBytes: number;
};

export type TrashPurgePreview = {
  recordCount: number;
  orphanPhotoCount: number;
  reclaimableBytes: number;
};

export type TrashPurgeResult = {
  purgedRecords: number;
  removedPhotos: number;
  removedSyncFiles: number;
  freedBytes: number;
};

export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) {
    const kb = Math.max(1, Math.round(bytes / 1024));
    return kb >= 100 ? `${(bytes / (1024 * 1024)).toFixed(2)} MB` : `${kb} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function mergePurgedRecords(
  local: PurgedRecordMap,
  incoming: PurgedRecordMap,
): { merged: PurgedRecordMap; newlyPurgedIds: string[]; changed: boolean } {
  const merged: PurgedRecordMap = { ...local };
  const newlyPurgedIds: string[] = [];
  let changed = false;
  for (const [id, entry] of Object.entries(incoming)) {
    const prev = Object.hasOwn(merged, id) ? merged[id] : undefined;
    if (!prev) {
      merged[id] = { at: entry.at, ...(entry.ops?.length ? { ops: [...new Set(entry.ops)].slice(-256) } : {}) };
      newlyPurgedIds.push(id);
      changed = true;
      continue;
    }
    const older = entry.at > prev.at ? prev : entry;
    const newer = older === prev ? entry : prev;
    const unionOps = [...new Set([...(newer.ops ?? []), ...(older.ops ?? [])])].slice(0, 256);
    const nextAt = entry.at > prev.at ? entry.at : prev.at;
    if (nextAt !== prev.at || unionOps.length !== (prev.ops?.length ?? 0)) {
      merged[id] = { at: nextAt, ...(unionOps.length ? { ops: unionOps } : {}) };
      changed = true;
    }
  }
  return { merged, newlyPurgedIds, changed };
}

const purgedFileRe = /^purged-([a-f0-9-]{36})$/;
const opFileRe = /^op-([a-f0-9-]{36})$/;
const ackFileRe = /^ack-([a-f0-9-]{36})-([a-f0-9-]{36})$/;
const overviewFileRe = /^overview-([a-f0-9-]{36})$/;
const libraryFileRe = /^library-([a-f0-9-]{36})$/;
const viewFileRe = /^view-([a-f0-9]{64})$/;
const partFileRe = /^part-([a-f0-9]{64})$/;
const imgFileRe = /^img-([a-f0-9]{64})$/;

export async function syncPurgeManifests(
  id: Identity,
  folder: ExchangeFolder,
  files: string[],
  local: PurgedRecordMap,
): Promise<{ merged: PurgedRecordMap; newlyPurgedIds: string[]; changed: boolean }> {
  let current = { ...local };
  const allNew = new Set<string>();
  let anyChanged = false;
  let ownRemoteMatch = false;

  for (const file of files) {
    const match = purgedFileRe.exec(file);
    if (!match) continue;
    try {
      const raw = JSON.parse(await folder.read(file));
      const parsed = purgedManifestSchema.parse(raw);
      if (parsed.archive !== id.archive || parsed.device !== match[1]) continue;
      if (match[1] === id.device) {
        ownRemoteMatch = JSON.stringify(parsed.records) === JSON.stringify(current);
      }
      const res = mergePurgedRecords(current, parsed.records);
      current = res.merged;
      if (res.changed) {
        anyChanged = true;
        ownRemoteMatch = false;
      }
      for (const recId of res.newlyPurgedIds) allNew.add(recId);
    } catch {
      /* Ignore unreadable or still-downloading peer purge manifests until next sync. */
    }
  }

  if (Object.keys(current).length > 0 && !ownRemoteMatch) {
    await folder.write(
      `purged-${id.device}`,
      JSON.stringify({
        version: 1,
        archive: id.archive,
        device: id.device,
        updated: new Date().toISOString(),
        records: current,
      }),
    );
  }

  return { merged: current, newlyPurgedIds: [...allNew], changed: anyChanged };
}

export async function planSyncRedundancy(params: {
  id: Identity;
  folder: ExchangeFolder;
  entries: SyncFolderEntry[];
  replicas: Replica[];
  purged: PurgedRecordMap;
}): Promise<{ removable: SyncFolderEntry[] }> {
  const { id, folder, entries, replicas, purged } = params;
  const knownOps = new Map<string, { op: Operation; replica: Replica }>();
  const purgedOpIds = new Set<string>();

  for (const entry of Object.values(purged)) {
    for (const opId of entry.ops ?? []) purgedOpIds.add(opId);
  }
  for (const r of replicas) {
    for (const op of r.ops) {
      knownOps.set(op.id, { op, replica: r });
    }
  }

  const opIdsOnDisk = new Set<string>();
  for (const entry of entries) {
    const m = opFileRe.exec(entry.name);
    if (m) opIdsOnDisk.add(m[1]);
  }

  const removableMap = new Map<string, SyncFolderEntry>();

  // History travels independently of op-* files. Validate the archive and file ID before removal.
  if (Object.keys(purged).length) {
    for (const entry of entries) {
      if (!entry.downloaded || !/^attempt-[a-f0-9-]{36}$/.test(entry.name)) continue;
      try {
        const item = await readHistoryFile(id.archive, folder, entry.name);
        if (Object.hasOwn(purged, item.record)) removableMap.set(entry.name, entry);
      } catch {
        /* Unavailable, invalid or foreign files must be left untouched. */
      }
    }
  }

  // 1. Only remove explicitly covered operations. Other edits may still be offline.
  for (const entry of entries) {
    const m = opFileRe.exec(entry.name);
    if (!m) continue;
    const opId = m[1];
    if (purgedOpIds.has(opId)) {
      removableMap.set(entry.name, entry);
      opIdsOnDisk.delete(opId);
    }
  }

  // 2. Acknowledged or orphaned ack-* receipts
  for (const entry of entries) {
    const m = ackFileRe.exec(entry.name);
    if (!m) continue;
    const opId = m[1];
    if (purgedOpIds.has(opId)) {
      removableMap.set(entry.name, entry);
      continue;
    }
    const known = knownOps.get(opId);
    if (known) {
      if (known.op.device === id.device && known.replica.acknowledged.includes(opId)) {
        removableMap.set(entry.name, entry);
      }
    } else if (!opIdsOnDisk.has(opId)) {
      removableMap.set(entry.name, entry);
    }
  }

  // 3. Superseded view-* monthly insight snapshots (only if ALL overview-* manifests are downloaded & readable)
  const overviewEntries = entries.filter((e) => overviewFileRe.test(e.name));
  if (overviewEntries.length > 0 && overviewEntries.every((e) => e.downloaded)) {
    const keepViews = new Set<string>();
    let allOverviewsReadable = true;
    for (const ov of overviewEntries) {
      try {
        const doc = JSON.parse(await folder.read(ov.name));
        if (doc?.archive !== id.archive || typeof doc.months !== 'object' || !doc.months) {
          allOverviewsReadable = false;
          break;
        }
        for (const hash of Object.values(doc.months as Record<string, string>)) {
          if (typeof hash === 'string') keepViews.add(hash);
        }
      } catch {
        allOverviewsReadable = false;
        break;
      }
    }
    if (allOverviewsReadable) {
      for (const entry of entries) {
        const m = viewFileRe.exec(entry.name);
        if (m && !keepViews.has(m[1])) removableMap.set(entry.name, entry);
      }
    }
  }

  // 4. Superseded part-* personal library chunks (only if ALL library-* manifests are downloaded & readable)
  const libraryEntries = entries.filter((e) => libraryFileRe.test(e.name));
  if (libraryEntries.length > 0 && libraryEntries.every((e) => e.downloaded)) {
    const keepParts = new Set<string>();
    let allLibrariesReadable = true;
    for (const lib of libraryEntries) {
      try {
        const doc = JSON.parse(await folder.read(lib.name));
        if (doc?.archive !== id.archive || !Array.isArray(doc.parts)) {
          allLibrariesReadable = false;
          break;
        }
        for (const hash of doc.parts) {
          if (typeof hash === 'string') keepParts.add(hash);
        }
      } catch {
        allLibrariesReadable = false;
        break;
      }
    }
    if (allLibrariesReadable) {
      for (const entry of entries) {
        const m = partFileRe.exec(entry.name);
        if (m && !keepParts.has(m[1])) removableMap.set(entry.name, entry);
      }
    }
  }

  return { removable: [...removableMap.values()] };
}

export async function executeSyncRedundancyCleanup(params: {
  id: Identity;
  folder: ExchangeFolder;
  entries: SyncFolderEntry[];
  replicas: Replica[];
  purged: PurgedRecordMap;
}): Promise<{ removedFiles: number; freedBytes: number }> {
  if (!params.folder.remove) return { removedFiles: 0, freedBytes: 0 };
  const { removable } = await planSyncRedundancy(params);
  let removedFiles = 0;
  let freedBytes = 0;
  for (const entry of removable) {
    try {
      await params.folder.remove(entry.name);
      removedFiles++;
      freedBytes += entry.bytes;
    } catch {
      /* Best-effort removal on coordinated cloud files. */
    }
  }
  return { removedFiles, freedBytes };
}

export async function cleanOrphanSyncMedia(params: {
  id: Identity;
  folder: ExchangeFolder;
  entries: SyncFolderEntry[];
  replicas: Replica[];
  purged: PurgedRecordMap;
  keepPhotoHashes: Set<string>;
  knownLibraryHash?: string | null;
}): Promise<{ removedFiles: number; freedBytes: number }> {
  const { id, folder, entries, replicas, purged, keepPhotoHashes, knownLibraryHash } = params;
  if (!folder.remove) return { removedFiles: 0, freedBytes: 0 };

  const baseCleanup = await executeSyncRedundancyCleanup({ id, folder, entries, replicas, purged });
  let removedFiles = baseCleanup.removedFiles;
  let freedBytes = baseCleanup.freedBytes;

  // Never blind-sweep img-* if any op-* or library-* is still downloading from iCloud.
  const purgedOps = new Set(Object.values(purged).flatMap((p) => p.ops ?? []));
  const remainingOps = entries.filter((e) => opFileRe.test(e.name) && !purgedOps.has(e.name.slice(3)));
  const libraryEntries = entries.filter((e) => libraryFileRe.test(e.name));
  if (remainingOps.some((e) => !e.downloaded) || libraryEntries.some((e) => !e.downloaded)) {
    return { removedFiles, freedBytes };
  }

  // If a peer published a newer library-* that this device hasn't pulled yet, skip img-* sweep.
  if (knownLibraryHash !== undefined) {
    for (const lib of libraryEntries) {
      try {
        const doc = JSON.parse(await folder.read(lib.name));
        if (doc?.hash && knownLibraryHash && doc.hash !== knownLibraryHash) {
          return { removedFiles, freedBytes };
        }
      } catch {
        return { removedFiles, freedBytes };
      }
    }
  }

  const keep = new Set<string>(keepPhotoHashes);
  const replicaOpIds = new Set<string>();
  for (const r of replicas) {
    for (const op of r.ops) {
      replicaOpIds.add(op.id);
      for (const p of op.record.photos) keep.add(p.hash);
    }
  }

  for (const entry of remainingOps) {
    const m = opFileRe.exec(entry.name);
    if (!m || replicaOpIds.has(m[1])) continue;
    try {
      const op = operationSchema.parse(JSON.parse(await folder.read(entry.name)));
      for (const p of op.record.photos) keep.add(p.hash);
    } catch {
      return { removedFiles, freedBytes };
    }
  }

  for (const entry of entries) {
    const m = imgFileRe.exec(entry.name);
    if (!m || keep.has(m[1])) continue;
    try {
      await folder.remove(entry.name);
      removedFiles++;
      freedBytes += entry.bytes;
    } catch {
      /* Ignore transient lock failure. */
    }
  }

  return { removedFiles, freedBytes };
}
