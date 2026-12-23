'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {setTimeout:pause}=require('node:timers/promises');
const {directory, trusted, readJSON, writeJSON, token, jobName, MAX, validate} =
  require('../skill/vscode-review/scripts/submit.cjs');

// Only an editor window may consume a proposal. There is no message type for
// selecting, accepting, or applying changes over this channel.
function listen(roots, receive, base = directory(), live = false) {
  const dir = path.join(trusted(base), 'ide-' + token());
  fs.mkdirSync(dir, {mode:0o700});
  const who = path.join(dir,'workspace.json');
  writeJSON(who, {version:1,roots,live:live?2:0});
  let closed = false;
  const seen = new Set();
  async function take(job) {
    let result;
    try {
      const message = readJSON(path.join(trusted(job),'draft.json'), MAX);
      const {root,draft,expiry} = message;
      const direct=live&&message.version===2;
      if ((!direct&&message.version!==1) || !Number.isFinite(expiry) || Date.now() >= expiry || expiry > Date.now()+30000)
        throw Error('提案已过期');
      if (!draft || !validate(root, draft, roots) || fs.realpathSync(root) !== root)
        throw Error('提案超出本工作区');
      async function waitForWrite(){
        if(closed||Date.now()>=expiry)throw Error('编辑器已关闭或请求已超时');
        writeJSON(path.join(trusted(job),'ready.json'),{ready:true});
        while(!closed&&Date.now()<expiry&&fs.existsSync(job)){
          const pathWritten=path.join(trusted(job),'written.json');
          if(fs.existsSync(pathWritten)){
            const ack=readJSON(pathWritten);
            if(ack.written!==true)throw Error('未确认写入');
            return ack.created;
          }
          await pause(45);
        }
        throw Error('未收到写入确认');
      }
      const receipt = await receive(root,{files:draft.files},direct?waitForWrite:null);
      result = {delivered:true, files:receipt.files, changes:receipt.changes, preview:receipt.preview};
      if(direct)result.written=true;
    } catch(e) {
      result = {delivered:false, error:String(e.message).slice(0,500)};
    }
    try {
      writeJSON(path.join(trusted(job),'receipt.json'),result);
    } catch(e) { if (e.code !== 'ENOENT') console.warn('Inline Review', e.message); }
  }
  function scan() {
    if (closed) return;
    try {
      const names = new Set(fs.readdirSync(dir).filter(n => jobName.test(n)));
      for (const name of seen) if (!names.has(name)) seen.delete(name);
      for (const name of names) {
        if (seen.has(name)) continue;
        const job = path.join(dir,name);
        if (!fs.existsSync(path.join(job,'draft.json'))) continue;
        seen.add(name);
        void take(job);
      }
    } catch(e) { console.warn('Inline Review',e.message); }
  }
  const tick = setInterval(() => {
    try { const now = new Date(); fs.utimesSync(who, now, now); }
    catch(e) { console.warn('Inline Review',e.message); }
  },10000);
  tick.unref();
  return {scan, close() {
    if (closed) return;
    closed = true;
    clearInterval(tick);
    try { fs.unlinkSync(who); } catch {}
    try { fs.rmdirSync(dir); } catch {}
  }};
}
module.exports = {listen};
