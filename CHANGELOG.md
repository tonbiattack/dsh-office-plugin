# Changelog

## 0.5.0 (2026-12-16)

- 日本語対応：`ctx.locale`（`@deepseek-ai/dsh-client-locale`）で `dsh-office` 名前空間に zh / en / ja の辞書を登録し、DSH の現在言語に追従。UI ラベル、ステータス、イベント種別、部署・部屋ラベル、吹き出し台詞を実行時に翻訳（言語切替は再読み込み不要）。locale サービス未注入時は簡体字中国語にフォールバック
- `dsh.client.inject` に `@deepseek-ai/dsh-client-locale` を追加、`src/client/i18n.ts` を新設（`translate` / `useOfficeLocale` / `setOfficeLocale`）
- テスト：8 ファイル 52 テスト（i18n 辞書のキー一致・フォールバック・言語切替を追加）

## 0.4.0 (2026-12-16)

- 适配 dsh 0.2.2-rc.5：`uiSession.pendingInteractions` → `uiSession.sessionStatus`（Map<SessionId, SessionStatus>），`ISessions.open()` 移除改由 `uiWorkspace.openSession()`，历史窗口通过 `sessions.retain` 持有（引用计数），子代理启动结果为 `started subagent <name>`（名字而非 UUID），会话项目归属取 `workspaces.list` 的 `sessionIds`；`dsh.client.inject` 增加 ui-workspace / api-workspace-controller；**不再兼容 0.1.5**
- 项目→根→子→孙的真实层级与部门（#1）：按 `parentId`/`subagentCatalog`/workspace 构建，当前选中会话不再当作全局父节点，父不可解析时显示「不明」，旧版单办公室视图保留
- 父→子指示与子→父汇报动画（#2）：从 `send_message`、`subagent`、`agent-message`、`subagent-settled`、pendingInteraction 读取真实事件，区分启动/完成/出错/等待批准，点击飞包或「记录」查看完整内容；稳定键去重，正文可遮罩，未知显示不明
- 可扩展办公室与低负载（#3）：取消 16 工位上限，动态部门/工位/家具缩放，总览/项目聚焦/只看运行中/搜索，隐藏时暂停 ticker，低负载 15fps 与减弱演出；`sessions.retain` 引用计数退订
- 零额外 LLM 调用回归（#4）：mock 运行时测试断言显示/更新/监控/子代理通知 0 次 prompt/answer；显式发送与审批才走正常通道；只读模式禁用发送/批准；README 记录性能基线与真机对比未执行
- 测试：7 文件 48 测试（层级、事件提取与去重、适配器、设置、工位规划、寻路、性能）

## 0.3.0 (2026-09-17)

- 适配 dsh 0.1.5：客户端运行时会话数据拆分（会话内容迁至 `uiConversation` 的 `binding(id).target('chat').legacy`，待审批/提问迁至 `uiSession.pendingInteractions` 且 plan-review 并入 question，审批由 `respond()` 改为 `answer()` 模型），新增 `runtimeAdapter` 在订阅边界拼回原数据形状，OfficeCanvas/officeStore 零改动；**不再兼容 0.1.2**
- `dsh.client.inject` 更新为 ui-session/ui-conversation/ui-chat/ui-layout（`dsh-client-runtime` 已在 0.1.5 移除）

## 0.2.0 (2026-08-20)

- 布局：打开办公室面板时聊天区向左侧收缩让位（`#root` 同步 `width: calc(100% - …)`），不再浮层覆盖在对话上方
- 人员配置：固定为 1 名老板 + 17 名牛马（含 1 名总监），`MAX_EMPLOYEES` 由 16 调整为 17，4×4 工位网格满配
- 自定义改名：点击任意牛马/总监或老板，可设置自定义名字；名字经 localStorage 持久化（刷新保留），信息卡、工位监控、待办卡片、老板办公桌名牌实时同步
- 改名入口改为名字旁的铅笔图标

## 0.1.0 (2026-08-18)

首个发布版本。

- 像素办公室场景：老板间 + 主管工位 + 4×4 工位网格，最多 16 名员工，超出的运行中会话排队入座
- 实时状态映射：运行中敲键盘（滚动代码屏 + 蓝光）、空闲摸鱼（茶水间/白板/沙发闲逛）、久闲置睡（Zzz 气泡）
- 语音气泡：流式输出、工具调用、最新汇报；主管收到新指令时喊话召回所有闲逛员工
- 点击交互：员工信息卡、在施工位监控窗（流式活动 + 行内 markdown）、老板小输入条直接下达指令
- 待审批卡片：审批就地通过/拒绝，问题与计划评审一键跳转原生面板
- 摄像机：拖拽平移、滚轮缩放（光标锚定）、双击复位、面板缩放自适应
- 看板：总数/在工/摸鱼/排班实时统计
