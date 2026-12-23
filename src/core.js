'use strict';
const { diffArrays } = require('../vendor/diff.min.js');
const { randomUUID } = require('node:crypto');
const MAX = 1024 * 1024;
function lines(s) {
  if (typeof s !== 'string' || Buffer.byteLength(s)>MAX || s.includes('\0')) throw Error('仅支持不超过 1 MiB 的文本');
  const ls = s.match(/[^\n]*\n|[^\n]+$/g) || [];
  if (ls.length>30000) throw Error('文件超过 30,000 行');
  return ls;
}
// Pair removed and added lines for display and assign a group to each
// contiguous diff. Keep line endings so the original text can be restored.
function compare(before, after) {
  const a=lines(before), b=lines(after);
  const parts=diffArrays(a,b,{timeout:200,maxEditLength:4096});
  if(!parts) throw Error('差异过大，请拆分为更小的修改');
  const rows=[], edits=[];
  let oldLine=0, newLine=0, group=0;
  for(let i=0;i<parts.length;){
    const part=parts[i];
    if(!part.added && !part.removed){
      for(const text of part.value) rows.push({same:text,a:oldLine++,b:newLine++});
      i++; continue;
    }
    const del=[], add=[];
    while(i<parts.length && (parts[i].added||parts[i].removed)){
      const p=parts[i++];(p.removed?del:add).push(...p.value);
    }
    for(let j=0;j<Math.max(del.length,add.length);j++){
      const row={old:del[j]??null,next:add[j]??null,a:oldLine,b:newLine,group,index:edits.length};
      rows.push(row); edits.push(row);
      if(row.old!==null) oldLine++;
      if(row.next!==null) newLine++;
    }
    group++;
  }
  return {rows,edits};
}
function changeBlocks(rows) {
  const blocks = new Map();
  for (const row of rows) {
    if (row.same !== undefined) continue;
    if (!blocks.has(row.group)) blocks.set(row.group, []);
    blocks.get(row.group).push(row);
  }
  return blocks;
}
function merge(diff, useNew) {
  let out='', eol='\n';
  for(const row of diff.rows){
    const item=row.same??(useNew(row.index)?row.next:row.old);
    if(item===null)continue;
    if(out && !out.endsWith('\n')) out+=item.endsWith('\r\n')?'\r\n':eol;
    out+=item;
    if(item.endsWith('\n'))eol=item.endsWith('\r\n')?'\r\n':'\n';
  }
  return out;
}
function entry(path,before,after,extra={}) {
  return {...extra,id:randomUUID(),path,before,after,diff:compare(before,after)};
}
function plan(item,choices,live=false){
  if(!Array.isArray(choices)||choices.length!==item.diff.edits.length||
      Array.from(choices).some(x=>![0,1,-1].includes(x)))throw Error('无效的审阅选择');
  // Retain accepted rows in both baselines. Only rejected live rows touch disk.
  const before=merge(item.diff,i=>choices[i]===1);
  const after=live?merge(item.diff,i=>choices[i]!==-1):before;
  return {before,after,pending:before!==after};
}
function payload(items,mode){
  return {mode,files:items.map(it=>({id:it.id,path:it.path,rows:it.diff.rows,count:it.diff.edits.length,created:!!it.created}))};
}
module.exports={MAX,compare,changeBlocks,merge,plan,entry,payload};
