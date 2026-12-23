'use strict';
const {payload,merge,entry} = require('./core');
const {target,load,applyProposals,check,write,identity,undoCreation} = require('./files');

// The editor captures the old contents first. A live session only starts once
// the sender has written exactly the expected text, using its own permissions.
function createDraft(root, source, guard, live=false) {
  return session(root,load(root,source),guard,live);
}

// Observing a completed write must never rewrite the file to start a review.
function observeWrite({root,path,before,after,created},guard) {
  const item=entry(path,before,after,{root,created});
  const review=session(root,[item],guard,true);
  review.confirmWritten([created?identity(item):null]);
  return review;
}

function session(root,items,guard,live){
  items.forEach(guard);
  const data = payload(items,live?'written':'proposal');
  const paths = items.map(it=>it.path);
  let choices = Object.fromEntries(items.map(it=>[it.id,Array(it.diff.edits.length).fill(0)]));
  let revision = 0, closed = false;
  const current=new Map(),stamps=new Map();
  function confirmWritten(created){
    if(!live||current.size)throw Error('审阅已经开始');
    for(const [i,it] of items.entries()){
      guard(it);check(it,it.after);
      if(it.created&&identity(it)!==created?.[i])throw Error('新文件已被替换 '+it.path);
    }
    for(const [i,it] of items.entries()){
      current.set(it.id,it.after);
      if(it.created)stamps.set(it.id,created[i]);
    }
  }
  function change(input){
    if(current.size!==items.length)throw Error('尚未确认写入');
    const changed=items.filter(it=>choices[it.id].some((v,i)=>input[it.id][i]!==v));
    if(changed.length>1)throw Error('请逐个文件处理已写入的修改');
    for(const it of changed){
      guard(it);
      const expected=current.get(it.id), values=input[it.id];
      const text=it.created&&values.every(x=>x===-1)?null:merge(it.diff,i=>values[i]!==-1);
      check(it,expected);
      if(expected===text)continue; // Keep acknowledges a change already on disk.
      if(text===null)undoCreation(it,expected,stamps.get(it.id));
      else{
        if(it.created&&expected!==null&&identity(it)!==stamps.get(it.id))
          throw Error('新文件已被其他操作更改 '+it.path);
        write(it,expected,text);
        if(it.created)stamps.set(it.id,identity(it));
      }
      current.set(it.id,text);
    }
  }
  function state() { return {kind:'state',choices,revision,connected:true}; }
  function action(kind,body) {
    if (closed) throw Error('该草稿已经结束');
    if (body.revision !== revision) return {...state(),conflict:true};
    if (kind === 'select') {
      const input = body.choices;
      if (!input || Object.keys(input).length !== items.length || items.some(it=>{
        const a=input[it.id];
        return !Array.isArray(a) || a.length!==it.diff.edits.length ||
          Array.from(a).some(x=>x!==0&&x!==1&&x!==-1);
      })) throw Error('审阅选择无效');
      if(live)change(input);
      choices = Object.fromEntries(items.map(it=>[it.id,[...input[it.id]]]));
      revision++;
      return state();
    }
    if (live || kind !== 'apply') throw Error('不支持的操作');
    if (items.some(it=>!Array.isArray(body.choices?.[it.id]) ||
      body.choices[it.id].length !== choices[it.id].length ||
      choices[it.id].some((value,i)=>body.choices[it.id][i]!==value))) return {...state(),conflict:true};
    if (!items.some(it=>choices[it.id].some(Boolean))) throw Error('请先选择 Keep 或 Undo');
    const saved = applyProposals(items, choices, guard);
    closed = true;
    return {...state(),kind:'done',written:saved.length,saved,
      message:saved.length?'已写入 '+saved.length+' 个文件。未暂存或提交。':'已结束，没有写入文件。'};
  }
  return {data,paths,initial:state(),action,live,confirmWritten,current,
    fullPaths:paths.map(rel=>target(root,rel))};
}
module.exports = {createDraft,observeWrite};
