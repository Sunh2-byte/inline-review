'use strict';
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {randomBytes}=require('node:crypto');
const {parseArgs}=require('node:util');
const {html}=require('../src/html');
const {load,applyProposals}=require('../src/files');
const {payload}=require('../src/core');
const {announce,sockets,discover}=require('../src/bridge');
function serve(items,{onApply=()=>{},onExpire=()=>{},ttl=20*60*1000,share=true,grace=4500}={}){
  const key=randomBytes(32).toString('hex');
  let origin,host,closed=false,timer,bridge,complete=null;
  let revision=0,attached=0,dirtyUntil=0;
  const expires=Date.now()+ttl;
  let choices=Object.fromEntries(items.map(it=>[it.id,Array(it.diff.edits.length).fill(0)]));
  const state=()=>({kind:'state',choices,revision,connected:Date.now()-attached<4000,dirty:Date.now()<dirtyUntil});
  function valid(value){
    return value&&typeof value==='object'&&Object.keys(value).length===items.length&&items.every(it=>{
      const a=value[it.id];
      return Array.isArray(a)&&a.length===it.diff.edits.length&&a.every(x=>x===0||x===1||x===-1);
    });
  }
  const server=http.createServer({requestTimeout:10000,headersTimeout:5000},async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Referrer-Policy','same-origin');
    res.setHeader('X-Content-Type-Options','nosniff');
    function send(status,content,type='text/plain'){
      res.writeHead(status,{'Content-Type':type+'; charset=utf-8','Connection':'close'});
      res.end(content);
    }
    const json=obj=>send(200,JSON.stringify(obj),'application/json');
    if(!host||req.headers.host!==host||closed)return send(403,'已关闭');
    if(req.method==='GET' && req.url==='/')return send(200,html('http'),'text/html');
    if(req.method!=='POST'||!['/init','/state','/select','/apply'].includes(req.url))return send(404,'');
    if(req.headers.origin!==origin||req.headers['x-review-key']!==key||
        req.headers['content-type']!=='application/json')return send(403,'请使用原来的完整预览链接');
    try{
      let size=0,parts=[];
      for await(const chunk of req){
        size+=chunk.length;if(size>2*1024*1024)return send(413,'请求过大');
        parts.push(chunk);
      }
      if(closed)return send(410,'审阅已结束');
      const body=JSON.parse(Buffer.concat(parts).toString('utf8'));
      if(complete)return req.url==='/state'?json(complete):send(410,'此草稿已完成，请勿重复应用');
      if(req.headers['x-review-client']==='vscode'){
        attached=Date.now();
        if(body.dirty)dirtyUntil=Date.now()+2600;
      }
      if(req.url==='/init')return json({...state(),kind:'init',data:payload(items,'proposal'),shared:true,expires});
      if(req.url==='/state')return json(state());
      if(body.revision!==revision)return json({...state(),conflict:true});
      if(!valid(body.choices))return send(409,'审阅结果不完整');
      if(req.url==='/select'){
        choices=body.choices;revision++;return json(state());
      }
      if(!items.every(it=>choices[it.id].every((v,i)=>v===body.choices[it.id][i])))return json({...state(),conflict:true});
      if(!items.some(it=>choices[it.id].some(Boolean)))return send(409,'请先选择要保留或拒绝的行');
      if(Date.now()<dirtyUntil&&items.some(it=>choices[it.id].includes(1)))return send(409,'VS Code 中仍有未保存的编辑，请保存后重新核对。');
      const saved=applyProposals(items,choices);
      complete={kind:'done',choices,revision,written:saved.length,saved,message:saved.length?'已写入 '+saved.length+' 个文件。未暂存或提交。':'已结束，没有写入文件。'};
      json(complete);
      // Briefly retain only the terminal receipt for the other view. Never
      // accept a second submission, even if it arrived in the same tick.
      clearTimeout(timer);bridge?.close();bridge=null;
      timer=setTimeout(stop,grace);onApply(saved);
    }catch(e){if(!res.headersSent)send(409,e.message)}
  });
  function stop(){
    if(closed)return;
    closed=true;clearTimeout(timer);bridge?.close();bridge=null;
    server.close();server.closeIdleConnections?.();
  }
  return new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',async()=>{
      const port=server.address().port;
      host='127.0.0.1:'+port;
      origin='http://'+host;
      if(share){
        try{bridge=await announce({format:2,root:items[0].root,paths:items.map(it=>it.path),port,key,expires})}
        catch(e){console.error('VS Code 自动连接不可用 · '+e.message)}
      }
      timer=setTimeout(()=>{stop();onExpire()},ttl);
      resolve({url:origin+'/#'+key,stop,address:bridge?.address});
    });
  });
}
async function locate(root,rel){
  if(!rel||path.isAbsolute(rel)||rel.split('/').includes('..'))throw Error('请用工作区内的相对路径');
  const target=path.resolve(root,rel),found=[];
  for(const filename of sockets()){
    let meta;
    try{meta=await discover(filename,[root])}catch{continue}
    if(!meta)continue;
    const index=meta.paths.findIndex(p=>path.resolve(meta.root,p)===target);
    if(index>=0)found.push('http://127.0.0.1:'+meta.port+'/#'+meta.key+(meta.format===2?'~'+index:''));
  }
  if(found.length!==1)throw Error(found.length?'有多份同名草稿，请指定会话':'此文件没有活动草稿。');
  return found[0];
}
async function main(){
  const {values}=parseArgs({options:{root:{type:'string'},draft:{type:'string'},check:{type:'boolean'},'codex-only':{type:'boolean'},'open-file':{type:'string'}}});
  if(values.root&&values['open-file']){
    console.log(await locate(fs.realpathSync(values.root),values['open-file']));return;
  }
  if(!values.root||!values.draft)throw Error('node scripts/review.cjs --root <project> --draft <proposal.json> [--check] [--codex-only]');
  const root=fs.realpathSync(values.root);
  const stat=fs.lstatSync(values.draft);
  if(!stat.isFile()||stat.size>24*1024*1024)throw Error('草稿必须是普通 JSON 文件且不超过 24 MiB');
  const items=load(root,JSON.parse(fs.readFileSync(values.draft,'utf8')));
  if(values.check){console.log(JSON.stringify(items.map(i=>({path:i.path,lines:i.diff.edits.length}))));return}
  const {url,stop}=await serve(items,{
    share:!values['codex-only'],
    onApply:saved=>console.log(JSON.stringify({status:'complete',saved})),
    onExpire:()=>{console.log('Expired, no selection submitted.');process.exitCode=2}
  });
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
  console.log(url+'~0');
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1});
module.exports={serve,locate};
