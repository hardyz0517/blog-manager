# Git 状态审计与实施

## 现状

审计基线为 `83692c2` 上的工作区，含首次「合并分叉」改动。测试使用临时仓库。

| 链路 | 可保留的实现 | 缺口 |
| --- | --- | --- |
| 进程与写操作 | 参数化 Git、路径约束、进程级代理、错误脱敏、串行写入 | 合并开始后缺少专用的写操作和版本校验 |
| 状态 | Porcelain v2 NUL 分隔，读取改名前后路径和暂存对象，普通 MM / AM 能分成两层 | 后端识别 `u` 但暴露原始 XY，前端把冲突重新分进普通两组。丢弃 submodule 字段。没有明确的冲突种类或忽略类型 |
| 比较和同步 | 发布目标基于本地跟踪引用，Fetch 记录时间，拉取快进、推送拒绝非快进。分叉合并重新核对两端提交并要求干净工作区 | 缺少显式的远端关系和最近 Fetch 可用性。无 upstream 与配置的发布分支应分别表示。两端均无提交时不应称为已同步 |
| 提交和暂存 | 逐文件暂存、暂存队列、冻结审核树、CAS 更新引用、自动提交说明 | 普通提交的非空树规则和单父提交不适用于合并。普通 Diff 无法表示 Index Stage 1/2/3 |
| Diff 和历史 | 分层 Diff、首父提交 Diff、图片预览、二进制和大文件降级 | 实测同文件冲突产生 `u UU`，普通暂存 Diff 只返回 `* Unmerged path`。工作区 Diff 可能产生现有组件不识别的 combined diff。submodule 和链接需要专用提示 |
| 操作和刷新 | Git 元数据路径由 `rev-parse --git-path` 解析。三个页面共用一个状态读取队列。历史另查提交列表，按 HEAD 和远端引用刷新。已有 watcher、焦点补查和周期恢复 | 操作只是一段展示字符串，界面只能阻止提交。缺少合并说明、继续和取消路径。需监听 MERGE_MSG 并在同一路径的冲突草稿中保留版本信息 |
| 外部编辑 | 复用已配置编辑器或 VS Code，按仓库内相对路径打开 | 内置解决器需处理外部保存、暂存、退出操作和过期草稿 |

## 参考版本

- VS Code 固定在 [8d62c8499d92a742b16cb19e686a7e3886cd8f73](https://github.com/microsoft/vscode/commit/8d62c8499d92a742b16cb19e686a7e3886cd8f73)。`GitStatusParser` 消费 NUL 分隔流。Resource、状态枚举和 Decoration Provider 将原始状态映射到类型、组、标识和 Tooltip。七种未合并组合在普通 XY 前一次性分流。 [git.ts](https://github.com/microsoft/vscode/blob/8d62c8499d92a742b16cb19e686a7e3886cd8f73/extensions/git/src/git.ts#L864) · [repository.ts](https://github.com/microsoft/vscode/blob/8d62c8499d92a742b16cb19e686a7e3886cd8f73/extensions/git/src/repository.ts#L3168) · [api/git.d.ts](https://github.com/microsoft/vscode/blob/8d62c8499d92a742b16cb19e686a7e3886cd8f73/extensions/git/src/api/git.d.ts#L87)
- 操作后刷新仓库模型。文件事件等待空闲和窗口焦点。主按钮使用操作状态和剩余冲突决定，允许零普通暂存差异继续合并。 [repository.ts](https://github.com/microsoft/vscode/blob/8d62c8499d92a742b16cb19e686a7e3886cd8f73/extensions/git/src/repository.ts#L2815) · [actionButton.ts](https://github.com/microsoft/vscode/blob/8d62c8499d92a742b16cb19e686a7e3886cd8f73/extensions/git/src/actionButton.ts#L128)
- Merge Editor 打开 base、ours、theirs 和工作区结果。行内扩展从标记中取得块的位置以及两边和祖先内容，接受操作只替换该块。 [commands.ts](https://github.com/microsoft/vscode/blob/8d62c8499d92a742b16cb19e686a7e3886cd8f73/extensions/git/src/commands.ts#L842) · [mergeConflictParser.ts](https://github.com/microsoft/vscode/blob/8d62c8499d92a742b16cb19e686a7e3886cd8f73/extensions/merge-conflict/src/mergeConflictParser.ts) · [documentMergeConflict.ts](https://github.com/microsoft/vscode/blob/8d62c8499d92a742b16cb19e686a7e3886cd8f73/extensions/merge-conflict/src/documentMergeConflict.ts)
- 按 Git 文档使用 Porcelain v2 的 `u` 记录与 Stage 1/2/3，继续和取消交给 Git。仅参考 VS Code 的设计规则，项目未引入其源码或模块。 [git-status](https://git-scm.com/docs/git-status#_porcelain_format_version_2) · [git-ls-files](https://git-scm.com/docs/git-ls-files) · [git-merge](https://git-scm.com/docs/git-merge) · [gitattributes](https://git-scm.com/docs/gitattributes)

## 实施顺序

1. 在 Rust 中建立普通状态、冲突种类、仓库操作与远端关系。保留 Porcelain v2 和现有普通提交。
2. 由共享快照构造合并、暂存、工作区资源。冲突选择走专用读取，普通 Diff 按原来的比较层工作。
3. 添加合并说明、继续和取消。使用 Git 的操作元数据和原生命令，合并后的发布仍需单独推送。
4. 使用 Git 已生成的文本块和 Index Stage 实现轻量冲突解决。解决前校验合并、Index 和工作区内容版本。复杂类型保留外部编辑工作流。
5. 用临时仓库验证状态矩阵、合并生命周期、外部写入和推送失败，再验收 Windows 程序。

## 验收

- Rust 24 项通过，已有的 npm 预览集成用例保持默认忽略。用临时 Git 仓库验证 MM / AM 的状态与 Diff、七种索引冲突组合、快进与分叉、冲突取消、零普通暂存差异时提交、图片和删除冲突、自定义长度的 zdiff3 标记、CRLF、外部编辑及暂存、外部完成合并、Rebase 和推送失败后保留本地提交。普通双方删除由 Git 自动合并，测试另用真实索引的 Stage 1 构造 DD 状态。
- 前端 28 项通过。TypeScript、ESLint、生产构建、Tauri Windows x64 Release 构建和便携打包通过。Windows 桌面使用单独的便携数据目录和本地临时远端完成分叉、逐块解决、外部保存后拦截过期草稿、重启恢复、暂存、继续合并和推送。命令行复核了两个合并父提交和合并后的正文。
- 人工可复核深色与窄窗口下的焦点和滚动、实际图片预览及用户所用外部编辑器。内置编辑支持 2 MB 以内的 UTF-8 工作区文本。复杂重命名、链接、子模块、其他编码及 Rebase、Cherry-pick、Revert、am、Bisect 等操作使用外部 Git 客户端。
