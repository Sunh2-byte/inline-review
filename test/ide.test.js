'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {listen}=require('../src/inbox');
const {submit,locate,validate}=require('../skill/vscode-review/scripts/submit.cjs');
const {createDraft}=require('../src/local-draft');
const {registerComposer,compose,selectedLines}=require('../src/compose');
const source={files:[{path:'one/src.txt',edits:[{old:'old',new:'new'},{old:'second',new:'2'}]}]};
const original='old\nsecond\nmy pre-existing edit\n';
function fixture(t){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ir-tests-')));
  const base=path.join(dir,'private'), root=path.join(dir,'project');
  fs.mkdirSync(base,{mode:0o700});
  fs.mkdirSync(root);
  for(const name of ['one','two']){
    fs.mkdirSync(path.join(root,name));
    fs.writeFileSync(path.join(root,name,'src.txt'),original);
  }
  const file=path.join(root,'one','src.txt');
  const get=()=>fs.readFileSync(file,'utf8');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return {root,base,file,get};
}

test('VS Code handoff works for sibling repos, ignores forged decisions and leaves no temporary draft',async t=>{
  const {root,base,get}=fixture(t);
  const roots=['one','two'].map(p=>path.join(root,p));
  let review;
  const host=listen(roots,(folder,src)=>{
    assert.deepEqual(Object.keys(src),['files']);
    review=createDraft(folder,src,()=>{});
    return {files:review.paths.length,changes:review.data.files.reduce((n,it)=>n+it.count,0),preview:true};
  },base);
  const timer=setInterval(()=>host.scan(),25);
  try{
    const dir=locate(root,source,base);
    const draft={kind:'apply',choices:[1,1],files:[...source.files,{path:'two/src.txt',edits:[{old:'old',new:'alt'}]}]};
    const reply=await submit(root,draft,{base});
    assert.deepEqual(reply,{delivered:true,files:2,changes:3,preview:true});
    assert.deepEqual(fs.readdirSync(dir),['workspace.json']);
    assert.deepEqual(Object.values(review.initial.choices),[[0,0],[0]]);
    assert.equal(get(),original);
    const [first,second]=review.data.files;
    const chosen={[first.id]:[1,-1],[second.id]:[0]};
    assert(review.action('apply',{revision:0,choices:chosen}).conflict);
    const st=review.action('select',{revision:0,choices:chosen});
    assert.equal(get(),original);
    assert(review.action('apply',{revision:0,choices:chosen}).conflict);
    assert.equal(get(),original);
    const result=review.action('apply',st);
    assert.deepEqual(result.saved,['one/src.txt']);
    assert.equal(get(),original.replace('old','new'));
    assert.equal(fs.readFileSync(path.join(root,'two/src.txt'),'utf8'),original);
    assert.throws(()=>review.action('apply',st),/结束/);
  }finally{clearInterval(timer);host.close()}
  assert.deepEqual(fs.readdirSync(base),[]);
});

test('no delivery to unrelated windows, expired or ambiguous windows, traversal, or symlinked source',async t=>{
  const {root,base,get}=fixture(t);
  const one=path.join(root,'one'),two=path.join(root,'two');
  const host=listen([one],()=>assert.fail(),base);
  assert.throws(()=>locate(two,null,base),/没有匹配/);
  assert.throws(()=>locate(root,{files:[{path:'two/src.txt'}]},base),/没有匹配/);
  assert.throws(()=>validate(root,{files:[{path:'one/../two/src.txt'}]},[one]),/相对/);
  const host2=listen([one],()=>assert.fail(),base);
  assert.throws(()=>locate(root,source,base),/多个/);
  host2.close();
  const folder=locate(root,source,base);
  fs.utimesSync(path.join(folder,'workspace.json'),new Date(0),new Date(0));
  assert.throws(()=>locate(root,source,base),/没有匹配/);
  host.close();
  fs.symlinkSync(two,path.join(one,'bad'));
  assert.throws(()=>createDraft(root,{files:[{...source.files[0],path:'one/bad/src.txt'}]},()=>{}),/符号链接/);
  assert.equal(get(),original);
});

test('IDE apply rejects malformed choices, unsaved editors, modified source and accidental empty approvals',()=>{
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ir-guard-')));
  try{
    fs.mkdirSync(path.join(dir,'one'));
    const file=path.join(dir,'one/src.txt');
    fs.writeFileSync(file,original);
    let dirty=true;
    const guard=()=>{if(dirty)throw Error('dirty')};
    assert.throws(()=>createDraft(dir,source,guard),/dirty/);
    dirty=false;
    const review=createDraft(dir,source,guard);
    const id=review.data.files[0].id;
    assert.throws(()=>review.action('apply',review.initial),/选择/);
    assert.throws(()=>review.action('select',{revision:0,choices:{[id]:[1,2]}}),/无效/);
    const st=review.action('select',{revision:0,choices:{[id]:[1,0]}});
    dirty=true;
    assert.throws(()=>review.action('apply',st),/dirty/);
    dirty=false;
    fs.appendFileSync(file,'user edit\n');
    assert.throws(()=>review.action('apply',st),/已变化/);
    assert.equal(fs.readFileSync(file,'utf8'),original+'user edit\n');
    const no=review.action('select',{revision:1,choices:{[id]:[-1,-1]}});
    assert.equal(review.action('apply',no).written,0);
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('failed handoff produces a readable error with no lingering proposals',async t=>{
  const {root,base,get}=fixture(t);
  const host=listen([root],()=>{throw Error('冲突')},base);
  const timer=setInterval(()=>host.scan(),15);
  try{
    await assert.rejects(submit(root,source,{base}),/冲突/);
    clearInterval(timer);
    await assert.rejects(submit(root,source,{base,timeout:100}),/未收到确认/);
    assert.deepEqual(fs.readdirSync(locate(root,source,base)),['workspace.json']);
    assert.equal(get(),original);
  }finally{clearInterval(timer);host.close()}
});

test('Codex command attaches a range or a file and copies the draft prompt only after confirmation',async t=>{
  const {root,file,get}=fixture(t);
  const sent=[],clipboard=[];
  const doc={uri:{scheme:'file',fsPath:file},version:3,isDirty:false};
  const selection={isEmpty:false,start:{line:1},end:{line:3,character:0},isEqual:other=>other===selection};
  const editor={document:doc,selection};
  let input='修改选中段落',run;
  const v={
    workspace:{isTrusted:true,getConfiguration:()=>({get:()=>true}),getWorkspaceFolder:()=>({uri:{scheme:'file',fsPath:root}}),
      asRelativePath:()=>'one/src.txt',onDidChangeWorkspaceFolders(){},onDidChangeConfiguration(){}},
    commands:{executeCommand:async(...args)=>{if(args[0]!=='setContext')sent.push(args)}},
    env:{clipboard:{writeText:async s=>clipboard.push(s)}},
    window:{activeTextEditor:editor,showInputBox:async()=>input},
    extensions:{getExtension:id=>id==='openai.chatgpt',onDidChange(){}}
  };
  registerComposer({v,add:()=>{},command:(_,fn)=>run=fn,localRoots:()=>[root],info:()=>{},warn:assert.fail});
  await run();
  assert.deepEqual(sent,[['chatgpt.addToThread'],['chatgpt.openSidebar']]);
  assert.match(clipboard[0],/第 2–3 行/);
  assert.match(clipboard[0],/直接写入并在原文件按段审阅/);
  assert.doesNotMatch(clipboard[0],/仅生成待审草稿/);
  assert(!clipboard[0].includes('my pre-existing edit'));
  assert.match(compose({relative:'a',task:'x',installed:true}),/^\$vscode-review /);
  assert.match(compose({relative:'a',task:'x',installed:false,guide:'/my skill/SKILL.md'}),/my skill\/SKILL.md/);
  assert.equal(selectedLines({...selection,end:{line:3,character:1}}),'第 2–4 行');
  selection.isEmpty=true;await run();
  assert.deepEqual(sent.slice(2),[['chatgpt.addFileToThread',doc.uri],['chatgpt.openSidebar']]);
  input=undefined;await run();
  assert.equal(clipboard.length,2);
  doc.isDirty=true;
  await assert.rejects(run(),/未保存/);
  assert.equal(sent.length,4);
  assert.equal(get(),original);
});
