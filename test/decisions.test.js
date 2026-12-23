'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {Decisions} = require('../src/decisions');
const {contributes} = require('../package.json');

test('Keep and Undo both reopen their row, redo restores the choice and a new choice drops redo',()=>{
  const history = new Decisions();
  history.record([0,0],[1,0],'edit');
  history.record([1,0],[1,-1],'edit');
  const first = history.prepare([1,-1],'undo');
  assert.deepEqual(first,{values:[1,0],index:1});
  assert.deepEqual(history.prepare([1,-1],'undo'),first); // No ack yet
  history.record([1,-1],first.values,'undo');
  assert.deepEqual(history.prepare([1,0],'undo'),{values:[0,0],index:0});
  assert.deepEqual(history.prepare([1,0],'redo'),{values:[1,-1],index:1});
  history.record([1,0],[1,1],'edit');
  assert.equal(history.prepare([1,1],'redo'),undefined);
});

test('one file-wide undo restores the exact mix and skips untouched choices',()=>{
  const h = new Decisions();
  h.record([1,0,-1],[1,1,1],'edit');
  const step = h.prepare([1,1,1],'undo');
  assert.deepEqual(step,{values:[1,0,-1],index:1});
  h.record([1,1,1],step.values,'undo');
  const redo = h.prepare(step.values,'redo');
  assert.deepEqual(redo,{values:[1,1,1],index:1});
  h.record(step.values,redo.values,'redo');
  assert.equal(h.redo.length,0);
  assert.equal(h.undo.length,1);
});

test('unrelated updates leave history intact, another client or a stale response cannot be replayed',()=>{
  const h = new Decisions();
  h.record([0,0],[1,0],'edit');
  h.record([1,0],[1,0]);
  assert.equal(h.undo.length,1);
  assert.equal(h.prepare([-1,0],'undo'),undefined);
  h.record([1,0],[1,-1]);
  assert.equal(h.undo.length+h.redo.length,0);
  h.record([1,-1],[0,0],'edit');
  h.record([0,0],[0,-1],'undo');
  assert.equal(h.undo.length+h.redo.length,0);
});

test('decision history is capped and isolated, typing can release all shortcuts',()=>{
  const h = new Decisions();
  for(let i=0;i<220;i++)h.record([i%2],[(i+1)%2],'edit');
  assert.equal(h.undo.length,100);
  assert.equal(new Decisions().undo.length,0);
  h.clear();
  assert.equal(h.prepare([0],'undo'),undefined);
  const keys=contributes.keybindings.filter(k=>k.command.endsWith('Decision'));
  assert(keys.some(k=>k.mac==='cmd+z'));
  assert(keys.some(k=>k.key==='ctrl+z'));
  for(const k of keys){
    assert.match(k.when,/editorTextFocus/);
    assert.match(k.when,/resourceScheme == file/);
    assert.match(k.when,/resourceScheme == inline-review/);
    assert.match(k.when,/inlineReview.can(Undo|Redo)Decision/);
    assert.match(k.when,/!inDiffEditor/);
  }
  for(const entry of contributes.menus['editor/title'].filter(e=>/DraftFile$/.test(e.command)))
    assert.equal(entry.when,'inlineReview.hasPending');
});
