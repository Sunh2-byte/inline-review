'use strict';
const v=require('vscode');
const fs=require('node:fs');
const path=require('node:path');
const files=require('./files');
const {Tracker}=require('./live');
const {payload}=require('./core');
const {html}=require('./html');
const {sample}=require('./demo');

function activate(ctx){
  const add=d=>{ctx.subscriptions.push(d);return d};
  const info=s=>v.window.showInformationMessage('Inline Review · '+s);
  const warn=s=>v.window.showWarningMessage('Inline Review · '+s);
  const command=(id,fn)=>add(v.commands.registerCommand('inlineReview.'+id,async(...args)=>{
    try{return await fn(...args)}catch(e){warn(e.message)}
  }));
  const status=add(v.window.createStatusBarItem(v.StatusBarAlignment.Left,34));
  status.name='Inline Review';
  const dirty=full=>v.workspace.textDocuments.some(d=>d.uri.scheme==='file'&&d.uri.fsPath===full&&d.isDirty);
  const guard=it=>{
    if(dirty(files.target(it.root,it.path)))throw Error('编辑器有未保存的修改，已停止写入 '+it.path);
  };
  const changed=add(new v.EventEmitter());
  const green=add(v.window.createTextEditorDecorationType({
    isWholeLine:true,backgroundColor:'rgba(59,164,102,.20)',overviewRulerColor:'#5eaf78',
    overviewRulerLane:v.OverviewRulerLane.Left
  }));
  const red=add(v.window.createTextEditorDecorationType({}));
  let tracker=null,busy=false,watcher=null;
  const timers=new Map();
  const localRoots=()=>v.workspace.workspaceFolders?.filter(f=>f.uri.scheme==='file')||[];
  require('./compose').registerComposer({v,add,command,localRoots,info,warn});
  function itemFor(doc){
    if(doc.isDirty||doc.uri.scheme!=='file')return;
    const it=tracker?.pending.get(doc.uri.fsPath);
    if(!it)return;
    const text=doc.getText();
    if(text===it.after||('\uFEFF'+text)===it.after)return it;
  }
  function decorate(editor){
    const doc=editor.document, it=itemFor(doc), added=[], removed=[];
    const lines=new Set();
    for(const row of it?.diff.edits.slice(0,300)||[]){
      const line=Math.min(row.b,doc.lineCount-1);
      const range=doc.lineAt(line).range;
      if(row.next!==null)added.push(range);
      if(row.old!==null&&!lines.has(line)){
        lines.add(line);
        const old=row.old.replace(/\r?\n$/,'').trim().slice(0,110);
        const hover=new v.MarkdownString().appendCodeblock(row.old,doc.languageId);
        removed.push({range:new v.Range(range.end,range.end),hoverMessage:hover,renderOptions:{
          after:{contentText:'  − '+(old||'空行')+(old.length===110?'…':'')+'  ',margin:'0 0 0 2em',
            color:new v.ThemeColor('editor.foreground'),backgroundColor:'rgba(234,77,73,.24)',textDecoration:'line-through'}
        }});
      }
    }
    editor.setDecorations(green,added);editor.setDecorations(red,removed);
  }
  function redraw(){
    const count=tracker?.pending.size||0;
    status.text=busy?'$(sync~spin) 正在记录':!tracker?'$(history) 记录外部改动':count?'$(diff) 待审 '+count:'$(check) 审阅中';
    status.command=busy?undefined:tracker?'inlineReview.open':'inlineReview.start';
    status.tooltip=!tracker?'记录外部工具的新修改。Codex 直接审阅请右键选「用 Codex 修改并审阅」。':'Inline Review · '+tracker.base.size+' 个文件已记录，点击查看变化';
    if(localRoots().length)status.show();else status.hide();
    changed.fire();
    v.window.visibleTextEditors.forEach(decorate);
  }
  function schedule(uri){
    const full=uri.fsPath,t=tracker;
    if(!t?.base.has(full))return;
    clearTimeout(timers.get(full));
    timers.set(full,setTimeout(()=>{
      timers.delete(full);
      if(t!==tracker||dirty(full))return;
      const last=t.pending.get(full);
      try{t.refresh(full)}catch(e){warn(path.basename(full)+' · '+e.message)}
      if(last!==t.pending.get(full))redraw();
    },230));
  }
  function stop(){
    for(const timer of timers.values())clearTimeout(timer);
    timers.clear();watcher?.dispose();watcher=null;tracker=null;redraw();
  }
  command('start',async()=>{
    if(busy||tracker){info('已在审阅，请先停止当前会话再重新记录。');return}
    const roots=localRoots().map(f=>f.uri.fsPath);
    if(!roots.length)throw Error('请先打开本地项目文件夹');
    if(roots.some(r=>fs.realpathSync(r)!==r||r===path.parse(r).root))throw Error('请使用项目的实际目录');
    busy=true;redraw();
    try{
      const t=new Tracker();
      const n=await v.window.withProgress({location:v.ProgressLocation.Notification,title:'Inline Review · 正在记录当前文本',cancellable:true},
        (_,token)=>t.capture(roots,dirty,token));
      if(!n)throw Error('未找到可审阅的本地源文件');
      tracker=t;
      watcher=v.workspace.createFileSystemWatcher('**/*');
      watcher.onDidChange(schedule);watcher.onDidCreate(schedule);watcher.onDidDelete(schedule);
      info('已记录 '+n+' 个文件'+(t.skipped?'，跳过 '+t.skipped+' 个不可用项目':'')+'。现在可以让外部工具改代码了。');
      return n;
    }finally{busy=false;redraw()}
  });
  command('stop',async()=>{
    if(!tracker)return;
    if(tracker.pending.size&&await v.window.showWarningMessage('结束本次审阅会清空待选记录。磁盘文件保持现状。',{modal:true},'结束审阅')!=='结束审阅')return;
    stop();
  });
  add({dispose(){watcher?.dispose();for(const timer of timers.values())clearTimeout(timer)}});
  add(v.workspace.onDidChangeTextDocument(e=>{
    const doc=e.document,full=doc.uri.fsPath;
    if(doc.uri.scheme!=='file'||!tracker?.base.has(full))return;
    if(doc.isDirty){
      if(tracker.pause(full)){redraw();warn('你正在编辑 '+path.basename(full)+'，该文件已暂停审阅，保存后以新内容为准。')}
    }else{schedule(doc.uri);if(tracker.pending.has(full))redraw()}
  }));
  add(v.workspace.onDidSaveTextDocument(d=>{if(d.uri.scheme==='file')schedule(d.uri)}));
  add(v.workspace.onDidCloseTextDocument(d=>{if(d.uri.scheme==='file'&&tracker?.paused.has(d.uri.fsPath))schedule(d.uri)}));
  add(v.workspace.onDidChangeWorkspaceFolders(()=>{if(tracker){stop();info('工作区已变化，审阅已停止。磁盘文件保持现状。')}else redraw()}));
  add(v.window.onDidChangeVisibleTextEditors(editors=>editors.forEach(decorate)));

  function panel(mode,items=[]){
    const initial=tracker;
    const data=mode==='demo'?sample():payload(items,mode);
    if(mode==='live'&&localRoots().length>1)data.files.forEach((f,i)=>{f.path=path.basename(items[i].root)+'/'+f.path});
    const p=v.window.createWebviewPanel('inlineReview','Inline Review',v.ViewColumn.Active,{
      enableScripts:true,localResourceRoots:[],retainContextWhenHidden:true
    });
    let done=false;
    const channel=p.webview.onDidReceiveMessage(m=>{
      if(m?.kind==='init'){p.webview.postMessage({kind:'init',data});return}
      if(done||m?.kind!=='apply'||mode==='demo')return;
      try{
        if(mode==='live'&&(!tracker||initial!==tracker))throw Error('审阅会话已结束，请重新打开');
        const saved=mode==='live'?tracker.apply(items,m.choices,guard):files.applyProposals(items,m.choices,guard);
        if(mode==='proposal'&&tracker){
          for(const it of items)if(saved.includes(it.path)){
            const full=files.target(it.root,it.path);
            tracker.pause(full);tracker.refresh(full);
          }
        }
        done=true;
        const msg=mode==='live'?'已处理选择，还原了 '+saved.length+' 个文件中的选定行。':'已写入 '+saved.length+' 个文件。';
        p.webview.postMessage({kind:'done',written:saved.length,message:msg+'未暂存或提交。'});
      }catch(e){p.webview.postMessage({kind:'error',message:e.message})}
      finally{redraw()}
    });
    p.onDidDispose(()=>channel.dispose());
    p.webview.html=html('vscode');
  }
  command('demo',()=>panel('demo'));
  command('proposal',async()=>{
    const roots=localRoots();
    if(!roots.length)throw Error('请先打开本地项目');
    const folder=roots.length===1?roots[0]:await v.window.showWorkspaceFolderPick({placeHolder:'选择草稿相对的工作区根目录'});
    if(!folder||folder.uri.scheme!=='file')return;
    const [uri]=await v.window.showOpenDialog({title:'选择 Inline Review 草稿',filters:{'JSON 草稿':['json']},canSelectMany:false})||[];
    if(uri?.scheme!=='file')return;
    const stat=fs.lstatSync(uri.fsPath);
    if(!stat.isFile()||stat.size>24*1024*1024)throw Error('请选择不超过 24 MiB 的 JSON 草稿');
    const draft=JSON.parse(fs.readFileSync(uri.fsPath,'utf8'));
    if(codex&&v.workspace.getConfiguration('inlineReview').get('showCodexDrafts',true)){
      const result=await codex.receive(folder.uri.fsPath,draft);
      if(!result.preview)info('已接收草稿，请点击底部「Codex 草稿」查看。');
      return;
    }
    const items=files.load(folder.uri.fsPath,draft);
    items.forEach(guard);
    if(items.some(it=>tracker?.pending.has(files.target(it.root,it.path))))throw Error('请先处理同一文件待审的外部修改');
    panel('proposal',items);
  });
  command('open',async()=>{
    if(!tracker){info('点击状态栏「开始审阅」后记录新变化，或用 Preview Draft 打开草稿。');return}
    if(!tracker.pending.size){
      if(await v.window.showInformationMessage('暂无新修改。正在记录 '+tracker.base.size+' 个文件。','停止审阅')==='停止审阅')await v.commands.executeCommand('inlineReview.stop');
      return;
    }
    panel('live',Array.from(tracker.pending.values()));
  });
  command('goto',async()=>{
    if(!tracker?.pending.size){info('暂无待审文件。');return}
    const list=Array.from(tracker.pending.values(),it=>({label:path.basename(it.path),description:v.workspace.asRelativePath(it.full),it}));
    const choice=list.length===1?list[0]:await v.window.showQuickPick(list);
    if(choice){
      const doc=await v.workspace.openTextDocument(v.Uri.file(choice.it.full));
      const pos=new v.Position(Math.min(choice.it.diff.edits[0].b,doc.lineCount-1),0);
      await v.window.showTextDocument(doc,{selection:new v.Range(pos,pos)});
    }
  });
  command('decide',(id,index,val)=>{
    const it=Array.from(tracker?.pending.values()||[]).find(i=>i.id===id);
    if(!it)throw Error('差异已更新，请重新选择');
    if(![1,-1].includes(val)||!Number.isInteger(index)||index< -1||index>=it.diff.edits.length)return;
    const choices=it.diff.edits.map((_,i)=>index===-1||index===i?val:0);
    try{tracker.apply([it],{[it.id]:choices},guard)}finally{redraw()}
  });
  add(v.languages.registerCodeLensProvider({scheme:'file'},{
    onDidChangeCodeLenses:changed.event,
    provideCodeLenses(doc){
      const it=itemFor(doc);if(!it)return [];
      const out=[];
      const button=(line,title,command,args)=>out.push(new v.CodeLens(new v.Range(line,0,line,0),{title,command,arguments:args}));
      button(0,'$(diff) 逐行审阅 · '+it.diff.edits.length,'inlineReview.open',[]);
      button(0,'$(discard) Undo File','inlineReview.decide',[it.id,-1,-1]);
      button(0,'$(check) Keep File','inlineReview.decide',[it.id,-1,1]);
      const seen=new Set();
      for(const row of it.diff.edits.slice(0,300)){
        const line=Math.min(row.b,doc.lineCount-1);
        if(seen.has(line))continue;
        seen.add(line);
        if(row.next===null)button(line,'$(diff-removed) 删除行 '+(row.a+1)+' · 查看原文','inlineReview.open',[]);
        button(line,'$(discard) Undo','inlineReview.decide',[it.id,row.index,-1]);
        button(line,'$(check) Keep','inlineReview.decide',[it.id,row.index,1]);
      }
      return out;
    }
  }));
  const codex=require('./codex').install({add,command,localRoots,dirty,info,warn,
    testing:ctx.extensionMode===v.ExtensionMode.Test,
    guardDraft(it){
      guard(it);
      if(tracker?.pending.has(files.target(it.root,it.path)))throw Error('请先处理同一文件待审的外部修改');
    },
    afterWrite(full){
    if(!tracker?.base.has(full)||tracker.pending.has(full))return;
    tracker.pause(full);tracker.refresh(full);redraw();
  }});
  redraw();
  return {pending:()=>tracker?.pending.size||0,codex:()=>codex?.count()||0,ready:()=>codex?.ready()};
}
module.exports={activate};
