'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {target,read} = require('./files');

function selectedLines(selection) {
  if (!selection || selection.isEmpty) return '';
  const first = selection.start.line + 1;
  const last = selection.end.line + (selection.end.character === 0 ? 0 : 1);
  return first === last ? '第 '+first+' 行' : '第 '+first+'–'+last+' 行';
}

function compose({relative,lines,task,installed,guide}) {
  const lead = installed ? '$vscode-review ' : '请按本机 '+JSON.stringify(guide)+' 中的 VS Code 草稿流程操作。';
  return lead+'使用新版 submit.cjs 默认模式直接写入并在原文件按段审阅，保留现有修改。不要另开预览页，不要重复写入。由我选择 Keep 或 Undo。\n'+
    '目标文件 '+JSON.stringify(relative)+(lines?'，'+lines:'')+'。\n'+task.trim();
}

// The public Codex commands add editor context and focus its sidebar. They do
// not submit a prompt. The user confirms copying, then edits/sends in Codex.
function registerComposer({v,add,command,info,warn,localRoots}) {
  const guide=path.join(__dirname,'..','skill','vscode-review','SKILL.md');
  const skill=path.join(os.homedir(),'.agents','skills','vscode-review');
  const installed=()=>fs.existsSync(path.join(skill,'SKILL.md')) &&
    fs.existsSync(path.join(skill,'scripts','submit.cjs'))&&fs.existsSync(path.join(skill,'src','files.js'));
  const hasCodex=()=>!!v.extensions.getExtension('openai.chatgpt');
  const enable=()=>v.commands.executeCommand('setContext','inlineReview.canCompose',
    !!(hasCodex() && !v.env.remoteName && process.platform!=='win32' && v.workspace.isTrusted &&
      localRoots().length && v.workspace.getConfiguration('inlineReview').get('showCodexDrafts',true)));
  add(v.extensions.onDidChange(enable));
  add(v.workspace.onDidChangeWorkspaceFolders(enable));
  add(v.workspace.onDidChangeConfiguration(e=>{if(e.affectsConfiguration('inlineReview.showCodexDrafts'))enable()}));
  enable();
  command('request',async()=>{
    if(!v.workspace.isTrusted||v.env.remoteName||process.platform==='win32')
      throw Error('请在受信任的本地 macOS 或 Linux 项目中使用。');
    if(!hasCodex())throw Error('请先安装并启用 OpenAI 官方 Codex 扩展 (openai.chatgpt)。');
    if(!v.workspace.getConfiguration('inlineReview').get('showCodexDrafts',true))
      throw Error('请先在设置中启用 inlineReview.showCodexDrafts。');
    const ed=v.window.activeTextEditor, doc=ed?.document;
    const folder=doc?.uri.scheme==='file'&&v.workspace.getWorkspaceFolder(doc.uri);
    if(!folder||folder.uri.scheme!=='file')throw Error('请先打开工作区内的源文件。');
    if(doc.isDirty)throw Error('当前文件有未保存的编辑，请先处理再创建草稿。');
    const root=folder.uri.fsPath,rel=path.relative(root,doc.uri.fsPath).split(path.sep).join('/');
    if(target(root,rel)!==doc.uri.fsPath||read(root,rel)===null)
      throw Error('请打开可审阅的本地文本文件。');
    const version=doc.version,selection=ed.selection,lines=selectedLines(selection);
    const relative=v.workspace.asRelativePath(doc.uri);
    const task=await v.window.showInputBox({
      title:'Codex 修改并审阅 · '+path.basename(rel)+' · '+(lines||'整个文件'),
      prompt:'回车复制请求并附加'+(lines?'选区':'文件')+'。在侧栏发送后直接写入，Undo 可按段还原。',
      placeHolder:'描述要改的内容，例如「简化这段帮助文字」',
      validateInput:value=>value.trim()?undefined:'请输入修改要求'
    });
    if(!task?.trim())return;
    if(ed!==v.window.activeTextEditor||doc.version!==version||doc.isDirty||
       !ed.selection.isEqual(selection)||!v.workspace.getWorkspaceFolder(doc.uri))
      throw Error('文件或选区已变化，请重新发起。');
    const prompt=compose({relative,lines,task,installed:installed(),guide});
    await v.env.clipboard.writeText(prompt);
    const shortcut=process.platform==='darwin'?'⌘V':'Ctrl+V';
    try{
      if(lines)await v.commands.executeCommand('chatgpt.addToThread');
      else await v.commands.executeCommand('chatgpt.addFileToThread',doc.uri);
      await v.commands.executeCommand('chatgpt.openSidebar');
      info('已复制审阅请求。在 Codex 输入框按 '+shortcut+'，确认后发送。');
    }catch{
      warn('请求已复制。请打开 Codex 侧栏，确认文件和选区后按 '+shortcut+' 粘贴发送。');
    }
  });
}
module.exports={registerComposer,selectedLines,compose};
