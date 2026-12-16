# DSH 牛马办公室

[![npm](https://img.shields.io/npm/v/dsh-office-plugin)](https://www.npmjs.com/package/dsh-office-plugin)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

[English](./README.md) | 简体中文

DSH 牛马办公室是 [DeepSeek Harness（dsh）](https://github.com/deepseek-harness)的 Web UI 插件：把多智能体会话的实时活动渲染成一个像素风格的实景办公室。你的每一个 agent 会话都是一头戴工牌的牛马员工--搬砖的敲键盘、摸鱼的溜达打盹，而你，是坐在右下角老板办公室里、头戴皇冠的老板。

界面跟随 DSH 的语言设置：内置简体中文、英文、日文（通过 `@deepseek-ai/dsh-client-locale` 注册）。

> 🌟 **如果这个项目让你会心一笑或帮到了你，请点一个 Star 支持一下，谢谢！**

![办公室入口](assets/entry.png)

## 角色设定

| 角色 | 是谁 | 在哪 | 长什么样 |
|---|---|---|---|
| **老板** | 你（用户）本人 | 右下角独立老板办公室 | 深棕正装 + 金饰 + 眼镜 + 金色皇冠 |
| **部门总监** | 某个 workspace（项目）下的根会话（无父会话） | 办公区内的部门总监桌 | 金色系毛色 + 橙色工头帽 |
| **打工牛马** | 子 / 孙 agent 会话 | 所属部门内的工位区 | 牛/马两种物种，按会话 id 稳定随机决定毛色与配饰 |

办公室按**真实层级与项目**排布：每个 workspace（项目）是一个部门，根会话是部门总监，子/孙会话坐在真实父会话下面（来自 `parentId`、`subagentCatalog` 与 workspace 归属）。当前选中的会话不会被当成全局父节点；解析不到父会话时明确显示为「不明」。**不再有 16 个工位的固定上限**：每个会话都有动态缩放的工位，大办公室缩小桌椅比例而不是丢弃运行中的会话；清空项目/状态筛选可回到旧的全局视图。

## 功能一览

### 项目部门与层级

- **实时层级**：项目 → 根会话 → 子 → 孙；部门用项目名标注并在地板上分区；
- **真实父子关系**：父子连线与座位排布来自真实会话数据，不拿当前选中会话去猜；
- **实时增删切换**：新会话从门口入场入座，移除的离开，切换项目或筛选立即重排；
- **总览控制**：项目筛选、只看运行中、按名字/项目/职位搜索、「全景」复位。

### 指示与汇报动画

- **父→子指示**：`send_message` 调用与转发的 agent 消息，从小包从父工位飞向子工位；
- **子→父汇报**：`subagent-settled` 通知与子代理完成，飞回父工位；
- **启动 / 完成 / 出错 / 等待批准**以颜色与标签区分；等待批准的包飞向老板办公室；
- **只读真实内容**：正文取自真实工具参数/消息，取不到时标为不明而不编造；本地截断，并可在设置中遮罩；
- **点击飞行小包**（或打开 📨 记录）查看完整事件：发送方、接收方、类型、时间与正文，可一键跳到任一方；
- 事件带稳定去重键，历史重载不会重放重复事件。

### 实时办公动态

- **搬砖中 / 摸鱼中**：会话运行时员工坐工位敲键盘，屏幕滚动代码、泛蓝光；空闲时坐下闲着，闲久了会趴桌睡觉（头顶飘 Zzz）。
- **头顶气泡**：流式输出、正在执行的工具、最新汇报，都以短气泡实时冒出。总监接到你的新指令时喊话「老板发话了，都给我干起来！」，并把在外面溜达的牛马全部叫回工位。
- **摸鱼漫游**：空闲员工会起身去茶水间接咖啡、会议室看白板、休息室瘫沙发，到了还会冒一句「接杯咖啡」「沙发边瘫一会儿」。
- **顶部看板**：牛马总数 / 搬砖中 / 摸鱼中 / 排队中实时统计。

### 点击交互

- **点员工**：弹出信息卡--物种、状态、职位（总监牛马 / 打工牛马）、当前正在干什么。
- **点工作中员工的屏幕**：打开「工位监控」窗口，实时滚动该 agent 的工作流：💭思考、💬输出、🔧工具、📥汇报四类条目，支持行内 markdown（加粗 / 行内代码）。

  ![工位监控](assets/work-monitor.png)

- **点老板**：弹出迷你输入条「老板发号施令」，直接给当前会话（总监）下指令--与主对话输入框同一条通道。发送成功后输入条收起，总监立刻冒泡喊话；失败则以红字内联提示，草稿保留可重发。

  ![老板发号施令](assets/order-boss.png)

### 等你拍板（审批）

任何会话有待审批的工具调用、待回答的问题或待评审的计划时：

- 对应员工头顶周期性冒「🙋等拍板…」提醒；
- 办公室自动弹出拍板卡：approval 类直接就地**批准 / 拒绝**；question / plan-review 类给「去处理」按钮跳转原生面板；
- 点 ✕ 稍后处理，该条待办消失前不再打扰，新待办会再次弹出。

### 老板办公室与老板日常

老板（你）有自己的独立办公室：大班台、显示器、金滚边高背老板椅、书柜、绿植和地毯。老板以办公为主，间歇摸鱼：

- 办公时打字、屏幕滚代码、金光呼吸；
- 定时趴桌摸鱼，冒「☕ 摸鱼中，勿扰」「让牛马先跑一会儿」等语录；
- 也会起身在办公室内活动--翻翻文件、看看报表、浇浇花、到门口听听动静--但**从不出房门**，牛马也不会进来打扰。

### 摄像机

- 拖拽平移、滚轮缩放（以光标为锚点）、双击复位到完整视野；
- 面板尺寸变化时自动适配。

### 可扩展性与低负载模式

- 部门、工位与家具动态缩放；不会丢弃任何会话；
- **低负载模式**（⚙️ 设置）把 ticker 限制在约 15fps；**减弱演出**关闭粒子/气泡/闲逛；**隐藏时暂停**在标签页隐藏或面板关闭时停止 ticker；
- 订阅通过 `sessions.retain` / release 引用计数，关闭面板或取消选择时干净退订。

纯转换基线（`pnpm test`，Node，2026-12-16；每轮含层级构建 + 工位计算 + 事件提取）：

| 会话数 | 每轮 CPU | JS 堆增量 |
|---|---|---|
| 50 | 约 1.5 ms | +3.6 MB |
| 200 | 约 2.9 ms | +1.9 MB |
| 1000 | 约 18.1 ms | +28.6 MB |

WebGL/GPU 帧开销与浏览器内存无法在无头 Node 中测量，有 50+ 会话的真实浏览器环境时应重测；隐藏标签页的渲染已由上面的 ticker 暂停停止。

### 零额外 LLM 调用

打开、更新、缩放、查看工作、子代理通知都只是对 DSH 已有数据的只读转换：插件不会为了显示而调用 `prompt`/`answer` 或新建会话。mock 运行时回归测试（`src/client/runtimeAdapter.test.ts`）断言显示、更新、工位监控、子代理目录通知产生 **0 次** prompt/answer 调用。只有用户的显式操作（老板输入条发送、批准/拒绝）才会走 DSH 正常通道。**只读模式**会完全禁用办公室里的发送与批准。

真实设备对比（可选）：DSH 没有内置按会话的请求计数，手动对比需要在打开办公室前后查看会话的 LLM 请求数（例如请求日志或供应商控制台）。本次发布**未做**真机对比；自动化 mock 运行时测试是强制保证。

## 安装

前置：已安装 dsh CLI 并使用 web profile（`dsh web`）。需要 **dsh 0.2.2-rc.5 或更新版本**；不再兼容 0.1.5 客户端运行时契约。

```sh
# 从 npm 安装（推荐）
dsh plugin --profile web add dsh-office-plugin

# 从本地路径
dsh plugin --profile web add ./office-plugin

# 从 GitHub Release 的预构建 tarball（无需 allowBuilds）
curl -LO https://github.com/geguanming/dsh-office-plugin/releases/latest/download/dsh-office-plugin.tgz
dsh plugin --profile web add ./dsh-office-plugin.tgz

# 从 git（需在 profile 的 pnpm-workspace.yaml 中 allowBuilds，见下方说明）
dsh plugin --profile web add github:geguanming/dsh-office-plugin
```

安装后重启 `dsh web`（插件图在启动时读取）。浏览器右上角出现「实景办公室」入口，点击展开右侧办公室面板，对话保持在中栏。

> 注意：只有 `dsh plugin --profile web add` 能完整激活双半插件；`--patch` + file:/// URL 只加载宿主半部，浏览器代码不会被发现。

> git 方式安装拉取的是源码，由插件自带的 `prepare` 脚本现场构建；pnpm ≥10 会拦截安装期构建脚本。**首次安装会失败**，这是预期的：dsh 会在报错里打印一个带 git 来源的完整键，把它加进 profile 目录（`~/.dsh/profiles/web`）的 `pnpm-workspace.yaml` 后重跑安装命令：
>
> ```yaml
> allowBuilds:
>   dsh-office-plugin@git+ssh://git@github.com/geguanming/dsh-office-plugin.git#<commit>: true
> ```
>
> `<commit>` 替换为报错信息里打印的提交哈希。注意裸包名（`dsh-office-plugin: true`）无效。不想折腾 allowBuilds 就用上面的 npm 或 tarball 方式--预构建产物，无需现场构建。

## 卸载

```sh
dsh plugin --profile web remove dsh-office-plugin
```

重启 `dsh web`。若办公室入口仍出现，再从 `~/.dsh/profiles/web/package.json` 的 `bundles` 列表里删掉 `"dsh-office-plugin"` 一行并重启。

## 使用指南

1. `dsh web` 启动并安装插件后，点浏览器右上角入口展开办公室；
2. 展开时会自动收起左侧会话栏以获得更大视野，关闭面板自动恢复；
3. 观察整体：顶部看板 + 各员工屏幕亮灭即可掌握全局，右上角可切换项目部门、搜索和只看运行中；
4. 点员工头像看信息卡，点工作中的屏幕看工位监控，点飞行小包或「📨 记录」查看真实指示/汇报；
5. 直接点老板下指令，或等拍板卡弹出后就地审批（只读模式下禁用）；
6. 双击画布随时回到全景。

## 多语言

插件通过 `ctx.locale.register` 在 `dsh-office` 命名空间注册简体中文、英文、日文三套字典，运行时跟随 DSH 的当前语言。所有界面标签、状态文案、事件类型、房间/部门标签和气泡台词都会随语言切换即时更新，无需刷新页面。若 locale 服务不可用，回退到简体中文。

## 开发

```sh
pnpm install
pnpm run build       # tsdown 双配置：宿主半部 -> lib/index.js，浏览器半部 -> lib/client.js
pnpm run watch
pnpm run typecheck
```

本插件是 dsh「双半插件」：

- **宿主半部**（`src/index.ts`）：仅让插件出现在宿主 cordis 加载表里；
- **浏览器半部**（`src/client/`）：经 `package.json` 的 `dsh.client` 声明被发现，由加载器 serve 单文件 `/plugins/<id>/client.js`。

两条硬约束（改动前必读 [CLAUDE.md](./CLAUDE.md)）：

- `client.js` 必须是带 `window.__ModuleLoader__.load` banner 的单文件 CJS（`inlineDynamicImports: true`，pixi.js 的动态 import 会拆 chunk 导致 404）；
- `tsdown.config.ts` 的 external 列表须跟随 dsh 主仓库 `packages/client/web/src/platform.ts` 的 `PLATFORM_MODULES` 同步；`src/client/runtimeTypes.ts` 是与 `@deepseek-ai/dsh-client-runtime` 契约手动对齐的本地类型面。

## 致谢

- [pixi.js](https://pixijs.com/)（MIT）-- WebGL 渲染
- 灵感来自所有在办公室里认真搬砖的 agent 们
