import { compareVersions,type VersionReport,type PackageInfo } from '../shared/device-version';
import type { SyncReport } from '../shared/device-sync';
import './journal-tools.css';
const date=(s:string)=>new Date(s).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
export function SyncOverview({version,build,phone,peer,available,lastSuccess,selfReportAt,report,pending,conflicts,paired}:{
  version?:string;build?:string;phone?:boolean;peer?:VersionReport;available?:PackageInfo;
  lastSuccess?:string;selfReportAt?:string;report?:SyncReport;pending:number;conflicts:number;paired:boolean;
}){
  const needsUpdate=available && version && (compareVersions(available.version,version)>0 ||
    (phone && available.version===version && build && +available.iosBuild>+build));
  const ahead=version && peer && compareVersions(peer.version,version)>0;
  const stale=peer && Date.now()-Date.parse(peer.at)>86400000;
  return <section className="journal-tool sync-overview" aria-label="同步概况">
    {paired && <>
      <div className="journal-line"><b>上次成功同步</b><span>{lastSuccess?date(lastSuccess):'等待完整同步'}</span></div>
      <div className="sync-counts">{[['待发修改',pending],['待下载照片',report?report.pendingPhotos??0:'—'],['冲突',conflicts]].map(([k,v])=>
        <div key={k}><b>{v}</b><small>{k}</small></div>)}</div>
      <small>本机版本{selfReportAt?'上报于 '+date(selfReportAt):'尚未上报'}，升级时更新，正常同步时每小时刷新。</small>
      {stale && <small>另一端超过一天未上报。请打开另一端核对本机版本，再点「立即同步」。</small>}
    </>}
    {available ? <div className="journal-line"><b>iCloud 安装包 {available.version}</b>
      <small>{needsUpdate?'可更新':version===available.version && (!phone || build===available.iosBuild)?'本机已是此版本':'已知安装包'} · iPhone 构建 {available.iosBuild}</small></div>
      : <small>{ahead?'另一端版本较新。':''}{phone?'等待 Mac 共享安装包信息。':'未读取到安装包信息，请从项目目录运行安装脚本。'}</small>}
    <details>
      <summary>更新说明与故障处理</summary>
      {available?.notes && <div className="release-copy">{available.notes}</div>}
      <p>{phone?'用 AltStore 的 My Apps → ＋ 选择项目 release 里的 BodyJournal-iPhone.ipa，用原账号覆盖。Refresh 仅续签。':
        '双击 iCloud 项目里的「打开身体手记.command」。若校验失败，请等安装包和校验文件都下载完成后再运行。'}</p>
      <p>{phone?'仍显示旧版时，先核对 iCloud 文件下载状态和 AltServer 连接，无需卸载。':'iPhone 仍显示旧版时，用 AltStore 的 ＋ 重新选择 IPA。'}</p>
      <small>待发表示尚未写入共享目录的修改。照片数以本轮检查为准。同步失败时请查看下方原因，处理后点「立即同步」。</small>
    </details>
  </section>;
}
