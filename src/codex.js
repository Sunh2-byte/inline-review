'use strict';
const v=require('vscode');
const path=require('node:path');
const fs=require('node:fs');
const {sockets,discover,request}=require('./bridge');
const {listen}=require('./inbox');
const {createDraft}=require('./local-draft');
const {randomUUID}=require('node:crypto');
const {target}=require('./files');
const {sourceSlots,sourcePlan,writtenPlan,nextPending,metrics,caption,indentation,previewImage,visible,replacement}=require('./source-preview');
const {minimap}=require('./minimap');
const {reviewHints}=require('./review-hints');
const {Decisions}=require('./decisions');
const scheme='inline-review';
const clean=s=>s.replace(/\r?\n$/,'');
const normalized=text=>text?.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');
function render(f,choices=[]){
  const lines=[],edits=[];
  for(const r of f.rows){
    if(r.same!==undefined){lines.push(clean(r.same));continue}
    const choice=choices[r.index];
    if(choice){
      const text=choice===1?r.next:r.old;
      if(text!==null)lines.push(clean(text));
      continue;
    }
    const line=lines.length;
    const old=r.old===null?null:lines.push(clean(r.old))-1;
    const next=r.next===null?null:lines.push(clean(r.next))-1;
    edits.push({line,old,next,row:r});
  }
  return {text:lines.join('\n'),edits};
}
function install({add,command,localRoots,dirty,info,warn,afterWrite,guardDraft,testing}){
  if(process.platform==='win32'||v.env.remoteName)return;
  const sessions=new Map(),seen=new Set(),docIndex=new Map();
  const reservedPaths=new Set();
  const links=add(new v.EventEmitter());
  const previews=add(new v.EventEmitter());
  const currentView=f=>f.projected??=render(f,f.session.choices[f.id]);
  const status=add(v.window.createStatusBarItem(v.StatusBarAlignment.Left,100));
  status.name='Inline Review · Codex';status.command='inlineReview.codex';
  const apply=add(v.window.createStatusBarItem(v.StatusBarAlignment.Left,99));
  apply.name='Inline Review · 应用选择';
  const stripe=(backgroundColor,overviewRulerColor,extra={})=>add(v.window.createTextEditorDecorationType({
    isWholeLine:true,backgroundColor,overviewRulerColor,overviewRulerLane:v.OverviewRulerLane.Center,...extra
  }));
  const before=stripe('rgba(223,65,65,.23)','#eb6767',{overviewRulerLane:v.OverviewRulerLane.Left,before:{contentText:'− ',color:'#ed8888'}});
  const after=stripe('rgba(79,175,87,.22)','#65ce87',{overviewRulerLane:v.OverviewRulerLane.Right,before:{contentText:'+ ',color:'#83c990'}});
  // VS Code puts the information highlight in the right lane.
  const source=stripe('rgba(224,60,58,.22)','#e76c69',{overviewRulerLane:v.OverviewRulerLane.Left});
  const written=stripe('rgba(77,178,91,.22)','#5bbf79');
  const prior=add(v.window.createTextEditorDecorationType({
    overviewRulerColor:'#e76c69',overviewRulerLane:v.OverviewRulerLane.Left,
    rangeBehavior:v.DecorationRangeBehavior.ClosedClosed
  }));
  const suggestion=add(v.window.createTextEditorDecorationType({
    overviewRulerColor:'#5bbf79',overviewRulerLane:v.OverviewRulerLane.Center,
    rangeBehavior:v.DecorationRangeBehavior.ClosedClosed
  }));
  const keptText=add(v.window.createTextEditorDecorationType({
    color:'transparent',rangeBehavior:v.DecorationRangeBehavior.ClosedClosed
  }));
  const keptGap=add(v.window.createTextEditorDecorationType({}));
  const removed=add(v.window.createTextEditorDecorationType({opacity:'.52',textDecoration:'line-through'}));
  const hints=add(minimap(v));
  const lineHints=add(reviewHints(v));
  const summary=s=>{
    const values=Object.values(s.choices).flat(),count=values.filter(x=>x===1).length;
    const pending=values.filter(x=>!x).length;
    return {count,pending,any:values.length!==pending,label:count?'应用 '+count+' 行':'不写入并结束'};
  };
  const atDoc=doc=>{
    if(doc.uri.scheme===scheme)return docIndex.get(doc.uri.toString());
    if(doc.uri.scheme==='file'){
      for(const s of Array.from(sessions.values()).reverse()){
        const item=s.files.find(f=>f.full===doc.uri.fsPath);
        if(item)return item;
      }
    }
  };
  const sameSource=(doc,f)=>!doc.isDirty&&doc.getText().replace(/\r\n/g,'\n')===f.original;
  const plan=(doc,f)=>f.session.live?writtenPlan(f.rows,doc.lineCount,f.focus,f.session.choices[f.id]):
    sourcePlan(f.view.edits,doc.lineCount,f.focus,f.session.choices[f.id]);
  const lineFor=(doc,f,i)=>f.session.live?(plan(doc,f).locations[i]??0):
    Math.min(f.view.edits[i]?.row.a??0,doc.lineCount-1);
  function refreshHints(){
    const list=[],lines=[],cfg=v.workspace.getConfiguration('inlineReview');
    if(cfg.get('minimapHints',true)){
      for(const doc of v.workspace.textDocuments){
        if(doc.uri.scheme!=='file')continue;
        const f=atDoc(doc);
        if(!f||!f.session.choices[f.id].includes(0)||!sameSource(doc,f)||
           !v.workspace.getConfiguration('editor',doc).get('minimap.enabled',true))continue;
        if(cfg.get('minimapStyle','line')==='line'){
          if(v.window.visibleTextEditors.some(ed=>ed.document===doc&&!isDiff(ed)))
            lines.push({file:f,doc,slots:plan(doc,f).slots});
        }else if(['all','minimap'].includes(v.workspace.getConfiguration('scm',doc).get('diffDecorations','all')))list.push(f);
      }
    }
    hints.sync(list);
    lineHints.sync(lines);
  }
  const hasLens=doc=>v.workspace.getConfiguration('editor',doc).get('codeLens',true);
  const isDiff=ed=>v.window.tabGroups.all.some(g=>g.viewColumn===ed.viewColumn&&g.activeTab?.input instanceof v.TabInputTextDiff);
  const visibleLimit=100;
  function paintWritten(ed,f,was,now){
    const doc=ed.document,m=metrics(v.workspace.getConfiguration('editor',doc));
    const tabSize=Number(ed.options.tabSize)||4;
    const light=[v.ColorThemeKind.Light,v.ColorThemeKind.HighContrastLight].includes(v.window.activeColorTheme.kind);
    const space=hasLens(doc)&&m.space>=9;
    for(const slot of plan(doc,f).slots){
      const {row,line}=slot,host=doc.lineAt(line);
      if(row.next!==null)now.push(host.range);
      if(row.old===null)continue;
      const hoverMessage=new v.MarkdownString().appendText('修改前的内容').appendCodeblock(clean(row.old),doc.languageId);
      const decoration={range:new v.Range(host.range.start,host.range.start),hoverMessage};
      if(space){
        if(f.count<=visibleLimit||ed.visibleRanges.some(r=>line>=r.start.line-8&&line<=r.end.line+8)){
          const indent=indentation(host.text,tabSize);
          const {uri,width,margin}=previewImage(slot,m,{original:true,light,tabSize,indent});
          decoration.renderOptions={before:{contentIconPath:v.Uri.parse(uri),width,margin}};
        }
      }else{
        decoration.range=host.range;
        decoration.renderOptions={after:{contentText:'  − '+visible(row.old,tabSize).slice(0,210),
          backgroundColor:'rgba(200,53,53,.21)',color:light?'#851a17':'#efb2aa'}};
      }
      was.push(decoration);
    }
  }
  function paintSource(editor,f,old,proposed,accepted,extra,deleted){
    const doc=editor.document,cfg=v.workspace.getConfiguration('editor',doc);
    const tabSize=Number(editor.options.tabSize)||4,m=metrics(cfg);
    const light=[v.ColorThemeKind.Light,v.ColorThemeKind.HighContrastLight].includes(v.window.activeColorTheme.kind);
    const space=hasLens(doc)&&m.space>=9&&!isDiff(editor);
    const inView=n=>f.count<=visibleLimit||editor.visibleRanges.some(r=>n>=r.start.line-8&&n<=r.end.line+8);
    const {slots,kept,gaps}=plan(doc,f);
    for(const row of kept){
      const line=doc.lineAt(row.a);
      if(row.next===null){deleted.push(line.range);continue}
      if(line.text===clean(row.next))continue;
      const {start,label,kind}=replacement(line.text,row.next,tabSize);
      const color=kind==='comment'?(light?'#008000':'#6a9955'):kind==='string'?
        (light?'#a31515':'#ce9178'):new v.ThemeColor('editor.foreground');
      const hoverMessage=new v.MarkdownString().appendText('Keep · 尚未写入，右键可重新选择')
        .appendCodeblock(clean(row.next),doc.languageId);
      // A zero-width prefix draws over the hidden original without changing
      // line count, document version, clipboard or automatic save contents.
      const range=new v.Range(row.a,start,row.a,line.text.length);
      accepted.push({range,hoverMessage,renderOptions:{before:{contentText:label,width:'0px',color}}});
    }
    for(const {anchor,rows} of gaps){
      const range=doc.lineAt(anchor).range;
      const hoverMessage=new v.MarkdownString().appendCodeblock(rows.map(r=>clean(r.next)).join('\n'),doc.languageId);
      const row=rows[0];
      const text=visible(row.next,tabSize)+(rows.length>1?'   … (+'+(rows.length-1)+')':'');
      const deco={range:new v.Range(range.start,range.start),hoverMessage};
      if(space&&inView(anchor)){
        const {uri,width,margin}=previewImage({row:{old:null,next:text}},m,{choice:1,light,tabSize,indent:0});
        deco.renderOptions={before:{contentIconPath:v.Uri.parse(uri),width,margin}};
      }else if(!space){
        deco.range=range;deco.renderOptions={after:{contentText:'  '+text}};
      }
      extra.push(deco);
    }
    for(const slot of slots){
      const {line,anchor,row,rows}=slot;
      const hover=new v.MarkdownString().appendText('Codex 草稿 · 未写入');
      if(row.next!==null)hover.appendCodeblock(clean(row.next),doc.languageId);
      if(rows.length>1)hover.appendText('同一位置有 '+rows.length+' 处建议，点箭头逐一查看。');
      const original=row.old!==null?row:rows.find(r=>r.old!==null);
      if(original){
        old.push({range:doc.lineAt(original.a).range,hoverMessage:hover});
      }
      if(row.next===null)continue;
      const host=doc.lineAt(anchor);
      const decoration={range:new v.Range(host.range.start,host.range.start),hoverMessage:hover};
      if(space){
        if(inView(anchor)){
          const indent=indentation(host.text,tabSize);
          const {uri,width,margin}=previewImage(slot,m,{choice:0,light,tabSize,indent});
          decoration.renderOptions={before:{contentIconPath:v.Uri.parse(uri),width,margin}};
        }
      }else{
        decoration.range=doc.lineAt(line).range;
        decoration.renderOptions={after:{contentText:'  + '+caption(row,tabSize).slice(0,240),
          backgroundColor:'rgba(61,168,84,.20)',color:light?'#155b28':'#a6e5ae'}};
      }
      proposed.push(decoration);
    }
  }
  function decorate(editor){
    const doc=editor.document,f=atDoc(doc);
    const red=[],green=[],old=[],proposed=[],accepted=[],extra=[],deleted=[],was=[],now=[];
    if(f&&doc.uri.scheme===scheme&&doc.getText().replace(/\r\n/g,'\n')===currentView(f).text){
      for(const e of currentView(f).edits){
        if(e.old!==null)red.push(doc.lineAt(e.old).range);
        if(e.next!==null)green.push(doc.lineAt(e.next).range);
      }
    }else if(f&&sameSource(doc,f)){
      if(f.session.live){
        if(!isDiff(editor))paintWritten(editor,f,was,now);
      }else paintSource(editor,f,old,proposed,accepted,extra,deleted);
    }
    editor.setDecorations(before,red);editor.setDecorations(after,green);editor.setDecorations(source,old);
    editor.setDecorations(suggestion,proposed);editor.setDecorations(keptText,accepted);
    editor.setDecorations(keptGap,extra);editor.setDecorations(removed,deleted);
    editor.setDecorations(prior,was);editor.setDecorations(written,now);
  }
  const finished=s=>s.local&&Object.values(s.choices).every(list=>list.every(choice=>s.live?!!choice:choice===-1));
  function redraw(){
    v.window.visibleTextEditors.forEach(decorate);links.fire();context();refreshHints();
  }
  const fileById=id=>Array.from(sessions.values()).flatMap(s=>s.files).find(f=>f.id===id);
  const activeFile=()=>{
    const ed=v.window.activeTextEditor;
    for(const s of sessions.values())if(s.panel?.active)return s.files[s.panelIndex];
    return ed&&atDoc(ed.document);
  };
  const canRecoverFile=f=>!!(f?.created&&f.session.live&&f.original===null&&f.history.undo.length&&
    !dirty(f.full)&&!fs.existsSync(f.full));
  const recoverableFiles=()=>[...sessions.values()].flatMap(s=>s.files).filter(canRecoverFile);
  const canRestore=f=>{
    const ed=v.window.activeTextEditor;
    return !!(f&&ed&&ed.document.uri.scheme==='file'&&!f.session.panel?.active&&
      !isDiff(ed)&&atDoc(ed.document)===f&&(sameSource(ed.document,f)||canRecoverFile(f)));
  };
  function context(){
    const f=activeFile();
    const visible=[...sessions.values()].filter(s=>!finished(s)&&(s!==f?.session||summary(s).pending));
    if(visible.length){
      status.text='$(diff) Codex 审阅 · '+visible.reduce((n,s)=>n+s.files.filter(x=>!s.live||s.choices[x.id].includes(0)).length,0)+' 文件';
      status.tooltip='定位到待审文件，逐行选择 Keep / Undo';status.show();
    }else status.hide();
    const restore=canRestore(f);
    const totals=f&&summary(f.session);
    const showApply=!!(f&&!f.session.live&&!f.session.panel?.active&&totals.any&&!finished(f.session));
    v.commands.executeCommand('setContext','inlineReview.hasDraft',!!f&&!finished(f.session));
    v.commands.executeCommand('setContext','inlineReview.hasPending',!!f&&f.session.choices[f.id].includes(0));
    v.commands.executeCommand('setContext','inlineReview.canUndoDecision',restore&&f.history.undo.length>0);
    v.commands.executeCommand('setContext','inlineReview.canRedoDecision',restore&&f.history.redo.length>0);
    v.commands.executeCommand('setContext','inlineReview.canApplyDraft',showApply&&totals.count>0);
    v.commands.executeCommand('setContext','inlineReview.isLocalDraft',!!f?.session.local&&!f.session.live);
    v.commands.executeCommand('setContext','inlineReview.isWritten',!!f?.session.live&&!finished(f.session));
    v.commands.executeCommand('setContext','inlineReview.canRecoverFile',recoverableFiles().length>0);
    v.commands.executeCommand('setContext','inlineReview.hasPanel',!!f?.session.panel?.active);
    v.commands.executeCommand('setContext','inlineReview.inSource',!!f&&v.window.activeTextEditor?.document.uri.scheme==='file');
    if(showApply){
      const s=f.session;
      apply.text='$(check-all) '+totals.label;
      apply.tooltip='仅写入本批 '+s.files.length+' 个文件中选了 Keep 的行，结束本次草稿。';
      apply.command={title:apply.text,command:'inlineReview.codexAction',arguments:[f.id,'apply',-1,s.revision]};
      apply.show();
    }else apply.hide();
  }
  add(v.window.onDidChangeActiveTextEditor(context));
  function sendState(s,msg){
    if(s.panel)s.panel.webview.postMessage(msg);
  }
  function act(s,kind,body){
    if(!enabled()||disposed||!sessions.has(s.address))throw Error('审阅已关闭');
    return s.local?s.local.action(kind,body):request(s.meta,kind,body);
  }
  function fileView(f,index=0){
    if(!f||!sessions.has(f.session.address))return;
    if(f.session.live)return sourceView(f,index);
    const s=f.session;
    s.panelIndex=s.files.indexOf(f);
    const label=path.basename(f.full)+' · 审阅';
    if(s.panel){
      s.panel.title=label;
      s.panel.reveal(v.ViewColumn.Active);
      sendState(s,{kind:'focus',index:s.panelIndex,row:index});context();return;
    }
    const panel=v.window.createWebviewPanel('inlineReview.draft',label,v.ViewColumn.Active,
      {enableScripts:true,localResourceRoots:[],retainContextWhenHidden:true});
    s.panel=panel;
    panel.onDidDispose(()=>{if(s.panel===panel)s.panel=null;context()});
    panel.onDidChangeViewState(context);
    panel.webview.onDidReceiveMessage(async m=>{
      if(s.panel!==panel||!sessions.has(s.address))return;
      try{
        if(m.kind==='init'){
          sendState(s,{kind:'init',shared:true,testing,revision:s.revision,choices:s.choices,data:s.data,
            index:s.panelIndex,row:index,connected:true});return;
        }
        if(m.kind==='ready'){s.ready={lines:m.lines,map:m.map,paint:m.paint,stripes:m.stripes,decided:m.decided};return}
        if(m.kind==='file'){
          if(Number.isInteger(m.index)&&s.files[m.index]){
            s.panelIndex=m.index;panel.title=path.basename(s.files[m.index].full)+' · 审阅';context();
          }
          return;
        }
        if(!['select','apply'].includes(m.kind))return;
        if(s.sending||m.revision!==s.revision){
          sendState(s,{kind:'state',conflict:true,connected:true,revision:s.revision,choices:s.choices});return;
        }
        if(m.kind==='apply'&&isDirty(s)&&summary(s).count)throw Error('编辑器有未保存的修改，已停止写入。');
        s.sending=true;
        try{
          const reply=await act(s,m.kind,{choices:m.choices,revision:m.revision,dirty:isDirty(s)});
          update(s,reply,m.kind==='select'?'edit':undefined);
        }finally{s.sending=false}
      }catch(e){sendState(s,{kind:'error',message:e.message})}
    });
    panel.webview.html=require('./html').html('vscode');
    context();
  }
  function show(f,index=0,automatic=false){
    if(f.session.live)return sourceView(f,index,automatic);
    const view=v.workspace.getConfiguration('inlineReview').get('defaultView','source');
    return view==='file'?fileView(f,index):view==='native'?nativeView(f,index):sourceView(f,index,automatic);
  }
  async function sourceView(f,index=0,automatic=false){
    if(!f||!sessions.has(f.session.address))return;
    // Never promote a source review to a second panel on receipt or conflict.
    // New files have no original editor yet. Only open them on explicit request.
    if(f.created&&!f.session.live)return automatic?false:nativeView(f,index);
    if(!fs.existsSync(f.full)){warn('原文件已移动或删除，已暂停审阅。');return false}
    const doc=await v.workspace.openTextDocument(v.Uri.file(f.full));
    if(f.session.live)await waitForRefresh(doc,f);
    if(!sameSource(doc,f)){warn('编辑器内容与本次修改不一致，已暂停行内审阅。');return false}
    const current=v.window.activeTextEditor;
    const ed=current?.document===doc?current:await v.window.showTextDocument(doc,{preview:false});
    if(!sessions.has(f.session.address)||!sameSource(doc,f))return false;
    f.focus=index;
    const line=lineFor(doc,f,index),range=doc.lineAt(line).range;
    // Don't move the user's caret on delivery. A selection on a review line
    // masks its minimap highlight. Explicit navigation still positions it.
    if(!automatic)ed.selection=new v.Selection(range.start,range.start);
    ed.revealRange(range,v.TextEditorRevealType.InCenterIfOutsideViewport);
    redraw();
  }
  async function waitForRefresh(doc,f){
    // Atomic replacements reach the open editor asynchronously. Never force
    // reload or save the editor: it might have acquired unsaved changes.
    for(let n=0;n<40&&!doc.isClosed&&!doc.isDirty&&f.original!=null&&
        sessions.has(f.session.address)&&!sameSource(doc,f);n++)
      await new Promise(resolve=>setTimeout(resolve,40));
  }
  const currentOrOnly=()=>activeFile()||([...sessions.values()].length===1&&[...sessions.values()][0].files.length===1?[...sessions.values()][0].files[0]:null);
  for(const [name,value] of [['keepCurrent',1],['undoCurrent',-1]]){
    command(name,()=>{
      const f=activeFile();
      if(f?.session.panel?.active)sendState(f.session,{kind:'shortcut',value});
    });
  }
  command('native',async()=>{const f=currentOrOnly();if(f)await nativeView(f);else await pick(nativeView)});
  command('fileView',async()=>{const f=currentOrOnly();if(f)fileView(f);else await pick(fileView)});
  command('sourceView',async()=>{const f=currentOrOnly();if(f)await sourceView(f,f.focus);else await pick(sourceView)});
  command('applyDraft',async()=>{
    const f=activeFile();
    if(f&&!f.session.live&&!f.session.panel?.active&&summary(f.session).count)
      await v.commands.executeCommand('inlineReview.codexAction',f.id,'apply',-1,f.session.revision);
  });
  command('restoreCreated',async()=>{
    // Rejecting the last line of a new file can close its tab. Never bind
    // Ctrl+Z in a different editor just to restore a removed file.
    const options=recoverableFiles().map(f=>({label:f.path,description:f.session.meta.root,f}));
    if(!options.length)return;
    const choice=await v.window.showQuickPick(options,{placeHolder:'选择要恢复并继续审阅的新文件'});
    if(!choice||!canRecoverFile(choice.f))return;
    const f=choice.f;
    await v.commands.executeCommand('inlineReview.codexAction',f.id,'undo',-1,f.session.revision);
    if(f.original!==null)await sourceView(f,f.focus);
  });
  for(const direction of ['undo','redo']){
    command(direction+'Decision',async()=>{
      const f=activeFile();
      if(!canRestore(f)||!f.history[direction].length)return;
      await v.commands.executeCommand('inlineReview.codexAction',f.id,direction,-1,f.session.revision);
    });
  }
  command('chooseLine',async()=>{
    const ed=v.window.activeTextEditor,doc=ed?.document;
    const f=doc?.uri.scheme==='file'&&atDoc(doc);
    if(!f||!sameSource(doc,f))return warn('请先打开与草稿一致的原文件。');
    const s=f.session,rev=s.revision;
    const cursor=ed.selection.active.line;
    const layout=s.live?plan(doc,f).slots:sourceSlots(f.view.edits,doc.lineCount,f.focus);
    if(!layout.length)return;
    const closest=layout.reduce((a,b)=>Math.abs(b.line-cursor)<Math.abs(a.line-cursor)?b:a);
    const {row}=closest;
    const items=[
      {label:'$(check) Keep',description:'保留建议',op:'keep'},
      {label:'$(discard) Undo',description:'保留原文',op:'reject'}
    ];
    if(s.choices[f.id][row.index])items.push({label:'$(refresh) 重新对比这一处',op:'reset'});
    const next=nextPending(s.choices[f.id],row.index);
    if(next>=0&&next!==row.index)items.push({label:'$(arrow-down) 下一处待选',op:'source'});
    const choice=await v.window.showQuickPick(items,{
      title:path.basename(f.full)+' · '+(row.index+1)+' / '+f.count+(s.live?' · 已写入':' · 未写入'),
      placeHolder:caption(row,Number(ed.options.tabSize)||4)
    });
    if(!choice||ed!==v.window.activeTextEditor||!sameSource(doc,f))return;
    const i=choice.op==='source'?next:row.index;
    await v.commands.executeCommand('inlineReview.codexAction',f.id,choice.op,i,rev);
  });
  for(const [name,op] of [['keepDraftFile','keep'],['undoDraftFile','reject']]){
    command(name,async()=>{
      const f=activeFile();if(!f)return;
      await v.commands.executeCommand('inlineReview.codexAction',f.id,op,-1,f.session.revision);
    });
  }
  async function nativeView(f,index=0){
    if(!f||!sessions.has(f.session.address))return;
    if(f.session.live)return sourceView(f,index);
    const doc=await v.workspace.openTextDocument(f.uri);
    const ed=await v.window.showTextDocument(doc,{preview:false,preserveFocus:false});
    const edits=currentView(f).edits;
    const line=edits.find(e=>e.row.index===index)?.line??edits[0]?.line??0;
    const range=doc.lineAt(Math.min(doc.lineCount-1,line)).range;
    ed.selection=new v.Selection(range.start,range.start);
    ed.revealRange(range,v.TextEditorRevealType.InCenter);
    decorate(ed);
    if(!v.workspace.getConfiguration('editor',doc.uri).get('codeLens',true)){
      info('当前已关闭 CodeLens。点击底部 Codex 审阅，或在 Codex 侧栏选择行。');
    }
  }
  async function pick(view=show){
    const list=Array.from(sessions.values()).flatMap(s=>s.files)
      .filter(f=>!f.session.live||f.session.choices[f.id].includes(0))
      .map(f=>({label:path.basename(f.full),description:f.path,f}));
    if(!list.length){info('当前工作区没有待审的 Codex 修改。');return}
    const choice=list.length===1?list[0]:await v.window.showQuickPick(list,{placeHolder:'选择要逐行审阅的文件'});
    if(choice)await view(choice.f,Math.max(0,choice.f.session.choices[choice.f.id].indexOf(0)));
  }
  command('codex',()=>pick());
  command('endWritten',async()=>{
    const f=activeFile();
    if(!f?.session.live)return;
    const s=f.session;
    const answer=await v.window.showWarningMessage('结束这批 '+s.files.length+' 个文件的审阅？保留当前文件内容，清除待审标记和选择历史。',{modal:true},'保留现状并结束');
    if(answer==='保留现状并结束'&&!s.sending)detach(s);
  });
  command('dismissDraft',async()=>{
    const f=currentOrOnly();
    if(!f?.session.local||f.session.live)return info('请先打开要放弃的 VS Code 草稿。');
    const s=f.session,rev=s.revision;
    const choice=await v.window.showWarningMessage('放弃这份草稿中全部 '+s.files.length+' 个文件的建议和选择？不会改动源文件。',{modal:true},'放弃草稿');
    if(choice!=='放弃草稿'||!sessions.has(s.address))return;
    if(s.sending||rev!==s.revision)return warn('选择已更新，请重新核对。');
    detach(s,{kind:'done',choices:s.choices,saved:[],written:0,message:'已放弃草稿。源文件保持原样。'});
  });
  add(v.workspace.registerTextDocumentContentProvider(scheme,{
    onDidChange:previews.event,
    provideTextDocumentContent(uri){
      const f=docIndex.get(uri.toString());
      return f?currentView(f).text:'审阅已结束，请返回原文件。';
    }
  }));
  function lens(doc){
    const f=atDoc(doc);if(!f)return [];
    const s=f.session,virtual=doc.uri.scheme===scheme;
    const out=[];
    const button=(line,title,cmd,args=[])=>out.push(new v.CodeLens(new v.Range(line,0,line,0),{title,command:'inlineReview.'+cmd,arguments:args}));
    const action=(line,title,op,index=-1)=>button(line,title,'codexAction',[f.id,op,index,s.revision]);
    if(!virtual&&!sameSource(doc,f))return out;
    const {any,label}=summary(s);
    const {slots:layout,gaps}=virtual?{slots:[],gaps:[]}:plan(doc,f);
    const choices=s.choices[f.id],first=choices.indexOf(0);
    const fileLabel=(s.live?'$(diff) Codex · 已写入 · ':'$(diff) Codex 草稿 · 未写入 · ')+choices.filter(x=>!x).length+' 待选';
    const reserved=new Set([...layout,...gaps].flatMap(p=>s.live?[p.anchor,p.tools]:[p.anchor]));
    let header=0;
    while(header<doc.lineCount&&reserved.has(header))header++;
    if(first!==-1&&header<doc.lineCount){
      action(header,fileLabel,virtual?'next':'source',Math.max(0,first));
      action(header,'$(discard) Undo File','reject');
      action(header,'$(check) Keep File','keep');
      if(!s.live&&choices.some(Boolean))action(header,'$(refresh) 重选本文件','reset');
      if(!s.live&&any)action(header,'$(check-all) '+label,'apply');
      if(s.files.length>1)button(header,'$(files) 切换文件','codex');
    }
    function controls(line,i,compact){
      const choice=s.choices[f.id][i],suffix=compact?'':' 已选';
      action(line,choice===-1?'$(circle-filled) Undo'+suffix:'$(discard) Undo','reject',i);
      action(line,choice===1?'$(check-all) Keep'+suffix:'$(check) Keep','keep',i);
      const next=nextPending(choices,i);
      if(!compact&&next>=0&&next!==i)action(line,'$(arrow-down) '+(i+1)+'/'+f.count,virtual?'next':'source',next);
      if(!s.live&&!compact&&any)action(line,'$(check-all) '+label,'apply');
    }
    for(const gap of gaps)out.push(new v.CodeLens(new v.Range(gap.anchor,0,gap.anchor,0),{title:'\u200b',command:''}));
    if(virtual){
      for(const e of currentView(f).edits)if(e.line<doc.lineCount)controls(e.line,e.row.index,false);
    }else for(const slot of layout){
      const {anchor,tools,row,rows,compact,page}=slot;
      if(row.next===null&&!s.live)action(tools,'$(diff-removed) 删除此行','source',row.index);
      controls(tools,row.index,compact);
      if(rows.length>1)action(tools,'$(arrow-swap) '+(page+1)+'/'+rows.length,'source',rows[(page+1)%rows.length].index);
      if(!compact&&(s.live?row.old:row.next)!==null){
        // Reserve a lens row for the version that isn't in the source buffer.
        out.push(new v.CodeLens(new v.Range(anchor,0,anchor,0),{title:'\u200b',command:''}));
      }
    }
    return out;
  }
  add(v.languages.registerCodeLensProvider([{scheme},{scheme:'file'}],{
    onDidChangeCodeLenses:links.event,provideCodeLenses:lens
  }));
  const isDirty=s=>s.files.some(f=>dirty(f.full));
  function detach(s,receipt){
    if(!sessions.delete(s.address))return;
    if(s.panel){
      sendState(s,receipt||{kind:'closed',message:'草稿会话已关闭。请查看原文件或重新打开草稿。'});
      s.panel=null;
    }
    const active=v.window.activeTextEditor;
    const current=active&&s.files.find(f=>f.uri.toString()===active.document.uri.toString());
    for(const f of s.files)docIndex.delete(f.uri.toString());
    if(receipt){
      for(const f of s.files)if(receipt.saved?.includes(f.path))afterWrite(f.full);
      info(receipt.message);
    }
    redraw();
    const tabs=v.window.tabGroups.all.flatMap(g=>g.tabs).filter(t=>t.input instanceof v.TabInputText&&s.files.some(f=>f.uri.toString()===t.input.uri.toString()));
    if(tabs.length)v.window.tabGroups.close(tabs,true).then(()=>{
      if(current&&receipt&&fs.existsSync(current.full)&&!v.window.activeTextEditor){
        v.window.showTextDocument(v.Uri.file(current.full),{preview:false,preserveFocus:true});
      }
    },()=>{});
  }
  function update(s,msg,origin){
    if(!sessions.has(s.address))return;
    if(msg.kind==='done'){detach(s,msg);return}
    if(msg.revision>s.revision||msg.conflict){
      const previous=s.choices;
      s.choices=msg.choices;s.revision=msg.revision;
      for(const f of s.files){
        f.history.record(previous[f.id],s.choices[f.id],msg.conflict?undefined:origin);
        if(s.live){
          const updated=normalized(s.local.current.get(f.id));
          if(f.original!==updated){f.original=updated;afterWrite(f.full)}
        }
        f.projected=undefined;
        if(v.workspace.textDocuments.some(doc=>doc.uri.toString()===f.uri.toString()))previews.fire(f.uri);
      }
      sendState(s,msg);redraw();
    }
    if(msg.conflict)warn('另一端的选择已变化，已同步。请核对后再操作。');
  }
  command('codexAction',async(id,op,index,rev)=>{
    const f=fileById(id);
    if(!f){warn('此次审阅已经结束。');return}
    const s=f.session;
    if(op==='source')return sourceView(f,index<0?0:index);
    if(op==='next')return nativeView(f,index<0?0:index);
    if(rev!==s.revision||s.sending){warn('选择已更新，请重新核对。');return}
    const restoring=op==='undo'||op==='redo';
    if((!restoring&&!['keep','reject','reset','apply'].includes(op))||!Number.isInteger(index)||index< -1||index>=f.count)return;
    const choices=Object.fromEntries(Object.entries(s.choices).map(([k,a])=>[k,a.slice()]));
    const applying=op==='apply';
    const recover=op==='undo'&&canRecoverFile(f);
    if(s.live){
      if(applying||op==='reset')return;
      if(reservedPaths.has(f.full))return warn('此文件正在接收新修改。');
      const doc=v.workspace.textDocuments.find(d=>d.uri.scheme==='file'&&d.uri.fsPath===f.full);
      if(!recover&&doc&&!sameSource(doc,f))return warn('文件正在更新或已有手动编辑，请核对当前内容后再操作。');
    }
    let step;
    if(restoring){
      if((!recover&&!canRestore(f))||!(step=f.history.prepare(choices[id],op)))return;
      choices[id]=step.values;
    }else if(!applying){
      const list=choices[id],value=op==='reset'?0:op==='keep'?1:-1;
      if(s.live){
        // File actions never change an earlier explicit decision.
        if(index===-1){
          if(!list.includes(0))return;
          for(let i=0;i<list.length;i++)if(!list[i])list[i]=value;
        }else if(!list[index])list[index]=value;
        else return;
      }else if(index===-1)list.fill(list.every(x=>x===value)?0:value);
      else list[index]=list[index]===value?0:value;
    }else{
      if(!summary(s).any)return;
      if(isDirty(s)&&summary(s).count)throw Error('编辑器有未保存的修改，已停止写入。');
    }
    s.sending=true;
    try{
      const msg=await act(s,applying?'apply':'select',{revision:rev,choices,dirty:isDirty(s)});
      if(step&&!msg.conflict)f.focus=step.index;
      update(s,msg,restoring?op:'edit');
      if(s.live&&activeFile()===f&&v.window.activeTextEditor)
        await waitForRefresh(v.window.activeTextEditor.document,f);
      if(step&&!msg.conflict&&canRestore(f)){
        const ed=v.window.activeTextEditor;
        const line=lineFor(ed.document,f,step.index);
        ed.revealRange(ed.document.lineAt(line).range,v.TextEditorRevealType.InCenterIfOutsideViewport);
      }
    }finally{s.sending=false}
  });
  let disposed=false,scanning=false,inbox;
  const enabled=()=>v.workspace.isTrusted&&v.workspace.getConfiguration('inlineReview').get('showCodexDrafts',true);
  async function attach(address,roots){
    const meta=await discover(address,roots);
    if(!meta||disposed||!enabled())return;
    const msg=await request(meta,'init');
    if(disposed||msg.kind!=='init'||msg.data.files.length!==meta.paths.length)return;
    await present(address,meta,msg);
  }
  async function receive(root,draft,waitForWrite){
    if(disposed||!enabled())throw Error('当前工作区未启用审阅');
    const local=createDraft(root,draft,guardDraft,!!waitForWrite);
    const previous=[...sessions.values()].filter(s=>s.files.some(f=>local.fullPaths.includes(f.full)));
    if(local.fullPaths.some(p=>reservedPaths.has(p))||previous.some(s=>!finished(s)||s.sending))
      throw Error('此文件已有待审草稿，请先处理现有草稿。');
    if([...sessions.values()].filter(s=>s.local&&!finished(s)).length>=8)throw Error('请先处理之前的审阅');
    local.fullPaths.forEach(p=>reservedPaths.add(p));
    try{
      if(waitForWrite){
        const created=await waitForWrite();
        local.confirmWritten(created);
        local.fullPaths.forEach(afterWrite);
      }
      for(const s of previous)detach(s);
      const archived=[...sessions.values()].find(s=>finished(s)&&!s.sending);
      if(archived&&[...sessions.values()].filter(s=>s.local).length>=8)detach(archived);
      const meta={root,paths:local.paths};
      const preview=await present('ide:'+randomUUID(),meta,{...local.initial,data:local.data},local);
      return {files:local.paths.length,changes:local.data.files.reduce((n,f)=>n+f.count,0),preview};
    }finally{local.fullPaths.forEach(p=>reservedPaths.delete(p))}
  }
  async function present(address,meta,msg,local){
    const s={address,meta,local,live:!!local?.live,revision:msg.revision,choices:msg.choices,errors:0,data:msg.data};
    s.files=msg.data.files.map((item,i)=>{
      if(item.path!==meta.paths[i]||!(/^[a-f0-9-]{36}$/.test(item.id)))throw Error('无效的草稿');
      const full=target(meta.root,item.path);
      const uri=v.Uri.from({scheme,path:'/Codex/'+item.id+'/预览 · '+path.basename(full)});
      const original=normalized(s.live?local.current.get(item.id):item.rows.map(r=>r.same??r.old??'').join(''));
      return {id:item.id,path:item.path,full,original,uri,created:item.created,focus:0,history:new Decisions(),rows:item.rows,view:render(item),count:item.count,session:s};
    });
    if(!enabled()||disposed)throw Error('工作区已关闭');
    sessions.set(address,s);
    for(const f of s.files)docIndex.set(f.uri.toString(),f);
    redraw();
    const ed=v.window.activeTextEditor;
    const match=s.files.find(f=>ed?.document.uri.scheme==='file'&&ed.document.uri.fsPath===f.full);
    if((!ed||match||ed.document.uri.scheme===scheme||(!ed.document.isDirty&&ed.document.uri.scheme==='file'))&&!isDirty(s)){
      try{return (await show(match||s.files[0],0,true))!==false}
      catch(e){warn('已接收，请点击「Codex 审阅」重新打开。'+e.message)}
    }
    return false;
  }
  async function scan(){
    if(disposed||scanning||!enabled())return;
    const roots=localRoots().map(f=>f.uri.fsPath);
    if(!roots.length)return;
    scanning=true;
    try{
      if(!inbox)inbox=listen(roots,receive,undefined,true);
      inbox.scan();
      const current=new Set(sockets());
      for(const addr of seen)if(!current.has(addr))seen.delete(addr);
      for(const address of current){
        if(seen.has(address)||sessions.has(address))continue;
        try{await attach(address,roots);seen.add(address)}
        catch(e){if(!['ECONNREFUSED','ENOENT'].includes(e.code))console.warn('Inline Review',e.message)}
      }
    }catch(e){console.warn('Inline Review',e.message)}
    finally{scanning=false}
  }
  async function poll(s){
    if(s.local||s.sending||s.polling||disposed)return;
    s.polling=true;
    try{
      const msg=await request(s.meta,'state',{dirty:isDirty(s)});
      s.errors=0;
      if(!s.sending&&!disposed)update(s,msg);
    }catch{
      if(++s.errors>=3||Date.now()>=s.meta.expires){detach(s);info('Codex 草稿会话已关闭。')}
    }finally{s.polling=false}
  }
  add(v.window.onDidChangeVisibleTextEditors(editors=>{editors.forEach(decorate);refreshHints()}));
  add(v.workspace.onDidCloseTextDocument(doc=>{if(doc.uri.scheme==='file'&&atDoc(doc))refreshHints()}));
  add(v.window.onDidChangeTextEditorVisibleRanges(({textEditor:ed})=>{
    if(ed.document.uri.scheme==='file'&&atDoc(ed.document)?.count>visibleLimit)decorate(ed);
  }));
  add(v.window.onDidChangeActiveColorTheme(redraw));
  add(v.window.onDidChangeTextEditorOptions(({textEditor:ed})=>{if(atDoc(ed.document))decorate(ed)}));
  add(v.workspace.onDidChangeTextDocument(e=>{
    if(e.document.uri.scheme===scheme){v.window.visibleTextEditors.filter(ed=>ed.document===e.document).forEach(decorate);links.fire();return}
    if(e.document.uri.scheme!=='file')return;
    const item=atDoc(e.document);
    if(item){
      if(e.contentChanges.length&&!canRecoverFile(item)&&(!item.session.live||!sameSource(e.document,item)))item.history.clear();
      redraw();poll(item.session);
    }
  }));
  const reset=()=>{inbox?.close();inbox=undefined;for(const s of sessions.values())detach(s);seen.clear();scan()};
  add(v.workspace.onDidChangeWorkspaceFolders(reset));
  add(v.workspace.onDidChangeConfiguration(e=>{
    if(e.affectsConfiguration('inlineReview.showCodexDrafts'))reset();
    else if(sessions.size&&(e.affectsConfiguration('editor')||e.affectsConfiguration('inlineReview.minimapHints')||e.affectsConfiguration('inlineReview.minimapStyle')||e.affectsConfiguration('scm.diffDecorations')))redraw();
  }));
  add(v.window.onDidChangeWindowState(e=>{if(e.focused)scan()}));
  const discoverTimer=setInterval(scan,1700);
  const stateTimer=setInterval(()=>{for(const s of sessions.values())poll(s)},700);
  add({dispose:()=>{disposed=true;inbox?.close();clearInterval(discoverTimer);clearInterval(stateTimer);sessions.clear();docIndex.clear()}});
  scan();
  return {count:()=>sessions.size,ready:()=>[...sessions.values()][0]?.ready,receive};
}
module.exports={install,render};
