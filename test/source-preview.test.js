'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compare}=require('../src/core');
const {sourceSlots,metrics,caption,indentation,previewImage}=require('../src/source-preview');
const group=(before,after,focus)=>sourceSlots(compare(before,after).edits.map(row=>({row})),before.split('\n').length,focus);
const mock=options=>({get:key=>options[key]});
const {sourcePlan,writtenPlan,placeBlockActions,replacement}=require('../src/source-preview');
const {pendingText,minimap}=require('../src/minimap');

test('Keep replaces the old line in place, Undo restores it, only unhandled rows reserve space',()=>{
  const diff=compare('one\ntwo\nthree\nend\n','ONE\nTWO\nTHREE\nend\n');
  const edits=diff.edits.map(row=>({row}));
  const pending=sourcePlan(edits,5,0,[0,0,0]);
  assert.equal(pending.slots.length,3);
  const partial=sourcePlan(edits,5,0,[1,0,-1]);
  assert.deepEqual(partial.slots.map(s=>[s.line,s.anchor,s.tools]),[[1,2,1]]);
  assert.deepEqual(partial.kept.map(r=>r.next),['ONE\n']);
  assert.equal(pendingText(diff.rows,[1,0,-1]),'one\nTWO\nthree\nend\n');
  const complete=sourcePlan(edits,5,0,[1,-1,-1]);
  assert.deepEqual(complete.slots,[]);
  assert.deepEqual(complete.gaps,[]);
  assert.equal(complete.kept.length,1);
  assert.equal(sourcePlan(edits,5,0,[0,0,0]).slots.length,3);
});
test('new text preserves source indentation, literal spacing, non-BMP characters and comment styling',()=>{
  const before='    /// 经 Host 管理。',after='    /// 通过 Host 管理。\n';
  assert.deepEqual(replacement(before,after,4),{start:8,label:'通过\u00a0Host\u00a0管理。',kind:'comment'});
  for(const [a,b] of [['abc','abcd'],['abc','ab'],['','   x   y'],['abc',''],['a🐺','a🐱'],['\thello','\thi']]){
    const {start,label}=replacement(a,b,4);
    assert.equal(a.slice(0,start)+label.replaceAll('\u00a0',' '),b);
  }
  assert.equal(replacement('about = "a";','about = "b";',4).kind,'string');
});
test('decided insertions and deletions do not steal a pending slot or keep a minimap mark',()=>{
  const diff=compare('one\nlast\n','one\nA\nB\nlast\n');
  const edits=diff.edits.map(row=>({row}));
  const partial=sourcePlan(edits,3,0,[1,0]);
  assert.deepEqual(partial.slots.map(s=>s.row.next),['B\n']);
  assert.equal(partial.gaps.length,0);
  assert.equal(pendingText(diff.rows,[1,0]),'one\nB\nlast\n');
  assert.equal(sourcePlan(edits,3,0,[1,-1]).gaps[0].rows[0].next,'A\n');
  assert.equal(sourcePlan(edits,3,0,[-1,-1]).gaps.length,0);
  const del=compare('one\ntwo\n','one\n');
  assert.equal(pendingText(del.rows,[0]),'one\n');
  assert.equal(pendingText(del.rows,[1]),'one\ntwo\n');
});
test('temporary minimap provider is restricted to reviewed resources and releases them after the last choice',()=>{
  let provider,control,closed=0,events=0;
  const api={EventEmitter:class{fire(){events++}dispose(){}},
    workspace:{registerTextDocumentContentProvider(s,p){provider=p;return {dispose(){}}}},
    scm:{createSourceControl(id,name,root){
      assert.equal(root,undefined);
      return control={inputBox:{},createResourceGroup(){return {}},dispose(){closed++}};
    }},Uri:{file:path=>path}};
  const m=minimap(api);
  const f={id:'1',full:'/repo/a.rs',uri:{with:()=>({toString:()=>'/virtual/a.rs'})},
    rows:compare('a\nb\n','A\nB\n').rows,session:{revision:0,choices:{1:[0,0]}}};
  m.sync([f]);
  assert.equal(control.inputBox.visible,false);
  assert.equal(control.count,0);
  const diff=control.quickDiffProvider;
  const uri=diff.provideOriginalResource({scheme:'file',fsPath:f.full});
  assert.equal(diff.provideOriginalResource({scheme:'file',fsPath:'/other.rs'}),undefined);
  assert.equal(diff.provideOriginalResource({scheme:'git',fsPath:f.full}),undefined);
  assert.equal(provider.provideTextDocumentContent(uri),'A\nB\n');
  f.session={revision:1,choices:{1:[1,0]}};
  m.sync([f]);m.sync([f]);
  assert.equal(events,1);
  assert.equal(provider.provideTextDocumentContent(uri),'a\nB\n');
  f.session={revision:2,choices:{1:[1,-1]}};
  m.sync([f]);
  assert.equal(closed,1);
  assert.equal(provider.provideTextDocumentContent(uri),undefined);
  assert.equal(diff.provideOriginalResource({scheme:'file',fsPath:f.full}),undefined);
  m.dispose();
});

test('source editor aligns two independent suggestions under their originals',()=>{
  const before=Array.from({length:584},(_,i)=>'// original '+(i+1)).join('\n')+'\n';
  const slots=group(before,before.replace('original 26','new 26').replace('original 29','new 29'));
  assert.deepEqual(slots.map(s=>[s.line,s.tools,s.anchor]),[[25,25,26],[28,28,29]]);
  assert.equal(slots[0].row.next,'// new 26\n');
});
test('adjacent replacements have distinct previews and do not draw across controls',()=>{
  const slots=group('original\nx\ny\nz\nend\n','original\nX\nY\nZ\nend\n');
  assert.deepEqual(slots.map(s=>s.anchor),[2,3,4]);
  assert.deepEqual(slots.map(s=>s.tools),[1,3,4]);
  assert.deepEqual(slots.map(s=>s.compact),[false,true,true]);
});
test('block previews keep old lines together and controls follow the last new line',()=>{
  const before='start\nold one\nold two\nseparator\nremove this\nand this\n';
  const after='start\nnew one\nnew two\nnew three\nseparator\n';
  const diff=compare(before,after);
  const {blocks}=writtenPlan(diff.rows,6,4,[0,0,0,0,0]);
  const footers=placeBlockActions(blocks,6,blocks.map(block=>block.preview));
  assert.deepEqual(footers.map(b=>[b.row.index,b.preview,b.tools,b.inline]),[[0,1,4,false],[3,5,5,true]]);
  assert.deepEqual(blocks[0].rows.map(r=>r.old).filter(Boolean),['old one\n','old two\n']);
  assert.deepEqual(writtenPlan(diff.rows,6,4,[1,1,1,0,0]).blocks.map(b=>b.row.index),[3]);
  const tail=compare('start\nbefore','start\nafter');
  const {blocks:last}=writtenPlan(tail.rows,2,0,[0]);
  assert.deepEqual(placeBlockActions(last,2,[1]).map(b=>[b.tools,b.inline]),[[1,true]]);
});
test('all inserted rows, EOF changes, empty files and deletions are reachable without writing',()=>{
  for(const [a,b] of [['a\nb\n','a\nX\nY\nb\n'],['last','new'],['','x\ny\n'],
    ['a\nb','z\ny'],['a\nb\n','a\n'],['a\nb\n','x\ny\nz\nu\n'],['a\n','hello\na\n']]){
    const edits=compare(a,b).edits;
    for(let i=0;i<edits.length;i++){
      const slots=group(a,b,i),lines=a.split('\n').length;
      assert(slots.some(s=>s.row.index===i));
      for(const s of slots)for(const n of [s.line,s.anchor,s.tools])assert(n>=0 && n<lines);
      assert.equal(new Set(slots.map(s=>s.tools)).size,slots.length);
      for(const s of slots)assert(!slots.some(z=>z!==s&&z.anchor===s.tools));
    }
  }
});
test('editor metrics, indentation and virtual text preserve tabs, EOL and escaped source',()=>{
  const m=metrics(mock({fontSize:12,lineHeight:0,codeLensFontSize:0,fontFamily:'Menlo'}),'darwin');
  assert.equal(m.baseline,13);
  assert.equal(m.space,15);
  assert.equal(indentation('\t  a',4),6);
  assert.equal(caption({old:'x\r\n',next:'x\n'}),'x   [CRLF → LF]');
  assert.equal(caption({old:null,next:'\n'}),'↵');
  const [s]=group('one\n','  <t>&"中文"\n');
  const img=previewImage(s,m,{choice:0,light:false,tabSize:4,indent:0});
  const svg=Buffer.from(img.uri.split(',')[1],'base64').toString();
  assert(!svg.includes('<t>'));
  assert(svg.includes('  &lt;t&gt;&amp;&quot;中文&quot;'));
  assert(svg.includes('height="28"'));
  assert.match(img.margin,/^-28px -2560px/);
  assert.equal(metrics(mock({fontSize:15,lineHeight:24,codeLensFontSize:10})).space,16);
});
