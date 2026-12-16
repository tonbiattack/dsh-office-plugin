/**
 * 办公室插件的多语言字典与翻译入口。
 *
 * - 通过 DSH 的 `ctx.locale` 服务注册 zh / en / ja 三套字典（未注入 locale 时回退到 zh）。
 * - `translate(key, params)` 在调用时读取当前语言，供纯函数（officeStore / events /
 *   hierarchy / officeScene 等）与 React 组件共用。
 * - React 组件用 `useOfficeLocale()` 订阅语言变化并拿到稳定的 `t`。
 */
import { useCallback, useSyncExternalStore } from 'react'

export const OFFICE_NS = 'dsh-office'

export interface LocaleSnapshotLike {
  active: string
  revision: number
}

/** ctx.locale 的最小面（运行时由 @deepseek-ai/dsh-client-locale 提供） */
export interface LocaleFace {
  getSnapshot(): LocaleSnapshotLike
  subscribe(fn: () => void): () => void
  register(ns: string, locale: string, dict: Record<string, string>): () => void
  bind(ns: string): (key: string, params?: Record<string, string | number>) => string
}

export type Translate = (key: string, params?: Record<string, string | number>) => string

export const zh: Record<string, string> = {
  'common.close': '关闭',
  'common.unknown': '不明',
  'common.owner': '老板',
  'common.worker': '牛马',

  'office.title': '实景办公室',
  'office.close': '关闭实景办公室',

  'stats.total': '🐑牛马总数',
  'stats.working': '🔥搬砖中',
  'stats.idle': '☕摸鱼中',
  'stats.queued': '🚶排队中',

  'search.placeholder': '🔍 搜索名字/项目/职位…',
  'search.aria': '搜索员工',
  'filter.project.aria': '按项目筛选',
  'filter.project.all': '全部项目',
  'filter.runningOnly': '只看搬砖中',

  'view.overview': '🏢 全景',
  'view.overview.title': '全景视图',

  'events.button': '📨 记录',
  'events.button.title': '指示与汇报记录',
  'events.title': '📨 指示与汇报记录（{count}条）',
  'events.filter.all': '全部',
  'events.filter.instruction': '指示',
  'events.filter.report': '汇报',
  'events.empty': '还没有记录（仅查看，不会发起新的 LLM 调用）',
  'events.timeUnknown': '时间未知',
  'events.viewSender': '查看发送方',
  'events.viewReceiver': '查看接收方',
  'events.footer': '来源：send_message / subagent / agent-message / subagent-settled / pendingInteraction。取不到正文时显示「不明」。',
  'events.bodyUnknown': '不明（取不到正文）',
  'events.bodyMasked': '•••（正文已在设置中遮罩）',
  'events.targetUnknown': '（对象不明）',

  'settings.button': '⚙️ 设置',
  'settings.button.title': '显示设置',
  'settings.title': '⚙️ 显示设置',
  'settings.readOnly.label': '只读模式',
  'settings.readOnly.hint': '禁用发送与批准（仅查看）',
  'settings.maskBodies.label': '遮罩正文',
  'settings.maskBodies.hint': '在本地隐藏指示与汇报正文',
  'settings.lowLoad.label': '低负载模式',
  'settings.lowLoad.hint': '限制到约15fps以减轻绘制',
  'settings.reducedEffects.label': '减弱演出',
  'settings.reducedEffects.hint': '省略卡片、粒子和闲逛',
  'settings.pauseWhenHidden.label': '隐藏时暂停',
  'settings.pauseWhenHidden.hint': '标签页不可见时停止绘制更新',
  'settings.footer': '设置只保存在当前浏览器（localStorage）。',

  'owner.compose.title': '发号施令',
  'owner.compose.collapse': '收起',
  'owner.compose.errorPrefix': '发送失败：',
  'owner.compose.readOnly': '只读模式中（不能发送）',
  'owner.compose.placeholder': '给总监下一道指令…',
  'owner.compose.send': '发送',
  'owner.error.readOnly': '只读模式下不能发送',
  'owner.error.noSessions': '会话服务不可用',
  'owner.error.noSession': '找不到当前会话，发送失败',
  'owner.error.notReady': '会话尚未就绪',
  'owner.error.sendFailed': '发送失败，请重试',

  'card.species': '物种',
  'card.status': '状态',
  'card.role': '职位',
  'card.project': '项目',
  'card.codename': '代号',
  'card.parent': '上级',
  'card.current': '当前',

  'pending.director': '（总监）',
  'pending.askBoss': '有事找老板，等你拍板',
  'pending.later': '稍后处理',
  'pending.planReview': '📋 有计划等你评审',
  'pending.question': '🙋 有问题等你回答',
  'pending.goHandle': '去处理',
  'pending.approval': '🙋 等你拍板',
  'pending.loading': '正在调取审批内容…',
  'pending.tool': '工具：',
  'pending.readOnly': '只读模式下不能批准或拒绝（仅查看）',
  'pending.approve': '批准',
  'pending.reject': '拒绝',
  'pending.approved': '已批准…',
  'pending.rejected': '已拒绝…',
  'pending.missingApprovalId': '审批内容不完整（缺 approvalId），请到原生面板处理',
  'pending.notAccepted': '未被采纳，可能已被别处处理',
  'pending.respondFailed': '回应失败',

  'monitor.title': '{name} 的工位监控',
  'monitor.live': '● 实时',
  'monitor.director': ' · 总监',
  'monitor.error': '工作画面拉取失败，关闭后重点屏幕可重试',
  'monitor.loading': '正在同步该工位的工作画面…',
  'monitor.empty': '暂无工作记录…',

  'work.thinking': '思考',
  'work.saying': '输出',
  'work.tool': '工具',
  'work.report': '汇报',
  'work.cardEllipsis': '📊 工作卡片…',
  'work.card': '📊 工作卡片',

  'activity.thinking': '思考中…',
  'activity.working': '干活：{name}',
  'activity.writing': '奋笔疾书中…',
  'activity.report': '汇报：{name}',
  'activity.reportDone': '汇报完成',
  'activity.errorSuffix': ' · 出错了',
  'activity.saying': '说：{text}',
  'activity.workingHard': '搬砖中…',
  'activity.supervising': '监工中：{count} 头牛马搬砖…',
  'activity.assigning': '派活中…',
  'activity.waiting': '等待拍板…',

  'work.assign': '派活 → {name}',
  'work.assignMany': '派活 → 牛马上岗 ×{count}',
  'work.instruction': '指示 → {agent}: {message}',
  'work.toolResult': '{name}: {preview}',

  'status.waitingApproval': '等待批准',
  'status.waitingReply': '等待回复',
  'status.working': '搬砖中',
  'status.completed': '已完成',
  'status.idle': '摸鱼中',

  'species.ox': '牛',
  'species.horse': '马',
  'name.employee': '{species}小{seq}',
  'name.ownerPlaceholder': '老板',
  'name.workerPlaceholder': '牛马',
  'name.edit': '改名字',

  'role.unknown': '不明',
  'role.director': '总监',
  'role.manager': '管理员',
  'role.worker': '作业员',

  'eventKind.approvalWait': '等待批准',
  'eventKind.error': '出错',
  'eventKind.start': '启动',
  'eventKind.reportError': '汇报（异常结束）',
  'eventKind.report': '汇报',
  'eventKind.instructionRunning': '指示（发送中）',
  'eventKind.instructionError': '指示（失败）',
  'eventKind.instruction': '指示',

  'dept.title': '部署',
  'dept.focus': '聚焦此项目',
  'dept.roots': '{count}根',
  'dept.label': '{name}  {count}头',

  'room.pantry': '茶 水 间',
  'room.meeting': '会 议 室',
  'room.lounge': '休息活动室',
  'room.office': '办 公 区',
  'room.bossOffice': '老板办公室',

  'scene.bossAnnounce': '老板发话了，都给我干起来！',
  'scene.ownerUrgent': '刚提了个需求，加急～',
  'scene.bossOrders': '这个需求很简单，马上安排',
  'scene.pendingNag': '🙋等拍板…',
  'scene.pendingPacket': '等老板拍板',
  'scene.ownerSlack.0': '☕ 摸鱼中，勿扰',
  'scene.ownerSlack.1': '让牛马先跑一会儿',
  'scene.ownerSlack.2': '这咖啡不错',
  'scene.ownerSlack.3': '眯一会儿…',
  'scene.ownerSlack.4': '当老板嘛，重在参与',

  'wander.coffee': '接杯咖啡',
  'wander.water': '接点水',
  'wander.pantryChat': '茶水间聊两句',
  'wander.sofa': '沙发边瘫一会儿',
  'wander.magazine': '翻翻杂志',
  'wander.book': '找本书看',
  'wander.lounge': '休息区遛遛',
  'wander.whiteboard': '看看白板',
  'wander.meeting': '开个小会',
  'wander.window': '望望窗外',
  'wander.stretch': '活动活动',
  'wander.yawn': '伸个懒腰',
  'wander.walk': '溜达一圈',
  'wander.corridor': '走廊透口气',
  'bossStroll.files': '翻翻文件',
  'bossStroll.reports': '看看报表',
  'bossStroll.water': '浇浇花',
  'bossStroll.air': '站会儿透透气',
  'bossStroll.door': '门口听听动静',
}

export const en: Record<string, string> = {
  'common.close': 'Close',
  'common.unknown': 'Unknown',
  'common.owner': 'Boss',
  'common.worker': 'Worker',

  'office.title': 'Live Office',
  'office.close': 'Close live office',

  'stats.total': '🐑 Total workers',
  'stats.working': '🔥 Working',
  'stats.idle': '☕ Slacking',
  'stats.queued': '🚶 Queued',

  'search.placeholder': '🔍 Search name/project/role…',
  'search.aria': 'Search workers',
  'filter.project.aria': 'Filter by project',
  'filter.project.all': 'All projects',
  'filter.runningOnly': 'Working only',

  'view.overview': '🏢 Overview',
  'view.overview.title': 'Overview',

  'events.button': '📨 Events',
  'events.button.title': 'Instructions & reports',
  'events.title': '📨 Instructions & reports ({count})',
  'events.filter.all': 'All',
  'events.filter.instruction': 'Instructions',
  'events.filter.report': 'Reports',
  'events.empty': 'No records yet (view only; no new LLM calls)',
  'events.timeUnknown': 'Time unknown',
  'events.viewSender': 'View sender',
  'events.viewReceiver': 'View receiver',
  'events.footer': 'Sources: send_message / subagent / agent-message / subagent-settled / pendingInteraction. Shows "Unknown" when the body cannot be retrieved.',
  'events.bodyUnknown': 'Unknown (body unavailable)',
  'events.bodyMasked': '••• (body masked in settings)',
  'events.targetUnknown': ' (target unknown)',

  'settings.button': '⚙️ Settings',
  'settings.button.title': 'Display settings',
  'settings.title': '⚙️ Display settings',
  'settings.readOnly.label': 'Read-only mode',
  'settings.readOnly.hint': 'Disable sending and approvals (view only)',
  'settings.maskBodies.label': 'Mask bodies',
  'settings.maskBodies.hint': 'Hide instruction/report bodies locally',
  'settings.lowLoad.label': 'Low-load mode',
  'settings.lowLoad.hint': 'Cap at ~15fps to reduce rendering',
  'settings.reducedEffects.label': 'Reduced effects',
  'settings.reducedEffects.hint': 'Skip cards, particles and wandering',
  'settings.pauseWhenHidden.label': 'Pause when hidden',
  'settings.pauseWhenHidden.hint': 'Stop updates while the tab is hidden',
  'settings.footer': 'Settings are stored only in this browser (localStorage).',

  'owner.compose.title': 'Give orders',
  'owner.compose.collapse': 'Collapse',
  'owner.compose.errorPrefix': 'Send failed: ',
  'owner.compose.readOnly': 'Read-only mode (cannot send)',
  'owner.compose.placeholder': 'Give the director an instruction…',
  'owner.compose.send': 'Send',
  'owner.error.readOnly': 'Cannot send in read-only mode',
  'owner.error.noSessions': 'Session service unavailable',
  'owner.error.noSession': 'Current session not found; send failed',
  'owner.error.notReady': 'Session not ready',
  'owner.error.sendFailed': 'Send failed; please retry',

  'card.species': 'Species',
  'card.status': 'Status',
  'card.role': 'Role',
  'card.project': 'Project',
  'card.codename': 'Codename',
  'card.parent': 'Parent',
  'card.current': 'Current',

  'pending.director': ' (Director)',
  'pending.askBoss': 'Needs the boss — waiting for your decision',
  'pending.later': 'Later',
  'pending.planReview': '📋 A plan awaits your review',
  'pending.question': '🙋 A question awaits your answer',
  'pending.goHandle': 'Go handle',
  'pending.approval': '🙋 Waiting for your decision',
  'pending.loading': 'Loading approval details…',
  'pending.tool': 'Tool: ',
  'pending.readOnly': 'Cannot approve or reject in read-only mode (view only)',
  'pending.approve': 'Approve',
  'pending.reject': 'Reject',
  'pending.approved': 'Approved…',
  'pending.rejected': 'Rejected…',
  'pending.missingApprovalId': 'Approval details incomplete (missing approvalId); handle it in the native panel',
  'pending.notAccepted': 'Not accepted; it may have been handled elsewhere',
  'pending.respondFailed': 'Response failed',

  'monitor.title': "{name}'s workstation monitor",
  'monitor.live': '● Live',
  'monitor.director': ' · Director',
  'monitor.error': 'Failed to load the work view; close and click the screen to retry',
  'monitor.loading': "Syncing this workstation's work view…",
  'monitor.empty': 'No work records yet…',

  'work.thinking': 'Thinking',
  'work.saying': 'Output',
  'work.tool': 'Tool',
  'work.report': 'Report',
  'work.cardEllipsis': '📊 Work card…',
  'work.card': '📊 Work card',

  'activity.thinking': 'Thinking…',
  'activity.working': 'Working: {name}',
  'activity.writing': 'Writing…',
  'activity.report': 'Report: {name}',
  'activity.reportDone': 'Report done',
  'activity.errorSuffix': ' · Error',
  'activity.saying': 'Says: {text}',
  'activity.workingHard': 'Working…',
  'activity.supervising': 'Supervising: {count} workers grinding…',
  'activity.assigning': 'Assigning…',
  'activity.waiting': 'Waiting for decision…',

  'work.assign': 'Assign → {name}',
  'work.assignMany': 'Assign → workers on duty ×{count}',
  'work.instruction': 'Instruction → {agent}: {message}',
  'work.toolResult': '{name}: {preview}',

  'status.waitingApproval': 'Awaiting approval',
  'status.waitingReply': 'Awaiting reply',
  'status.working': 'Working',
  'status.completed': 'Completed',
  'status.idle': 'Slacking',

  'species.ox': 'Ox',
  'species.horse': 'Horse',
  'name.employee': '{species} {seq}',
  'name.ownerPlaceholder': 'Boss',
  'name.workerPlaceholder': 'Worker',
  'name.edit': 'Rename',

  'role.unknown': 'Unknown',
  'role.director': 'Director',
  'role.manager': 'Manager',
  'role.worker': 'Worker',

  'eventKind.approvalWait': 'Awaiting approval',
  'eventKind.error': 'Error',
  'eventKind.start': 'Start',
  'eventKind.reportError': 'Report (abnormal end)',
  'eventKind.report': 'Report',
  'eventKind.instructionRunning': 'Instruction (sending)',
  'eventKind.instructionError': 'Instruction (failed)',
  'eventKind.instruction': 'Instruction',

  'dept.title': 'Departments',
  'dept.focus': 'Focus this project',
  'dept.roots': '{count} roots',
  'dept.label': '{name}  {count}',

  'room.pantry': 'Pantry',
  'room.meeting': 'Meeting room',
  'room.lounge': 'Lounge',
  'room.office': 'Office',
  'room.bossOffice': "Boss's office",

  'scene.bossAnnounce': 'The boss has spoken — back to work, everyone!',
  'scene.ownerUrgent': 'Just got a request — urgent!',
  'scene.bossOrders': 'This request is simple — on it right away',
  'scene.pendingNag': '🙋 Waiting for decision…',
  'scene.pendingPacket': 'Waiting for boss',
  'scene.ownerSlack.0': '☕ Slacking off, do not disturb',
  'scene.ownerSlack.1': 'Let the workers run for a while',
  'scene.ownerSlack.2': 'This coffee is good',
  'scene.ownerSlack.3': 'Taking a nap…',
  'scene.ownerSlack.4': "Being the boss — it's about showing up",

  'wander.coffee': 'Grab a coffee',
  'wander.water': 'Get some water',
  'wander.pantryChat': 'Chat in the pantry',
  'wander.sofa': 'Lounge by the sofa',
  'wander.magazine': 'Flip through a magazine',
  'wander.book': 'Find a book',
  'wander.lounge': 'Stroll in the lounge',
  'wander.whiteboard': 'Check the whiteboard',
  'wander.meeting': 'Hold a quick meeting',
  'wander.window': 'Look out the window',
  'wander.stretch': 'Stretch a bit',
  'wander.yawn': 'Stretch',
  'wander.walk': 'Take a walk',
  'wander.corridor': 'Get some air in the corridor',
  'bossStroll.files': 'Flip through files',
  'bossStroll.reports': 'Check reports',
  'bossStroll.water': 'Water the plants',
  'bossStroll.air': 'Stand and get some air',
  'bossStroll.door': 'Listen at the door',
}

export const ja: Record<string, string> = {
  'common.close': '閉じる',
  'common.unknown': '不明',
  'common.owner': 'ボス',
  'common.worker': '牛馬',

  'office.title': '実景オフィス',
  'office.close': '実景オフィスを閉じる',

  'stats.total': '🐑 牛馬合計',
  'stats.working': '🔥 作業中',
  'stats.idle': '☕ サボり中',
  'stats.queued': '🚶 待機中',

  'search.placeholder': '🔍 名前・プロジェクト・役職を検索…',
  'search.aria': '従業員を検索',
  'filter.project.aria': 'プロジェクトで絞り込み',
  'filter.project.all': 'すべてのプロジェクト',
  'filter.runningOnly': '作業中のみ',

  'view.overview': '🏢 全体',
  'view.overview.title': '全体表示',

  'events.button': '📨 記録',
  'events.button.title': '指示と報告の記録',
  'events.title': '📨 指示と報告の記録（{count}件）',
  'events.filter.all': 'すべて',
  'events.filter.instruction': '指示',
  'events.filter.report': '報告',
  'events.empty': 'まだ記録がありません（閲覧のみ、新しい LLM 呼び出しは行いません）',
  'events.timeUnknown': '時刻不明',
  'events.viewSender': '送信元を表示',
  'events.viewReceiver': '受信先を表示',
  'events.footer': '出典：send_message / subagent / agent-message / subagent-settled / pendingInteraction。本文を取得できない場合は「不明」と表示します。',
  'events.bodyUnknown': '不明（本文を取得できません）',
  'events.bodyMasked': '•••（本文は設定でマスクされています）',
  'events.targetUnknown': '（対象不明）',

  'settings.button': '⚙️ 設定',
  'settings.button.title': '表示設定',
  'settings.title': '⚙️ 表示設定',
  'settings.readOnly.label': '読み取り専用モード',
  'settings.readOnly.hint': '送信と承認を無効化（閲覧のみ）',
  'settings.maskBodies.label': '本文をマスク',
  'settings.maskBodies.hint': '指示・報告の本文をローカルで隠す',
  'settings.lowLoad.label': '低負荷モード',
  'settings.lowLoad.hint': '約15fpsに制限して描画負荷を軽減',
  'settings.reducedEffects.label': '演出を軽減',
  'settings.reducedEffects.hint': 'カード・パーティクル・散歩を省略',
  'settings.pauseWhenHidden.label': '非表示時は一時停止',
  'settings.pauseWhenHidden.hint': 'タブが非表示の間は更新を停止',
  'settings.footer': '設定はこのブラウザ（localStorage）にのみ保存されます。',

  'owner.compose.title': '指示を出す',
  'owner.compose.collapse': '閉じる',
  'owner.compose.errorPrefix': '送信失敗：',
  'owner.compose.readOnly': '読み取り専用モード（送信できません）',
  'owner.compose.placeholder': 'ディレクターに指示を入力…',
  'owner.compose.send': '送信',
  'owner.error.readOnly': '読み取り専用モードでは送信できません',
  'owner.error.noSessions': 'セッションサービスを利用できません',
  'owner.error.noSession': '現在のセッションが見つからず、送信に失敗しました',
  'owner.error.notReady': 'セッションの準備ができていません',
  'owner.error.sendFailed': '送信に失敗しました。再試行してください',

  'card.species': '種族',
  'card.status': '状態',
  'card.role': '役職',
  'card.project': 'プロジェクト',
  'card.codename': 'コードネーム',
  'card.parent': '上司',
  'card.current': '現在',

  'pending.director': '（ディレクター）',
  'pending.askBoss': 'ボスに確認があります。判断をお待ちください',
  'pending.later': '後で',
  'pending.planReview': '📋 レビュー待ちの計画があります',
  'pending.question': '🙋 回答待ちの質問があります',
  'pending.goHandle': '対応する',
  'pending.approval': '🙋 判断をお待ちください',
  'pending.loading': '承認内容を取得中…',
  'pending.tool': 'ツール：',
  'pending.readOnly': '読み取り専用モードでは承認・拒否できません（閲覧のみ）',
  'pending.approve': '承認',
  'pending.reject': '拒否',
  'pending.approved': '承認済み…',
  'pending.rejected': '拒否済み…',
  'pending.missingApprovalId': '承認内容が不完全です（approvalId がありません）。ネイティブパネルで処理してください',
  'pending.notAccepted': '採用されませんでした。別の場所で処理された可能性があります',
  'pending.respondFailed': '応答に失敗しました',

  'monitor.title': '{name} のワークステーションモニター',
  'monitor.live': '● リアルタイム',
  'monitor.director': ' · ディレクター',
  'monitor.error': '作業画面の取得に失敗しました。閉じて画面を再クリックすると再試行できます',
  'monitor.loading': 'このワークステーションの作業画面を同期中…',
  'monitor.empty': '作業記録はまだありません…',

  'work.thinking': '思考',
  'work.saying': '出力',
  'work.tool': 'ツール',
  'work.report': '報告',
  'work.cardEllipsis': '📊 作業カード…',
  'work.card': '📊 作業カード',

  'activity.thinking': '思考中…',
  'activity.working': '作業中：{name}',
  'activity.writing': '執筆中…',
  'activity.report': '報告：{name}',
  'activity.reportDone': '報告完了',
  'activity.errorSuffix': ' · エラー',
  'activity.saying': '発言：{text}',
  'activity.workingHard': '作業中…',
  'activity.supervising': '監督中：{count} 頭の牛馬が作業中…',
  'activity.assigning': '仕事を割り当て中…',
  'activity.waiting': '判断待ち…',

  'work.assign': '割り当て → {name}',
  'work.assignMany': '割り当て → 牛馬が稼働 ×{count}',
  'work.instruction': '指示 → {agent}: {message}',
  'work.toolResult': '{name}: {preview}',

  'status.waitingApproval': '承認待ち',
  'status.waitingReply': '返信待ち',
  'status.working': '作業中',
  'status.completed': '完了',
  'status.idle': 'サボり中',

  'species.ox': '牛',
  'species.horse': '馬',
  'name.employee': '{species}{seq}',
  'name.ownerPlaceholder': 'ボス',
  'name.workerPlaceholder': '牛馬',
  'name.edit': '名前を変更',

  'role.unknown': '不明',
  'role.director': 'ディレクター',
  'role.manager': 'マネージャー',
  'role.worker': '作業員',

  'eventKind.approvalWait': '承認待ち',
  'eventKind.error': 'エラー',
  'eventKind.start': '開始',
  'eventKind.reportError': '報告（異常終了）',
  'eventKind.report': '報告',
  'eventKind.instructionRunning': '指示（送信中）',
  'eventKind.instructionError': '指示（失敗）',
  'eventKind.instruction': '指示',

  'dept.title': '部署',
  'dept.focus': 'このプロジェクトにフォーカス',
  'dept.roots': '{count} ルート',
  'dept.label': '{name}  {count}頭',

  'room.pantry': '給湯室',
  'room.meeting': '会議室',
  'room.lounge': '休憩室',
  'room.office': 'オフィス',
  'room.bossOffice': 'ボスオフィス',

  'scene.bossAnnounce': 'ボスが言った、みんな働け！',
  'scene.ownerUrgent': '急ぎの依頼が来た～',
  'scene.bossOrders': 'この依頼は簡単だ、すぐ手配する',
  'scene.pendingNag': '🙋 判断待ち…',
  'scene.pendingPacket': 'ボスの判断待ち',
  'scene.ownerSlack.0': '☕ サボり中、邪魔しないで',
  'scene.ownerSlack.1': '牛馬に少し走らせておこう',
  'scene.ownerSlack.2': 'このコーヒーは美味しい',
  'scene.ownerSlack.3': '少し眠ろう…',
  'scene.ownerSlack.4': 'ボスだからね、参加することが大事',

  'wander.coffee': 'コーヒーを取る',
  'wander.water': '水を汲む',
  'wander.pantryChat': '給湯室で少し話す',
  'wander.sofa': 'ソファでくつろぐ',
  'wander.magazine': '雑誌をめくる',
  'wander.book': '本を探す',
  'wander.lounge': '休憩室をぶらぶら',
  'wander.whiteboard': 'ホワイトボードを見る',
  'wander.meeting': 'ちょっとした会議',
  'wander.window': '窓の外を眺める',
  'wander.stretch': '体を動かす',
  'wander.yawn': '伸びをする',
  'wander.walk': '散歩する',
  'wander.corridor': '廊下で息抜き',
  'bossStroll.files': '書類をめくる',
  'bossStroll.reports': '報告書を見る',
  'bossStroll.water': '花に水をやる',
  'bossStroll.air': '少し立って息抜き',
  'bossStroll.door': 'ドアの前で様子を聞く',
}

let activeLocale: LocaleFace | undefined
let bound: Translate | undefined
let unsubscribeLocale: (() => void) | undefined
const localeListeners = new Set<() => void>()

/** 注册字典并绑定当前 locale；locale 未注入时回退到 zh 字典 */
export function setOfficeLocale(locale: LocaleFace | undefined): void {
  unsubscribeLocale?.()
  unsubscribeLocale = undefined
  activeLocale = locale
  bound = locale?.bind(OFFICE_NS)
  if (locale !== undefined) {
    unsubscribeLocale = locale.subscribe(() => {
      for (const fn of localeListeners) fn()
    })
  }
  for (const fn of localeListeners) fn()
}

export function getOfficeLocale(): LocaleFace | undefined {
  return activeLocale
}

export function subscribeOfficeLocale(fn: () => void): () => void {
  localeListeners.add(fn)
  return () => { localeListeners.delete(fn) }
}

export function interpolate(template: string, params?: Record<string, string | number>): string {
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in params ? String(params[key]) : match,
  )
}

/** 当前语言的翻译函数；未注册 locale 时回退到 zh 字典 */
export function translate(key: string, params?: Record<string, string | number>): string {
  if (bound !== undefined) {
    try {
      const out = bound(key, params)
      if (out !== key) return out
    } catch {
      // 字典缺失或 locale 服务异常时回退到内置 zh
    }
  }
  const fallback = zh[key] ?? key
  return interpolate(fallback, params)
}

/** React 组件用：订阅语言变化并返回稳定的 t */
export function useOfficeLocale(): { t: Translate; revision: number } {
  const locale = activeLocale
  const subscribe = useCallback((cb: () => void) => locale?.subscribe(cb) ?? (() => {}), [locale])
  const getSnapshot = useCallback(() => locale?.getSnapshot().revision ?? 0, [locale])
  const revision = useSyncExternalStore(subscribe, getSnapshot)
  return { t: translate, revision }
}

/** 当前语言 id（用于员工默认名的序号格式） */
export function activeLocaleId(): string {
  return activeLocale?.getSnapshot().active ?? 'zh'
}
