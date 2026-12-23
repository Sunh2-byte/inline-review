# Inline Review 1.5.0

让聊天助手改代码，在 VS Code 原文件里按段选择保留或撤销。

## 安装

1. 在本地 macOS 或 Linux 上准备 VS Code 1.96 或更高版本和 Node.js 18.18 或更高版本。
2. 在扩展面板安装 `sunh2-byte.inline-review`。手动下载安装包后，也可以运行 **Extensions: Install from VSIX…** 选择该文件。同一窗口只启用一个 Inline Review 版本。
3. 在受信任的本地项目里等状态栏出现「自动审阅」，直接在 Codex 或 Antigravity 聊天窗口提需求。助手写入同一工作区后，在原文件里选择 Keep 或 Undo。点击「待审」可切换文件。
4. 脚本、格式化和切分支也可能触发。可在设置里关闭 `inlineReview.autoReview`。已打开的项目升级后若仍显示「记录外部改动」，请先处理已有审阅，再重载窗口。

**看到「已写入」时，文件已经保存。** 审阅时在同名标签中完整展开旧代码和新代码。Keep 确认整段，Undo 立即还原整段。选完会回到普通编辑，也可以随时点「编辑原文件」。按 ⌘Z 或 Ctrl+Z 可以重新打开上次处理的改动。重载会清空审阅历史。

## 先用示例试两行

无需登录 Codex。安装扩展后解压 `inline-review-1.5.0-source.zip`，用 VS Code 打开含 `package.json` 的 `inline-review` 文件夹。在集成终端执行 `npm run demo`。这会写入示例文件 `examples/client.js`。超时改为 5000，重试次数改为 3。分别点 Keep、Undo，然后试试 ⌘Z 或 Ctrl+Z。示例需要一份未改过的源码副本。

## English quick start

Install the VSIX on local macOS or Linux with VS Code 1.96+ and Node.js 18.18+. Enable only one copy of Inline Review. Unzip the source archive, review the code, open the trusted `inline-review` folder and run `npm run demo`. No account is needed for the sample. It writes two changes to `examples/client.js`.

Open a trusted local workspace and ask your agent to edit the project from chat. When the agent saves changes, the file tab shows the complete original and updated blocks in a read-only review. Keep confirms the block. Undo restores it. The tab returns to the source file after the last choice. Use Cmd+Z or Ctrl+Z to reopen a decision.

---

源码包内的 `README.md` 介绍用法、限制、测试和离线构建。`SHA256SUMS.txt` 列出了安装包、源码包和本说明的校验值。此包由项目独立制作，界面以中文为主。
