'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sample } = require('../src/demo');
const { load } = require('../src/files');
const { plan } = require('../src/core');
const proposal = require('../examples/changes.json');

test('read-only examples and the live walkthrough have two independent decisions', t => {
  const page = sample();
  assert.equal(page.mode, 'demo');
  assert.deepEqual(page.files.map(file => file.count), [2, 1, 2]);
  assert.deepEqual(proposal.files.map(file => file.path), ['examples/client.js']);
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ir-demo-')));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  fs.mkdirSync(path.join(root, 'examples'));
  const target = path.join(root, 'examples/client.js');
  fs.copyFileSync(require.resolve('../examples/client.js'), target);
  const [file] = load(root, proposal);
  assert.equal(file.diff.edits.length, 2);
  const mixed = plan(file, [1, -1], true);
  assert.equal(mixed.after, file.before.replace('timeoutMs: 3000', 'timeoutMs: 5000'));
  assert.equal(plan(file, [-1, -1], true).after, file.before);
  assert.equal(fs.readFileSync(target, 'utf8'), file.before);
});
