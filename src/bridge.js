'use strict';
// Short-lived local rendezvous. The key never goes into a file, a URI handler
// or a workspace setting. Only the current user can enter the socket directory.
const fs=require('node:fs'),os=require('node:os'),net=require('node:net');
const path=require('node:path'),http=require('node:http');
const {randomBytes}=require('node:crypto');
function directory(){
  const uid=process.getuid?.();
  if(uid==null)throw Error('此平台不支持本机套接字');
  const folder=path.join(os.tmpdir(),'inline-review-'+uid);
  try{fs.mkdirSync(folder,{mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
  const stat=fs.lstatSync(folder);
  if(!stat.isDirectory()||stat.uid!==uid||(stat.mode&0o077))throw Error('审阅会话目录权限不安全');
  return folder;
}
function announce(meta){
  const address=path.join(directory(),randomBytes(8).toString('hex')+'.sock');
  if(Buffer.byteLength(address)>102)throw Error('套接字路径过长');
  return new Promise((resolve,reject)=>{
    const s=net.createServer(c=>{
      c.setTimeout(1200,()=>c.destroy());c.on('error',()=>c.destroy());
      c.end(JSON.stringify(meta));
    });
    s.on('error',reject);
    s.listen(address,()=>resolve({close:()=>s.close(),address}));
  });
}
function sockets(){
  const dir=directory();
  return fs.readdirSync(dir,{withFileTypes:true}).filter(e=>e.isSocket()&&/^[a-f0-9]{16}\.sock$/.test(e.name)).map(e=>path.join(dir,e.name));
}
function within(root,full){
  const r=path.relative(root,full);
  return r!==''&&r!=='..'&&!r.startsWith('..'+path.sep)&&!path.isAbsolute(r);
}
function discover(address,roots){
  return new Promise((resolve,reject)=>{
    let raw='';
    const c=net.createConnection(address);
    c.on('error',reject);c.setTimeout(1400,()=>c.destroy(Error('连接超时')));
    c.setEncoding('utf8');
    c.on('data',chunk=>{raw+=chunk;if(raw.length>256*1024)c.destroy(Error('响应过长'))});
    c.on('end',()=>{
      try{
        const meta=JSON.parse(raw);
        const {root,port,key,paths,expires}=meta;
        if(!Number.isInteger(port)||port<1024||port>65535||!/^[a-f0-9]{64}$/.test(key)||
           !Number.isFinite(expires)||Date.now()>=expires||!path.isAbsolute(root)||!Array.isArray(paths)||!paths.length||paths.length>100||
           !paths.every(rel=>{
             const full=path.resolve(root,rel);
             return within(root,full)&&roots.some(dir=>within(dir,full));
           }))return resolve(null);
        resolve(meta);
      }catch(e){reject(e)}
    });
  });
}
function request(meta,kind,body={}){
  return new Promise((resolve,reject)=>{
    const origin='http://127.0.0.1:'+meta.port;
    const req=http.request({host:'127.0.0.1',port:meta.port,path:'/'+kind,agent:false,method:'POST',
      headers:{'Content-Type':'application/json','Origin':origin,'X-Review-Key':meta.key,'X-Review-Client':'vscode'}},res=>{
      let raw='';res.setEncoding('utf8');
      res.on('error',reject);
      res.on('data',chunk=>{raw+=chunk;if(raw.length>64*1024*1024)req.destroy(Error('响应过长'))});
      res.on('end',()=>{
        if(res.statusCode!==200)return reject(Object.assign(Error(raw.slice(0,500)||'审阅会话已关闭'),{status:res.statusCode}));
        try{resolve(JSON.parse(raw))}catch(e){reject(e)}
      });
    });
    req.setTimeout(6000,()=>req.destroy(Error('审阅请求超时')));
    req.on('error',reject);req.end(JSON.stringify(body));
  });
}
module.exports={announce,sockets,discover,request};
