'use strict';
// Project decisions onto both line counters. A resolved edit contributes the
// same text to both sides, including zero lines for an omitted insertion.
function previewRows(rows,choices){
  let a=0,b=0;
  const pending=[],groups=new Map(),chunks=new Map();
  let chunk;
  const projected=rows.map(r=>{
    const value=choices[r.index];
    if(r.same!==undefined||value){
      chunk=undefined;
      const same=r.same??(value===1?r.next:r.old);
      return same===null?null:{same,a:a++,b:b++};
    }
    pending.push(r.index);
    if(!groups.has(r.group))groups.set(r.group,[]);
    groups.get(r.group).push(r.index);
    const row={...r,a,b};
    if(!chunk||chunk[0].group!==r.group){
      chunk=[row];chunks.set(r.index,chunk);
    }else chunk.push(row);
    if(r.old!==null)a++;
    if(r.next!==null)b++;
    return row;
  });
  return {rows:projected,pending,groups,chunks,original:a,proposed:b};
}
if(typeof module!=='undefined'&&module.exports)module.exports={previewRows};
