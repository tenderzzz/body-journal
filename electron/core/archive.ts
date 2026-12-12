import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { openSync, closeSync, readSync, writeSync, fsyncSync, mkdirSync, mkdtempSync, existsSync, statSync, lstatSync, realpathSync, renameSync, rmSync, readFileSync, writeFileSync, copyFileSync, statfsSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';

// Only these schemas can be materialized from an archive. Archive SQL is never executed.
export const VAULT_TABLES:Record<string,string> = {
  device_records:'id TEXT PRIMARY KEY, doc TEXT NOT NULL',
  records:'id TEXT PRIMARY KEY, doc TEXT NOT NULL, fingerprint TEXT NOT NULL',
  revisions:'seq INTEGER PRIMARY KEY AUTOINCREMENT, entity TEXT NOT NULL, id TEXT NOT NULL, doc TEXT NOT NULL, at TEXT NOT NULL',
  memories:'id TEXT PRIMARY KEY, doc TEXT NOT NULL',
  messages:'id TEXT PRIMARY KEY, doc TEXT NOT NULL',
  config:'key TEXT PRIMARY KEY, value TEXT NOT NULL',
  usage:'id TEXT PRIMARY KEY, month TEXT NOT NULL, provider TEXT NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, cost REAL NOT NULL, state TEXT NOT NULL, at TEXT NOT NULL',
  energy_profiles:'id TEXT PRIMARY KEY, doc TEXT NOT NULL',
  energy_targets:'id TEXT PRIMARY KEY, doc TEXT NOT NULL',
  energy_days:'id TEXT PRIMARY KEY, doc TEXT NOT NULL',
  energy_proposals:'id TEXT PRIMARY KEY, doc TEXT NOT NULL',
  memory_episodes:'id TEXT PRIMARY KEY, doc TEXT NOT NULL',
};
const CHUNK_SIZE=1024*1024;
const hash=(data:Buffer|string)=>createHash('sha256').update(data).digest('hex');
const allowedFile=/^(raw\/[a-zA-Z0-9_-]+\.json|attachments\/[a-zA-Z0-9_-]+\/[a-f0-9]{64}\.(jpeg|png|webp|gif))$/;

export function durableJson(file:string,value:unknown){
  const tmp=file+'.tmp';
  const fd=openSync(tmp,'w',0o600);
  try{writeFileSync(fd,JSON.stringify(value));fsyncSync(fd);}finally{closeSync(fd);}
  renameSync(tmp,file);
  syncDirectory(path.dirname(file));
}
function syncDirectory(dir:string){const fd=openSync(dir,'r');try{fsyncSync(fd);}finally{closeSync(fd);}}
function digestFile(file:string){
  const fd=openSync(file,'r'),buffer=Buffer.alloc(CHUNK_SIZE),digest=createHash('sha256');
  try{let count:number;while((count=readSync(fd,buffer,0,buffer.length,null))>0)digest.update(buffer.subarray(0,count));}
  finally{closeSync(fd);}
  return digest.digest('hex');
}
function safeFile(root:string,relative:string){
  if(!allowedFile.test(relative))throw new Error('备份包含无效文件路径');
  return path.join(root,relative);
}
function *vaultFiles(db:DatabaseSync,root:string):Generator<{relative:string;expected?:string}>{
  const seen=new Set<string>();
  for(const row of db.prepare('SELECT doc FROM records').iterate()){
    const r=JSON.parse(String(row.doc));
    for(const a of r.attachments??[]){
      safeFile(root,a.file);
      if(!seen.has(a.file)){seen.add(a.file);yield {relative:a.file,expected:a.sha256};}
    }
    const raw=`raw/${r.id}.json`;
    if(existsSync(safeFile(root,raw)))yield {relative:raw};
  }
}
const ENC_MAGIC=Buffer.from('BJENC1\0\0','utf8');
function writeAll(fd:number,data:Buffer){let offset=0;while(offset<data.length)offset+=writeSync(fd,data,offset,data.length-offset);}
function readExact(fd:number,length:number,position:number):Buffer{
  const out=Buffer.alloc(length);let offset=0;
  while(offset<length){
    const n=readSync(fd,out,offset,length-offset,position+offset);
    if(n<=0)throw new Error('备份文件不完整或已损坏');
    offset+=n;
  }
  return out;
}
function deriveArchiveKey(password:string,salt:Buffer):Buffer{
  const normalized=password.normalize('NFKC');
  if(!normalized.trim())throw new Error('请输入有效的备份密码');
  return scryptSync(normalized,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
}
function chunkIv(prefix:Buffer,seq:number):Buffer{
  const iv=Buffer.alloc(12);prefix.copy(iv,0,0,8);iv.writeUInt32BE(seq>>>0,8);return iv;
}
export function isEncryptedArchive(file:string){
  if(!existsSync(file))return false;
  const info=statSync(file);if(!info.isFile()||info.size<ENC_MAGIC.length)return false;
  const fd=openSync(file,'r'),header=Buffer.alloc(ENC_MAGIC.length);
  try{const n=readSync(fd,header,0,header.length,0);return n===header.length&&header.equals(ENC_MAGIC);}finally{closeSync(fd);}
}
function encryptArchiveFile(plainFile:string,destTmp:string,password:string){
  const salt=randomBytes(16),noncePrefix=randomBytes(8),key=deriveArchiveKey(password,salt);
  const totalSize=statSync(plainFile).size;
  let inFd:number|undefined,outFd:number|undefined;
  try{
    inFd=openSync(plainFile,'r');
    outFd=openSync(destTmp,'wx',0o600);
    const frameHead=Buffer.alloc(5);
    writeAll(outFd,Buffer.concat([ENC_MAGIC,salt,noncePrefix]));
    let processed=0,seq=0;
    do{
      const toRead=Math.min(CHUNK_SIZE,totalSize-processed);
      const plain=toRead>0?readExact(inFd,toRead,processed):Buffer.alloc(0);
      processed+=plain.length;
      const isFinal=processed>=totalSize?1:0;
      frameHead[0]=isFinal;frameHead.writeUInt32BE(plain.length,1);
      const cipher=createCipheriv('aes-256-gcm',key,chunkIv(noncePrefix,seq));
      cipher.setAAD(Buffer.from(`bodyjournal-backup-enc-v1:${seq}:${isFinal}:${plain.length}`));
      const encrypted=Buffer.concat([cipher.update(plain),cipher.final()]);
      const tag=cipher.getAuthTag();
      writeAll(outFd,frameHead);
      if(encrypted.length)writeAll(outFd,encrypted);
      writeAll(outFd,tag);
      seq++;
    }while(processed<totalSize);
    fsyncSync(outFd);
  }finally{
    key.fill(0);
    if(inFd!==undefined)closeSync(inFd);
    if(outFd!==undefined)closeSync(outFd);
  }
}
function decryptArchiveStream(encFile:string,password:string,onChunk?:(plain:Buffer)=>void){
  if(!password||!password.normalize('NFKC').trim())throw new Error('此备份受密码保护，请输入备份密码后再恢复。');
  const totalSize=statSync(encFile).size;
  if(totalSize<32+21)throw new Error('备份密码不正确，或备份文件已损坏。现有档案未受影响。');
  const fd=openSync(encFile,'r');
  let key:Buffer|undefined;
  try{
    const header=readExact(fd,32,0);
    if(!header.subarray(0,8).equals(ENC_MAGIC))throw new Error('备份格式不支持，请检查应用版本');
    const salt=header.subarray(8,24),noncePrefix=header.subarray(24,32);
    key=deriveArchiveKey(password,salt);
    let pos=32,seq=0,sawFinal=false;
    while(pos<totalSize){
      if(sawFinal||pos+5+16>totalSize)throw new Error('bad-frame');
      const frameHead=readExact(fd,5,pos);
      const isFinal=frameHead[0],plainLen=frameHead.readUInt32BE(1);
      if((isFinal!==0&&isFinal!==1)||plainLen>CHUNK_SIZE||pos+5+plainLen+16>totalSize)throw new Error('bad-frame');
      if(isFinal===1&&pos+5+plainLen+16!==totalSize)throw new Error('bad-frame');
      const ciphertext=plainLen>0?readExact(fd,plainLen,pos+5):Buffer.alloc(0);
      const tag=readExact(fd,16,pos+5+plainLen);
      const decipher=createDecipheriv('aes-256-gcm',key,chunkIv(noncePrefix,seq));
      decipher.setAAD(Buffer.from(`bodyjournal-backup-enc-v1:${seq}:${isFinal}:${plainLen}`));
      decipher.setAuthTag(tag);
      const plain=Buffer.concat([decipher.update(ciphertext),decipher.final()]);
      if(plain.length)onChunk?.(plain);
      if(isFinal===1)sawFinal=true;
      pos+=5+plainLen+16;seq++;
    }
    if(!sawFinal)throw new Error('bad-frame');
  }catch(e){
    if(e instanceof Error&&(e.message.includes('请输入')||e.message.includes('格式不支持')))throw e;
    throw new Error('备份密码不正确，或备份文件已损坏。现有档案未受影响。');
  }finally{
    key?.fill(0);
    closeSync(fd);
  }
}

export function ensureSpace(dir:string,bytes:number){
  const fs=statfsSync(dir);
  if(Number(fs.bavail)*Number(fs.bsize)<bytes+64*1024*1024)throw new Error('磁盘空间不足，档案尚未切换。请释放空间后重试。');
}
export function isArchive(file:string){
  const fd=openSync(file,'r'),header=Buffer.alloc(16);
  try{readSync(fd,header,0,16,0);}finally{closeSync(fd);}
  return header.toString()==='SQLite format 3\0';
}

// Keep plaintext and its SQLite sidecars out of user-selected cloud/export directories.
function withPrivateArchive<T>(work:(file:string)=>T):T{
  const dir=mkdtempSync(path.join(tmpdir(),'bodyjournal-private-'));
  try{
    chmodSync(dir,0o700);
    return work(path.join(dir,'archive.sqlite'));
  }finally{rmSync(dir,{recursive:true,force:true});}
}

/** Bounded memory: at most one row and one 1 MiB file chunk at a time. */
export function writeArchive(db:DatabaseSync,root:string,destination:string,password?:string,checkRecord?:(doc:string)=>void){
  mkdirSync(path.dirname(destination),{recursive:true,mode:0o700});
  if(password?.trim()){
    return withPrivateArchive(tmp=>writeStagedArchive(db,root,destination,tmp,password,checkRecord));
  }
  writeStagedArchive(db,root,destination,destination+'.'+randomUUID()+'.tmp',undefined,checkRecord);
}
function writeStagedArchive(db:DatabaseSync,root:string,destination:string,tmp:string,password?:string,checkRecord?:(doc:string)=>void){
  const encTmp=password?destination+'.'+randomUUID()+'.enc.tmp':undefined;
  const manifest=createHash('sha256');
  let archive:DatabaseSync|undefined,inReadTransaction=false;
  closeSync(openSync(tmp,'wx',0o600));
  try{
    archive=new DatabaseSync(tmp);
    archive.exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;
      CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE rows(seq INTEGER PRIMARY KEY,table_name TEXT NOT NULL,json TEXT NOT NULL,sha256 TEXT NOT NULL);
      CREATE TABLE files(path TEXT PRIMARY KEY,size INTEGER NOT NULL,sha256 TEXT NOT NULL,chunks INTEGER NOT NULL);
      CREATE TABLE chunks(path TEXT NOT NULL,seq INTEGER NOT NULL,data BLOB NOT NULL,PRIMARY KEY(path,seq));`);
    const meta=archive.prepare('INSERT INTO meta VALUES(?,?)');
    meta.run('format','bodyjournal-backup');meta.run('version','5');
    meta.run('databaseVersion',String(db.prepare('PRAGMA user_version').get()!.user_version));
    meta.run('createdAt',new Date().toISOString());
    if(!db.isTransaction){db.exec('BEGIN');inReadTransaction=true;}
    const outDir=path.dirname(destination),workDir=path.dirname(tmp);
    let estimated=statSync(path.join(root,'health.sqlite')).size*2;
    for(const entry of vaultFiles(db,root))estimated+=statSync(safeFile(root,entry.relative)).size*1.1;
    const sameDisk=statSync(outDir).dev===statSync(workDir).dev;
    ensureSpace(outDir,encTmp&&sameDisk?estimated*2:estimated);
    if(!sameDisk)ensureSpace(workDir,estimated);
    archive.exec('BEGIN');
    const insert=archive.prepare('INSERT INTO rows(table_name,json,sha256) VALUES(?,?,?)');
    for(const table of Object.keys(VAULT_TABLES)){
      if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))continue;
      for(const row of db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).iterate()){
        if(table==='records'||(table==='revisions'&&row.entity==='record'))checkRecord?.(String(row.doc));
        const json=JSON.stringify(row),digest=hash(json);
        insert.run(table,json,digest);manifest.update(JSON.stringify([table,digest]));
      }
    }
    const chunk=archive.prepare('INSERT INTO chunks VALUES(?,?,?)');
    const file=archive.prepare('INSERT INTO files VALUES(?,?,?,?)');
    for(const entry of vaultFiles(db,root)){
      const full=safeFile(root,entry.relative);
      if(lstatSync(full).isSymbolicLink()||!realpathSync(full).startsWith(realpathSync(root)+path.sep))throw new Error('不接受档案之外的附件');
      const fd=openSync(full,'r'),digest=createHash('sha256'),buffer=Buffer.alloc(CHUNK_SIZE);
      let size=0,seq=0;
      try{
        let count:number;
        while((count=readSync(fd,buffer,0,buffer.length,null))>0){
          const bytes=buffer.subarray(0,count);digest.update(bytes);size+=count;chunk.run(entry.relative,seq++,bytes);
        }
      }finally{closeSync(fd);}
      const sha=digest.digest('hex');
      if(entry.expected&&sha!==entry.expected)throw new Error('图片校验失败，未生成完整备份');
      file.run(entry.relative,size,sha,seq);manifest.update(JSON.stringify([entry.relative,size,sha,seq]));
    }
    meta.run('manifest',manifest.digest('hex'));
    archive.exec('COMMIT');
    if(archive.prepare('PRAGMA integrity_check').get()!.integrity_check!=='ok')throw new Error('备份数据库完整性校验失败');
    archive.close();
    verifyArchive(tmp);
    if(encTmp){
      encryptArchiveFile(tmp,encTmp,password!);
      rmSync(tmp,{force:true});
      decryptArchiveStream(encTmp,password!);
      renameSync(encTmp,destination);syncDirectory(path.dirname(destination));
    }else{
      const fd=openSync(tmp,'r');try{fsyncSync(fd);}finally{closeSync(fd);}
      renameSync(tmp,destination);syncDirectory(path.dirname(destination));
    }
  }catch(e){try{archive?.close();}catch{}rmSync(tmp,{force:true});if(encTmp)rmSync(encTmp,{force:true});throw e;}
  finally{if(inReadTransaction)db.exec('COMMIT');}
}

function visitArchive(file:string,onRow?:(table:string,row:Record<string,any>)=>void,onFile?:(relative:string,chunks:Iterable<Buffer>)=>void){
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;');
    if(db.prepare('PRAGMA integrity_check').get()!.integrity_check!=='ok')throw new Error('备份数据库完整性校验失败');
    const get=(key:string)=>db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value;
    if(get('format')!=='bodyjournal-backup'||get('version')!=='5'||Number(get('databaseVersion'))>6)throw new Error('备份格式不支持，请检查应用版本');
    const digest=createHash('sha256');
    for(const entry of db.prepare('SELECT * FROM rows ORDER BY seq').iterate()){
      const table=String(entry.table_name),json=String(entry.json),sha=hash(json);
      if(!Object.hasOwn(VAULT_TABLES,table)||sha!==entry.sha256)throw new Error('备份数据表校验失败');
      digest.update(JSON.stringify([table,sha]));onRow?.(table,JSON.parse(json));
    }
    let expectedChunks=0;
    for(const entry of db.prepare('SELECT * FROM files ORDER BY rowid').iterate()){
      const relative=String(entry.path);safeFile('.',relative);
      const fileDigest=createHash('sha256');let size=0,count=0;
      function *chunks(){
        for(const c of db.prepare('SELECT seq,data FROM chunks WHERE path=? ORDER BY seq').iterate(relative)){
          const bytes=Buffer.from(c.data as Uint8Array);
          if(Number(c.seq)!==count++||bytes.length>CHUNK_SIZE)throw new Error('备份文件分块损坏');
          fileDigest.update(bytes);size+=bytes.length;yield bytes;
        }
      }
      if(onFile)onFile(relative,chunks());else for(const _ of chunks()){ /* Validate without materializing. */ }
      if(size!==Number(entry.size)||count!==Number(entry.chunks)||fileDigest.digest('hex')!==entry.sha256)throw new Error('备份文件校验失败');
      expectedChunks+=count;digest.update(JSON.stringify([relative,size,String(entry.sha256),count]));
    }
    if(Number(db.prepare('SELECT count(*) AS n FROM chunks').get()!.n)!==expectedChunks||digest.digest('hex')!==get('manifest'))throw new Error('备份清单校验失败');
    return Number(get('databaseVersion'));
  }finally{db.close();}
}
export function verifyArchive(file:string,password?:string){
  if(isEncryptedArchive(file)){
    return withPrivateArchive(decTmp=>{
      ensureSpace(path.dirname(decTmp),statSync(file).size);
      const outFd=openSync(decTmp,'wx',0o600);
      try{decryptArchiveStream(file,password??'',plain=>writeAll(outFd,plain));fsyncSync(outFd);}finally{closeSync(outFd);}
      return visitArchive(decTmp);
    });
  }
  return visitArchive(file);
}
export function extractArchive(file:string,stage:string,password?:string){
  mkdirSync(stage,{recursive:true,mode:0o700});ensureSpace(stage,statSync(file).size*(isEncryptedArchive(file)?2.4:1.2));
  let plainArchive=file,decTmp:string|undefined;
  try{
    if(isEncryptedArchive(file)){
      decTmp=path.join(stage,'.decrypted-'+randomUUID()+'.tmp');
      const outFd=openSync(decTmp,'wx',0o600);
      try{decryptArchiveStream(file,password??'',plain=>writeAll(outFd,plain));fsyncSync(outFd);}finally{closeSync(outFd);}
      plainArchive=decTmp;
    }
    const db=new DatabaseSync(path.join(stage,'health.sqlite'));
    try{
      for(const [table,columns] of Object.entries(VAULT_TABLES))db.exec(`CREATE TABLE ${table}(${columns})`);
      db.exec('BEGIN');
      const version=visitArchive(plainArchive,(table,row)=>{
        const keys=Object.keys(row),allowed=db.prepare(`PRAGMA table_info(${table})`).all().map(c=>String(c.name));
        if(keys.some(k=>!allowed.includes(k)))throw new Error('备份数据表包含未知字段');
        db.prepare(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(()=>'?').join(',')})`).run(...keys.map(k=>row[k]));
      },(relative,chunks)=>{
        const full=safeFile(stage,relative);mkdirSync(path.dirname(full),{recursive:true,mode:0o700});
        const fd=openSync(full,'wx',0o600);try{for(const bytes of chunks){writeAll(fd,bytes);}fsyncSync(fd);}finally{closeSync(fd);}
      });
      db.exec(`PRAGMA user_version=${version}; COMMIT;`);
    }finally{db.close();}
  }finally{if(decTmp)rmSync(decTmp,{force:true});}
}

/** Preserve the old database format before HealthStore performs its first write. */
export function beforeUpgrade(root:string){
  const source=path.join(root,'health.sqlite');if(!existsSync(source))return;
  const db=new DatabaseSync(source,{readOnly:true});
  let snapshot:string|undefined;
  try{
    const version=Number(db.prepare('PRAGMA user_version').get()!.user_version);
    if(version>6)throw new Error('档案由更高版本创建，请升级应用后再打开。');
    if(version===0||version===6)return;
    snapshot=root+'-before-v061-'+Date.now()+'-'+randomUUID().slice(0,8);
    mkdirSync(snapshot,{mode:0o700});
    let size=statSync(source).size*2;for(const f of vaultFiles(db,root))size+=statSync(safeFile(root,f.relative)).size;
    ensureSpace(snapshot,size);
    db.prepare('VACUUM INTO ?').run(path.join(snapshot,'health.sqlite'));
    const frozen=new DatabaseSync(path.join(snapshot,'health.sqlite'),{readOnly:true});
    try{
      const files:{path:string;size:number;sha256:string}[]=[];
      for(const f of vaultFiles(frozen,root)){
        const dest=safeFile(snapshot,f.relative);mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});copyFileSync(safeFile(root,f.relative),dest);
        const bytes=readFileSync(dest),sha=hash(bytes);if(f.expected&&sha!==f.expected)throw new Error('升级前附件校验失败');
        files.push({path:f.relative,size:bytes.length,sha256:sha});
      }
      if(frozen.prepare('PRAGMA integrity_check').get()!.integrity_check!=='ok')throw new Error('升级前数据库校验失败');
      durableJson(path.join(snapshot,'rollback.json'),{version,createdAt:new Date().toISOString(),databaseSha256:digestFile(path.join(snapshot,'health.sqlite')),files});
    }finally{frozen.close();}
  }catch(e){if(snapshot)rmSync(snapshot,{recursive:true,force:true});throw e;}finally{db.close();}
}

export function recoverSwap(root:string){
  const marker=root+'.restore.json';if(!existsSync(marker))return;
  const {previous,stage}=JSON.parse(readFileSync(marker,'utf8'));
  // Restrict recovery to directories created beside this exact vault.
  if(typeof previous!=='string'||typeof stage!=='string'||!previous.startsWith(root+'.previous-')||!stage.startsWith(root+'.staged-')||path.dirname(previous)!==path.dirname(root)||path.dirname(stage)!==path.dirname(root))throw new Error('恢复标记损坏，请保留档案并检查回退目录');
  if(!existsSync(root)&&existsSync(previous))renameSync(previous,root);
  if(!existsSync(root))throw new Error('恢复尚未完成，请保留临时档案和回退目录');
  rmSync(marker);syncDirectory(path.dirname(root));
}
export function switchVault(root:string,stage:string){
  const previous=root+'.previous-'+randomUUID();
  durableJson(root+'.restore.json',{previous,stage});
  try{renameSync(root,previous);renameSync(stage,root);syncDirectory(path.dirname(root));rmSync(root+'.restore.json');}
  catch(e){recoverSwap(root);throw e;}
  return previous;
}
