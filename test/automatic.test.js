'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const {Automatic}=require('../src/automatic');
const {observeWrite}=require('../src/local-draft');
const {eligible}=require('../src/live');

function fixture(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'inline-auto-')));
  const file=path.join(root,'old.rs'),seen=[],dirty=new Set(),warn=[];
  fs.writeFileSync(file,'already changed\n');
  const app=new Automatic({roots:[root],dirty:full=>dirty.has(full),refresh(){},warn:s=>warn.push(s),
    review:{async observe(change,reveal){seen.push({...change,reveal})},release(){}}});
  t.after(()=>{app.dispose();fs.rmSync(root,{recursive:true,force:true});assert.deepEqual(warn,[])});
  return {app,root,file,seen,dirty};
}
test('baseline includes preexisting edits, writes settle once and do not echo',async t=>{
  const {app,file,seen}=fixture(t);
  await app.start([file]);
  assert.equal(app.snapshot.total,Buffer.byteLength('already changed\n'));
  app.flush(file,false);
  fs.writeFileSync(file,'interim');app.schedule(file);
  fs.writeFileSync(file,'new\n');app.schedule(file,true);
  await delay(500);
  assert.equal(seen.length,1);
  assert.equal(seen[0].before,'already changed\n');
  assert.equal(seen[0].after,'new\n');
  assert.equal(seen[0].created,false);
  assert.equal(seen[0].reveal,true);
  fs.writeFileSync(file,'already changed\n');app.remember(file);
  app.flush(file,false);
  assert.equal(seen.length,1);
  assert.equal(app.snapshot.total,Buffer.byteLength('already changed\n'));
});
test('manual save, unsaved work, missing and unsafe files never become proposals',async t=>{
  const {app,root,file,seen,dirty}=fixture(t);
  await app.start();
  dirty.add(file);
  fs.writeFileSync(file,'typed');app.flush(file,true);
  dirty.clear();app.saved(file);app.flush(file,false);
  for(const rel of ['.env','.ssh/id_rsa','.git/config','node_modules/pkg/a.ts','build/x.js','a.pem','out/foo.py','../x.md']){
    assert.equal(eligible(rel),false);
  }
  const link=path.join(root,'alias.rs');
  fs.symlinkSync(file,link);app.flush(link,true);
  fs.writeFileSync(file,Buffer.from([0,1]));app.flush(file,false);
  fs.writeFileSync(file,'updated\n');app.flush(file,false);
  fs.unlinkSync(file);app.flush(file,false);
  assert.equal(seen.length,0);
  fs.writeFileSync(file,'recreated');app.schedule(file,true);
  await delay(470);
  assert.equal(seen.length,0);
  app.dispose();
  app.schedule(file,true);
  assert.equal(app.queue.size,0);
});
test('only fresh new code files carry a creation stamp, open files take priority',async t=>{
  const {app,root,file,seen}=fixture(t);
  await app.start([file]);
  const added=path.join(root,'new.js');
  await delay(10);
  fs.writeFileSync(added,'fresh\n');
  app.schedule(added,true);
  fs.writeFileSync(file,'changed');app.schedule(file);
  await delay(480);
  assert.deepEqual(seen.map(c=>[c.created,c.reveal]),[[true,true],[false,false]]);
  const session=observeWrite(seen[0],()=>{});
  const id=session.data.files[0].id;
  fs.writeFileSync(added,'later');
  assert.throws(()=>session.action('select',{revision:0,choices:{[id]:[-1]}}),/已变化/);
  assert.equal(fs.readFileSync(added,'utf8'),'later');
});
test('observe reuses written actions without writing on receipt or on Keep',async t=>{
  const {app,file,seen}=fixture(t);
  await app.start();
  fs.writeFileSync(file,'replaced\nextra\n');
  const stat=()=>fs.statSync(file,{bigint:true}).mtimeNs;
  const mtime=stat();
  app.flush(file,false);
  const review=observeWrite(seen[0],()=>{}),id=review.data.files[0].id;
  assert.equal(review.data.mode,'written');
  const choose=(revision,values)=>review.action('select',{revision,choices:{[id]:values}});
  choose(0,[1,0]);
  assert.equal(stat(),mtime);
  choose(1,[1,-1]);
  assert.equal(fs.readFileSync(file,'utf8'),'replaced\n');
  choose(2,[1,0]);
  assert.equal(fs.readFileSync(file,'utf8'),'replaced\nextra\n');
  fs.writeFileSync(file,'drift\n');
  assert.throws(()=>observeWrite(seen[0],()=>{}),/已变化/);
});
