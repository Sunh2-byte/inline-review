'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {entry,plan,MAX}=require('./core');
const protectedPart=/^(?:\.git|\.hg|\.svn|\.agents|\.codex|\.ssh|\.aws|\.gnupg|\.env(?:\..*)?|\.npmrc|\.netrc|\.vscode|id_rsa|id_ed25519|.*\.(?:key|p12|pfx|pem))$/i;
function target(root,rel){
  if(typeof rel!=='string'||!rel||path.isAbsolute(rel)||/[\0-\x1f\\]/.test(rel))throw Error('无效的文件名');
  let p=root;
  if(fs.realpathSync(root)!==root)throw Error('工作区路径已更改');
  for(const part of rel.split('/')){
    if(!part || part==='.'||part==='..'||protectedPart.test(part))throw Error('拒绝越界路径或受保护的文件');
    p=path.join(p,part);
    if(fs.lstatSync(p,{throwIfNoEntry:false})?.isSymbolicLink())throw Error('不跟随符号链接');
  }
  return p;
}
function decode(buffer){
  if(buffer.length>MAX || buffer.includes(0))throw Error('无法审阅二进制或超大文件');
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buffer);
}
function read(root,rel){
  const p=target(root,rel);
  const stat=fs.lstatSync(p,{throwIfNoEntry:false});
  if(!stat)return null;
  if(!stat.isFile()||stat.nlink!==1||stat.size>MAX)throw Error('仅支持普通文本文件');
  return decode(fs.readFileSync(p,{flag:fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW}));
}
function load(root,source){
  if(!Array.isArray(source?.files)||!source.files.length||source.files.length>100)throw Error('需要 1 到 100 个文件');
  const seen=new Set(), items=[];
  let total=0;
  for(const file of source.files){
    const rel=file.path, current=read(root,rel);
    const key=process.platform==='linux'?rel:rel.normalize('NFC').toLowerCase();
    if(seen.has(key))throw Error('文件重复 '+rel);
    seen.add(key);
    if(current===null && file.create!==true)throw Error('找不到文件 '+rel);
    if(file.create===true && current!==null)throw Error('文件已存在 '+rel);
    if(current===null&&!fs.statSync(path.dirname(target(root,rel))).isDirectory())throw Error('请先选择现有目录');
    const before=current??'';
    let after=before;
    if(typeof file.after==='string'){
      if(file.create!==true && file.before!==before) throw Error('原文不一致 '+rel);
      after=file.after;
    }else if(Array.isArray(file.edits)&&file.edits.length<=1000){
      for(const ed of file.edits){
        if(typeof ed.old!=='string'||!ed.old||typeof ed.new!=='string')throw Error('需要明确的替换文本');
        const adapt=x=>before.includes('\r\n')?x.replace(/\r?\n/g,'\r\n'):x;
        const from=adapt(ed.old), to=adapt(ed.new);
        const pos=after.indexOf(from);
        if(pos===-1||after.indexOf(from,pos+1)!==-1)throw Error('请补充上下文以唯一定位 '+rel);
        after=after.slice(0,pos)+to+after.slice(pos+from.length);
        if(after.length>MAX)throw Error('提案过大');
      }
    }else throw Error('需要 edits 或完整的 before 与 after');
    if(before===after)continue;
    total+=Buffer.byteLength(before)+Buffer.byteLength(after);
    if(total>12*MAX)throw Error('请拆分提案，内容合计不超过 12 MiB');
    items.push(entry(rel,before,after,{root,created:current===null}));
  }
  if(!items.length)throw Error('没有差异');
  return items;
}
function check(it,expected){
  if(read(it.root,it.path)!==expected)throw Error('文件已变化，已停止写入。请重新比对 '+it.path);
}
function write(it,expected,result){
  check(it,expected);
  if(result===expected)return;
  const p=target(it.root,it.path);
  if(result===null)throw Error('禁止直接删除文件');
  const tmp=path.join(path.dirname(p),'.inline-review-'+randomUUID()+'.tmp');
  const mode=expected===null?(0o666 & ~process.umask()):fs.statSync(p).mode & 0o777;
  let tempCreated=false;
  try{
    const fd=fs.openSync(tmp,'wx',0o600);tempCreated=true;
    try{fs.writeFileSync(fd,result);fs.fchmodSync(fd,mode);fs.fsyncSync(fd);}finally{fs.closeSync(fd)}
    check(it,expected);
    if(expected===null){fs.linkSync(tmp,p);}
    else {fs.renameSync(tmp,p);tempCreated=false;}
  }finally{if(tempCreated)fs.unlinkSync(tmp)}
}
function applyProposals(items,choices,guard=()=>{}){
  const writes=[];
  if(!choices || typeof choices!=='object')throw Error('审阅结果不完整');
  for(const it of items){
    const {after}=plan(it,choices[it.id]);
    if(after===it.before)continue;
    const expected=it.created?null:it.before;
    guard(it);check(it,expected);
    writes.push({it,expected,after});
  }
  const saved=[];
  for(const {it,expected,after} of writes){
    try{guard(it);write(it,expected,after);saved.push(it.path);}
    catch(e){throw Error(e.message+(saved.length?'。此前已经写入 '+saved.join(', '):''))}
  }
  return saved;
}
function identity(it){
  const file=target(it.root,it.path);
  const st=fs.lstatSync(file,{bigint:true});
  if(!st.isFile()||st.nlink!==1n)throw Error('文件类型已变化 '+it.path);
  return [st.dev,st.ino,st.ctimeNs].join(':');
}
// Only a file created by this change may be removed, and only if the same
// untouched inode and bytes are still present. Never remove a pre-existing file.
function undoCreation(it,expected,stamp){
  if(!it.created||expected===null||!stamp)throw Error('无法撤销非本次创建的文件');
  check(it,expected);
  if(identity(it)!==stamp)throw Error('新建文件已被其他操作更改 '+it.path);
  fs.unlinkSync(target(it.root,it.path));
}
// Called in the submitting process, with the agent's own filesystem permissions.
function writeBatch(items){
  const done=[];
  for(const it of items)check(it,it.created?null:it.before);
  try{
    for(const it of items){
      write(it,it.created?null:it.before,it.after);
      done.push({it,stamp:it.created?identity(it):null});
    }
    return done.map(change=>change.stamp);
  }catch(error){
    const left=[];
    for(const {it,stamp} of done.reverse()){
      try{
        if(it.created)undoCreation(it,it.after,stamp);
        else write(it,it.after,it.before);
      }catch{left.push(it.path)}
    }
    if(left.length)throw Error(error.message+'。以下文件有冲突，未自动回退 '+left.join(', '));
    throw error;
  }
}
module.exports={protectedPart,read,target,decode,load,check,write,applyProposals,identity,undoCreation,writeBatch};
