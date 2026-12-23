# Changelog

## 1.5.0

- Automatically review saved external edits in a trusted local workspace. Works with Codex, Antigravity, and other tools that write to the workspace.
- See all removed and added lines in the same-name file tab. Each block has one pair of Undo and Keep controls below it.
- Return to the editable file with **Edit Source** or by finishing the last block. Use Cmd+Z or Ctrl+Z to reopen the last decision.
- Navigate pending blocks with the minimap or the status bar. Use **Keep File** or **Undo File** to handle the remaining blocks in a file.

External scripts, formatters, and Git operations can also trigger review. The workspace setting `inlineReview.autoReview` controls automatic review.

## 1.4.3

- Review saved Codex edits in the original file with Keep, Undo, and keyboard undo and redo.
- Show pending changes in the minimap and clear the controls once review is complete.
- Check for unsaved edits and verify the on-disk content before writing.
