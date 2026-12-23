'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const v=require('vscode');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function assertPaint(paint){
  const clear='rgba(0, 0, 0, 0)';
  for(const [kind,line] of Object.entries(paint)){
    if(!line)continue;
    assert.equal(line.text,clear,kind+' text must not cover the line background');
    assert.equal(line.radius,'0px');
    assert.equal(line.padding,'0px');
  }
  assert.equal(paint.normal.row,clear);
  if(!paint.del&&!paint.add)return;
  const [dr,dg,db]=paint.del.row.match(/\d+/g).map(Number);
  const [ar,ag,ab]=paint.add.row.match(/\d+/g).map(Number);
  assert(dr>dg && dr>db,'removed lines should be red');
  assert(ag>ar && ag>ab,'added lines should be green');
}
async function poll(f,msg){
  for(let i=0;i<55;i++){
    const r=await f();if(r)return r;await delay(120);
  }
  throw Error('timeout: '+msg);
}
async function runTest(){
  // The default swaps one tab. Also exercise the editable source view that
  // users can switch to from the review.
  const optionalPanels=process.env.INLINE_REVIEW_TEST_PANELS==='1';
  const root=v.workspace.workspaceFolders[0].uri.fsPath;
  assert.equal(path.basename(root),'test-project');
  assert.equal(fs.readFileSync(path.join(root,'.test-workspace'),'utf8'), 'inline-review disposable fixture');
  const file=path.join(root,'cli/src/main.rs');
  assert.ok(fs.existsSync(file));
  assert.equal(fs.realpathSync(file),file);
  const {publisher,name}=require('../package.json');
  const ext=v.extensions.getExtension(publisher+'.'+name);
  assert.ok(ext);
  const api=await ext.activate();
  const cmd=(s,...args)=>v.commands.executeCommand('inlineReview.'+s,...args);
  const uri=v.Uri.file(file);
  // The default path works before a command, selection or explicit handoff.
  await poll(()=>api.automatic()===0,'default automatic listener');
  const config=v.workspace.getConfiguration('inlineReview');
  const setAuto=value=>config.update('autoReview',value,v.ConfigurationTarget.Global);
  await exerciseFullReview(root,api,cmd);
  await config.update('writtenView','source',v.ConfigurationTarget.Global);
  await exerciseAuto(root,api,cmd);
  await setAuto(false);
  await poll(()=>api.automatic()===undefined,'automatic listener disabled');
  const before='old\ntwo\nseparator\nlast\n';
  fs.writeFileSync(file,before);
  await v.window.showTextDocument(uri);
  assert.equal(api.pending(),0);
  assert.ok(await cmd('start'));
  assert.equal(api.pending(),0);
  // Let the workspace watcher register before simulating the external process.
  await delay(750);
  await v.workspace.fs.writeFile(uri,Buffer.from('new\nsecond\nseparator\nfinal\n'));
  await poll(()=>api.pending()===1,'watcher');
  const lens=async()=> (await v.commands.executeCommand('vscode.executeCodeLensProvider',uri,30)).filter(l=>l.command?.command==='inlineReview.decide');
  const buttons=await poll(async()=>{const a=await lens();return a.length===6&&a},'six CodeLens actions');
  const act=c=>v.commands.executeCommand(c.command,...c.arguments);
  const select=(a,line,choice)=>a.find(l=>l.command.arguments[1]===line&&l.command.arguments[2]===choice).command;
  await act(select(buttons,0,1));
  assert.equal(fs.readFileSync(file,'utf8'),'new\nsecond\nseparator\nfinal\n');
  const next=await poll(async()=>{const a=await lens();return a.length===4&&a},'four CodeLens actions');
  await act(select(next,0,-1));
  await poll(()=>api.pending()===0,'empty queue');
  assert.equal(fs.readFileSync(file,'utf8'),'new\nsecond\nseparator\nlast\n');
  await delay(550);
  assert.equal(api.pending(),0);
  if(optionalPanels){await cmd('demo');await delay(450)}
  await cmd('stop');
  fs.writeFileSync(file,before);
  await delay(450);
  assert.equal(api.pending(),0);
  const {serve}=require('../scripts/review.cjs');
  const {load}=require('../src/files');
  const {discover,request}=require('../src/bridge');
  const long=Array.from({length:584},(_,i)=>'// original '+(i+1)).join('\n')+'\n';
  const proposed=long.replace('original 26','proposed 26').replace('original 29','proposed 29');
  await v.workspace.fs.writeFile(uri,Buffer.from(long));
  const editor=await v.window.showTextDocument(uri,{preview:false});
  await poll(()=>editor.document.getText()===long,'fixture loaded into the original tab');
  const service=await serve(load(root,{files:[{path:'cli/src/main.rs',before:long,after:proposed}]}));
  try{
    const conn=await discover(service.address,[root]);
    const initial=await request(conn,'init'),id=initial.data.files[0].id;
    await poll(()=>api.codex()===1,'automatic source view');
    assert.equal(v.window.activeTextEditor?.document.uri.toString(),uri.toString());
    assert.equal(api.ready(),undefined);
    assert.equal(v.window.activeTextEditor.document.getText(),long);
    assert.equal(v.window.activeTextEditor.document.isDirty,false);
    if(optionalPanels){
      await cmd('fileView');
      const ready=await poll(()=>api.ready(),'full file webview');
      fs.writeFileSync(path.join(root,'..','host-paint.json'),JSON.stringify(ready.paint,null,2));
      assertPaint(ready.paint);
      assert.equal(ready.lines,586);
      assert.deepEqual(ready.stripes,['RGRG','RGRG']);
      assert(ready.map>0);
      await cmd('keepCurrent');
      await poll(async()=>(await request(conn,'state')).choices[id][0]===1,'Keep from webview');
      await poll(()=>api.ready()?.lines===585,'collapse one webview change');
      assert.deepEqual(api.ready().stripes,['RG','RG']);
      await cmd('undoCurrent');
      await poll(async()=>(await request(conn,'state')).choices[id][1]===-1,'Undo from webview');
      await poll(()=>api.ready()?.lines===584,'collapse both webview changes');
      assert.deepEqual(api.ready().stripes,['','']);
      assert.equal(fs.readFileSync(file,'utf8'),long);
      const reset=await request(conn,'select',{revision:2,choices:{[id]:[0,0]}});
      assert.equal(reset.revision,3);
      await cmd('native');
      const preview=await poll(()=>{
        const ed=v.window.activeTextEditor;
        return ed?.document.uri.scheme==='inline-review'&&ed.document;
      },'autodiscovery');
      assert.equal(api.codex(),1);
      await poll(()=>preview.lineCount===586,'reset received from the desktop');
      assert.match(preview.lineAt(25).text,/original 26/);
      assert.match(preview.lineAt(26).text,/proposed 26/);
      assert.match(preview.lineAt(585).text,/original 584/);
      assert.equal(preview.languageId,'rust');
      const actions=async u=>(await v.commands.executeCommand('vscode.executeCodeLensProvider',u,40)).filter(l=>l.command?.command==='inlineReview.codexAction').map(l=>l.command);
      const get=(list,op,i,rev)=>list.find(b=>b.arguments[1]===op&&b.arguments[2]===i&&b.arguments[3]===rev);
      const first=await poll(async()=>{const a=await actions(preview.uri);return get(a,'keep',0,3)&&a},'native sync');
      assert(get(first,'reject',0,3));assert(get(first,'keep',1,3));
      assert(!get(await actions(uri),'show',0,3));
      await act(get(first,'keep',0,3));
      await poll(()=>preview.lineCount===585,'one virtual change collapsed');
      assert.match(preview.lineAt(25).text,/proposed 26/);
      let state=await request(conn,'state');assert.deepEqual(state.choices[id],[1,0]);
      assert.equal(fs.readFileSync(file,'utf8'),long);
      await request(conn,'select',{revision:4,choices:{[id]:[1,-1]}});
      await poll(()=>preview.lineCount===584,'both virtual changes collapsed');
      assert.deepEqual(await actions(preview.uri),[]);
      assert.match(preview.lineAt(28).text,/original 29/);
      assert.equal(fs.readFileSync(file,'utf8'),long);
    }else{
      const actions=async()=> (await v.commands.executeCommand('vscode.executeCodeLensProvider',uri,40))
        .filter(l=>l.command?.command==='inlineReview.codexAction').map(l=>l.command);
      const keep=await poll(async()=>(await actions()).find(c=>c.arguments[1]==='keep'&&c.arguments[2]===0),'source sync');
      await act(keep);
      assert.deepEqual((await request(conn,'state')).choices[id],[1,0]);
      await request(conn,'select',{revision:1,choices:{[id]:[1,-1]}});
      await poll(async()=>!(await actions()).length,'remote finish removes header');
      await cmd('undoDecision');
      assert.deepEqual((await request(conn,'state')).choices[id],[1,-1]);
      assert.equal(v.window.activeTextEditor.document.uri.toString(),uri.toString());
      assert.equal(fs.readFileSync(file,'utf8'),long);
    }
    await cmd('applyDraft');
    assert.equal(fs.readFileSync(file,'utf8'),long.replace('original 26','proposed 26'));
    assert.equal(api.codex(),0);
    assert.equal((await request(conn,'state')).kind,'done');
    fs.writeFileSync(path.join(root,'..','host-bridge-ok.txt'),'584 lines + 2 inline replacements; both directions OK\n');
  }finally{service.stop()}
  // Exercise the exact stdin command a Codex IDE chat runs, in a separate process.
  await v.window.showTextDocument(uri);
  const {spawn}=require('node:child_process');
  const script=path.join(ext.extensionPath,'skill/vscode-review/scripts/submit.cjs');
  const sendDraft=(body,check=false,live=false)=>new Promise((resolve,reject)=>{
    const child=spawn('node',[script,'--root',root,...(check?['--check']:[]),...(live?[]:['--preview'])],{cwd:root});
    let output='',err='';
    child.stdout.on('data',d=>output+=d);
    child.stderr.on('data',d=>err+=d);
    child.on('error',reject);
    child.on('close',code=>code?reject(Error(err)):resolve(output.trim()));
    child.stdin.end(body?JSON.stringify(body):'');
  });
  assert.match(await sendDraft(null,true),/已就绪/);
  const proposal={files:[{path:'cli/src/main.rs',edits:[
    {old:'proposed 26\n',new:'IDE changed 26\n'},
    {old:'original 29\n',new:'IDE changed 29\n'}
  ]}]};
  const base=fs.readFileSync(file,'utf8');
  await poll(()=>v.window.activeTextEditor.document.getText()===base,'desktop apply reflected in the original tab');
  const receipt=JSON.parse(await sendDraft(proposal));
  assert.deepEqual(receipt,{delivered:true,files:1,changes:2,preview:true});
  assert.equal(api.ready(),undefined);
  const source=v.window.activeTextEditor;
  assert.equal(source.document.uri.toString(),uri.toString());
  const version=source.document.version;
  function unchanged(){
    assert.equal(v.window.activeTextEditor,source);
    assert.equal(source.document.isDirty,false);
    assert.equal(source.document.version,version);
    assert.equal(source.document.getText(),base);
    assert.equal(fs.readFileSync(file,'utf8'),base);
  }
  unchanged();
  assert.equal(fs.readFileSync(file,'utf8'),base);
  const ideActions=async()=>(await v.commands.executeCommand('vscode.executeCodeLensProvider',uri,40))
    .filter(l=>l.command?.command==='inlineReview.codexAction').map(l=>l.command);
  const current=(ops,name,idx,rev)=>ops.find(c=>c.arguments[1]===name&&c.arguments[2]===idx&&c.arguments[3]===rev);
  const beforeActions=await ideActions();
  assert(current(beforeActions,'keep',0,0));
  assert(current(beforeActions,'reject',1,0));
  assert(!current(beforeActions,'apply',-1,0));
  assert(!beforeActions.some(op=>op.title.includes('IDE changed')));
  const hints=()=>v.languages.getDiagnostics(uri).filter(d=>d.source==='Inline Review');
  const marks=async(...lines)=>{
    await poll(()=>hints().map(d=>d.range.start.line+1).join(',')===lines.join(','),'minimap '+lines);
    assert(hints().every(d=>d.severity===v.DiagnosticSeverity.Information));
  };
  await marks(26,29);
  const fixes=await v.commands.executeCommand('vscode.executeCodeActionProvider',uri,hints()[0].range,'quickfix');
  const reviewFixes=fixes.filter(c=>c.command?.command==='inlineReview.codexAction');
  assert.deepEqual(reviewFixes.map(c=>c.command.arguments[1]),['keep','reject']);
  assert(reviewFixes.every(c=>!c.edit));
  const go=current(beforeActions,'source',1,0);
  await act(go);
  assert.equal(source.selection.active.line,28);
  unchanged();
  await act(current(beforeActions,'keep',0,0));
  const kept=await poll(async()=>{const a=await ideActions();return current(a,'reject',1,1)&&a},'IDE Keep');
  assert(!current(kept,'keep',0,1));
  assert(!current(kept,'reject',0,1));
  assert(current(kept,'reset',-1,1));
  await marks(29);
  await act(current(beforeActions,'reject',1,0)); // stale decisions must do nothing
  await delay(350); // exercise an enabled afterDelay auto-save in the test profile
  unchanged();
  await act(current(await ideActions(),'reject',1,1));
  await marks();
  assert.deepEqual(await ideActions(),[]);
  await cmd('undoDecision');
  await marks(29);
  assert(current(await ideActions(),'reject',1,3));
  await cmd('undoDecision');
  await marks(26,29);
  assert(current(await ideActions(),'keep',0,4));
  await cmd('redoDecision');
  await marks(29);
  await cmd('redoDecision');
  await marks();
  assert.deepEqual(await ideActions(),[]);
  unchanged();
  if(optionalPanels){
    await cmd('fileView');
    const ready=await poll(()=>api.ready(),'IDE optional webview');
    assertPaint(ready.paint);
    assert.equal(ready.lines,584);
    assert.deepEqual(ready.stripes,['','']);
    assert.deepEqual(ready.decided,[26,29]);
    assert(ready.map>0);
    await cmd('sourceView');
  }else{
    const tabs=v.window.tabGroups.all.flatMap(g=>g.tabs);
    assert.equal(tabs.length,1);
    assert.equal(tabs[0].input.uri.toString(),uri.toString());
    assert(!beforeActions.some(c=>c.arguments[1]==='show'||c.title.includes('全文')));
    assert.equal(api.ready(),undefined);
  }
  assert.equal(v.window.activeTextEditor.document.uri.toString(),uri.toString());
  assert.equal(v.window.activeTextEditor.document.version,version);
  assert.equal(v.window.activeTextEditor.document.getText(),base);
  await assert.rejects(sendDraft(proposal),/已有待审草稿/);
  await cmd('undoDecision');
  await marks(29);
  await act(current(await ideActions(),'reset',-1,7));
  await marks(26,29);
  await cmd('keepDraftFile');
  assert.deepEqual(await ideActions(),[]);
  await marks();
  await cmd('undoDecision');
  await marks(26,29);
  await cmd('undoDraftFile');
  await marks();
  assert.deepEqual(await ideActions(),[]);
  await cmd('undoDecision');
  await marks(26,29);
  await act(current(await ideActions(),'keep',0,12));
  await act(current(await ideActions(),'reject',1,13));
  await marks();
  await delay(330);
  assert.equal(fs.readFileSync(file,'utf8'),base);
  await cmd('applyDraft');
  assert.equal(api.codex(),0);
  assert.equal(fs.readFileSync(file,'utf8'),base.replace('proposed 26','IDE changed 26'));
  await poll(()=>source.document.getText()===fs.readFileSync(file,'utf8'),'file refresh');
  const previous=source.document.getText();
  const snippet={files:[{path:proposal.files[0].path,edits:[
    {old:'// original 29\n',new:'// extra A\n// extra B\n// original 29\n'}
  ]}]};
  const addRows=JSON.parse(await sendDraft(snippet));
  assert.equal(addRows.changes,2);
  assert.equal(v.window.activeTextEditor.document.uri.toString(),uri.toString());
  const blockChoices=await ideActions();
  assert.deepEqual(blockChoices.filter(c=>c.arguments[1]==='keep'&&c.arguments[2]>=0).map(c=>c.arguments[2]),[0]);
  await act(current(blockChoices,'keep',0,0));
  assert.equal(v.window.activeTextEditor.document.getText(),previous);
  assert.equal(fs.readFileSync(file,'utf8'),previous);
  assert(!current(await ideActions(),'keep',1,1));
  await marks();
  assert.equal(v.window.activeTextEditor.document.isDirty,false);
  await cmd('applyDraft');
  assert.equal(fs.readFileSync(file,'utf8'),previous.replace('// original 29\n','// extra A\n// extra B\n// original 29\n'));
  assert.equal(api.codex(),0);
  await poll(()=>source.document.getText()===fs.readFileSync(file,'utf8'),'refresh insertion');
  const finalText=source.document.getText();
  const lastChangeLine=finalText.split('\n').indexOf('// original 29')+1;
  await sendDraft(snippet);
  await cmd('undoDraftFile');
  await marks();
  await sendDraft(snippet); // a rejected draft shouldn't block a new one
  await marks(lastChangeLine);
  await cmd('undoDraftFile');
  await marks();
  const editing=v.window.activeTextEditor;
  assert.equal(editing.document.uri.toString(),uri.toString());
  await v.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  assert(await editing.edit(b=>b.insert(new v.Position(0,0),'typed')));
  await poll(()=>editing.document.getText()==='typed'+finalText,'manual edit');
  const autoSave=v.workspace.getConfiguration('files',uri).get('autoSave')==='afterDelay';
  if(!autoSave)await editing.document.save();
  await poll(()=>!editing.document.isDirty&&fs.readFileSync(file,'utf8')==='typed'+finalText,'manual edit saved');
  await cmd('undoDecision'); // this can no longer reopen the old choices
  await v.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  await v.commands.executeCommand('undo');
  await poll(()=>editing.document.getText()===finalText,'normal editor undo');
  if(!autoSave)await editing.document.save();
  await poll(()=>!editing.document.isDirty&&fs.readFileSync(file,'utf8')===finalText,'normal undo auto-save');
  await marks();
  assert.equal(fs.readFileSync(file,'utf8'),finalText);
  await setAuto(true);
  await poll(()=>api.automatic()===0,'automatic listener enabled');
  assert.match(await sendDraft(null,true,true),/直接写入/);
  const live={files:[{path:proposal.files[0].path,edits:[
    {old:'IDE changed 26\n',new:'saved 26\n'},
    {old:'original 29\n',new:'saved 29\n'}
  ]}]};
  const approved=finalText.replace('IDE changed 26','saved 26');
  const both=approved.replace('original 29','saved 29');
  const sent=JSON.parse(await sendDraft(live,false,true));
  assert.deepEqual(sent,{delivered:true,written:true,files:1,changes:2,inSource:true});
  const verifyDisk=async(text)=>{
    assert.equal(fs.readFileSync(file,'utf8'),text);
    await poll(()=>editing.document.getText()===text&&!editing.document.isDirty,'real text in native editor');
    assert.equal(v.window.activeTextEditor,editing);
    assert.equal(api.ready(),undefined);
    if(!optionalPanels)assert.equal(v.window.tabGroups.all.flatMap(g=>g.tabs).length,1);
  };
  await verifyDisk(both);
  await marks(26,lastChangeLine);
  const liveOps=await ideActions();
  assert(liveOps.some(c=>c.title.includes('已写入')));
  assert(!liveOps.some(c=>c.title.includes('应用')||c.title.includes('未写入')||c.arguments[1]==='show'));
  const beforeKeep=fs.statSync(file,{bigint:true});
  await act(current(liveOps,'keep',0,0));
  await verifyDisk(both);
  assert.equal(fs.statSync(file,{bigint:true}).mtimeNs,beforeKeep.mtimeNs);
  assert(!(await ideActions()).some(c=>c.arguments[1]==='apply'));
  await marks(lastChangeLine);
  await act(current(await ideActions(),'reject',1,1));
  await verifyDisk(approved);
  await marks();
  assert.deepEqual(await ideActions(),[]);
  await cmd('undoDecision');
  await verifyDisk(both);
  await marks(lastChangeLine);
  await cmd('undoDecision');
  await verifyDisk(both);
  await marks(26,lastChangeLine);
  await cmd('redoDecision');
  await marks(lastChangeLine);
  await cmd('undoDraftFile');
  await verifyDisk(approved); // file action respects earlier Keep
  await marks();
  await cmd('undoDecision');
  await verifyDisk(both);
  await marks(lastChangeLine);
  await cmd('keepDraftFile');
  await marks();
  await verifyDisk(both);
  assert.deepEqual(await ideActions(),[]);
  // A completed live session releases the file for the next turn.
  const nextLive={files:[{path:live.files[0].path,edits:[
    {old:'// saved 26\n',new:'// inserted\n// saved 26\n'},
    {old:'// saved 29\n',new:'// new 29\n'}
  ]}]};
  await sendDraft(nextLive,false,true);
  await marks(26,lastChangeLine+1);
  await act(current(await ideActions(),'reject',0,0));
  await verifyDisk(both.replace('saved 29','new 29'));
  await marks(lastChangeLine);
  await cmd('undoDraftFile');
  await verifyDisk(both);
  await marks();
  fs.writeFileSync(path.join(root,'..','host-live-ok.txt'),'Written before review, no Keep writes, Undo, keyboard restore/redo, second batch and line mapping OK\n');
  fs.writeFileSync(path.join(root,'..','host-ide-ok.txt'),'IDE native source, unchanged buffer, next in place, no automatic secondary tabs, duplicate + stale protection, Keep + Undo + Apply OK\n');
  // Run the public quick start from a clean copy, without any account or AI service.
  const output=await new Promise((resolve,reject)=>{
    const child=spawn('npm',['run','demo'],{cwd:root});
    let out='',err='';
    child.stdout.on('data',s=>out+=s);
    child.stderr.on('data',s=>err+=s);
    child.on('error',reject);
    child.on('close',code=>code?reject(Error(err)):resolve(out));
  });
  assert.match(output,/"written":true/);
  const demoPath=path.join(root,'examples/client.js');
  const demoEditor=await poll(()=>{
    const active=v.window.activeTextEditor;
    return active?.document.uri.fsPath===demoPath&&active;
  },'walkthrough opens the example in the source editor');
  const demoLens=async()=> (await v.commands.executeCommand(
    'vscode.executeCodeLensProvider',demoEditor.document.uri,40
  )).filter(l=>l.command?.command==='inlineReview.codexAction').map(l=>l.command);
  const demoActions=await poll(async()=>{
    const list=await demoLens();
    return current(list,'keep',0,0)&&current(list,'reject',1,0)&&list;
  },'two walkthrough choices');
  await act(current(demoActions,'keep',0,0));
  await act(await poll(async()=>current(await demoLens(),'reject',1,1),'walkthrough second choice'));
  const demoContent=fs.readFileSync(demoPath,'utf8');
  assert.match(demoContent,/timeoutMs: 5000/);
  assert.match(demoContent,/retries: 2/);
  assert.equal(fs.readFileSync(file,'utf8'),both);
  await delay(750);
  assert.equal(api.automatic(),0,'no duplicate reviews for handoff or undo writes');
  fs.writeFileSync(path.join(root,'..','host-demo-ok.txt'),'Quick start OK\n');
  console.log('INLINE_REVIEW_HOST_OK');
  fs.writeFileSync(path.join(root,'..','host-map-ok.txt'),'Native marks, quick fixes, collapse, undo/redo, file actions, original buffer and auto-save OK\n');
};

async function exerciseFullReview(root,api,cmd){
  const file=path.join(root,'grouped.py');
  const uri=v.Uri.file(file);
  const before=fs.readFileSync(file,'utf8');
  const after='# stable header\nnew first\nnew second\n# separate\nnew tail';
  const firstBlock='old first\nold second\nold third\nnew first\nnew second\n';
  const expected=before.replace('old first\nold second\nold third\n',firstBlock)
    .replace('old tail','old tail\nnew tail')+'\n';
  await v.window.showTextDocument(uri,{preview:false});
  await delay(500);
  fs.writeFileSync(file,after);
  const view=async()=>poll(()=>{
    const editor=v.window.activeTextEditor;
    return editor?.document.uri.scheme==='inline-review'&&editor.document.uri.fsPath===file&&editor;
  },'same-name full review tab');
  const assertSingleTab=()=>{
    const tabs=v.window.tabGroups.activeTabGroup.tabs.filter(tab=>tab.input instanceof v.TabInputText&&tab.input.uri.fsPath===file);
    assert.equal(tabs.length,1);
    assert.equal(tabs[0].label,'grouped.py');
  };
  const review=await view();
  await poll(()=>review.document.getText()===expected,'all old and new lines with file context');
  assertSingleTab();
  // Opening the file from Explorer must reuse the full review, too.
  await v.window.showTextDocument(uri,{preview:false});
  await poll(()=>v.window.activeTextEditor?.document.uri.scheme==='inline-review'&&
    v.window.tabGroups.activeTabGroup.tabs.filter(tab=>tab.input instanceof v.TabInputText&&tab.input.uri.fsPath===file).length===1,
  'reopening the source still displays only one tab');
  assert.equal(review.document.getText().includes(firstBlock),true);
  assert.equal(fs.readFileSync(file,'utf8'),after);
  const actions=async()=>(await v.commands.executeCommand('vscode.executeCodeLensProvider',review.document.uri,20))
    .filter(l=>l.command?.command==='inlineReview.codexAction');
  const keep=await poll(async()=>(await actions()).find(l=>l.command.arguments[1]==='keep'&&l.command.arguments[2]===0),'footer after the first block');
  assert.equal(keep.range.start.line,6);
  const lastUndo=(await actions()).find(l=>l.command.arguments[1]==='reject'&&l.command.arguments[2]===3);
  assert.equal(lastUndo.range.start.line,9,'last block has a footer even without a source final newline');
  const stamp=fs.statSync(file,{bigint:true}).mtimeNs;
  await v.commands.executeCommand(keep.command.command,...keep.command.arguments);
  await poll(()=>!review.document.getText().includes('old first'),'kept block collapses');
  assert.equal(fs.statSync(file,{bigint:true}).mtimeNs,stamp);

  await cmd('sourceView');
  await poll(()=>v.window.activeTextEditor?.document.uri.toString()===uri.toString(),'edit original in the same tab');
  assertSingleTab();
  assert.equal(v.window.activeTextEditor.document.getText(),after);
  await cmd('native');
  await view();
  assertSingleTab();
  await cmd('undoDraftFile');
  await poll(()=>v.window.activeTextEditor?.document.uri.toString()===uri.toString(),'last choice restores the ordinary source tab');
  assertSingleTab();
  assert.equal(fs.readFileSync(file,'utf8'),after.replace('new tail','old tail'));
  await cmd('undoDecision');
  const reopened=await view();
  await poll(()=>reopened.document.getText().includes('old tail\nnew tail\n'),'undo reopens the entire block');
  assertSingleTab();

  // A second write arrives while the review is open. Reuse the same tab
  // and compare with the last accepted contents.
  fs.writeFileSync(file,after.replace('new tail','newer tail'));
  await poll(()=>reopened.document.getText().includes('old tail\nnewer tail\n'),'new write refreshes the existing full review');
  assertSingleTab();
  await cmd('keepDraftFile');
  await poll(()=>v.window.activeTextEditor?.document.uri.toString()===uri.toString(),'return to source after the second write');
  assert.equal(fs.readFileSync(file,'utf8'),after.replace('new tail','newer tail'));
  await v.commands.executeCommand('workbench.action.closeActiveEditor');
  fs.unlinkSync(file);
  await poll(()=>api.codex()===0,'removed disposable fixture and completed review');
  fs.writeFileSync(path.join(root,'..','host-full-ok.txt'),'Full block content, final footer, tab swap, edit mode and follow-up writes OK\n');
}

async function exerciseAuto(root,api,cmd){
  const file=path.join(root,'second/src/module.py');
  const uri=v.Uri.file(file);
  const base=fs.readFileSync(file,'utf8');
  const read=()=>fs.readFileSync(file,'utf8');
  const write=text=>require('node:child_process').execFileSync('node',[
    '-e',"require('node:fs').writeFileSync(process.argv[1],process.argv[2])",file,text
  ]);
  const ops=async()=> (await v.commands.executeCommand('vscode.executeCodeLensProvider',uri,30))
    .filter(l=>l.command?.command==='inlineReview.codexAction').map(l=>l.command);
  const action=async(kind,index)=>{
    const button=await poll(async()=>(await ops()).find(c=>c.arguments[1]===kind&&c.arguments[2]===index),kind+' '+index);
    await v.commands.executeCommand(button.command,...button.arguments);
  };
  const marks=async count=>poll(()=>v.languages.getDiagnostics(uri).filter(d=>d.source==='Inline Review').length===count,'automatic minimap '+count);
  await delay(600);
  // Atomic replacement of an unopened file in another directory.
  fs.writeFileSync(file+'.tmp',base.replace('1','2'));
  fs.renameSync(file+'.tmp',file);
  await poll(()=>api.automatic()===1,'automatic closed file');
  const ed=await poll(()=>v.window.visibleTextEditors.find(e=>e.document.uri.fsPath===file),'original file revealed');
  await v.window.showTextDocument(uri,{preview:false});
  await marks(1);
  await action('reject',0);
  await marks(0);
  assert.equal(read(),base);
  await delay(650);
  assert.equal(api.automatic(),0);
  assert.deepEqual(await ops(),[]);
  await cmd('undoDecision');await marks(1);
  assert.equal(read(),base.replace('1','2'));
  await cmd('redoDecision');await marks(0);
  assert.equal(read(),base);
  // Typing with auto-save must update the baseline without suggesting itself.
  assert(await ed.edit(b=>b.insert(new v.Position(0,0),'# manually edited\n')));
  await ed.document.save();
  await delay(650);
  assert.equal(api.automatic(),0);
  const typed='# manually edited\n'+base;
  assert.equal(read(),typed);
  const kept=typed.replace('local change','revision');
  write(kept.replace('1','3'));
  await marks(2);
  await action('keep',0);await marks(1);
  write(kept.replace('1','4'));
  await poll(()=>ed.document.getText()===read(),'next external write loaded');
  await delay(650);
  await marks(1);
  await action('reject',0);
  await marks(0);
  assert.equal(read(),kept);
  // Replace a pending edit with the original bytes. No stale buttons.
  write(kept+'# next\n');await marks(1);
  write(kept);await marks(0);
  await poll(()=>api.automatic()===0,'spontaneous external revert');
  assert.deepEqual(await ops(),[]);
  assert.equal(v.window.tabGroups.all.flatMap(g=>g.tabs).length,1);
  const replace=new v.WorkspaceEdit();
  replace.replace(uri,new v.Range(new v.Position(0,0),ed.document.lineAt(ed.document.lineCount-1).range.end),kept.replace('1','8'));
  assert(await v.workspace.applyEdit(replace));
  assert(await ed.document.save());
  await poll(()=>api.automatic()===1,'scripted save in the visible editor');
  await marks(1);
  await action('reject',0);
  await marks(0);
  assert.equal(read(),kept);
  // A multi-line replacement and a later edit get one pair of buttons each.
  // Applying a choice and undoing the choice both operate on the full block.
  const secondEdit=kept.replace('value = 1','value = 9');
  const bothBlocks=secondEdit.replace('# manually edited\n# revision\n','# new heading\n# detail one\n# detail two\n');
  write(bothBlocks);
  await marks(2);
  const choices=await ops();
  for(const kind of ['keep','reject']){
    assert.deepEqual(choices.filter(c=>c.arguments[1]===kind&&c.arguments[2]>=0).map(c=>c.arguments[2]),[0,3]);
  }
  assert(choices.some(c=>c.title.includes('1/2')));
  assert(choices.some(c=>c.title.includes('2/2')));
  const lenses=await v.commands.executeCommand('vscode.executeCodeLensProvider',uri,30);
  const footerLines=lenses.filter(l=>l.command?.command==='inlineReview.codexAction'&&
    l.command.arguments[1]==='keep'&&l.command.arguments[2]>=0).map(l=>l.range.start.line);
  assert.deepEqual(footerLines,[3,5]);
  assert.deepEqual(lenses.filter(l=>l.command?.title==='\u200b').map(l=>l.range.start.line),[0,4]);
  const stamp=fs.statSync(file,{bigint:true}).mtimeNs;
  await action('keep',0);
  await marks(1);
  assert.equal(read(),bothBlocks);
  assert.equal(fs.statSync(file,{bigint:true}).mtimeNs,stamp);
  await cmd('undoDecision');
  await marks(2);
  await action('reject',0);
  await marks(1);
  assert.equal(read(),secondEdit);
  await cmd('undoDecision');
  await marks(2);
  assert.equal(read(),bothBlocks);
  await cmd('redoDecision');
  await marks(1);
  assert.equal(read(),secondEdit);
  await action('reject',3);
  await marks(0);
  assert.equal(read(),kept);
  // Multiple deletions can share a cursor position and still restore together.
  write(kept.replace('# manually edited\n# revision\n',''));
  await marks(1);
  assert.deepEqual((await ops()).filter(c=>c.arguments[1]==='reject'&&c.arguments[2]>=0).map(c=>c.arguments[2]),[0]);
  await action('reject',0);
  await marks(0);
  assert.equal(read(),kept);
  // Other agents save edits to invisible documents. A burst must not open a
  // tab per change, and decisions in one file must not affect its neighbours.
  const hidden=v.Uri.file(path.join(root,'cli/src/main.rs'));
  const background=await v.workspace.openTextDocument(hidden);
  const backgroundEdit=new v.WorkspaceEdit();
  backgroundEdit.insert(hidden,new v.Position(0,0),'// agent\n');
  assert(await v.workspace.applyEdit(backgroundEdit));
  assert(await background.save());
  write(kept+'# another\n');
  await poll(()=>api.automatic()===2,'independent simultaneous reviews');
  await v.window.showTextDocument(uri,{preview:false});
  await cmd('undoDraftFile');
  assert.equal(read(),kept);
  assert.equal(api.automatic(),1);
  await cmd('goto');
  assert.equal(v.window.activeTextEditor.document.uri.fsPath,hidden.fsPath);
  await cmd('undoDraftFile');
  assert.equal(fs.readFileSync(hidden.fsPath,'utf8'),'');
  await delay(600);
  assert.equal(api.automatic(),0);
  // Ordinary typing still clears history, including after a completed review.
  const main=v.window.activeTextEditor;
  await v.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  await v.commands.executeCommand('type',{text:'// typed\n'});
  assert(await main.document.save());
  assert.equal(fs.readFileSync(hidden.fsPath,'utf8'),'// typed\n');
  await v.commands.executeCommand('workbench.action.closeActiveEditor');
  const other=await v.window.showTextDocument(uri,{preview:false});
  await v.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  await v.commands.executeCommand('type',{text:'# typed\n'});
  assert(await other.document.save());
  assert.match(read(),/# typed/);
  await delay(600);
  assert.equal(api.automatic(),0);
  await v.commands.executeCommand('workbench.action.closeActiveEditor');
  const fresh=path.join(root,'second/src/new.py');
  fs.writeFileSync(fresh,'# added');
  await poll(()=>api.automatic()===1,'new source file');
  await cmd('goto');
  assert.equal(v.window.activeTextEditor.document.uri.fsPath,fresh);
  const freshDoc=v.window.activeTextEditor.document;
  const hintRange=new v.Range(freshDoc.lineAt(0).range.start,freshDoc.lineAt(0).range.end);
  const hint=await poll(async()=>{
    const hints=await v.commands.executeCommand('vscode.executeInlayHintProvider',freshDoc.uri,hintRange);
    return hints?.find(h=>Array.isArray(h.label)&&h.label.at(-1)?.value==='Keep');
  },'file without a final newline has end-of-line decisions');
  assert.equal(hint.position.character,'# added'.length);
  const keep=hint.label.at(-1).command;
  await v.commands.executeCommand(keep.command,...(keep.arguments||[]));
  assert.equal(fs.readFileSync(fresh,'utf8'),'# added');
  assert.equal(api.automatic(),0);
  await v.commands.executeCommand('workbench.action.closeActiveEditor');
  fs.unlinkSync(fresh);
  await poll(()=>api.codex()===0,'deleted file leaves no stale review');
  fs.writeFileSync(path.join(root,'..','host-auto-ok.txt'),'Default trigger, closed/open files, user saves, partial Keep, restore/redo, atomic and repeated writes OK\n');
}
exports.run=runTest;
