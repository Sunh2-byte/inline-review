'use strict';
const v=require('vscode');
const path=require('node:path');
const fs=require('node:fs');
const {sockets,discover,request}=require('./bridge');
const {listen}=require('./inbox');
const {createDraft,observeWrite}=require('./local-draft');
const {changeBlocks,merge,MAX}=require('./core');
const {randomUUID}=require('node:crypto');
const {target}=require('./files');
const {sourceSlots,sourcePlan,writtenPlan,blockSlots,placeBlockActions,metrics,caption,previewImage,visible,replacement}=require('./source-preview');
const {minimap}=require('./minimap');
const {reviewHints,footerHints}=require('./review-hints');
const {Decisions}=require('./decisions');
const scheme='inline-review';
const writtenQuery='written';
const clean=s=>s.replace(/\r?\n$/,'');
const normalized=text=>text?.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');
function render(f,choices=[],footer=false){
  const lines=[],edits=[];
  let pending=[];
  function flush(){
    for(const edit of pending)if(edit.row.old!==null)edit.old=lines.push(clean(edit.row.old))-1;
    for(const edit of pending)if(edit.row.next!==null)edit.next=lines.push(clean(edit.row.next))-1;
    for(const edit of pending){
      edit.line=Math.min(edit.old??Infinity,edit.next??Infinity);
      edits.push(edit);
    }
    pending=[];
  }
  for(const r of f.rows){
    const choice=choices[r.index];
    if(r.same!==undefined||choice){
      if(pending.length)flush();
      const text=r.same??(choice===1?r.next:r.old);
      if(text!==null)lines.push(clean(text));
    }else{
      pending.push({old:null,next:null,row:r});
    }
  }
  if(pending.length)flush();
  // A virtual trailing line keeps the last block's buttons below the code.
  // This line exists only in the review document.
  return {text:lines.join('\n')+(footer&&edits.length?'\n':''),edits};
}
function install({add,command,localRoots,dirty,info,warn,afterWrite,guardDraft,testing}){
  if(process.platform==='win32'||v.env.remoteName)return;
  const sessions=new Map(),seen=new Set(),docIndex=new Map();
  const reservedPaths=new Set();
  const links=add(new v.EventEmitter());
  const previews=add(new v.EventEmitter());
  const currentView=f=>f.projected??=render(f,f.session.choices[f.id],f.session.live);
  const hasPending=f=>f.session.choices[f.id].includes(0);
  const wantsFull=f=>f.session.live&&!f.editSource&&v.workspace.getConfiguration('inlineReview').get('writtenView','full')==='full';
  const sameReview=(doc,f)=>normalized(doc.getText())===normalized(currentView(f).text);
  const status=add(v.window.createStatusBarItem(v.StatusBarAlignment.Left,100));
  status.name='Inline Review · 待审文件';status.command='inlineReview.codex';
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
  const plan=(doc,f)=>{
    const choices=f.session.choices[f.id];
    const layout=f.session.live?writtenPlan(f.rows,doc.lineCount,f.focus,choices):
      sourcePlan(f.view.edits,doc.lineCount,f.focus,choices);
    const previews=new Set(layout.gaps.map(gap=>gap.anchor));
    for(const block of layout.blocks)if(block.preview!==undefined)previews.add(block.preview);
    return {...layout,previews,blocks:placeBlockActions(layout.blocks,doc.lineCount,previews)};
  };
  const lineFor=(doc,f,i)=>f.session.live?(plan(doc,f).locations[i]??0):
    Math.min(f.view.edits[i]?.row.a??0,doc.lineCount-1);
  function refreshHints(){
    const list=[],lines=[],cfg=v.workspace.getConfiguration('inlineReview');
    if(cfg.get('minimapHints',true)){
      for(const doc of v.workspace.textDocuments){
        const f=atDoc(doc);
        if(!f||!hasPending(f)||
           !v.workspace.getConfiguration('editor',doc).get('minimap.enabled',true))continue;
        if(doc.uri.scheme===scheme){
          if(f.session.live&&v.window.visibleTextEditors.some(ed=>ed.document===doc)){
            const layout=reviewLayout(doc,f);
            if(layout)lines.push({file:f,doc,blocks:layout.blocks});
          }
          continue;
        }
        if(!sameSource(doc,f))continue;
        if(cfg.get('minimapStyle','line')==='line'){
          if(v.window.visibleTextEditors.some(ed=>ed.document===doc&&!isDiff(ed)))
            lines.push({file:f,doc,blocks:plan(doc,f).blocks});
        }else if(['all','minimap'].includes(v.workspace.getConfiguration('scm',doc).get('diffDecorations','all')))list.push(f);
      }
    }
    hints.sync(list);
    lineHints.sync(lines);
  }
  const hasLens=doc=>v.workspace.getConfiguration('editor',doc).get('codeLens',true);
  const isDiff=ed=>v.window.tabGroups.all.some(g=>g.viewColumn===ed.viewColumn&&g.activeTab?.input instanceof v.TabInputTextDiff);
  const visibleLimit=100;
  function blockPreview(doc,block,original,{m,tabSize,light,space,inView}){
    if(block.preview===undefined)return;
    const texts=block.rows.map(row=>original?row.old:row.next).filter(line=>line!==null);
    const title=original?'修改前的代码':'建议写入的代码';
    const hoverMessage=new v.MarkdownString().appendText(title).appendCodeblock(texts.map(clean).join('\n'),doc.languageId);
    const host=doc.lineAt(block.preview);
    const text=texts.length===1?texts[0]:
      (original?'− ':'+ ')+texts.length+(original?' 行原文':' 行建议')+' · 悬停查看';
    const decoration={range:new v.Range(host.range.start,host.range.start),hoverMessage};
    if(space&&inView(block.preview)){
      const row=original?{old:text,next:null}:{old:null,next:text};
      const {uri,width,margin}=previewImage({row,compact:false},m,{original,light,tabSize,indent:0});
      decoration.renderOptions={before:{contentIconPath:v.Uri.parse(uri),width,margin}};
    }else if(!space){
      decoration.range=host.range;
      decoration.renderOptions={after:{contentText:'  '+visible(text,tabSize).slice(0,240),
        color:original?(light?'#851a17':'#efb2aa'):(light?'#155b28':'#a6e5ae'),
        backgroundColor:original?'rgba(200,53,53,.21)':'rgba(61,168,84,.20)'}};
    }
    return decoration;
  }
  function paintWritten(ed,f,was,now){
    const doc=ed.document,m=metrics(v.workspace.getConfiguration('editor',doc));
    const tabSize=Number(ed.options.tabSize)||4;
    const light=[v.ColorThemeKind.Light,v.ColorThemeKind.HighContrastLight].includes(v.window.activeColorTheme.kind);
    const space=hasLens(doc)&&m.space>=9;
    const inView=line=>f.count<=visibleLimit||ed.visibleRanges.some(r=>line>=r.start.line-8&&line<=r.end.line+8);
    const {blocks,locations}=plan(doc,f);
    for(const block of blocks){
      for(const row of block.rows){
        if(row.next!==null)now.push(doc.lineAt(locations[row.index]).range);
      }
      const preview=blockPreview(doc,block,true,{m,tabSize,light,space,inView});
      if(preview)was.push(preview);
    }
  }
  function paintSource(editor,f,old,proposed,accepted,extra,deleted){
    const doc=editor.document,cfg=v.workspace.getConfiguration('editor',doc);
    const tabSize=Number(editor.options.tabSize)||4,m=metrics(cfg);
    const light=[v.ColorThemeKind.Light,v.ColorThemeKind.HighContrastLight].includes(v.window.activeColorTheme.kind);
    const space=hasLens(doc)&&m.space>=9&&!isDiff(editor);
    const inView=n=>f.count<=visibleLimit||editor.visibleRanges.some(r=>n>=r.start.line-8&&n<=r.end.line+8);
    const {blocks,kept,gaps}=plan(doc,f);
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
    for(const block of blocks){
      const preview=blockPreview(doc,block,false,{m,tabSize,light,space,inView});
      if(preview)proposed.push(preview);
      for(const row of block.rows){
        if(row.old!==null)old.push({range:doc.lineAt(row.a).range,hoverMessage:preview?.hoverMessage});
      }
    }
  }
  function decorate(editor){
    const doc=editor.document,f=atDoc(doc);
    const red=[],green=[],old=[],proposed=[],accepted=[],extra=[],deleted=[],was=[],now=[];
    if(f&&doc.uri.scheme===scheme&&sameReview(doc,f)){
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
    if(!f||!ed||f.session.panel?.active||isDiff(ed)||atDoc(ed.document)!==f)return false;
    if(ed.document.uri.scheme===scheme)return f.session.live&&!dirty(f.full)&&sameReview(ed.document,f);
    return sameSource(ed.document,f)||canRecoverFile(f);
  };
  function context(){
    const f=activeFile();
    const visible=[...sessions.values()].filter(s=>!finished(s)&&(s!==f?.session||summary(s).pending));
    if(visible.length){
      status.text='$(diff) 待审 · '+visible.reduce((n,s)=>n+s.files.filter(x=>!s.live||s.choices[x.id].includes(0)).length,0)+' 文件';
      status.tooltip='定位到待审文件，按段选择 Keep / Undo';status.show();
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
    if(!(s.auto?v.workspace.isTrusted:enabled())||disposed||!sessions.has(s.address))throw Error('审阅已关闭');
    return s.local?s.local.action(kind,body):request(s.meta,kind,body);
  }
  function fileView(f,index=0){
    if(!f||!sessions.has(f.session.address))return;
    if(f.session.live)return nativeView(f,index);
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
    if(f.session.live)return wantsFull(f)?nativeView(f,index,automatic):sourceView(f,index,automatic);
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
    const editing=f.session.live&&f.editSource&&!automatic;
    if(f.session.live&&!editing)await waitForRefresh(doc,f);
    if(!sessions.has(f.session.address))return false;
    if(f.session.auto&&automatic&&!sameSource(doc,f))return false;
    if(!editing&&!sameSource(doc,f)){warn('编辑器内容与本次修改不一致，已暂停行内审阅。');return false}
    const current=v.window.activeTextEditor;
    if(f.session.auto&&automatic&&current?.document.isDirty)return false;
    const group=v.window.tabGroups.activeTabGroup;
    const reviewTab=f.session.live?matchingTab(group,f.uri):undefined;
    const ed=current?.document===doc?current:await v.window.showTextDocument(doc,{viewColumn:group.viewColumn,preview:false,preserveFocus:!!f.session.auto&&automatic});
    if(!sessions.has(f.session.address)||!editing&&!sameSource(doc,f))return false;
    if(reviewTab&&group.tabs.includes(reviewTab))await v.window.tabGroups.close(reviewTab,true);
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
  const matchingTab=(group,uri)=>group.tabs.find(tab=>tab.input instanceof v.TabInputText&&
    tab.input.uri.toString()===uri.toString());
  async function closeWrittenView(f){
    const group=v.window.tabGroups.activeTabGroup;
    const active=matchingTab(group,f.uri);
    const tabs=v.window.tabGroups.all.flatMap(group=>group.tabs.filter(tab=>
      tab.input instanceof v.TabInputText&&tab.input.uri.toString()===f.uri.toString()));
    if(!tabs.length)return;
    const replaced=()=>docIndex.has(f.uri.toString())&&docIndex.get(f.uri.toString())!==f;
    if(active?.isActive&&fs.existsSync(f.full)){
      try{
        const doc=await v.workspace.openTextDocument(v.Uri.file(f.full));
        if(replaced()||hasPending(f)&&sessions.has(f.session.address))return;
        if(v.window.tabGroups.activeTabGroup===group&&active.isActive){
          const line=lineFor(doc,f,f.focus);
          const pos=doc.lineAt(line).range.start;
          await v.window.showTextDocument(doc,{viewColumn:group.viewColumn,preview:false,
            preserveFocus:true,selection:new v.Range(pos,pos)});
        }
      }catch(e){warn('打开原文件失败。'+e.message)}
    }
    if(!replaced()&&(!sessions.has(f.session.address)||!hasPending(f))){
      const open=tabs.filter(tab=>tab.group.tabs.includes(tab));
      if(open.length)await v.window.tabGroups.close(open,true);
    }
  }
  const currentOrOnly=()=>activeFile()||([...sessions.values()].length===1&&[...sessions.values()][0].files.length===1?[...sessions.values()][0].files[0]:null);
  for(const [name,value] of [['keepCurrent',1],['undoCurrent',-1]]){
    command(name,()=>{
      const f=activeFile();
      if(f?.session.panel?.active)sendState(f.session,{kind:'shortcut',value});
    });
  }
  function fullView(f,index){
    f.editSource=false;
    return nativeView(f,index);
  }
  command('native',async()=>{const f=currentOrOnly();if(f)await fullView(f,f.focus);else await pick(fullView)});
  command('fileView',async()=>{const f=currentOrOnly();if(f)fileView(f);else await pick(fileView)});
  function editOriginal(f,index){
    if(f.session.live)f.editSource=true;
    return sourceView(f,index);
  }
  command('sourceView',async()=>{const f=currentOrOnly();if(f)await editOriginal(f,f.focus);else await pick(editOriginal)});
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
    if(f.original!==null)await show(f,f.focus);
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
    const f=doc&&atDoc(doc);
    const virtual=doc?.uri.scheme===scheme;
    if(!f||!(virtual?sameReview(doc,f):sameSource(doc,f)))return warn('请先打开待审文件。');
    const s=f.session,rev=s.revision;
    const cursor=ed.selection.active.line;
    const layout=virtual?reviewLayout(doc,f).blocks:s.live?plan(doc,f).blocks:
      blockSlots(sourceSlots(f.view.edits,doc.lineCount,f.focus));
    if(!layout.length)return;
    const distance=block=>Math.max(block.line-cursor,cursor-block.end,0);
    const closest=layout.reduce((a,b)=>distance(b)<distance(a)?b:a);
    const {row}=closest;
    const rows=f.blocks.get(row.group);
    const choices=s.choices[f.id];
    const items=[
      {label:'$(check) Keep',description:'保留这段修改',op:'keep'},
      {label:'$(discard) Undo',description:'还原这段修改',op:'reject'}
    ];
    if(!s.live&&rows.some(r=>choices[r.index]))items.push({label:'$(refresh) 重新对比这段',op:'reset'});
    const pending=layout.filter(block=>block.row.group!==row.group&&
      f.blocks.get(block.row.group).some(r=>choices[r.index]===0));
    const next=(pending.find(block=>block.row.index>row.index)??pending[0])?.row.index;
    if(next!==undefined)items.push({label:'$(arrow-down) 下一段待选',op:virtual?'next':'source'});
    const choice=await v.window.showQuickPick(items,{
      title:path.basename(f.full)+' · 第 '+(row.group+1)+' 段 / '+f.blocks.size+(s.live?' · 已写入':' · 未写入'),
      placeHolder:caption(row,Number(ed.options.tabSize)||4)
    });
    if(!choice||ed!==v.window.activeTextEditor||!(virtual?sameReview(doc,f):sameSource(doc,f)))return;
    const i=choice.op==='source'||choice.op==='next'?next:row.index;
    await v.commands.executeCommand('inlineReview.codexAction',f.id,choice.op,i,rev);
  });
  for(const [name,op] of [['keepDraftFile','keep'],['undoDraftFile','reject']]){
    command(name,async()=>{
      const f=activeFile();if(!f)return;
      await v.commands.executeCommand('inlineReview.codexAction',f.id,op,-1,f.session.revision);
    });
  }
  async function openWrittenReview(f,automatic){
    const original=await v.workspace.openTextDocument(v.Uri.file(f.full));
    await waitForRefresh(original,f);
    if(!sessions.has(f.session.address)||!hasPending(f)||!sameSource(original,f))return;
    if(automatic&&v.window.activeTextEditor?.document.isDirty)return;
    const groups=v.window.tabGroups;
    const group=groups.all.find(group=>matchingTab(group,f.uri))??
      groups.all.find(group=>matchingTab(group,original.uri))??groups.activeTabGroup;
    const sourceTab=matchingTab(group,original.uri);
    let doc=await v.workspace.openTextDocument(f.uri);
    if(!sessions.has(f.session.address)||!sameSource(original,f)||f.editSource)return;
    if(doc.languageId!==original.languageId)doc=await v.languages.setTextDocumentLanguage(doc,original.languageId);
    if(!sessions.has(f.session.address)||!hasPending(f)||!sameSource(original,f)||f.editSource)return;
    const editor=await v.window.showTextDocument(doc,{viewColumn:group.viewColumn,preview:false,preserveFocus:automatic});
    if(sourceTab&&group.tabs.includes(sourceTab)&&!sourceTab.isDirty&&sameSource(original,f)){
      await groups.close(sourceTab,true);
    }
    return editor;
  }
  async function nativeView(f,index=0,automatic=false){
    if(!f||!sessions.has(f.session.address))return;
    let ed;
    if(f.session.live){
      if(!hasPending(f)||!fs.existsSync(f.full)||dirty(f.full))return false;
      if(!f.opening){
        const opening=openWrittenReview(f,automatic);
        f.opening=opening;
        try{ed=await opening}finally{f.opening=undefined}
      }else ed=await f.opening;
      if(!ed||!sessions.has(f.session.address))return false;
    }else{
      const doc=await v.workspace.openTextDocument(f.uri);
      ed=await v.window.showTextDocument(doc,{preview:false,preserveFocus:false});
    }
    const {document:doc}=ed;
    f.focus=index;
    const edits=currentView(f).edits;
    const line=edits.find(e=>e.row.index===index)?.line??edits[0]?.line??0;
    const range=doc.lineAt(Math.min(doc.lineCount-1,line)).range;
    if(!automatic)ed.selection=new v.Selection(range.start,range.start);
    ed.revealRange(range,v.TextEditorRevealType.InCenter);
    decorate(ed);
    if(!v.workspace.getConfiguration('editor',doc.uri).get('codeLens',true)){
      info('当前已关闭 CodeLens。可开启 CodeLens，或通过命令面板选择附近的改动段落。');
    }
  }
  async function pick(view=show){
    const list=Array.from(sessions.values()).flatMap(s=>s.files)
      .filter(f=>!f.session.live||f.session.choices[f.id].includes(0))
      .map(f=>({label:path.basename(f.full),description:v.workspace.asRelativePath(f.full,true),f}));
    if(!list.length){info('当前工作区没有待审修改。');return}
    const choice=list.length===1?list[0]:await v.window.showQuickPick(list,{placeHolder:'选择要审阅的文件'});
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
  function reviewLayout(doc,f){
    if(doc.uri.scheme!==scheme)return sameSource(doc,f)?plan(doc,f):null;
    const view=currentView(f);
    if(!sameReview(doc,f))return null;
    const blocks=blockSlots(view.edits.map(e=>({
      line:e.line, end:Math.max(e.old??-1,e.next??-1), rows:[e.row]
    })));
    const previews=new Set();
    return {previews,blocks:placeBlockActions(blocks,doc.lineCount,previews)};
  }
  const reviewCommand=(f,title,op,index)=>({
    title,command:'inlineReview.codexAction',arguments:[f.id,op,index,f.session.revision]
  });
  function lens(doc){
    const f=atDoc(doc);if(!f)return [];
    const s=f.session,virtual=doc.uri.scheme===scheme;
    const out=[];
    const button=(line,title,cmd,args=[])=>out.push(new v.CodeLens(new v.Range(line,0,line,0),{title,command:'inlineReview.'+cmd,arguments:args}));
    const action=(line,title,op,index=-1)=>out.push(new v.CodeLens(
      new v.Range(line,0,line,0),reviewCommand(f,title,op,index)));
    const layout=reviewLayout(doc,f);
    if(!layout)return out;
    const {any,label}=summary(s);
    const {blocks,previews}=layout;
    const choices=s.choices[f.id],first=choices.indexOf(0);
    const fileLabel=(s.auto?'$(diff) 自动审阅 · 已写入 · ':s.live?'$(diff) Codex · 已写入 · ':'$(diff) Codex 草稿 · 未写入 · ')+blocks.length+' 段待选';
    const header=0;
    if(first!==-1&&!previews.has(header)&&!blocks.some(block=>block.inline&&block.tools===header)){
      action(header,fileLabel,virtual?'next':'source',Math.max(0,first));
      action(header,'$(discard) Undo File','reject');
      action(header,'$(check) Keep File','keep');
      if(s.live&&virtual)button(header,'$(go-to-file) 编辑原文件','sourceView');
      if(!s.live&&choices.some(Boolean))action(header,'$(refresh) 重选本文件','reset');
      if(!s.live&&any)action(header,'$(check-all) '+label,'apply');
      if(s.files.length>1||[...sessions.values()].some(other=>other!==s&&!finished(other)))button(header,'$(files) 切换文件','codex');
    }
    for(const [position,block] of blocks.entries()){
      const {tools,row}=block;
      if(block.inline)continue;
      action(tools,'$(discard) Undo','reject',row.index);
      action(tools,'$(check) Keep','keep',row.index);
      if(blocks.length>1){
        const next=blocks[(position+1)%blocks.length].row;
        action(tools,'$(arrow-down) '+(position+1)+'/'+blocks.length,virtual?'next':'source',next.index);
      }
    }
    for(const line of previews){
      // Reserve a single gap for the whole original/proposed block preview.
      out.push(new v.CodeLens(new v.Range(line,0,line,0),{title:'\u200b',command:''}));
    }
    return out;
  }
  add(v.languages.registerCodeLensProvider([{scheme},{scheme:'file'}],{
    onDidChangeCodeLenses:links.event,provideCodeLenses:lens
  }));
  add(v.languages.registerInlayHintsProvider([{scheme},{scheme:'file'}],{
    onDidChangeInlayHints:links.event,
    provideInlayHints(doc,range){
      const f=atDoc(doc), layout=f&&reviewLayout(doc,f);
      if(!layout)return [];
      return footerHints(v,doc,range,layout.blocks,({row})=>[
        reviewCommand(f,'Undo','reject',row.index),reviewCommand(f,'Keep','keep',row.index)
      ]);
    }
  }));
  const isDirty=s=>s.files.some(f=>dirty(f.full));
  function detach(s,receipt,reuseWrittenView=false){
    if(!sessions.delete(s.address))return;
    if(s.panel){
      sendState(s,receipt||{kind:'closed',message:'草稿会话已关闭。请查看原文件或重新打开草稿。'});
      s.panel=null;
    }
    const active=v.window.activeTextEditor;
    const current=active&&s.files.find(f=>f.uri.toString()===active.document.uri.toString());
    for(const f of s.files)if(docIndex.get(f.uri.toString())===f)docIndex.delete(f.uri.toString());
    if(receipt){
      for(const f of s.files)if(receipt.saved?.includes(f.path))afterWrite(f.full);
      info(receipt.message);
    }
    redraw();
    if(s.live){
      if(!reuseWrittenView)for(const f of s.files)closeWrittenView(f).catch(e=>console.warn('Inline Review',e.message));
      return;
    }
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
      const rows=index===-1?f.view.edits.map(({row})=>row):f.blocks.get(f.view.edits[index].row.group);
      if(s.live){
        const undecided=rows.filter(row=>list[row.index]===0);
        if(!undecided.length)return;
        for(const row of undecided)list[row.index]=value;
      }else{
        const next=rows.every(row=>list[row.index]===value)?0:value;
        for(const row of rows)list[row.index]=next;
      }
    }else{
      if(!summary(s).any)return;
      if(isDirty(s)&&summary(s).count)throw Error('编辑器有未保存的修改，已停止写入。');
    }
    s.sending=true;
    try{
      const msg=await act(s,applying?'apply':'select',{revision:rev,choices,dirty:isDirty(s)});
      if(!msg.conflict&&(step||s.live&&index>=0))f.focus=step?.index??index;
      update(s,msg,restoring?op:'edit');
      if(s.live&&!hasPending(f))await closeWrittenView(f);
      else if(s.live&&step&&!msg.conflict&&wantsFull(f)&&(recover||activeFile()===f)){
        await nativeView(f,step.index,true);
        return;
      }
      if(s.live&&activeFile()===f&&v.window.activeTextEditor?.document.uri.scheme==='file')
        await waitForRefresh(v.window.activeTextEditor.document,f);
      if(step&&!msg.conflict&&canRestore(f)&&v.window.activeTextEditor.document.uri.scheme==='file'){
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
    if([...sessions.values()].filter(s=>s.local&&!s.auto&&!finished(s)).length>=8)throw Error('请先处理之前的审阅');
    local.fullPaths.forEach(p=>reservedPaths.add(p));
    try{
      if(waitForWrite){
        const created=await waitForWrite();
        local.confirmWritten(created);
        local.fullPaths.forEach(afterWrite);
      }
      for(const s of previous)detach(s);
      const archived=[...sessions.values()].find(s=>!s.auto&&finished(s)&&!s.sending);
      if(archived&&[...sessions.values()].filter(s=>s.local&&!s.auto).length>=8)detach(archived);
      const meta={root,paths:local.paths};
      const preview=await present('ide:'+randomUUID(),meta,{...local.initial,data:local.data},local);
      return {files:local.paths.length,changes:local.data.files.reduce((n,f)=>n+f.count,0),preview};
    }finally{local.fullPaths.forEach(p=>reservedPaths.delete(p))}
  }
  const automaticSessions=()=>[...sessions.values()].filter(s=>s.auto);
  function release(full){
    const prev=automaticSessions().find(s=>s.files[0].full===full);
    if(prev)detach(prev);
  }
  async function observe(change,reveal){
    const {root,full,after}=change;
    if(disposed||!v.workspace.isTrusted||reservedPaths.has(full)||dirty(full))return;
    const previous=[...sessions.values()].reverse().find(s=>s.files.some(f=>f.full===full));
    const replace=previous?.files.length===1?previous:undefined;
    if(previous){
      // An explicit submission owns its paths through the write handshake.
      if(!previous.auto&&!finished(previous))return;
      const f=previous.files.find(f=>f.full===full);
      if(previous.live&&previous.local.current.get(f.id)===after)return;
      if(previous.auto&&!finished(previous)){
        // A second agent write replaces outstanding suggestions, without
        // asking again about rows the user already kept or restored.
        const choices=previous.choices[f.id];
        change.before=merge(f,i=>choices[i]===1);
        change.created=f.created&&!choices.includes(1);
      }
      if(change.before===after){
        if(replace)detach(replace);
        return;
      }
    }
    const size=Buffer.byteLength(change.before)+Buffer.byteLength(after);
    const current=automaticSessions().filter(s=>s!==replace);
    const archived=current.filter(s=>finished(s)&&!s.sending);
    let total=size+current.reduce((n,s)=>n+s.meta.size,0),count=current.length;
    while(archived.length&&(archived.length>12||total>12*MAX||count>=100)){
      const oldest=archived.shift();
      total-=oldest.meta.size;count--;detach(oldest);
    }
    if(count>=100||total>12*MAX)throw Error('待审内容较多，已跳过本次修改。请用源代码管理查看。');
    const local=observeWrite(change,guardDraft);
    const meta={root,paths:local.paths,size};
    if(replace)detach(replace,undefined,replace.live);
    return present('auto:'+randomUUID(),meta,{...local.initial,data:local.data},local,{reveal});
  }
  async function present(address,meta,msg,local,automatic){
    const s={address,meta,local,auto:!!automatic,live:!!local?.live,revision:msg.revision,choices:msg.choices,errors:0,data:msg.data};
    s.files=msg.data.files.map((item,i)=>{
      if(item.path!==meta.paths[i]||!(/^[a-f0-9-]{36}$/.test(item.id)))throw Error('无效的草稿');
      const full=target(meta.root,item.path);
      const uri=s.live?v.Uri.file(full).with({scheme,query:writtenQuery}):
        v.Uri.from({scheme,path:'/Codex/'+item.id+'/预览 · '+path.basename(full)});
      const original=normalized(s.live?local.current.get(item.id):item.rows.map(r=>r.same??r.old??'').join(''));
      return {id:item.id,path:item.path,full,original,uri,created:item.created,focus:0,history:new Decisions(),
        rows:item.rows,blocks:changeBlocks(item.rows),view:render(item),count:item.count,session:s};
    });
    if(!(s.auto?v.workspace.isTrusted:enabled())||disposed)throw Error('工作区已关闭');
    sessions.set(address,s);
    for(const f of s.files){
      docIndex.set(f.uri.toString(),f);
      if(s.live&&v.workspace.textDocuments.some(doc=>doc.uri.toString()===f.uri.toString()))previews.fire(f.uri);
    }
    redraw();
    const ed=v.window.activeTextEditor;
    const match=s.files.find(f=>ed?.document.uri.scheme==='file'&&ed.document.uri.fsPath===f.full);
    if(s.auto&&!automatic.reveal)return false;
    if((!ed||match||ed.document.uri.scheme===scheme||(!ed.document.isDirty&&ed.document.uri.scheme==='file'))&&!isDirty(s)){
      try{return (await show(match||s.files[0],0,true))!==false}
      catch(e){warn('已接收，请点击「待审」重新打开。'+e.message)}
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
  async function restoreOrphan(doc){
    if(doc.uri.scheme!==scheme||doc.uri.query!==writtenQuery||atDoc(doc))return;
    const group=v.window.tabGroups.activeTabGroup, tab=matchingTab(group,doc.uri);
    const uri=v.Uri.file(doc.uri.fsPath);
    const folder=v.workspace.getWorkspaceFolder(uri);
    if(folder?.uri.scheme!=='file'||!tab?.isActive||!fs.existsSync(uri.fsPath))return;
    try{
      const root=folder.uri.fsPath;
      if(target(root,path.relative(root,uri.fsPath).split(path.sep).join('/'))!==uri.fsPath)return;
      const sourceDoc=await v.workspace.openTextDocument(uri);
      if(atDoc(doc)||!tab.isActive||v.window.tabGroups.activeTabGroup!==group)return;
      await v.window.showTextDocument(sourceDoc,{viewColumn:group.viewColumn,preview:false,preserveFocus:true});
      if(!atDoc(doc)&&group.tabs.includes(tab))await v.window.tabGroups.close(tab,true);
    }catch(e){console.warn('Inline Review',e.message)}
  }
  function onActive(editor){
    const doc=editor?.document, f=doc&&atDoc(doc);
    if(!doc)return;
    if(doc.uri.scheme===scheme&&!f){
      void restoreOrphan(doc);
    }else if(doc.uri.scheme==='file'&&f&&wantsFull(f)&&hasPending(f)&&!f.opening&&!f.session.sending&&
        !isDiff(editor)&&sameSource(doc,f)){
      nativeView(f,f.session.choices[f.id].indexOf(0),true).catch(e=>console.warn('Inline Review',e.message));
    }
  }
  add(v.window.onDidChangeActiveTextEditor(onActive));
  add(v.workspace.onDidCloseTextDocument(doc=>{if(doc.uri.scheme==='file'&&atDoc(doc))refreshHints()}));
  add(v.window.onDidChangeTextEditorVisibleRanges(({textEditor:ed})=>{
    if(ed.document.uri.scheme==='file'&&atDoc(ed.document)?.count>visibleLimit)decorate(ed);
  }));
  add(v.window.onDidChangeActiveColorTheme(redraw));
  add(v.window.onDidChangeTextEditorOptions(({textEditor:ed})=>{if(atDoc(ed.document))decorate(ed)}));
  add(v.workspace.onDidChangeTextDocument(e=>{
    if(e.document.uri.scheme===scheme){redraw();return}
    if(e.document.uri.scheme!=='file')return;
    const item=atDoc(e.document);
    if(item){
      if(e.contentChanges.length&&!canRecoverFile(item)&&(!item.session.live||!sameSource(e.document,item)))item.history.clear();
      redraw();poll(item.session);
    }
  }));
  const reset=(all=false)=>{inbox?.close();inbox=undefined;for(const s of sessions.values())if(all||!s.auto)detach(s);seen.clear();scan()};
  add(v.workspace.onDidChangeWorkspaceFolders(()=>reset(true)));
  add(v.workspace.onDidChangeConfiguration(e=>{
    if(e.affectsConfiguration('inlineReview.showCodexDrafts'))reset();
    else if(sessions.size&&(e.affectsConfiguration('editor')||e.affectsConfiguration('inlineReview.minimapHints')||e.affectsConfiguration('inlineReview.minimapStyle')||e.affectsConfiguration('scm.diffDecorations')))redraw();
  }));
  add(v.window.onDidChangeWindowState(e=>{if(e.focused)scan()}));
  const discoverTimer=setInterval(scan,1700);
  const stateTimer=setInterval(()=>{for(const s of sessions.values())poll(s)},700);
  add({dispose:()=>{disposed=true;inbox?.close();clearInterval(discoverTimer);clearInterval(stateTimer);sessions.clear();docIndex.clear()}});
  scan();
  onActive(v.window.activeTextEditor);
  return {count:()=>sessions.size,ready:()=>[...sessions.values()][0]?.ready,receive,observe,release,
    pending:()=>[...sessions.values()].filter(s=>!finished(s)).length,
    automatic:()=>automaticSessions().filter(s=>!finished(s)).length};
}
module.exports={install,render};
