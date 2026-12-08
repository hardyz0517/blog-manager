# BlogManager 工程约定

- 从 [开发计划](docs/DEVELOPMENT_PLAN.md) 恢复进度，使用 [决策记录](docs/DECISIONS.md) 保存技术取舍。
- BLOG 是只读参考仓库。使用临时仓库验证内容、Git、发布和预览操作。
- 通过参数化的 Tauri 命令访问系统能力。限制文件操作范围，进程级注入网络选项，禁止记录凭据。
- 提交前检查暂存差异，按明确路径暂存。保留现有暂存与未暂存修改。使用快进拉取和普通推送。
- 前端运行 `npm test` 和 `npm run build`。后端运行 `cargo test --manifest-path src-tauri/Cargo.toml`。在真实桌面上验收发行包。
