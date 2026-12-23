'use strict';

// Information markers get a line in the native minimap. Each is a real review
// suggestion with two explicit quick fixes. Do not generate fix-all/save edits.
function reviewHints(v) {
  const source = 'Inline Review';
  const markers = v.languages.createDiagnosticCollection(source);
  const files = new Map();
  const quickFix = v.CodeActionKind.QuickFix;
  const provider = v.languages.registerCodeActionsProvider({scheme:'file'}, {
    provideCodeActions(doc, range, context) {
      const item = files.get(doc.uri.toString());
      if (!item || doc.isDirty || doc.version !== item.version ||
          item.revision !== item.file.session.revision ||
          (context.only && !context.only.contains(quickFix))) return;
      const actions = [];
      for (const diagnostic of context.diagnostics) {
        if (diagnostic.source !== source) continue;
        const entry = item.lines.get(diagnostic.range.start.line);
        if (!entry || !entry.marker.range.isEqual(diagnostic.range)) continue;
        const {index} = entry;
        for (const [op,title] of [['keep','Keep · 保留建议'],['reject','Undo · 保留原文']]) {
          const action = new v.CodeAction(title, quickFix);
          action.diagnostics = [diagnostic];
          action.command = {title,command:'inlineReview.codexAction',
            arguments:[item.file.id,op,index,item.revision]};
          actions.push(action);
        }
      }
      return actions;
    }
  }, {providedCodeActionKinds:[quickFix]});

  function sync(list) {
    const active = new Set();
    for (const {file,doc,slots} of list) {
      if (!slots.length) continue;
      const key = doc.uri.toString();
      active.add(key);
      const old = files.get(key);
      const {revision} = file.session;
      if (old?.file === file && old.revision === revision &&
          old.focus === file.focus && old.version === doc.version) continue;
      const lines = new Map();
      for (const {line,row,rows} of slots) {
        // Anchor at EOL so no identifier in the source is underlined.
        const end = doc.lineAt(line).range.end;
        const kind = row.next === null ? '删除' : row.old === null ? '新增' : '替换';
        const note = rows.length > 1 ? '（同一位置还有 '+(rows.length-1)+' 条）' : '';
        const marker = new v.Diagnostic(new v.Range(end,end),
          '待审'+kind+'建议'+note+'。Keep 保留建议，Undo 保留原文。',v.DiagnosticSeverity.Information);
        marker.source = source;
        lines.set(line,{marker,index:row.index});
      }
      files.set(key,{file,revision,version:doc.version,focus:file.focus,lines});
      markers.set(doc.uri,[...lines.values()].map(it=>it.marker));
    }
    for (const key of files.keys()) {
      if (!active.has(key)) {
        files.delete(key);
        markers.delete(v.Uri.parse(key));
      }
    }
  }
  return {sync,dispose(){provider.dispose();markers.dispose();files.clear()}};
}
module.exports = {reviewHints};
