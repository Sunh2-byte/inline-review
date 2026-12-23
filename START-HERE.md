# Inline Review 1.4.3

让 Codex 改代码，在 VS Code 原文件里逐行选择保留或撤销。

## 安装

1. 在本地 macOS 或 Linux 上准备 VS Code 1.96 或更高版本和 Node.js 18.18 或更高版本。用 Codex 发起修改时还需安装并启用 OpenAI 的 Codex 扩展（`openai.chatgpt`）。
2. 打开 VS Code 命令面板，运行 **Extensions: Install from VSIX…**，选择同目录的 `inline-review-1.4.3.vsix`。扩展 ID 为 `inline-review-local.inline-review`。同一窗口只启用一个 Inline Review 版本。
3. 确认项目可信后，在已保存的文件中选中几行，右键选 **用 Codex 修改并审阅…**。输入修改要求，回车会复制请求并覆盖剪贴板。在 Codex 侧栏粘贴，检查文件、选区和请求后再发送。

**看到「已写入」时，文件已经保存。** Keep 确认当前行，Undo 立即还原原文。选完自动结束。聚焦原文件按 ⌘Z 或 Ctrl+Z 可以撤回上一次选择。关闭文件或重载不会自动还原，重载会清空选择历史。

## 先用示例试两行

无需登录 Codex。安装 VSIX 后解压 `inline-review-1.4.3-source.zip`，用 VS Code 打开含 `package.json` 的 `inline-review` 文件夹。在集成终端执行 `npm run demo`。这会写入示例文件 `examples/client.js`。超时改为 5000，重试次数改为 3。分别点 Keep、Undo，然后试试 ⌘Z 或 Ctrl+Z。示例需要一份未改过的源码副本。

## English quick start

Install the VSIX on local macOS or Linux with VS Code 1.96+ and Node.js 18.18+. Enable only one copy of Inline Review. Unzip the source archive, review the code, open the trusted `inline-review` folder and run `npm run demo`. No account is needed for the sample. It writes two changes to `examples/client.js`.

For your own edits, enable the OpenAI Codex extension, right-click a saved selection and choose **Edit with Codex**. Enter copies a prompt to the clipboard. Paste it into Codex, check the attachment and send. **The changes are on disk before review.** Keep confirms a line. Undo restores it. Use Cmd+Z or Ctrl+Z in that file to reopen a decision. Reloading clears review history and leaves the current files on disk.

---

源码包内的 `README.md` 介绍用法、限制、测试和离线构建。`SHA256SUMS.txt` 列出了安装包、源码包和本说明的校验值。此包由项目独立制作，界面以中文为主。
