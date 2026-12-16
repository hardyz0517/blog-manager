# 产品规格

BlogManager 是静态博客的本地工作台，围绕准备、写作、检查、发布四个环节组织。侧栏包含工作台、内容、更改、历史和设置。核心工作离线可用；Node.js 仅用于主动启动本地预览。

## Docusaurus 适配

| 对象 | Hardy Blog 的实际约定 |
| --- | --- |
| Blog | `blog/{algorithms,life,solutions,travel}`，使用 `templates/blog-post.mdx`。标题、描述、日期、作者、受控标签和摘要截断。 |
| Docs | `docs/{contest,note,project}`，Markdown 或 MDX，真实目录生成侧栏。`_problems` 是内部片段。 |
| Moments | `moments/YYYY-MM-DD-HH-mm-ss[-N].md`。日期必填，标题、地点、图片和链接可选。 |
| 作者 | 当前没有 `blog/authors.yml`。`src/presets/profileAuthors.ts` 从 `src/data/profile.ts` 生成作者表，键为 `author`。 |
| 图片 | Blog 和 Docs 使用 `/img/blog/`，动态使用 `/img/moments/<年份>/` 和 Front Matter 的 `images`。 |
| 预览 | `npm ci`、`npm start`。CI 和维护指南使用 Node.js 24，包声明至少 20。 |
| 部署 | `.github/workflows/deploy.yml` 在 `main` 推送时运行，双语言构建后部署 GitHub Pages。 |

日常范围止于文件级暂存、文本差异、线性历史、内容元数据和静态资源。完整编辑器、高级 Git、博客装修、云账户和其他框架适配放入后续需求池。
