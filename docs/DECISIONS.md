# 技术决策

## v1.2.1 本地预览

- 应用层共享预览控制器。进程运行时读取现有 Rust 快照，启动、停止和重启直接应用命令结果。启动仍由后端校验当前仓库和依赖，停止校验仓库及运行编号，重启等待进程清理结束。
- 后端快照保留实际端口和累计日志行数。清空显示只记录本次运行的日志位置，滚动缓冲区轮转后仍能显示新输出。关闭详情后可重新查看后端保留的日志。
- 沿用 Windows Job Object、Node.js 便携安装、npm 和回环监听。预览详情复用 Radix 折叠、Tooltip 和 Overlay Scrollbars。

## v1.2.0 融合式标题栏

- App Shell 集中渲染页面标题、导航图标和轻量操作。标题栏与侧栏品牌使用 Tauri 的拖动区域，窗口按钮使用 Tauri Window API，最大化图标以原生窗口查询和尺寸事件为准。
- 保持窗口可调整大小，使用 Tauri 的 Windows 无装饰窗口实现处理边缘缩放和最大化工作区。系统贴靠、快捷键和系统菜单待 Windows 实机验收。
- 侧栏展开和折叠宽度分别为 188px 和 54px。折叠状态存进当前 WebView 的本地存储，仓库切换复用 Radix Select。
- 常规设置逐项校验并自动保存。主题点击后生效，编辑器路径在选取、按 Enter 或离开输入框时保存。网络代理继续整组保存，以便同时校验模式和地址。
- 跟随系统时由 WebView 媒体查询决定页面配色，并将 Tauri 窗口主题覆盖清空，使窗口继续响应 Windows 主题变化。显式浅色或深色设置才应用窗口主题覆盖。
- 文件勾选先显示待确认状态。暂存队列按顺序写入 Index，合并同方向的文件操作，放弃已被后续点击取代的排队操作。队列空闲时读取 Git 状态更新分组、计数和相关差异，之后开放提交审核。用一次 Git 调用解析所有操作标记的路径，兼容独立 Git 目录。

## v1.1.0 界面重构

- 采用 Zinc 语义 Token、Windows 系统字体及原生标题栏主题 API。普通交互使用中性色，红绿用于危险、成功和 Git 差异。
- Radix 负责下拉、操作菜单、提示、确认对话框、折叠与设置分类。用 CSS 实现短动效及减少动态效果支持。拆分第三方 UI 模块以便按页加载。
- 覆盖式滚动采用 OverlayScrollbars 和其官方 React 组件。Diff 表格按真实行宽计算横向滚动范围，保留浏览器文本选择。分栏复用已有指针和键盘交互。
- 设置的常规与网络分别显式保存，沿用现有 IPC 与配置文件。工具检测及账号检查在打开对应分类时发起。

## v1.0.0

- 使用 Tauri 2、Rust、React、Vite、Tailwind CSS、Radix Dialog、CSS 动效、Lucide 和 react-diff-view。表单保留 Windows 原生控件语义。Diff 与历史页面延迟加载。
- 固定 Tauri JS API 与对话框插件的匹配 minor 版本，避免 Tauri CLI 的跨版本构建拒绝。使用 Vitest 5 解决旧版本的已知依赖问题。
- 下载器使用 reqwest 0.13 的 Windows 原生 TLS。Git 和 gh 使用 GitHub Releases 官方摘要，出现共享 API 限流时退回已校验的官方版本。Node.js 根据项目版本范围匹配官方 LTS，并验证 SHASUMS256。
- Hardy Blog 的 `authors: author` 来自作者预设和资料。通常先读取作者 YAML；对实际 Hardy 文件采用只读识别，避免执行 TypeScript 或要求 Node.js。标签和类别从真实仓库读取，博客分类的默认标签来自原创建脚本。
- 日期与默认文件名遵循参考博客的北京时间、分类和编号。新建 Front Matter 遵循参考项目的单引号风格。Moments 加 `-draft` 后缀时，原站点的文件名筛选会自动将它排除。
- 冻结 Git 暂存树并用 `git commit-tree` 创建审核过的提交。更新分支引用使用旧 HEAD 比较，真实暂存区保持由用户控制。该方式使用 Git plumbing，常规 `git commit` 提交流程的 hooks 由仓库 CI 或外部 Git 客户端负责。
- 预览按实际仓库命令执行，用 Windows Job Object 管理 npm 进程树。npm 安装前显示命令，绑定地址固定为回环接口。
- 初始化提交使用 GitHub 提供的 noreply 地址，只配置当前项目。已有讨论稿保留为本地资料。
