# CodeHub 代码审查联调

在 `desktop` 目录运行。使用项目已有的 Node、Rust 和 Tauri 开发环境。模拟模式不需要安装 codehub-cli、修改 PATH 或配置真实令牌。

| 命令                         | 用途                                                                             |
| ---------------------------- | -------------------------------------------------------------------------------- |
| `npm run codehub:demo`       | 在独立的 Tauri 窗口直接打开审查组件，使用 4189 端口，无需选择项目。              |
| `npm run tauri:codehub-mock` | 进入完整工作台，在左侧选择「代码审查」。其他模块仍使用常规开发配置。             |
| `npm run tauri dev`          | 正常启动，使用本机的真实 CLI。真实环境下点击发布、回复或解决讨论会写入 CodeHub。 |

每次模拟启动都会打印一个新的临时目录。浏览器草稿和分组顺序在独立窗口中使用会话存储。模拟发布的批注、回复和解决状态写入该目录的 JSONL 文件，切换请求或刷新后仍可回读。关闭窗口后可按需清理本次目录。样本中的网页地址使用保留域名 `.invalid`，不能打开真实项目。

## 核对结果

1. 首次启动时应有待合并 2 条、待检视 4 条、已创建 2 条。待检视应显示 Yellow MR #7400、Open CR #1832、Yellow CR #723 和 Open MR #1663。拖动分组标题，刷新确认排序保留。
2. #723 只提供网页地址。打开它可检验多层项目路径的推导。重复的 #7400 在待检视只显示一次，另一站点已创建的 #7400 仍保留。关闭、合并和仅待审核的样本均不显示。
3. 打开 #1832，切换「摘要」和「更改」。第二个文件演示重命名，第三个文件演示二进制提示。悬停修改后第 42 行的行号，点加号，输入批注并保存草稿。此时「已发布」数量应保持不变。
4. 点击「采纳并发布」，点击批注上的文件行号核对定位。回复后解决讨论，再重新打开。切换到另一个项目时看不到刚才的批注，返回 #1832 后仍能读到。
5. 在 PowerShell 中模拟单站点失败，检查警告和另一站点的数据。将 `yellow` 改成 `all` 可以验证失败提示和重试按钮。

```powershell
$env:AAW_CODEHUB_MOCK_FAIL = 'yellow'
try { npm run codehub:demo } finally { Remove-Item Env:AAW_CODEHUB_MOCK_FAIL }
```

## 自动化回归

```powershell
npx vitest run tests/plugins/git/codehub.test.ts
npm run test:visual -- codehubReview
Push-Location src-tauri
try { cargo test codehub } finally { Pop-Location }
```

前端单测覆盖参数、字段解析、站点降级、账号与版本变化、超时后防重复发布。Playwright 从审查组件调用独立 Node 子进程。Rust 测试覆盖原生进程、Windows 启动器、多行正文、凭据脱敏和讨论回读。要串起三层，请使用独立 Tauri 窗口。

模拟样本依据任务文档构造。真实 CLI 可用后，先用只读操作核对用户、项目、个人待办、详情、差异和讨论的 JSON。若格式有差异，在 `src/plugins/git/codehub/parse.ts` 补充映射和脱敏回归样本。写入验证请使用专门的测试请求。批量一键审查按任务约定暂不支持。
