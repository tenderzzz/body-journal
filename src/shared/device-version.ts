import { z } from 'zod';
import { deviceId, type Identity } from './device-sync';
import type { ExchangeFolder } from './device-exchange';

const versionNumber = z.string().regex(/^\d+\.\d+\.\d+$/).max(32);
export const packageInfo = z.object({
  version:versionNumber, iosBuild:z.string().regex(/^\d+$/).max(24),
  notes:z.string().max(1200), at:z.iso.datetime(),
});
export type PackageInfo = z.infer<typeof packageInfo>;
export function compareVersions(a:string,b:string) {
  const right=b.split('.').map(Number);
  return a.split('.').map((s,i)=>Number(s)-right[i]).find(v=>v!==0)??0;
}
const versionReport = z.strictObject({
  available:packageInfo.optional(),
  archive: deviceId,
  device: deviceId,
  platform: z.enum(['mac', 'iphone']),
  version: versionNumber,
  build: z.string().regex(/^\d+(?:\.\d+)*$/).max(24).optional(),
  at: z.iso.datetime(),
});
export type VersionReport = z.infer<typeof versionReport>;
export type DeviceVersions = { sent?: VersionReport; peer?: VersionReport };

// One encrypted, replaceable file per device. Clients before 0.9.9 ignore these files.
export async function exchangeVersions(
  self: Identity & Pick<VersionReport, 'platform' | 'version' | 'build' | 'available'>,
  folder: Pick<ExchangeFolder, 'read' | 'write'>,
  files: string[],
  prior: DeviceVersions = {},
  now = new Date(),
): Promise<DeviceVersions & { writeFailed?:boolean; readFailed?:boolean }> {
  const mine = 'build-' + self.device;
  let { sent, peer } = prior;
  if (peer?.archive !== self.archive || peer.platform === self.platform) peer = undefined;
  if (sent?.archive!==self.archive || sent?.device!==self.device) sent=undefined;
  let writeFailed=false, readFailed=false;
  // Read independently. A failed upload must not hide the peer's new build.
  for (const name of files) {
    if (name === mine || !name.startsWith('build-') || !deviceId.safeParse(name.slice(6)).success) continue;
    try {
      const candidate = versionReport.parse(JSON.parse(await folder.read(name)));
      if ('build-' + candidate.device !== name || candidate.archive !== self.archive ||
          candidate.platform === self.platform || Date.parse(candidate.at) > now.getTime() + 300000) continue;
      if (!peer || Date.parse(candidate.at) > Date.parse(peer.at)) peer = candidate;
    } catch { if (name==='build-'+peer?.device || !peer) readFailed=true; }
  }
  // Older readers use a strict schema. Send the original format until the
  // phone has itself reported a release that knows about the installer.
  const {available:info,...identity}=self;
  const available=self.platform==='mac' && peer && compareVersions(peer.version,'0.10.0')>=0 ? info:undefined;
  if (!sent || sent.version!==self.version || sent.build!==self.build || !files.includes(mine) ||
      JSON.stringify(sent.available)!==JSON.stringify(available) ||
      Math.abs(now.getTime()-Date.parse(sent.at))>=3600000) {
    const next=versionReport.parse({...identity,...(available?{available}:{}),at:now.toISOString()});
    try { await folder.write(mine,JSON.stringify(next)); sent=next; }
    catch { writeFailed=true; }
  }
  return { sent,peer,...(writeFailed?{writeFailed}:{}),...(readFailed?{readFailed}:{}) };
}

export function formatVersion(report: Pick<VersionReport, 'version' | 'build'>) {
  return report.version + (report.build ? '（构建 ' + report.build + '）' : '');
}
export function peerSummary(peer?: VersionReport) {
  return peer
    ? formatVersion(peer) + ' · 上次报告于 ' + new Date(peer.at).toLocaleString('zh-CN') + (Date.now()-Date.parse(peer.at)>86400000?' · 可能已过期':'')
    : '尚未收到版本信息。两端升级并同步后显示';
}
