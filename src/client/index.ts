import { createElement } from 'react'
import { OfficeLauncher } from './OfficeLauncher.tsx'
import { adaptRuntime } from './runtimeAdapter.ts'
import { en, ja, OFFICE_NS, setOfficeLocale, zh, type LocaleFace } from './i18n.ts'
import type { SessionsServiceFace, UiConversationFace, UiSessionFace, UiWorkspaceFace, WorkspacesFace } from './runtimeTypes.ts'

/** 浏览器侧 slots 服务的最小类型面（运行时由 @deepseek-ai/dsh-client-ui-slots 提供）。 */
interface SlotRegisterOptions {
  name: string
  id: string
  order?: number
  label?: () => string
}

interface SlotsService {
  inject(key: string, register: () => void): void
  register(options: SlotRegisterOptions, component: unknown): void
}

interface ClientContext {
  slots: SlotsService
  /** cordis 生命周期副作用（locale 字典注册用） */
  effect?: (fn: () => (() => void) | void, label?: string) => void
  /** ui-layout 提供，用于收起/恢复左侧会话栏 */
  layout?: { toggleSidebar(): void }
  /** 会话服务：0.2.2 起只含列表与生命周期，会话内容/待办/导航见其它服务 */
  sessions?: SessionsServiceFace
  /** 会话内容快照（binding(id).target('chat').legacy） */
  uiConversation?: UiConversationFace
  /** 运行状态与待审批/提问（sessionStatus） */
  uiSession?: UiSessionFace
  /** 切换到指定会话（0.2.2 起 ISessions 不再提供 open） */
  uiWorkspace?: UiWorkspaceFace
  /** 项目（Workspace）列表与归属会话 */
  workspaces?: WorkspacesFace
  /** 多语言服务（@deepseek-ai/dsh-client-locale 提供） */
  locale?: LocaleFace
}

/** 需要的浏览器服务：slots 注册入口；layout 收起/恢复左侧栏；locale 多语言；其余经 runtimeAdapter 拼回 Office 会话形状。 */
export const inject = ['slots', 'layout', 'sessions', 'uiConversation', 'uiSession', 'uiWorkspace', 'workspaces', 'locale']

/**
 * 客户端插件主体：在窗口右上角（shell.overlay 全局层）注册「实景办公室」入口，
 * 空白新会话也能看到。点击展开右侧侧边栏面板查看多智能体办公室；对话保持在中栏。
 */
export function apply(ctx: ClientContext): void {
  // 多语言字典：注册 zh / en / ja，并把当前 locale 绑定到翻译入口
  if (ctx.locale !== undefined) {
    const locale = ctx.locale
    const register = (): (() => void) => {
      const disposers = [
        locale.register(OFFICE_NS, 'zh', zh),
        locale.register(OFFICE_NS, 'en', en),
        locale.register(OFFICE_NS, 'ja', ja),
      ]
      return () => { for (const dispose of disposers) dispose() }
    }
    if (ctx.effect !== undefined) ctx.effect(register, 'dsh-office: dictionaries')
    else register()
  }
  setOfficeLocale(ctx.locale)

  // 适配只做一次：内部缓存（合成快照的记忆化）依赖单例
  const officeCtx = {
    layout: ctx.layout,
    sessions: ctx.sessions === undefined
      ? undefined
      : adaptRuntime({
          sessions: ctx.sessions,
          uiConversation: ctx.uiConversation,
          uiSession: ctx.uiSession,
          uiWorkspace: ctx.uiWorkspace,
          workspaces: ctx.workspaces,
        }),
  }
  ctx.slots.inject('shell.overlay', () => {
    ctx.slots.register({
      name: 'shell.overlay',
      id: 'office',
      order: 50,
    }, () => createElement(OfficeLauncher, { ctx: officeCtx }))
  })
}
