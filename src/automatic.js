'use strict';
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const files=require('./files');
const {MAX}=require('./core');
const {Tracker,eligible}=require('./live');

// One in-memory baseline per workspace window. File events report a path, not
// the writer. A normal editor save establishes a new baseline, never a review.
class Automatic {
  constructor({roots,dirty,review,refresh,warn}){
    this.roots=roots.filter(root=>{
      try{return root!==path.parse(root).root&&root!==os.homedir()&&
        root!==os.tmpdir()&&fs.realpathSync(root)===root}catch{return false}
    }).sort((a,b)=>b.length-a.length);
    this.dirty=dirty;
    this.review=review;
    this.refresh=refresh;
    this.warn=warn;
    this.snapshot=new Tracker();
    this.known=new Set();
    this.queue=new Map();
    this.subscriptions=[];
    this.token={isCancellationRequested:false};
    this.ready=false;
    this.revealAfter=0;
  }
  locate(full){
    const found=this.snapshot.base.get(full);
    if(found)return found;
    const root=this.roots.find(r=>full.startsWith(r+path.sep));
    if(!root)return;
    const rel=path.relative(root,full).split(path.sep).join('/');
    if(eligible(rel))return {root,path:rel,full};
  }
  // Prioritize already open editors, even when the rest of the project is big.
  async start(open=[]){
    for(const full of open)if(!this.dirty(full))this.remember(full);
    const {base}=this.snapshot;
    try{
      await this.snapshot.capture(this.roots,full=>this.dirty(full)||base.has(full),
        this.token,full=>this.known.add(full));
    }catch(e){if(!this.token.isCancellationRequested)throw e}
    if(this.token.isCancellationRequested)return;
    this.started=Date.now();
    this.ready=true;
    this.refresh();
    return base.size;
  }
  dispose(){
    this.token.isCancellationRequested=true;
    for(const {timer} of this.queue.values())clearTimeout(timer);
    this.queue.clear();
    for(const subscription of this.subscriptions)subscription.dispose();
    this.snapshot.base.clear();
    this.known.clear();
  }
  cancel(full){
    clearTimeout(this.queue.get(full)?.timer);
    this.queue.delete(full);
  }
  store(item,text){
    const {base}=this.snapshot;
    const {full,root,path:rel}=item;
    this.known.add(full);
    const prev=base.get(full);
    if(prev){
      this.snapshot.total-=Buffer.byteLength(prev.before);
      base.delete(full);
    }
    if(text==null||base.size>=30000)return;
    const size=Buffer.byteLength(text);
    if(this.snapshot.total+size>128*MAX||text.split('\n').length>30001)return;
    this.snapshot.total+=size;
    base.set(full,{root,path:rel,before:text,full});
  }
  remember(full){
    this.cancel(full);
    const item=this.locate(full);
    if(!item)return;
    try{this.store(item,files.read(item.root,item.path))}
    catch{this.store(item,null)}
  }
  saved(full){
    this.review.release(full);
    this.remember(full);
  }
  schedule(full,created=false){
    const item=this.locate(full);
    if(!item||this.token.isCancellationRequested)return;
    const prior=this.queue.get(full);
    this.cancel(full);
    if(this.dirty(full))return;
    const fresh=prior?.fresh||(created&&this.ready&&!this.known.has(full));
    // Let streaming writes and atomic replace (delete/create) settle together.
    const timer=setTimeout(()=>{
      this.queue.delete(full);
      this.flush(full,fresh);
    },380);
    this.queue.set(full,{timer,fresh});
  }
  flush(full,fresh){
    const item=this.locate(full);
    if(!item||this.dirty(full)||this.token.isCancellationRequested)return;
    let text,born;
    try{
      text=files.read(item.root,item.path);
      if(fresh)born=fs.lstatSync(full,{throwIfNoEntry:false})?.birthtimeMs;
    }catch{
      this.review.release(full);this.store(item,null);return;
    }
    if(text===null){
      // A deletion we performed has already removed its baseline. Preserve
      // its decision history so the user can still restore a rejected file.
      if(item.before!==undefined){this.review.release(full);this.store(item,null)}
      return;
    }
    if(text===item.before)return;
    const created=item.before===undefined;
    this.store(item,text);
    if(!this.snapshot.base.has(full)){this.review.release(full);return}
    // A first sighting is not sufficient evidence of file creation. Require
    // both a create event after indexing and a newly born regular file.
    if(created&&(!fresh||!born||born<this.started||!text))return;
    const now=Date.now(),reveal=now>=this.revealAfter;
    this.revealAfter=now+1600;
    try{
      this.review.observe({...item,before:item.before??'',after:text,created},reveal)
        .catch(e=>this.report(full,e));
    }catch(e){this.report(full,e)}
  }
  report(full,e){
    if(this.token.isCancellationRequested)return;
    this.review.release(full);
    if(!this.warned||Date.now()-this.warned>10000){
      this.warned=Date.now();
      this.warn(path.basename(full)+' · '+e.message);
    }
  }
  // Some assistants use workspace.applyEdit followed immediately by save().
  // There is no writer id. VS Code can minimize a full-buffer replacement
  // into a few edits. Exclude selections, edits at the caret and undo/redo.
  scripted(v,event){
    const {document:d,contentChanges:changes,reason}=event;
    const base=this.snapshot.base.get(d.uri.fsPath);
    if(!base||reason!==undefined||!changes.length)return false;
    const editors=v.window.visibleTextEditors.filter(ed=>ed.document===d);
    if(!editors.length)return true;
    const first=changes[0];
    const whole=changes.length===1&&first.rangeOffset===0&&first.range.end.line>0&&first.text.includes('\n')&&
      first.rangeLength===base.before.replace(/^\uFEFF/,'').length;
    return editors.every(ed=>ed.selections.every(sel=>sel.isEmpty&&
      (whole||changes.every(c=>c.range.end.line<sel.active.line||c.range.start.line>sel.active.line))));
  }
  watch(v){
    const ws=v.workspace,watcher=ws.createFileSystemWatcher('**/*');
    const local=doc=>doc.uri.scheme==='file';
    const edited=new Set(ws.textDocuments.filter(d=>local(d)&&d.isDirty).map(d=>d.uri.fsPath));
    const candidates=new WeakMap();
    this.subscriptions.push(watcher,
      watcher.onDidChange(uri=>this.schedule(uri.fsPath)),
      watcher.onDidCreate(uri=>this.schedule(uri.fsPath,true)),
      watcher.onDidDelete(uri=>this.schedule(uri.fsPath)),
      ws.onDidChangeTextDocument(event=>{
        const {document:d,contentChanges}=event;
        if(!local(d))return;
        const full=d.uri.fsPath;
        // The dirty flag sometimes changes in a separate, empty event after
        // the text change. Do not depend on event order to recognize a save.
        if(contentChanges.length){
          if(!edited.has(full)&&this.scripted(v,event))
            candidates.set(d,{version:d.version,at:Date.now()});
          else candidates.delete(d);
        }
        if(d.isDirty){edited.add(full);this.cancel(full)}
        else{
          edited.delete(full);
          if(contentChanges.length)this.schedule(full);
        }
      }),
      v.window.onDidChangeTextEditorSelection(({textEditor,kind})=>{
        if(kind===v.TextEditorSelectionChangeKind.Keyboard||kind===v.TextEditorSelectionChangeKind.Mouse)
          candidates.delete(textEditor.document);
      }),
      ws.onWillSaveTextDocument(({document:d,reason})=>{
        if(!local(d))return;
        const candidate=candidates.get(d);
        if(candidate)candidate.immediate=reason===v.TextDocumentSaveReason.Manual&&Date.now()-candidate.at<1200;
      }),
      ws.onDidSaveTextDocument(d=>{
        if(!local(d))return;
        const full=d.uri.fsPath,candidate=candidates.get(d);
        edited.delete(full);candidates.delete(d);
        if(candidate?.immediate&&d.version===candidate.version)this.schedule(full);
        else this.saved(full);
      }),
      ws.onDidCloseTextDocument(d=>{
        candidates.delete(d);
        if(local(d)&&edited.delete(d.uri.fsPath))this.remember(d.uri.fsPath);
      }),
      ws.onDidCreateFiles(e=>e.files.forEach(u=>this.saved(u.fsPath))),
      ws.onDidDeleteFiles(e=>e.files.forEach(u=>this.saved(u.fsPath))),
      ws.onDidRenameFiles(e=>e.files.forEach(({oldUri,newUri})=>{
        this.saved(oldUri.fsPath);this.saved(newUri.fsPath);
      }))
    );
    return this.start(ws.textDocuments.filter(local).map(d=>d.uri.fsPath));
  }
}
module.exports={Automatic};
