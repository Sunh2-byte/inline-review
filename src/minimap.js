'use strict';
const {merge} = require('./core');

// VS Code draws Quick Diff in the actual minimap gutter. Compare only the
// outstanding proposals against the unchanged source, never against Git HEAD.
function pendingText(rows, choices) {
  return merge({rows}, i => !choices[i]).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

function minimap(v) {
  const scheme = 'inline-review-pending';
  const changed = new v.EventEmitter();
  const retired = new WeakMap();
  const openModel = uri => v.workspace.textDocuments?.find(d=>d.uri.toString()===uri.toString());
  let files = new Map(), models = new Map(), control, group;
  const provider = v.workspace.registerTextDocumentContentProvider(scheme, {
    onDidChange: changed.event,
    provideTextDocumentContent(uri) { return models.get(uri.toString())?.text ?? retired.get(openModel(uri)); }
  });
  const diff = {
    provideOriginalResource(uri) {
      if (uri.scheme === 'file') return files.get(uri.fsPath)?.uri;
    }
  };
  function release() {
    control?.dispose();
    control = group = undefined;
    files.clear();
    models.clear();
  }
  function sync(list) {
    const next = new Map(), notify = [];
    for (const f of list) {
      const choices = f.session.choices[f.id];
      if (f.created || !choices.includes(0)) continue;
      const old = files.get(f.full);
      if (old?.id === f.id && old.revision === f.session.revision) {
        next.set(f.full, old);
        continue;
      }
      const uri = f.uri.with({scheme});
      const item = {uri, id:f.id, revision:f.session.revision, original:f.original,
        text:f.session.live?merge(f,i=>choices[i]===1).replace(/^\uFEFF/,'').replace(/\r\n/g,'\n')
          :pendingText(f.rows, choices), index:choices.indexOf(0)};
      next.set(f.full, item);
      if (old?.id === f.id ? item.text !== old.text : openModel(uri)) notify.push(uri);
    }
    // VS Code sometimes retains virtual documents after disposing the source
    // control. Flush cached proposals and refresh the same URI on reconsider.
    for (const [name,item] of files) {
      if (next.get(name)?.id === item.id) continue;
      const doc = openModel(item.uri);
      if (doc) {
        retired.set(doc, item.original);
        models.delete(item.uri.toString());
        changed.fire(item.uri);
      }
    }
    if (!next.size) { release(); return; }
    const different = next.size !== files.size ||
      [...next].some(([name, item]) => files.get(name)?.id !== item.id);
    files = next;
    models = new Map([...files.values()].map(item => [item.uri.toString(), item]));
    if (!control) {
      // No root URI. Existing repository providers stay first for project files.
      control = v.scm.createSourceControl('inlineReviewDraft', 'Inline Review · 草稿');
      control.inputBox.visible = false;
      control.count = 0;
      group = control.createResourceGroup('pending', '待审文件');
      control.quickDiffProvider = diff;
    } else if (different) {
      // Invalidate the editor's cached list of applicable diff providers.
      control.quickDiffProvider = undefined;
      control.quickDiffProvider = diff;
    }
    if (different || notify.length) {
      group.resourceStates = [...files].map(([name,item]) => ({
        resourceUri:v.Uri.file(name), command:{title:'定位待审行',command:'inlineReview.codexAction',
          arguments:[item.id,'source',item.index,item.revision]}
      }));
    }
    for (const uri of notify) changed.fire(uri);
  }
  return {sync, dispose() { release(); provider.dispose(); changed.dispose(); }};
}

module.exports = {minimap,pendingText};
