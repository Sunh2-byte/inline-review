# Inline Review

在 VS Code 原文件里逐行审阅 Codex 的修改。你可以保留一处、撤回另一处，随时回到上下文检查结果。文件中的最后一处处理完，审阅按钮就会收起。

**1.4.3 · macOS / Linux · VS Code 1.96+ · Node.js 18.18+ · MIT**  
[English quick start](#english-quick-start)

## 先试两行

在 VS Code 命令面板运行 **Extensions: Install from VSIX…**，选择 `inline-review-1.4.3.vsix`。本地版扩展 ID 为 `inline-review-local.inline-review`。如果已经启用了相同命令的另一版 Inline Review，请先停用其中一个。

解压源码包，检查内容后，在 VS Code 中打开含 `package.json` 的可信本地目录。在集成终端运行以下命令，无需 Codex 账号或安装 npm 依赖。

```sh
npm run demo
```

命令会修改示例文件 `examples/client.js` 并在原标签里显示两处差异。红色显示原文，绿色是已保存的代码。建议先对超时值点 **Keep**，再对重试次数点 **Undo**。

| 依次操作 | timeoutMs | retries | 待选 |
| --- | ---: | ---: | ---: |
| 初始示例 | 3000 | 2 | 0 |
| 运行示例后 | 5000 | 3 | 2 |
| 对超时点 Keep | 5000 | 3 | 1 |
| 对重试点 Undo | 5000 | 2 | 0 |
| 在原文件按 ⌘Z 或 Ctrl+Z | 5000 | 3 | 1 |

示例依赖原始的两项数值。要重试，可对剩余改动选择 Undo 并把示例恢复到初始值，或重新解压一份源码。命令面板的「查看只读示例」仅展示静态样例。

## 自己的项目

1. 安装并启用 OpenAI 的 Codex 扩展 `openai.chatgpt`。打开受信任的本地文件夹。多个仓库可共用一个父目录。
2. 打开已保存的源文件，按需选中一段代码。右键选 **用 Codex 修改并审阅…**，输入要求，例如“给这两个配置项补上单位说明”。
3. 按回车，扩展会用请求替换剪贴板内容，并尝试把文件或选区附加到 Codex 侧栏。在侧栏粘贴，检查请求和附件，再发送。
4. Codex 按请求调用内置的 `submit.cjs`。VS Code 先检查原文和未保存的编辑，脚本用当前进程的权限写入文件。看到 **已写入** 后，可以直接运行测试，边看代码边处理各行。

| 操作 | 对文件的影响 |
| --- | --- |
| Keep | 认可当前版本，收起这处对比。 |
| Undo | 立即还原这处修改前的内容。 |
| Keep File / Undo File | 只处理本文件余下的待选行，保留已经作出的决定。 |
| ⌘Z / Ctrl+Z | 撤回本文件上一次选择。撤回 Undo 也会重新写入新代码。 |
| ⌘⇧Z / Ctrl+Shift+Z | 重做上一次选择。 |

**审阅记录保存在内存中，每个文件最多 100 步。** 关闭标签不会还原代码。重载窗口、切换工作区或重启扩展会清空记录，磁盘上的修改会保留。手动改动源码会使旧审阅记录失效。先处理待选行，再继续手改。扩展不会暂存或提交 Git 修改。

普通 Codex 聊天直接修改文件时，插件无法自动取得这次修改的原文。请使用右键入口。若界面标为「未写入」，你收到的是显式 `--preview` 或兼容模式的草稿，需选择 Keep 后再点「应用」。

## 常见问题

- **找不到右键入口**　检查本地文件夹是否可信、Codex 扩展是否启用，以及 `inlineReview.showCodexDrafts` 是否开启。直接写入流程支持本地 macOS 和 Linux 工作区。未提供 Windows 或远程工作区的这条流程。
- **文件里没有按钮**　运行「定位 Codex 修改」，打开 `editor.codeLens`，或右键选「选择附近的建议」。选择一处后，该处的按钮会消失。
- **小地图上的标记**　启用 `editor.minimap.enabled`。默认用信息色横线和临时诊断标出待选行，概览尺区分红绿。把 `inlineReview.minimapStyle` 改成 `gutter` 可换成 Quick Diff 边缘标记，此时需启用 SCM 的小地图标记。关闭 `inlineReview.minimapHints` 可隐藏提示。
- **不小心拒绝了整个新文件**　只有这批操作创建且身份、内容仍匹配的文件才会在全部拒绝后被移除。若标签随之关闭，运行「恢复刚拒绝的新文件」。
- **文件被别的进程改过**　暂停操作，先检查磁盘内容和 Git 差异。必要时使用「保留当前文件内容并结束这一批审阅」清除旧记录。批量写入出现错误时，请逐一检查实际文件，避免重复发送相同请求。
- **审阅外部工具的改动**　可以先选「开始审阅外部修改」。它会把当前工作区中的常见文本文件读入内存，之后只跟踪这些文件。切分支、格式化也会被记录。新文件、删除或重命名请用源代码管理查看。

## 数据和边界

- 右键流程向 Codex 侧栏提供选中的文件或范围，剪贴板里的请求可能包含本机路径。发送前请检查附件，按你的 Codex 配置和项目要求处理敏感内容。
- 默认流程在当前用户的本机临时目录交换工作区路径、文件原文与修改内容，交接完成后清理任务文件。异常中断可能留下临时数据。兼容的共享草稿通过本机套接字和回环地址通信。请勿转发带会话密钥的地址。
- 只处理工作区内的常规 UTF-8 文本，拒绝符号链接、硬链接和部分敏感路径。单文件上限 1 MiB、30,000 行，每批最多 100 个文件、修改前后合计 12 MiB。部分接受代码可能影响语法或逻辑，请运行项目检查。
- 外部修改记录最多覆盖 30,000 个文件、128 MiB，跳过隐藏目录和常见构建目录。该模式需要主动开启。
- 这是独立的社区工具。Codex 扩展和桌面插件需另行安装，使用 VS Code 右键入口无需桌面插件。

## 源码和测试

使用未改动的源码副本进行验证。Node.js 和 npm 用于运行测试，Python 3.9+ 标准库用于离线打包。无需运行 `npm install`。

```sh
npm test
npm run package
npm run test:editor
```

`npm test` 包括临时文件、回环地址和本机套接字测试。`npm run package` 在 `dist/` 输出 VSIX、源码、说明、SHA-256 校验值以及完整分享包。构建脚本只打包清单内的文件。

`npm run test:editor` 需要桌面环境以及 PATH 中的 `code` 或环境变量 `VSCODE_BIN`。它在临时目录安装构建出的 VSIX，核对文件，在隔离的 VS Code 窗口中运行集成测试。测试项目和配置会在结束后清理。

源码入口为 `src/extension.js`。`src/codex.js` 处理编辑器交互，`src/files.js` 检查和写入文件，`src/decisions.js` 维护选择历史。自带的提交脚本位于 `skill/vscode-review/scripts/submit.cjs`。

## English quick start

Inline Review lets you keep or revert individual Codex changes in the original VS Code tab. Most UI labels are in Chinese. Install the local VSIX on macOS or Linux with VS Code 1.96+ and Node.js 18.18+. For a sample without an account, open a fresh trusted copy of the extracted source folder and run `npm run demo`. It writes two changes to `examples/client.js`.

For a real project, enable the OpenAI Codex extension. Right-click a saved file or selection, choose **Edit with Codex**, and enter your request. This replaces the clipboard with a prompt. Paste it into the Codex sidebar, check the attached context and send it. Ordinary chat edits are not captured automatically.

**Edits are saved before you choose.** Keep confirms a change, Undo restores the old line, and Cmd+Z or Ctrl+Z in the file reopens the decision. File actions affect pending lines only. The review history lives in memory. Reloading clears that history and keeps the current files on disk.

## License

Inline Review uses the MIT license in `LICENSE`. The bundled jsdiff code retains its BSD 3-Clause notice in `vendor/LICENSE.diff`.
