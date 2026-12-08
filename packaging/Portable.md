# BlogManager 便携版

将 ZIP 完整解压到可写目录，再运行 `Start BlogManager.cmd` 或 `BlogManager.exe`。启动器会检查 Microsoft Edge WebView2 并在缺少运行时时提供官方安装入口。可在允许用户级安装的机器上运行 Evergreen Standalone Installer，或由管理员预先安装。受学校设备策略限制时，请使用预装 WebView2 的电脑。

设置与按需下载的工具保存在同目录的 `BlogManager-data/`。博客内容始终保存在绑定的 Git 仓库中。复制便携目录后，可重新绑定另一台电脑上的工作副本。

GitHub CLI 认证使用当前 Windows 用户的凭据。共享电脑上完成工作后，可在设置中点击「退出并清理凭据」。
