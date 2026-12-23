# Inline Review

在聊天窗口直接提需求。Codex、Antigravity 或其他工具写入当前工作区后，Inline Review 会在同名 VS Code 标签中完整显示红色旧代码和绿色新代码。保留文件上下文，每段下方有一组 Undo / Keep。

**1.5.0 · macOS / Linux · VS Code 1.96+ · MIT**

[VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=sunh2-byte.inline-review) · [版本与下载](https://github.com/Sunh2-byte/inline-review/releases)

[English quick start](#english-quick-start)

## 先试两行

在 VS Code 扩展面板搜索 `sunh2-byte.inline-review`。也可以从 GitHub Release 下载 `sunh2-byte.inline-review-1.5.0.vsix`，在命令面板运行 **Extensions: Install from VSIX…** 安装。如果已安装开发时的本地版，请先停用它，避免两个扩展同时审阅同一文件。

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

1. 打开受信任的本地项目，多个仓库可共用一个父目录。默认开启自动审阅。状态栏从「正在记录」变为「自动审阅」后，当前磁盘内容已作为比较起点，包含之前未提交的修改。
2. 直接在聊天窗口里要求助手改代码。助手需要把文件保存到当前工作区。无需右键、选区、粘贴指定命令或安装配套技能。
3. 写入稳定后，文件标签切换到只读审阅，完整展开红色原文和绿色新代码。选择段末的 **Undo / Keep**。处理完最后一段后，标签回到普通编辑。一次改动多个文件时，点击「待审」切换文件。

需要手写代码时，可用右上角的「编辑原文件」切回同名源文件。在待审文件中选择「展开完整差异」可以回到审阅模式。想长期在可编辑文件里审阅，可把 `inlineReview.writtenView` 选为 `source`。

扩展通过 VS Code 文件和编辑事件发现变化，不读取聊天记录。命令行脚本、外部格式化、切换分支和其他编辑器的写入也可能触发。自动审阅会跳过本窗口的常规输入和保存。对通过编辑器 API 修改后立即保存的工具，还会检查后台文件和远离光标的编辑。VS Code 未提供可靠的写入者信息，个别编辑可能被误判或遗漏。助手自己的待确认草稿、未保存的缓冲区和其他工作树中的写入不会自动同步过来。

| 操作 | 对文件的影响 |
| --- | --- |
| Keep | 确认这一整段修改，收起对比。 |
| Undo | 一次还原这一整段。 |
| Keep File / Undo File | 处理本文件中剩下的待选段。 |
| ⌘Z / Ctrl+Z | 撤回上次选择，重新打开整段审阅。撤回 Undo 也会重新写入新代码。 |
| ⌘⇧Z / Ctrl+Shift+Z | 重做上一次选择。 |

**审阅记录保存在内存中，每个文件最多 100 步。** 同一文件再次被外部写入时，会以已确认的内容为起点重新对比，保留待审差异，旧的撤回历史随之结束。 关闭标签不会还原代码。重载窗口、切换工作区或重启扩展会清空记录，磁盘上的修改会保留。手动改动源码会使旧审阅记录失效。先处理待选行，再继续手改。扩展不会暂存或提交 Git 修改。

如需明确指定这次修改的文件和原文，仍可右键选「用 Codex 修改并审阅」，在侧栏粘贴并发送请求。若界面标为「未写入」，你收到的是显式 `--preview` 或兼容模式的草稿，需选择 Keep 后再点「应用」。

## 常见问题

- **找不到右键入口**　检查本地文件夹是否可信、Codex 扩展是否启用，以及 `inlineReview.showCodexDrafts` 是否开启。直接写入流程支持本地 macOS 和 Linux 工作区。未提供 Windows 或远程工作区的这条流程。
- **文件里没有按钮**　确认状态栏显示「自动审阅」或「待审」，运行「定位待审修改」，打开 `editor.codeLens`，或右键选「选择附近的改动段」。选完最后一段，审阅按钮就会收起。
- **小地图上的标记**　启用 `editor.minimap.enabled`。默认在每段开头显示信息色标记，概览尺区分红绿。把 `inlineReview.minimapStyle` 改成 `gutter` 可换成 Quick Diff 边缘标记，此时需启用 SCM 的小地图标记。关闭 `inlineReview.minimapHints` 可隐藏提示。
- **不小心拒绝了整个新文件**　只有这批操作创建且身份、内容仍匹配的文件才会在全部拒绝后被移除。若标签随之关闭，运行「恢复刚拒绝的新文件」。
- **文件被别的进程改过**　暂停操作，先检查磁盘内容和 Git 差异。必要时使用「保留当前文件内容并结束这一批审阅」清除旧记录。批量写入出现错误时，请逐一检查实际文件，避免重复发送相同请求。
- **想暂停记录**　运行「Inline Review · 停止审阅」可暂停本窗口的自动监听。运行「开始审阅外部修改」可重新记录当前内容。要持续关闭，取消勾选设置 `inlineReview.autoReview`。关闭后仍可用原有的手动记录模式。

## 数据和边界

- 右键流程向 Codex 侧栏提供选中的文件或范围，剪贴板里的请求可能包含本机路径。发送前请检查附件，按你的 Codex 配置和项目要求处理敏感内容。
- 自动审阅只在内存中记录基线。显式的脚本交接会在当前用户的本机临时目录交换工作区路径、文件原文与修改内容，交接完成后清理任务文件。异常中断可能留下临时数据。兼容的共享草稿通过本机套接字和回环地址通信。请勿转发带会话密钥的地址。
- 只处理工作区内的常规 UTF-8 文本，拒绝符号链接、硬链接和部分敏感路径。单文件上限 1 MiB、30,000 行，脚本交接每批最多 100 个文件、修改前后合计 12 MiB。部分接受代码可能影响语法或逻辑，请运行项目检查。
- 自动记录最多覆盖 30,000 个常见源文件和文本文件、128 MiB，跳过隐藏路径、常见构建目录和依赖目录。自动审阅队列最多 100 个文件，修改前后内容合计最多 12 MiB。受 VS Code 文件监视排除项和系统文件事件限制。删除和重命名请用源代码管理查看。新文件需要在记录完成后收到明确的创建事件，并能验证创建时间。
- 这是独立的社区工具。Codex 扩展和桌面插件需另行安装，使用 VS Code 右键入口无需桌面插件。

## 源码和测试

使用未改动的源码副本进行验证。Node.js 和 npm 用于运行测试，Python 3.9+ 标准库用于离线打包。无需运行 `npm install`。

```sh
npm test
npm run package
npm run test:editor
```

`npm test` 包括临时文件、回环地址和本机套接字测试。`npm run package` 在 `dist/` 输出 VSIX、源码、说明、SHA-256 校验值以及完整分享包。构建脚本只打包清单内的文件。

`npm run test:editor` 需要桌面环境以及 PATH 中的 `code` 或环境变量 `VSCODE_BIN`。它在临时目录安装 VSIX，核对文件，在隔离的 VS Code 窗口中运行集成测试。通过 `INLINE_REVIEW_TEST_VSIX` 可指定要验证的发布包。测试项目和配置会在结束后清理。

源码入口为 `src/extension.js`。`src/automatic.js` 负责本地监听和过滤。`src/codex.js` 处理编辑器交互，`src/files.js` 检查和写入文件，`src/decisions.js` 维护选择历史。自带的提交脚本位于 `skill/vscode-review/scripts/submit.cjs`。

## English quick start

Inline Review lets you review saved edits from coding agents without leaving the file tab. Install `sunh2-byte.inline-review` from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=sunh2-byte.inline-review). It supports trusted local folders on macOS and Linux with VS Code 1.96 or later. Most UI labels are in Chinese.

To try it without an agent account, open an extracted copy of the source folder in VS Code and run `npm run demo` with Node.js 18.18 or later. It writes two changes to `examples/client.js`.

Open a trusted local project. Once the status bar shows 自动审阅, ask Codex, Antigravity, or another tool to edit the same workspace. The file tab switches to a read-only review that shows the complete blocks of removed and added lines. It returns to the source file when you finish the review. Use **Edit Source** to switch back at any time. Scripts, Git, and formatters can trigger reviews too. Disable `inlineReview.autoReview` to opt out.

**Edits are saved before you choose.** Consecutive changed lines share one set of controls. Keep confirms the block, Undo restores it, and Cmd+Z or Ctrl+Z reopens the decision. File actions apply to the remaining blocks. Reloading clears the review history.

## License

Inline Review uses the MIT license in `LICENSE`. The bundled jsdiff code retains its BSD 3-Clause notice in `vendor/LICENSE.diff`.
