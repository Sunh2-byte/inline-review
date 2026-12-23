'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createDraft}=require('../src/local-draft');
const {load,writeBatch}=require('../src/files');
const {writtenPlan,previewImage,metrics}=require('../src/source-preview');
const {listen}=require('../src/inbox');
const {submit}=require('../skill/vscode-review/scripts/submit.cjs');

function setup(t){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ir-written-')));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const root=path.join(dir,'project'),base=path.join(dir,'channel');
  fs.mkdirSync(root);fs.mkdirSync(base,{mode:0o700});
  const file=path.join(root,'a.rs');
  const before='\uFEFFfirst\r\nhand edit\r\nlast';
  const after='\uFEFFFIRST\r\nhand edit\r\nLAST';
  const proposal={files:[{path:'a.rs',before,after}]};
  fs.writeFileSync(file,before,{mode:0o751});
  return {root,base,file,before,after,proposal,text:()=>fs.readFileSync(file,'utf8')};
}
function start(root,proposal,guard=()=>{}){
  const live=createDraft(root,proposal,guard,true);
  const id=live.data.files[0].id;
  live.confirmWritten(writeBatch(load(root,proposal)));
  let step=live.initial;
  return {live,id,select(values){
    step=live.action('select',{revision:step.revision,choices:{...step.choices,[id]:values}});
    return step;
  }};
}
test('live review writes once, keeps actual source, restores only one row, preserves BOM, CRLF, mode and pre-existing edits',t=>{
  const {root,file,before,after,proposal,text}=setup(t);
  const {live,id,select}=start(root,proposal);
  assert.equal(text(),after);
  const stat=fs.statSync(file,{bigint:true});
  select([1,0]);
  assert.equal(fs.statSync(file,{bigint:true}).ino,stat.ino);
  assert.equal(fs.statSync(file,{bigint:true}).mtimeNs,stat.mtimeNs);
  assert(live.action('select',{revision:0,choices:{[id]:[-1,-1]}}).conflict);
  assert.equal(text(),after);
  select([1,-1]);
  assert.equal(text(),before.replace('first','FIRST'));
  select([1,0]);assert.equal(text(),after);
  select([-1,-1]);assert.equal(text(),before);
  assert.equal(fs.statSync(file).mode&0o777,0o751);
  assert.throws(()=>live.action('apply',{revision:4}),/不支持/);
});
test('dirty editors, invalid choices, stale source and concurrent external writes do not get overwritten',t=>{
  const {root,file,after,proposal,text}=setup(t);
  let dirty=false;
  const {select}=start(root,proposal,()=>{if(dirty)throw Error('dirty')});
  dirty=true;
  assert.throws(()=>select([-1,0]),/dirty/);
  dirty=false;
  assert.throws(()=>select([0,5]),/无效/);
  assert.equal(text(),after);
  fs.appendFileSync(file,'user edit');
  assert.throws(()=>select([-1,0]),/已变化/);
  assert.throws(()=>select([1,0]),/已变化/);
  assert.equal(text(),after+'user edit');
});
test('only the exact new file can be removed on full rejection and restored on reconsideration',t=>{
  const {root}=setup(t);
  const file=path.join(root,'new.rs');
  const {select}=start(root,{files:[{path:'new.rs',after:'one\ntwo\n',create:true}]});
  select([-1,0]);assert.equal(fs.readFileSync(file,'utf8'),'two\n');
  select([-1,-1]);assert(!fs.existsSync(file));
  select([0,0]);assert.equal(fs.readFileSync(file,'utf8'),'one\ntwo\n');
  fs.renameSync(file,file+'.bak');fs.copyFileSync(file+'.bak',file);
  assert.throws(()=>select([-1,-1]),/已被其他操作更改/);
  assert.equal(fs.readFileSync(file,'utf8'),'one\ntwo\n');
});
test('preflight blocks a changed batch before writing the first file',t=>{
  const {root,proposal,before,text}=setup(t);
  const other=path.join(root,'b.rs');
  fs.writeFileSync(other,'old');
  proposal.files.push({path:'b.rs',before:'old',after:'new'});
  const batch=load(root,proposal);
  fs.writeFileSync(other,'external');
  assert.throws(()=>writeBatch(batch),/已变化/);
  assert.equal(text(),before);
  assert.equal(fs.readFileSync(other,'utf8'),'external');
});
test('multiple deletions sharing a gap and a later edit are re-anchored on disk after a choice',t=>{
  const {root,file}=setup(t);
  fs.writeFileSync(file,'a\nb\nc\nd\ne\n');
  const {live,id,select}=start(root,{files:[{path:'a.rs',before:'a\nb\nc\nd\ne\n',after:'a\nd\nE\n'}]});
  const rows=live.data.files[0].rows;
  const before=writtenPlan(rows,4,1,[0,0,0]);
  assert.deepEqual(before.locations,[1,1,2]);
  assert.equal(before.slots[0].row.index,1);
  const step=select([-1,0,0]);
  assert.equal(fs.readFileSync(file,'utf8'),'a\nb\nd\nE\n');
  assert.deepEqual(writtenPlan(rows,5,1,step.choices[id]).slots.map(s=>s.line),[2,3]);
});
test('live handoff requires a new host and successful editor preflight, version 1 is always preview-only',async t=>{
  const {root,base,before,after,text,proposal}=setup(t);
  const old=listen([root],()=>assert.fail(),base);
  try{await assert.rejects(submit(root,proposal,{base,live:true}),/尚未加载/)}finally{old.close()}
  assert.equal(text(),before);
  let dirty=true;
  const host=listen([root],async(r,d,wait)=>{
    if(wait){
      const live=createDraft(r,d,()=>{if(dirty)throw Error('unsaved')},true);
      assert.equal(text(),before);
      live.confirmWritten(await wait());
      assert.equal(text(),after);
    }
    return {files:1,changes:2,preview:true};
  },base,true);
  const timer=setInterval(()=>host.scan(),15);
  try{
    await assert.rejects(submit(root,proposal,{base,live:true}),/unsaved/);
    assert.equal(text(),before);
    await submit(root,{...proposal,live:true},{base});
    assert.equal(text(),before);
    dirty=false;
    const ack=await submit(root,proposal,{base,live:true});
    assert.equal(ack.written,true);
    assert.equal(ack.inSource,true);
    assert.equal(text(),after);
  }finally{clearInterval(timer);host.close()}
});
test('red overlay shows the old version and leaves adjacent native rows available',t=>{
  const {root,proposal}=setup(t);
  const {live}=start(root,proposal);
  const slots=writtenPlan(live.data.files[0].rows,3,0,[0,0]).slots;
  assert.deepEqual(slots.map(s=>[s.line,s.tools]),[[0,1],[2,2]]);
  const image=previewImage(slots[1],metrics({get:()=>undefined}),{original:true,light:false,tabSize:4,indent:0});
  const svg=Buffer.from(image.uri.split(',')[1],'base64').toString('utf8');
  assert.match(svg,/#492929/);
  assert.match(svg,/>last<\/text>/);
  assert.doesNotMatch(svg,/LAST/);
});
test('a mixed multi-file decision cannot overwrite other files',t=>{
  const {root,file,proposal,after}=setup(t);
  const second=path.join(root,'other.rs');
  fs.writeFileSync(second,'old');
  proposal.files.push({path:'other.rs',before:'old',after:'new'});
  const {live,id,select}=start(root,proposal);
  const other=live.data.files[1].id;
  assert.throws(()=>live.action('select',{revision:0,choices:{[id]:[-1,-1],[other]:[-1]}}),/逐个文件/);
  assert.equal(fs.readFileSync(file,'utf8'),after);
  select([-1,0]);
  assert.equal(fs.readFileSync(second,'utf8'),'new');
});
