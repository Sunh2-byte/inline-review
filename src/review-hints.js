'use strict';

// Mark the start of each review block in the native minimap. The matching
// quick fixes use the same block actions as the editor buttons.
function reviewHints(v) {
  const source = 'Inline Review';
  const markers = v.languages.createDiagnosticCollection(source);
  const files = new Map();
  const quickFix = v.CodeActionKind.QuickFix;
  const provider = v.languages.registerCodeActionsProvider([{scheme:'file'},{scheme:'inline-review'}], {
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
        for (const [op,title] of [['keep','Keep · 保留这段修改'],['reject','Undo · 还原这段修改']]) {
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
    for (const {file,doc,blocks} of list) {
      if (!blocks.length) continue;
      const key = doc.uri.toString();
      active.add(key);
      const old = files.get(key);
      const {revision} = file.session;
      if (old?.file === file && old.revision === revision &&
          old.focus === file.focus && old.version === doc.version) continue;
      const lines = new Map();
      for (const {line,row} of blocks) {
        // Anchor at EOL so no identifier in the source is underlined.
        const end = doc.lineAt(line).range.end;
        const marker = new v.Diagnostic(new v.Range(end,end),
          '待审修改。Keep 保留这段，Undo 还原这段。',v.DiagnosticSeverity.Information);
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
function footerHints(v, doc, range, blocks, commands) {
  const hints = [];
  for (const block of blocks) {
    if (!block.inline) continue;
    const position = doc.lineAt(block.tools).range.end;
    if (!range.contains(position)) continue;
    const [undo, keep] = commands(block);
    const parts = [undo, keep].map(command => {
      const part = new v.InlayHintLabelPart(command.title);
      part.command = command;
      part.tooltip = (process.platform === 'darwin' ? '⌘' : 'Ctrl') + '＋单击处理这段改动';
      return part;
    });
    const hint = new v.InlayHint(position, [parts[0], new v.InlayHintLabelPart('  |  '), parts[1]]);
    hint.paddingLeft = true;
    hints.push(hint);
  }
  return hints;
}

module.exports = {reviewHints,footerHints};
