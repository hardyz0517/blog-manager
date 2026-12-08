# 技术决策

- 使用 Tauri 2、Rust、React、Vite、Tailwind CSS、Radix Dialog、CSS 动效、Lucide 和 react-diff-view。表单保留 Windows 原生控件语义。Diff 与历史页面延迟加载。
- 固定 Tauri JS API 与对话框插件的匹配 minor 版本，避免 Tauri CLI 的跨版本构建拒绝。使用 Vitest 5 解决旧版本的已知依赖问题。
- 下载器使用 reqwest 0.13 的 Windows 原生 TLS。Git 和 gh 使用 GitHub Releases 官方摘要，出现共享 API 限流时退回已校验的官方版本。Node.js 根据项目版本范围匹配官方 LTS，并验证 SHASUMS256。
- Hardy Blog 的 `authors: author` 来自作者预设和资料。通常先读取作者 YAML；对实际 Hardy 文件采用只读识别，避免执行 TypeScript 或要求 Node.js。标签和类别从真实仓库读取，博客分类的默认标签来自原创建脚本。
- 日期与默认文件名遵循参考博客的北京时间、分类和编号。新建 Front Matter 遵循参考项目的单引号风格。Moments 加 `-draft` 后缀时，原站点的文件名筛选会自动将它排除。
- 冻结 Git 暂存树并用 `git commit-tree` 创建审核过的提交。更新分支引用使用旧 HEAD 比较，真实暂存区保持由用户控制。该方式使用 Git plumbing，常规 `git commit` 提交流程的 hooks 由仓库 CI 或外部 Git 客户端负责。
- 预览按实际仓库命令执行，用 Windows Job Object 管理 npm 进程树。npm 安装前显示命令，绑定地址固定为回环接口。
- 初始化提交使用 GitHub 提供的 noreply 地址，只配置当前项目。已有讨论稿保留为本地资料。
