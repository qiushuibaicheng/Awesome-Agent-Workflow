# Desktop 界面功能参考

主窗口由 `src/bootstrap/installDesktopWorkbench.ts` 装配。Workbench 管理界面贡献、导航、面板和窗口退出，各业务插件注册自己的界面与操作。

| 功能         | 所属插件                                 | 入口与内容                                                 |
| ------------ | ---------------------------------------- | ---------------------------------------------------------- |
| 项目与对话   | Project                                  | 项目树、会话列表、草稿、消息流、工具调用、审批和表单       |
| 文件与文档   | Documents                                | 文件树、预览、Markdown 编辑、搜索和批注                    |
| 版本控制     | Git                                      | 项目变更、差异视图和审阅                                   |
| 代码审查     | Git                                      | 左侧活动栏，按账号查看 PR 分组，批量检视并人工处理行级批注 |
| 终端         | Terminal                                 | 终端面板、标签和进程连接                                   |
| 工作流       | Workflow                                 | 工作流状态、时间线和入口向导                               |
| Agent 与技能 | Agents、Skills                           | Agent 选择和配置、技能来源与安装                           |
| 桌面管理     | Workbench、Account、Updates、Diagnostics | 外观与导航、登录、更新和独立诊断窗口                       |

代码审查由 Git 插件注册到工作台。左栏默认依次显示「待合并」「待检视」「已创建」。点击分组标题可折叠或展开，拖动标题或在标题聚焦时按上下方向键可排序。顺序按 AAW 登录账号保存在本机。工作区改动仍可从 Git 审查面板查看。中间显示摘要与差异，右栏同时显示本地建议和已发布批注。工作区更改和 PR 补丁继续复用 Git 差异组件，批注可与差异行双向定位，文件已阅进度按 PR 提交版本保存。

账号分组由 Git 服务的可选 `reviewInbox` 提供，待合并和待检视按角色独立返回。未配置内网接口时，使用当前项目的 GitHub origin 和 GitHub CLI 身份，展示本人及团队收到的开放检视请求、本人创建的开放 PR（含草稿）。此时「待合并」为空，合并权限无法确定合并任务归属。可通过 AAW 配置的 Agent 一键审查分配给本人或已识别团队的开放 PR。Agent 在独立 ACP 会话中处理补丁，建议按 GitHub 账号、仓库、PR 和提交版本存于本机。用户可以编辑、保存草稿、跳过或恢复；点「采纳并发布」后才通过 GitHub CLI 提交当前版本的行级批注，GitHub 确认后出现在「已发布」。PR 提问或单独发起会话审查仍可带入普通会话草稿。

具体插件职责与资源所有权见 [Cordis 插件架构](../architecture/cordis-plugin-architecture.md)。视觉与交互规则见[前端风格约束](../engineering/frontend-style.md)。[文档批注](document-annotations.md)和[会话状态悬浮卡](session-status-card.md)记录对应功能的行为。历史界面说明保存在[旧参考](../history/ui-reference-legacy.md)。
