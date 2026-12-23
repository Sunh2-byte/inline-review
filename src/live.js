'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {MAX,entry,plan}=require('./core');
const files=require('./files');
const skip=/^(node_modules|vendor|venv|env|target|build|dist|coverage|out|__pycache__|DerivedData|Pods|bower_components|package-lock\.json|yarn\.lock|Cargo\.lock)$/i;
const supported=/(\.(?:[cm]?[jt]sx?|rs|go|py[iw]?|rb|java|c|cc|cpp|cxx|cs|h|hh|hpp|hxx|m|mm|lua|cu|cuh|php|swift|r|dart|scala|jl|exs?|kt[s]?|groovy|sql|sh|bash|fish|zsh|ps1|toml|ini|cfg|conf|txt|mdx?|rst|tex|typ|adoc|proto|vue|svelte|astro|json[c5]?|ya?ml|xml|html?|css|scss|less|sass|graphql|zig|hs|clj|cmake|gradle|mod|tf|lock|properties|pl|v|sv|sol)$|^(?:Makefile|Dockerfile|CMakeLists\.txt|LICENSE|README|Gemfile)$)/i;
function eligible(rel){
  const parts=rel.split('/');
  return supported.test(parts.at(-1))&&parts.every(name=>name&&!name.startsWith('.')&&
    !skip.test(name)&&!files.protectedPart.test(name)&&!/[\0-\x1f\\]/.test(name));
}
class Tracker{
  constructor(){
    this.base=new Map();this.pending=new Map();this.paused=new Set();this.skipped=0;this.total=0;
  }
  async capture(roots,blocked,token,onVisit){
    const dirs=roots.map(root=>({root,dir:root}));
    const seen=new Set();
    while(dirs.length){
      if(token?.isCancellationRequested)throw Error('已取消记录');
      const {root,dir}=dirs.shift();
      if(seen.has(dir))continue;seen.add(dir);
      let children;
      try{children=await fs.promises.readdir(dir,{withFileTypes:true})}catch{this.skipped++;continue}
      const candidates=[];
      for(const node of children){
        const name=node.name;
        if(name.startsWith('.')||skip.test(name)||files.protectedPart.test(name)||node.isSymbolicLink())continue;
        const full=path.join(dir,name);
        if(node.isDirectory())dirs.push({root,dir:full});
        else if(node.isFile() && supported.test(name)){
          onVisit?.(full);
          if(!blocked(full))candidates.push(full);
        }
      }
      for(let start=0;start<candidates.length;start+=16){
        if(token?.isCancellationRequested)throw Error('已取消记录');
        if(this.total>=128*MAX||this.base.size>=30000){this.skipped++;return this.base.size}
        await Promise.all(candidates.slice(start,start+16).map(async full=>{
          try{
            const rel=path.relative(root,full).split(path.sep).join('/');
            if(await fs.promises.realpath(full)!==full)throw Error();
            const stat=await fs.promises.lstat(full);
            if(!stat.isFile()||stat.nlink!==1||stat.size>MAX)throw Error();
            const raw=await fs.promises.readFile(full,{flag:fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW});
            const before=files.decode(raw);
            if(this.total+raw.length>128*MAX||this.base.size>=30000||before.split('\n').length>30001)throw Error();
            if(blocked(full))return;
            this.total+=raw.length;
            this.base.set(full,{root,path:rel,before,full});
          }catch{this.skipped++}
        }));
      }
    }
    return this.base.size;
  }
  pause(full){
    if(!this.base.has(full))return false;
    this.paused.add(full);
    return this.pending.delete(full);
  }
  refresh(full){
    const base=this.base.get(full);
    if(!base)return;
    try{
      const text=files.read(base.root,base.path);
      if(text===null){this.pending.delete(full);return}
      if(this.paused.delete(full)){
        base.before=text;this.pending.delete(full);return;
      }
      if(text===base.before){this.pending.delete(full);return}
      if(this.pending.get(full)?.after===text)return;
      this.pending.set(full,entry(base.path,base.before,text,{root:base.root,full}));
    }catch(e){this.pending.delete(full);throw e}
  }
  apply(items,choices,guard){
    const jobs=[];
    for(const it of items){
      if(!choices?.[it.id]?.some(v=>v!==0))continue;
      if(this.pending.get(it.full)!==it||this.paused.has(it.full))throw Error('此处已变化，请重新打开审阅');
      const p=plan(it,choices[it.id],true);
      guard(it);files.check(it,it.after);
      jobs.push({it,...p});
    }
    const saved=[];
    for(const {it,before,after,pending} of jobs){
      try{
        guard(it);
        const next=pending?entry(it.path,before,after,{root:it.root,full:it.full}):undefined;
        if(after!==it.after){files.write(it,it.after,after);saved.push(it.path)}
        this.base.get(it.full).before=before;
        if(next)this.pending.set(it.full,next);else this.pending.delete(it.full);
      }catch(e){throw Error(e.message+(saved.length?'。此前已还原 '+saved.join(', '):''))}
    }
    return saved;
  }
}
module.exports={Tracker,eligible};
