'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {entry,plan,compare,merge,payload}=require('../src/core');
const {Tracker}=require('../src/live');
const files=require('../src/files');
const {html}=require('../src/html');
function fixture(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ir-test-')));
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
  const put=(file,text)=>fs.writeFileSync(path.join(root,file),text);
  return {root,put,get:file=>files.read(root,file)};
}
test('red/green replacements form one choice, mixed keep/undo works',()=>{
  const item=entry('a','a\nb\nc\n','x\ny\nc\nz\n');
  assert.equal(item.diff.edits.length,3);
  assert.equal(plan(item,[1,-1,0]).after,'x\nb\nc\n');
  assert.deepEqual(plan(item,[1,-1,0],true),{before:'x\nb\nc\n',after:'x\nb\nc\nz\n',pending:true});
  assert.throws(()=>plan(item,[true,1,1]));
  assert.throws(()=>plan(item,[1]));
});
test('every selection preserves exact EOL, UTF-8, blank and deleted lines when accepting or rejecting all',()=>{
  for(const a of ['','\n','one','a\r\nb\r\n','\uFEFF中文\n\n','🧪\r\n\nabc'])for(const b of ['','\n','two','delta\r\n','😄\n','a\r\nb\n\n']){
    const diff=compare(a,b);
    assert.equal(merge(diff,()=>true),b);assert.equal(merge(diff,()=>false),a);
  }
  assert.equal(plan(entry('a','x','x\ny'),[-1,1]).after,'x\ny');
  assert.equal(plan(entry('a','a\nb\nc\n','a\n'),[1,-1]).after,'a\nc\n');
});
test('preview keeps existing text, selected CRLF and mode bits intact',t=>{
  const {root,put,get}=fixture(t);put('run.py','\uFEFFa\r\nb\r\nc\r\n');
  fs.chmodSync(path.join(root,'run.py'),0o750);
  const items=files.load(root,{files:[{path:'run.py',edits:[{old:'a\nb',new:'A\nB'}]}]});
  assert.equal(get('run.py'),'\uFEFFa\r\nb\r\nc\r\n');
  assert.deepEqual(files.applyProposals(items,{[items[0].id]:[1,0]}),['run.py']);
  assert.equal(get('run.py'),'\uFEFFA\r\nb\r\nc\r\n');
  assert.equal(fs.statSync(path.join(root,'run.py')).mode&0o777,0o750);
  assert.throws(()=>files.applyProposals(items,{[items[0].id]:[1,1]}));
});
test('rejection, partial file creation and create collisions',t=>{
  const {root,get,put}=fixture(t);
  const items=files.load(root,{files:[{path:'new.rs',create:true,after:'fn a() {}\nfn b() {}\n'}]});
  const id=items[0].id;
  assert.deepEqual(files.applyProposals(items,{[id]:[-1,0]}),[]);
  assert.equal(get('new.rs'),null);
  files.applyProposals(items,{[id]:[0,1]});
  assert.equal(get('new.rs'),'fn b() {}\n');
  put('new.rs','manual');
  assert.throws(()=>files.applyProposals(items,{[id]:[1,1]}));
  assert.equal(get('new.rs'),'manual');
});
test('batch preflights disk, editor guard and missing choices before writing any files',t=>{
  const {root,get,put}=fixture(t);
  for(const f of ['a','b'])put(f,'text');
  const items=files.load(root,{files:['a','b'].map(p=>({path:p,before:'text',after:'change'}))});
  const choices=Object.fromEntries(items.map(it=>[it.id,[1]]));
  assert.throws(()=>files.applyProposals(items,{[items[0].id]:[1]}));
  assert.throws(()=>files.applyProposals(items,choices,it=>{if(it.path==='b')throw Error('dirty')}));
  assert.equal(get('a'),'text');
  put('b','my change');
  assert.throws(()=>files.applyProposals(items,choices),/已变化/);
  assert.equal(get('a'),'text');assert.equal(get('b'),'my change');
});
test('reject traversal, links, binary, ambiguous text and duplicate files',t=>{
  const {root,put}=fixture(t);put('a','aaa');put('b','\0test');
  fs.symlinkSync(root,path.join(root,'link'));
  for(const p of ['../a','/a','a/./b','.git/config','.env','foo/.ssh/id_rsa','link/a','b'])assert.throws(()=>files.read(root,p));
  const f={path:'a',before:'aaa',after:'bbb'};
  assert.throws(()=>files.load(root,{files:[f,f]}));
  assert.throws(()=>files.load(root,{files:[{path:'a',edits:[{old:'aa',new:'hi'}]}]}));
  fs.linkSync(path.join(root,'a'),path.join(root,'alias'));
  assert.throws(()=>files.read(root,'a'));
});
test('multi-repo live review preserves prior state and rejected neighboring changes',async t=>{
  const {root,put,get}=fixture(t);
  for(const dir of ['engine','cli','docs','node_modules','.git']){
    fs.mkdirSync(path.join(root,dir));put(dir+'/x.rs','prior\nchange\n');
  }
  const tr=new Tracker();
  assert.equal(await tr.capture([root],()=>false),3);
  const rel='cli/x.rs',p=path.join(root,rel);
  assert.equal(tr.pending.size,0);
  put(rel,'new\nedit\n');tr.refresh(p);
  const first=tr.pending.get(p);
  tr.apply([first],{[first.id]:[1,0]},()=>{});
  assert.throws(()=>tr.apply([first],{[first.id]:[-1,-1]},()=>{}));
  const next=tr.pending.get(p);
  assert.equal(next.diff.edits.length,1);
  tr.apply([next],{[next.id]:[-1]},()=>{});
  assert.equal(get(rel),'new\nchange\n');assert.equal(tr.pending.size,0);
  put(rel,'more\nchanges');tr.refresh(p);const stale=tr.pending.get(p);
  put(rel,'manual\n');assert.throws(()=>tr.apply([stale],{[stale.id]:[-1,-1]},()=>{}));
  tr.pause(p);tr.refresh(p);assert.equal(tr.pending.size,0);assert.equal(get(rel),'manual\n');
});
test('sample always renders as inert text in the page',()=>{
  const injected='</script><script>alert(1)</script>';
  const doc=html('demo',payload([entry('test',injected,'b')],'demo'));
  assert.equal(doc.includes(injected),false);assert.match(doc,/connect-src 'none'/);
  assert.equal((doc.match(/<script /g)||[]).length,1);assert.equal(doc.includes('@NONCE@'),false);
});
test('separate minimap stripes for two close changes in 584 lines, normal and Retina scale',()=>{
  const {overviewLayout}=require('../media/overview');
  const types=Array(586).fill(0);types[25]=-1;types[26]=1;types[29]=-1;types[30]=1;
  for(const ratio of [1,2,3])for(const h of [220,584,788,972]){
    const rows=overviewLayout(types,h,ratio);
    assert.equal(rows.at(-1).bottom,h);
    const marks=rows.filter(row=>row.type);
    assert.deepEqual(marks.map(m=>m.type),[-1,1,-1,1]);
    marks.forEach((m,i)=>{assert.ok(m.paint>=3);if(i)assert.ok(m.top>marks[i-1].top+marks[i-1].paint)});
  }
});
