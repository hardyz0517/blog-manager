# BlogManager

面向 Windows 的静态博客写作与发布工作台。Blog、Docs、Moments 和图片留在原有仓库中，通过 Git 同步。网站继续使用原有 GitHub Actions 工作流构建与部署。

## 使用

1. 从 [发行页](https://github.com/hardyz0517/blog-manager/releases) 下载 Windows 便携 ZIP，完整解压到可写目录，运行 `Start BlogManager.cmd`。
2. 在「设置」绑定已有本地仓库，或填入 HTTPS 地址克隆。如果缺少 Git 或 GitHub CLI，使用同页的下载安装操作。
3. 在「内容」的 Blog 或 Docs 页选中目录，再点击目录工具栏的「新建文件」创建文章或笔记。也可以从工作台快速新建文章或动态。文章和笔记使用标题生成 `.md` 文件名，也可手动填写文件名。表单会预览创建路径。在「内容」双击文件打开外部编辑器，通过三点菜单编辑 Front Matter。保存文章后，在同一菜单打开「管理图片资源」，扫描并预览该篇文章的图片整理。
4. 在「更改」勾选暂存文件，打开「检查提交」查看差异，填写说明后仅提交或提交并推送。推送失败后继续使用「推送提交」。
5. 在工作台查看对应提交的 Pages 部署。需要本地预览时，在「预览设置」准备 Node.js，主动安装依赖并启动服务器。

共享电脑可在设置中退出当前 GitHub CLI 账号并清除 Windows 存储的对应凭据。便携目录内的 `BlogManager-data/` 持有配置和工具。博客文件存放在所绑定的 Git 仓库。

## 博客配置

Hardy Blog 可直接绑定。其他采用类似结构的 Docusaurus 仓库可在根目录添加可选的 `blogmanager.json`。以下示例展示可独立覆盖的字段。

```json
{
  "website": "https://example.com",
  "remote": "origin",
  "branch": "main",
  "workflow": "deploy.yml",
  "previewScript": "start",
  "nodeRequirement": ">=24 <25",
  "timezoneOffset": 480,
  "authors": "blog/authors.yml",
  "tags": "blog/tags.yml",
  "blog": { "directory": "blog", "template": "templates/blog-post.mdx", "assets": "static/img/blog" },
  "docs": { "directory": "docs", "assets": "static/img/docs" },
  "moments": { "directory": "moments", "template": "moments/_template.md", "assets": "static/img/moments" }
}
```

目录与模板路径相对于仓库根目录。图片路径以 `static/` 开头。预览读取 `package.json` 的 npm 脚本与 Node.js 兼容范围，可通过配置覆盖。预览会运行所绑定项目的 npm 脚本，请把它用于自己信任的仓库。

## 开发与验收

开发机需要 Node.js、npm、稳定版 Rust、MSVC C++ Build Tools、Windows SDK 和 WebView2。终端执行以下命令。

```powershell
npm ci
npm test
npm run build
cargo test --locked --manifest-path src-tauri/Cargo.toml -- --include-ignored
npm run tauri -- dev
./packaging/build-portable.ps1
```

验收记录和已知限制见 [测试计划](docs/TEST_PLAN.md)，工程阶段见 [开发计划](docs/DEVELOPMENT_PLAN.md)。
