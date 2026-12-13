import { z } from 'zod';
import { deviceId, type Identity } from './device-sync';
import type { ExchangeFolder } from './device-exchange';

const versionReport = z.strictObject({
  archive: deviceId,
  device: deviceId,
  platform: z.enum(['mac', 'iphone']),
  version: z.string().regex(/^\d+\.\d+\.\d+$/).max(32),
  build: z.string().regex(/^\d+(?:\.\d+)*$/).max(24).optional(),
  at: z.iso.datetime(),
});
export type VersionReport = z.infer<typeof versionReport>;
export type DeviceVersions = { sent?: VersionReport; peer?: VersionReport };

// One encrypted, replaceable file per device. Clients before 0.9.9 ignore these files.
export async function exchangeVersions(
  self: Identity & Pick<VersionReport, 'platform' | 'version' | 'build'>,
  folder: Pick<ExchangeFolder, 'read' | 'write'>,
  files: string[],
  prior: DeviceVersions = {},
  now = new Date(),
): Promise<DeviceVersions> {
  const mine = 'build-' + self.device;
  let { sent, peer } = prior;
  if (peer?.archive !== self.archive || peer.platform === self.platform) peer = undefined;
  if (!sent || sent.device !== self.device || sent.archive !== self.archive ||
      sent.version !== self.version || sent.build !== self.build || !files.includes(mine) ||
      Math.abs(now.getTime() - Date.parse(sent.at)) >= 3600000) {
    sent = versionReport.parse({ ...self, at: now.toISOString() });
    await folder.write(mine, JSON.stringify(sent));
  }
  for (const name of files) {
    if (name === mine || !name.startsWith('build-') || !deviceId.safeParse(name.slice(6)).success) continue;
    try {
      const candidate = versionReport.parse(JSON.parse(await folder.read(name)));
      if ('build-' + candidate.device !== name || candidate.archive !== self.archive ||
          candidate.platform === self.platform || Date.parse(candidate.at) > now.getTime() + 300000) continue;
      if (!peer || Date.parse(candidate.at) > Date.parse(peer.at)) peer = candidate;
    } catch { /* A pending iCloud download must not block journal updates. */ }
  }
  return { sent, peer };
}

export function formatVersion(report: Pick<VersionReport, 'version' | 'build'>) {
  return report.version + (report.build ? '（构建 ' + report.build + '）' : '');
}
export function peerSummary(peer?: VersionReport) {
  return peer
    ? formatVersion(peer) + ' · 上次报告于 ' + new Date(peer.at).toLocaleString('zh-CN') + '，离线时可能已过期'
    : '尚未收到版本信息。两端升级并同步后显示';
}
