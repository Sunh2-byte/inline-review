'use strict';
// A single-use handoff to an already open, trusted local editor.
// Live edits are written here, with the sender's permissions, after editor
// preflight. The host never supplies a path or code to write to this process.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {randomBytes} = require('node:crypto');
const {parseArgs} = require('node:util');
const {setTimeout: pause} = require('node:timers/promises');
const MAX = 24 * 1024 * 1024;
const hostName = /^ide-[a-f0-9]{24}$/;
const jobName = /^job-[a-f0-9]{24}$/;
const token = () => randomBytes(12).toString('hex');

function trusted(dir) {
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077))
    throw Error('临时目录不是本用户的私有目录');
  return dir;
}
function directory() {
  if (typeof process.getuid !== 'function') throw Error('此版本需要本地 macOS 或 Linux');
  const dir = path.join(fs.realpathSync(os.tmpdir()), 'inline-review-' + process.getuid());
  try { fs.mkdirSync(dir, {mode: 0o700}); } catch(e) { if (e.code !== 'EEXIST') throw e; }
  return trusted(dir);
}
function readJSON(file, limit = 128 * 1024) {
  const fd = fs.openSync(file, fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.uid !== process.getuid() || st.nlink !== 1 || (st.mode & 0o077) || st.size > limit)
      throw Error('不安全的临时文件或内容过大');
    return JSON.parse(fs.readFileSync(fd, 'utf8'));
  } finally { fs.closeSync(fd); }
}
function writeJSON(file, data) {
  const encoded = JSON.stringify(data);
  if (Buffer.byteLength(encoded) > MAX) throw Error('草稿超过 24 MiB');
  const tmp = file + '.' + token();
  fs.writeFileSync(tmp, encoded, {mode: 0o600, flag: 'wx'});
  try { fs.renameSync(tmp, file); } catch(e) { fs.unlinkSync(tmp); throw e; }
}
function within(folder, file) {
  const rel = path.relative(folder, file);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}
function validate(root, draft, roots) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || path.normalize(root) !== root ||
      root === path.parse(root).root || !Array.isArray(roots) || !roots.length)
    throw Error('无效的项目根目录');
  if (!draft) return roots.some(dir => within(dir, root) || within(root, dir));
  if (!Array.isArray(draft.files) || !draft.files.length || draft.files.length > 100)
    throw Error('需要 1 到 100 个文件');
  return draft.files.every(file => {
    const rel = file?.path;
    if (typeof rel !== 'string' || /[\x00-\x1f\\]/.test(rel) || path.isAbsolute(rel) ||
        rel.split('/').some(x => !x || x === '.' || x === '..')) throw Error('需要项目内的相对文件路径');
    const full = path.resolve(root, rel);
    return roots.some(dir => dir !== full && within(dir, full));
  });
}
function locate(root, draft, base = directory()) {
  const candidates = [];
  for (const name of fs.readdirSync(base)) {
    if (!hostName.test(name)) continue;
    try {
      const dir = trusted(path.join(base, name));
      const file = path.join(dir, 'workspace.json');
      if (Date.now() - fs.statSync(file).mtimeMs > 45000) continue;
      const meta = readJSON(file);
      if (meta.version === 1 && validate(root, draft, meta.roots)) {
        const score = meta.roots.includes(root) ? 1 : 0;
        candidates.push({dir, score});
      }
    } catch(e) { if (e.code === 'ENOENT') continue; }
  }
  candidates.sort((a,b) => b.score - a.score);
  if (!candidates.length) throw Error('没有匹配的接收窗口。请在本地 VS Code 打开覆盖全部草稿文件的受信任项目，启用 Inline Review 1.3+ 和「接收 Codex 草稿」。');
  if (candidates[1]?.score === candidates[0].score) throw Error('多个 VS Code 窗口匹配，请指定更精确的根目录或只保留一个匹配窗口。');
  return candidates[0].dir;
}
function fileTools(){
  const standalone=path.join(__dirname,'../src/files.js');
  return require(fs.existsSync(standalone)?standalone:'../../../src/files.js');
}
function checkLive(dir){
  if(readJSON(path.join(dir,'workspace.json')).live!==2)
    throw Error('当前窗口尚未加载 Inline Review 1.4.3，请处理原草稿后重载该窗口。没有写入。');
}
async function submit(root, draft, {base, timeout = 9000,live=false} = {}) {
  const name = 'job-' + token();
  const host=locate(root,draft,base);
  if(live)checkLive(host);
  const tools=live&&fileTools();
  const items=live&&tools.load(root,draft);
  // Bind preflight to both exact snapshots. Never read a write payload from the
  // editor, and never reinterpret an old preview-only client as a live edit.
  if(live)draft={files:items.map(({path,before,after,created})=>({path,before,after,create:created}))};
  const job = path.join(host,name);
  fs.mkdirSync(job, {mode: 0o700});
  const expiry = Date.now() + timeout;
  let written=false;
  try {
    writeJSON(path.join(job, 'draft.json'), {version:live?2:1, root, draft, expiry});
    do {
      await pause(100);
      if(live&&!written&&fs.existsSync(path.join(job,'ready.json'))){
        if(Date.now()>=expiry||readJSON(path.join(trusted(job),'ready.json')).ready!==true)
          throw Error('编辑器检查已过期，没有写入');
        const created=tools.writeBatch(items);
        written=true;
        writeJSON(path.join(job,'written.json'),{written:true,created});
      }
      let reply;
      try { reply = readJSON(path.join(job,'receipt.json')); }
      catch(e) { if (e.code === 'ENOENT') continue; throw e; }
      if (reply.delivered !== true) throw Error(reply.error || 'VS Code 无法接收这份草稿');
      if(live){
        if(!written||reply.written!==true)throw Error('没有收到已写入审阅的确认');
        return {delivered:true,written:true,files:items.length,changes:reply.changes,inSource:reply.preview};
      }
      return {delivered:true, files:reply.files, changes:reply.changes, preview:reply.preview};
    } while (Date.now() < expiry);
    throw Error('未收到确认，请先查看 VS Code 的「Codex 草稿」，避免重复发送。');
  } catch(error){
    if(written)throw Error('文件已写入，请勿重试。审阅未确认，请核对本地文件。'+error.message);
    throw error;
  } finally {
    for (const file of ['draft.json','receipt.json','ready.json','written.json']) {
      try { fs.unlinkSync(path.join(job, file)); } catch {}
    }
    try { fs.rmdirSync(job); } catch {}
  }
}
async function main() {
  const {values} = parseArgs({options: {root:{type:'string'}, check:{type:'boolean'},preview:{type:'boolean'}}});
  const root = fs.realpathSync(values.root || process.cwd());
  const live=!values.preview;
  if (values.check) {
    const dir=locate(root);
    if(live)checkLive(dir);
    console.log('VS Code · Inline Review 已就绪 · '+(live?'直接写入，逐行审阅':'先预览再写入'));return;
  }
  let size = 0;
  const chunks = [];
  for await (const data of process.stdin) {
    size += data.length;
    if (size > MAX) throw Error('草稿超过 24 MiB');
    chunks.push(data);
  }
  let draft;
  try { draft = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(chunks))); }
  catch { throw Error('请通过标准输入提供 UTF-8 JSON 草稿'); }
  if (!draft || !Array.isArray(draft.files)) throw Error('需要 files 数组');
  console.log(JSON.stringify(await submit(root, {files:draft.files},{live})));
}
if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = 1; });
module.exports = {directory, trusted, readJSON, writeJSON, token, jobName, MAX, validate, locate, submit};
