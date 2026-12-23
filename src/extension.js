'use strict';
const v=require('vscode');
const fs=require('node:fs');
const path=require('node:path');
const files=require('./files');
const {Tracker}=require('./live');
const {Automatic}=require('./automatic');
const {payload}=require('./core');
const {html}=require('./html');
const {sample}=require('./demo');
const {writtenPlan,placeBlockActions}=require('./source-preview');
const {footerHints}=require('./review-hints');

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
  let tracker=null,busy=false,watcher=null,automatic=null,paused=false;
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
  function trackedLayout(doc,it){
    const {blocks,locations}=writtenPlan(it.diff.rows,doc.lineCount,0,[]);
    return {blocks:placeBlockActions(blocks,doc.lineCount,[]),locations};
  }
  function decorate(editor){
    const doc=editor.document, it=itemFor(doc), added=[], removed=[];
    if(it){
      const {blocks,locations}=trackedLayout(doc,it);
      for(const block of blocks.slice(0,300)){
        for(const row of block.rows){
          if(row.next!==null)added.push(doc.lineAt(locations[row.index]).range);
        }
        const originals=block.rows.filter(row=>row.old!==null).map(row=>row.old);
        if(!originals.length)continue;
        const range=doc.lineAt(block.line).range;
        const label=originals.length===1?originals[0].trim().slice(0,110):originals.length+' 行原文 · 悬停查看';
        const hover=new v.MarkdownString().appendCodeblock(originals.join(''),doc.languageId);
        removed.push({range:new v.Range(range.end,range.end),hoverMessage:hover,renderOptions:{
          after:{contentText:'  − '+(label||'空行')+'  ',margin:'0 0 0 2em',
            color:new v.ThemeColor('editor.foreground'),backgroundColor:'rgba(234,77,73,.24)',textDecoration:'line-through'}
        }});
      }
    }
    editor.setDecorations(green,added);editor.setDecorations(red,removed);
  }
  function redraw(){
    const count=tracker?.pending.size||0;
    status.text=automatic?(automatic.ready?'$(eye) 自动审阅':'$(sync~spin) 正在记录'):
      busy?'$(sync~spin) 正在记录':!tracker?'$(history) 记录外部改动':count?'$(diff) 待审 '+count:'$(check) 审阅中';
    status.command=busy?undefined:tracker||automatic?'inlineReview.open':'inlineReview.start';
    status.tooltip=automatic?'Inline Review · 监听当前工作区的外部写入。点击查看待审文件或暂停。':
      !tracker?'从现在开始记录外部工具的新修改。':'Inline Review · '+tracker.base.size+' 个文件已记录，点击查看变化';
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
  function stopAutomatic(){
    automatic?.dispose();automatic=null;redraw();
  }
  function startAutomatic(){
    if(!codex||busy||tracker||automatic||paused||!v.workspace.isTrusted||
        !v.workspace.getConfiguration('inlineReview').get('autoReview',true))return;
    const listener=new Automatic({roots:localRoots().map(f=>f.uri.fsPath),dirty,review:codex,refresh:redraw,warn});
    if(!listener.roots.length)return;
    automatic=listener;redraw();
    return listener.watch(v).catch(e=>{
      if(automatic!==listener)return;
      stopAutomatic();warn('自动审阅未启动。'+e.message);
    });
  }
  command('start',async()=>{
    if(automatic)return automatic.snapshot.base.size;
    paused=false;
    const started=startAutomatic();
    if(started)return started;
    if(codex?.automatic())throw Error('请先处理待审的自动修改。');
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
    if(automatic){
      paused=true;stopAutomatic();
      info('本窗口已暂停自动审阅，保留现有选择。运行「开始审阅外部修改」可继续。');
      return;
    }
    if(!tracker)return;
    if(tracker.pending.size&&await v.window.showWarningMessage('结束本次审阅会清空待选记录。磁盘文件保持现状。',{modal:true},'结束审阅')!=='结束审阅')return;
    stop();startAutomatic();
  });
  add({dispose(){automatic?.dispose();watcher?.dispose();for(const timer of timers.values())clearTimeout(timer)}});
  add(v.workspace.onDidChangeTextDocument(e=>{
    const doc=e.document,full=doc.uri.fsPath;
    if(doc.uri.scheme!=='file'||!tracker?.base.has(full))return;
    if(doc.isDirty){
      if(tracker.pause(full)){redraw();warn('你正在编辑 '+path.basename(full)+'，该文件已暂停审阅，保存后以新内容为准。')}
    }else{schedule(doc.uri);if(tracker.pending.has(full))redraw()}
  }));
  add(v.workspace.onDidSaveTextDocument(d=>{if(d.uri.scheme==='file')schedule(d.uri)}));
  add(v.workspace.onDidCloseTextDocument(d=>{if(d.uri.scheme==='file'&&tracker?.paused.has(d.uri.fsPath))schedule(d.uri)}));
  add(v.workspace.onDidChangeWorkspaceFolders(()=>{
    if(tracker){stop();info('工作区已变化，审阅已停止。磁盘文件保持现状。')}
    stopAutomatic();startAutomatic();
  }));
  add(v.workspace.onDidChangeConfiguration(e=>{
    if(!e.affectsConfiguration('inlineReview.autoReview'))return;
    paused=false;stopAutomatic();startAutomatic();
  }));
  add(v.workspace.onDidGrantWorkspaceTrust(()=>startAutomatic()));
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
        if(mode==='proposal'&&automatic)for(const it of items){
          if(saved.includes(it.path))automatic.saved(files.target(it.root,it.path));
        }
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
    if(codex?.pending())return v.commands.executeCommand('inlineReview.codex');
    if(automatic){
      if(await v.window.showInformationMessage('自动审阅已开启，已记录 '+automatic.snapshot.base.size+' 个文件。暂无待审修改。','暂停自动审阅')==='暂停自动审阅')await v.commands.executeCommand('inlineReview.stop');
      return;
    }
    if(!tracker){info('点击状态栏「记录外部改动」后记录新变化，或用 Preview Draft 打开草稿。');return}
    if(!tracker.pending.size){
      if(await v.window.showInformationMessage('暂无新修改。正在记录 '+tracker.base.size+' 个文件。','停止审阅')==='停止审阅')await v.commands.executeCommand('inlineReview.stop');
      return;
    }
    panel('live',Array.from(tracker.pending.values()));
  });
  command('goto',async()=>{
    if(codex?.pending())return v.commands.executeCommand('inlineReview.codex');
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
    const group=it.diff.edits[index]?.group;
    const choices=it.diff.edits.map(row=>index===-1||row.group===group?val:0);
    try{tracker.apply([it],{[it.id]:choices},guard)}finally{redraw()}
  });
  add(v.languages.registerCodeLensProvider({scheme:'file'},{
    onDidChangeCodeLenses:changed.event,
    provideCodeLenses(doc){
      const it=itemFor(doc);if(!it)return [];
      const out=[];
      const button=(line,title,command,args)=>out.push(new v.CodeLens(new v.Range(line,0,line,0),{title,command,arguments:args}));
      const {blocks}=trackedLayout(doc,it);
      button(0,'$(diff) 待审 · '+blocks.length+' 段','inlineReview.open',[]);
      button(0,'$(discard) Undo File','inlineReview.decide',[it.id,-1,-1]);
      button(0,'$(check) Keep File','inlineReview.decide',[it.id,-1,1]);
      for(const {tools:line,row,inline} of blocks.slice(0,300)){
        if(inline)continue;
        button(line,'$(discard) Undo','inlineReview.decide',[it.id,row.index,-1]);
        button(line,'$(check) Keep','inlineReview.decide',[it.id,row.index,1]);
      }
      return out;
    }
  }));
  add(v.languages.registerInlayHintsProvider({scheme:'file'},{
    onDidChangeInlayHints:changed.event,
    provideInlayHints(doc,range){
      const it=itemFor(doc);
      if(!it)return [];
      return footerHints(v,doc,range,trackedLayout(doc,it).blocks,({row})=>[
        {title:'Undo',command:'inlineReview.decide',arguments:[it.id,row.index,-1]},
        {title:'Keep',command:'inlineReview.decide',arguments:[it.id,row.index,1]}
      ]);
    }
  }));
  const codex=require('./codex').install({add,command,localRoots,dirty,info,warn,
    testing:ctx.extensionMode===v.ExtensionMode.Test,
    guardDraft(it){
      guard(it);
      if(tracker?.pending.has(files.target(it.root,it.path)))throw Error('请先处理同一文件待审的外部修改');
    },
    afterWrite(full){
      automatic?.remember(full);
      if(!tracker?.base.has(full)||tracker.pending.has(full))return;
      tracker.pause(full);tracker.refresh(full);redraw();
    }});
  redraw();startAutomatic();
  return {pending:()=>tracker?.pending.size||0,codex:()=>codex?.count()||0,ready:()=>codex?.ready(),
    automatic:()=>automatic?.ready?codex.automatic():undefined};
}
module.exports={activate};
