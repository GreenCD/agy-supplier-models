(() => {
  const VERSION = '1.7.5'
  if (globalThis.__agySupplier?.version === VERSION) { globalThis.__agySupplier.ping?.(); return 'already-installed' }
  globalThis.__agySupplier?.dispose?.()

  const MIX_KEY = 'agySupplierMixConfig'
  const LAST_SELECTION_KEY = 'agySupplierLastSelection'
  const LAST_REASONING_KEY = 'agySupplierLastReasoning'
  const MAX_ATTACH_IMAGES = 4
  const MAX_ATTACH_IMAGE_BYTES = 4 * 1024 * 1024
  const CHAT_TOOLS = [
    { value: 'off', label: 'Kapalı' },
    { value: 'web_readonly', label: 'Web + Salt Okunur' },
    { value: 'full', label: 'Web + Okuma/Yazma' },
  ]
  const EFFORTS = [
    { value: '', label: 'Varsayılan', hint: 'Sağlayıcı varsayılanı' },
    { value: 'low', label: 'Düşük' },
    { value: 'medium', label: 'Orta' },
    { value: 'high', label: 'Yüksek' },
    { value: 'xhigh', label: 'En Yüksek' },
  ]

  const state = {
    version: VERSION,
    catalog: [],
    selected: null,
    reasoning: '',
    pendingReasoning: null,
    mixConfig: { blindReviewMix: false, swarmMix: false, chatToolsMode: 'web_readonly' },
    pending: new Set(),
    requestConversations: new Map(),
    liveTurns: new Map(),
    stopTimers: new Map(),
    watchdogs: new Map(),
    diskSyncTimers: new Map(),
    landingWorkspaces: new Map(),
    hydratedConvs: new Set(),
    observers: [],
    timer: null,
    landingTimer: null,
    lastConversationId: '',
    bridgeReady: false,
    creating: false,
    scrollLockedByUser: false,
    autoScrolling: false,
    diffPayloads: new Map(),
    activeDiffId: '',
    historyCache: new Map(),
    pendingSteers: new Map(),
    domScanTimer: null,
    composerSyncTimer: null,
  }

  const conversationId = () => {
    const match = location.pathname.match(/\/c\/([a-zA-Z0-9_-]+)/)
    return match ? match[1] : location.pathname
  }
  const isLandingRoute = (convId = conversationId()) => {
    if (hasConversationView()) return false
    const p = String(location.pathname || '')
    if (/\/c\/([a-zA-Z0-9_-]+)/.test(p)) return false
    return convId === '/' || convId === '' || /^\/(?:new|home)?\/?$/i.test(String(convId || ''))
  }
  const selectionKeyFor = (convId = conversationId()) => `agySupplierSelection:${convId}`
  const historyKeyFor = (convId = conversationId()) => `agySupplierHistory:${convId}`
  const selectionKey = () => selectionKeyFor(conversationId())
  const historyKey = () => historyKeyFor(conversationId())
  const reasoningKey = ref => `agySupplierReasoning:${ref}`
  const findComposer = anchor => (
    anchor?.closest?.('[data-testid="agent-input-box"], .surface-composer-card')
    || document.querySelector('[data-testid="conversation-view"] [data-testid="agent-input-box"]')
    || document.querySelector('[data-testid="agent-input-box"]')
    || document.querySelector('[data-testid="conversation-view"] .surface-composer-card')
    || document.querySelector('.surface-composer-card')
    || document.querySelector('[aria-label="Message input"],[data-agy-original-aria-label="Message input"]')
  )
  const findTrigger = anchor => (
    findComposer(anchor)?.querySelector?.('[data-testid="model-selector-trigger"]')
    || document.querySelector('[data-testid="model-selector-trigger"]')
  )
  const findEditor = anchor => {
    const c = findComposer(anchor)
    return c?.querySelector?.('[contenteditable="true"][data-lexical-editor="true"]')
      || c?.querySelector?.('[contenteditable="true"]')
      || c?.querySelector?.('textarea')
      || document.querySelector('[contenteditable="true"][data-lexical-editor="true"]')
      || null
  }
  const readEditorText = editor => {
    if (!editor) return ''
    if (String(editor.tagName || '').toUpperCase() === 'TEXTAREA') return String(editor.value || '')
    return String(editor.innerText || editor.textContent || '')
  }
  const candidateAnchors = anchor => [
    anchor,
    findComposer(anchor),
    document.querySelector('[aria-label="Message input"],[data-agy-original-aria-label="Message input"]'),
    document.querySelector('a[href="/customizations"]'),
    document.querySelector('#root')?.firstElementChild || document.querySelector('#root')?.children?.[0],
    document.querySelector('#root'),
    document.body?.firstElementChild || document.body?.children?.[0],
  ].filter(Boolean)
  const hasConversationView = () => Boolean(document.querySelector('[data-testid="conversation-view"]'))
  const allModels = () => state.catalog.flatMap(p => (p.models || []).map(m => ({ ...m, providerId: p.id, providerName: p.name })))
  const modelByRef = ref => allModels().find(m => m.ref === ref) || null
  const effortLabel = value => EFFORTS.find(option => option.value === (value || ''))?.label || 'Varsayılan'
  const formatSeconds = ms => {
    const sec = Math.max(0.1, Number(ms || 0) / 1000)
    return sec >= 10 ? `${Math.round(sec)}sn` : `${sec.toFixed(1)}sn`
  }
  const safeEscape = s => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') ? CSS.escape(String(s)) : String(s).replace(/["\\]/g, '\\$&')

  function fiberValue(anchor, predicate) {
    const fiber = anchor?.[Object.keys(anchor).find(key => key.startsWith('__reactFiber$'))]
    for (let node = fiber; node; node = node.return) {
      const value = node.tag === 10 ? node.memoizedProps?.value : undefined
      if (value && predicate(value)) return value
    }
    return null
  }
  function nativeService(anchor) {
    for (const a of candidateAnchors(anchor)) {
      const found = fiberValue(a, value => typeof value.startCascade === 'function' && typeof value.sendUserCascadeMessage === 'function')
      if (found) return found
    }
    try {
      const fromAdapter = globalThis.__agyNativeAdapter?.service?.()
      if (typeof fromAdapter?.startCascade === 'function') return fromAdapter
    } catch {}
    return null
  }
  function nativeRouter(anchor) {
    for (const a of candidateAnchors(anchor)) {
      const found = fiberValue(a, value => typeof value.navigate === 'function' && typeof value.buildRouteTree === 'function')
      if (found) return found
    }
    try {
      const fromAdapter = globalThis.__agyNativeAdapter?.router?.()
      if (typeof fromAdapter?.navigate === 'function') return fromAdapter
    } catch {}
    return null
  }
  function normalizeFileUri(uri) {
    const raw = String(uri || '').trim()
    if (!raw) return ''
    return raw.replace(/^file:\/\/\/([a-zA-Z])%3A/i, 'file:///$1:')
  }
  function uriCompareKey(uri) {
    return normalizeFileUri(uri).replace(/^file:\/\/\/([a-zA-Z]):/i, (_, d) => `file:///${d.toLowerCase()}:`).replace(/\/+$/, '')
  }
  function findReduxStore() {
    for (const anchor of candidateAnchors()) {
      const store = fiberValue(anchor, value => typeof value?.store?.getState === 'function')?.store
      if (store) return store
    }
    return null
  }
  function findMatchingProjectId(wsUri) {
    const target = uriCompareKey(wsUri)
    if (!target) return ''
    const store = findReduxStore()
    if (!store) return ''
    try {
      const projects = Array.isArray(store.getState?.()?.sidebarProjects?.projects)
        ? store.getState().sidebarProjects.projects
        : []
      for (const p of projects) {
        if (!p?.id || !Array.isArray(p.folderUris)) continue
        if (p.folderUris.some(u => uriCompareKey(u) === target)) return String(p.id)
      }
    } catch {}
    return ''
  }
  function resolveProjectIdForConversation(convId, wsUri = '') {
    try {
      const urlProject = typeof location !== 'undefined' ? new URLSearchParams(location.search || '').get('project') : ''
      if (urlProject && urlProject !== 'outside-of-project') return urlProject
    } catch {}
    const store = findReduxStore()
    if (store) {
      try {
        const s = store.getState?.()
        const newProj = convId ? s?.newConvoWorkspace?.projectIdsByCascadeId?.[convId] : ''
        if (newProj && newProj !== 'outside-of-project') return String(newProj)
        const summary = convId ? s?.trajectorySummaries?.summaries?.[convId] : null
        const metaProj = summary?.trajectoryMetadata?.projectId || summary?.annotations?.projectId
        if (metaProj && metaProj !== 'outside-of-project') return String(metaProj)
        if (!hasConversationView() || !convId || isLandingRoute(convId)) {
          const picked = detectSelectedLandingProject()
          if (picked.projectId) return picked.projectId
        }
        const sumWorkspaces = summary?.workspaces || summary?.trajectoryMetadata?.workspaces || []
        const candidateWs = wsUri || sumWorkspaces?.[0]?.workspaceFolderAbsoluteUri || (convId ? state.landingWorkspaces.get(convId) : '')
        if (candidateWs && (sumWorkspaces.length > 0 || (convId && state.landingWorkspaces.has(convId)))) {
          const matched = findMatchingProjectId(candidateWs)
          if (matched) return matched
        }
      } catch {}
    }
    return wsUri ? findMatchingProjectId(wsUri) : ''
  }
  function detectSelectedLandingProject() {
    const store = findReduxStore()
    let projectId = ''
    try {
      const urlProject = typeof location !== 'undefined' ? new URLSearchParams(location.search || '').get('project') : ''
      if (urlProject && urlProject !== 'outside-of-project') projectId = urlProject
    } catch {}
    let folderUris = []
    if (store) {
      try {
        const s = store.getState?.()
        if (!projectId) {
          const sel = s?.newConvoResourceSelector
          if (sel && !sel.isMagicWorkspaceSelected) {
            const candidate = sel.lastLocalSelection?.kind === 'project' ? sel.lastLocalSelection.id : sel.lastSelectedProjectId
            if (candidate && candidate !== 'outside-of-project') projectId = String(candidate)
          }
        }
        if (projectId) {
          const projects = Array.isArray(s?.sidebarProjects?.projects) ? s.sidebarProjects.projects : []
          const match = projects.find(p => p?.id === projectId)
          if (Array.isArray(match?.folderUris)) {
            folderUris = match.folderUris.map(normalizeFileUri).filter(u => u.startsWith('file://'))
          }
        }
      } catch {}
    }
    return { projectId, workspaceUris: folderUris }
  }
  function detectWorkspaceUri(convId) {
    if (convId && state.landingWorkspaces.has(convId)) {
      return state.landingWorkspaces.get(convId)
    }
    const store = findReduxStore()
    if (store) {
      try {
        const s = store.getState?.()
        const summaries = s?.trajectorySummaries?.summaries
        const summary = convId ? summaries?.[convId] : null
        const meta = summary?.trajectoryMetadata || summary || {}
        const ws = Array.isArray(meta.workspaces) ? meta.workspaces[0] : null
        const newConvoWs = convId ? s?.newConvoWorkspace?.workspaceUrisByCascadeId?.[convId]?.[0] : ''
        const candidates = [
          ws?.workspaceFolderAbsoluteUri,
          ws?.gitRootAbsoluteUri,
          ws?.absoluteUri,
          meta.workspaceFolderAbsoluteUri,
          meta.cwdUri,
          meta.workingDirectoryUri,
          summary?.workspaceFolderAbsoluteUri,
          newConvoWs,
        ]
        for (const item of candidates) {
          if (typeof item === 'string' && item.trim().startsWith('file://')) return normalizeFileUri(item)
        }
      } catch {}
    }
    try {
      const urlProject = typeof location !== 'undefined' ? new URLSearchParams(location.search || '').get('project') : ''
      if ((urlProject && urlProject !== 'outside-of-project') || !hasConversationView()) {
        const picked = detectSelectedLandingProject()
        if (picked.workspaceUris.length) return picked.workspaceUris[0]
      }
    } catch {}
    return ''
  }
  function canCreateConversation() {
    return Boolean(nativeService()?.startCascade && nativeRouter()?.navigate)
  }

  function clearLandingStatus() {
    if (state.landingTimer) { clearTimeout(state.landingTimer); state.landingTimer = null }
    document.querySelectorAll('[data-agy-supplier-status]').forEach(el => el.remove())
  }
  function showLandingStatus(text, error = false, { timeoutMs } = {}) {
    if (state.landingTimer) { clearTimeout(state.landingTimer); state.landingTimer = null }
    let node = document.querySelector('[data-agy-supplier-status]')
    if (!node) {
      node = document.createElement('div')
      node.setAttribute('data-agy-supplier-status', '')
      node.setAttribute('data-agy-ext-root', 'true')
      node.setAttribute('translate', 'no')
      document.body.appendChild(node)
    }
    node.replaceChildren()
    const msg = document.createElement('span')
    msg.className = 'agy-supplier-status-text'
    msg.textContent = text
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'agy-supplier-status-close'
    close.setAttribute('data-agy-supplier-close-status', '')
    close.setAttribute('aria-label', 'Bildirimi kapat')
    close.textContent = '×'
    node.append(msg, close)
    if (error) node.setAttribute('data-error', '')
    else node.removeAttribute('data-error')
    const delay = timeoutMs === undefined ? (error ? 8000 : 4000) : timeoutMs
    if (delay > 0) {
      state.landingTimer = setTimeout(() => {
        state.landingTimer = null
        clearLandingStatus()
      }, delay)
    }
    return node
  }

  function nativeAgentState() {
    const context = fiberValue(findComposer(), value => value?.cascadeContext?.state?.agentStateProvider)
    return context?.cascadeContext?.state?.agentStateProvider?.getState?.()
  }
  function userStepText(value) {
    const direct = String(value?.userResponse || '').trim()
    if (direct) return direct
    const items = Array.isArray(value?.items) ? value.items : []
    return items
      .map(item => item?.chunk?.case === 'text' ? item.chunk.value : '')
      .filter(Boolean)
      .join('\n')
      .trim()
  }
  function dialogFromSteps(steps) {
    if (!Array.isArray(steps) || !steps.length) return []
    const messages = []
    let pendingUser = ''
    let lastAnswer = ''
    const flush = () => {
      if (!pendingUser) return
      messages.push({ role: 'user', content: pendingUser })
      if (lastAnswer.trim()) messages.push({ role: 'assistant', content: lastAnswer.trim() })
      pendingUser = ''
      lastAnswer = ''
    }
    for (const step of steps) {
      const kind = step?.step?.case
      const value = step?.step?.value
      if (kind === 'userInput') {
        flush()
        pendingUser = userStepText(value)
      } else if (kind === 'plannerResponse' && pendingUser) {
        const text = String(value?.modifiedResponse || value?.response || '').trim()
        if (text) lastAnswer = text
      }
    }
    flush()
    return messages
  }
  function collectNativeDialog() {
    return dialogFromSteps(nativeAgentState()?.trajectorySlice?.stepsInSlice)
  }
  async function collectNativeDialogFull() {
    const local = collectNativeDialog()
    if (conversationId() === '/') return local
    const service = nativeService()
    if (typeof service?.getCascadeTrajectory !== 'function') return local
    try {
      const response = await service.getCascadeTrajectory({ cascadeId: conversationId() })
      const steps = response?.trajectory?.steps
      const full = dialogFromSteps(steps)
      return full.length >= local.length ? full : local
    } catch {
      return local
    }
  }
  function collectDomDialog() {
    const nodes = [...document.querySelectorAll('[data-testid="user-input-step"],[data-testid="agent-response"]')]
      .filter(node => !node.parentElement?.closest('[data-testid="agent-response"]'))
    const messages = []
    for (const node of nodes) {
      const raw = String(node.innerText || '').trim()
      if (!raw) continue
      if (node.getAttribute('data-testid') === 'user-input-step') {
        const text = raw.replace(/\n(?:\d+\s*[smh]|刚刚)\s*ago\s*$/i, '').replace(/\n(?:刚刚|几秒前)\s*$/u, '').trim()
        if (text) messages.push({ role: 'user', content: text })
      } else {
        const text = raw.replace(/^助手回复\s*/u, '').replace(/^用时\s+[^\n]*\n?/u, '').replace(/^思考了\s+[^\n]*\n?/u, '').trim()
        if (text) messages.push({ role: 'assistant', content: text })
      }
    }
    return messages
  }
  async function nativeDialogMessages() {
    const native = await collectNativeDialogFull()
    return native.length ? native : collectDomDialog()
  }

  async function createLandingConversation(prompt = '', selectionRef = '') {
    const service = nativeService()
    const router = nativeRouter()
    if (!service?.startCascade || !router?.navigate) throw new Error('Bu sayfada otomatik oturum oluşturulamıyor')
    const id = crypto.randomUUID()
    const picked = detectSelectedLandingProject()
    const projectId = picked.projectId
    const workspaceUris = picked.workspaceUris
    if (workspaceUris.length) state.landingWorkspaces.set(id, workspaceUris[0])
    if (selectionRef) {
      try { localStorage.setItem(selectionKeyFor(id), selectionRef) } catch {}
      syncSelectionToBridge(id, selectionRef)
    }
    const store = findReduxStore()
    if (store && projectId) {
      try { store.dispatch({ type: 'newConvoWorkspace/setProjectIdForConvo', payload: { cascadeId: id, projectId } }) } catch {}
      if (workspaceUris.length) {
        try { store.dispatch({ type: 'newConvoWorkspace/setWorkspaceUrisForConvo', payload: { cascadeId: id, workspaceUris } }) } catch {}
      }
    }
    await service.startCascade({
      cascadeId: id,
      trajectoryType: 2,
      source: 1,
      ...(workspaceUris.length ? { workspaceUris } : {}),
    })
    if (projectId) {
      try {
        await router.navigate({ to: `/c/${id}`, search: prev => ({ ...(prev || {}), project: projectId }) })
      } catch {
        await router.navigate({ to: `/c/${id}` })
      }
    } else {
      await router.navigate({ to: `/c/${id}` })
    }
    for (let i = 0; i < 60; i++) {
      if (hasConversationView()) {
        await new Promise(resolve => setTimeout(resolve, 250))
        const title = String(prompt || '').replace(/\s+/g, ' ').trim().slice(0, 60)
        if ((title || projectId) && typeof service.updateConversationAnnotations === 'function') {
          try {
            await service.updateConversationAnnotations([id], {
              ...(title ? { title } : {}),
              ...(projectId ? { projectId } : {}),
            }, true)
          } catch {}
        }
        return id
      }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw new Error('Oturum oluşturuldu ancak sohbet arayüzü yüklenmedi')
  }

  function loadSelection(convId = conversationId()) {
    try {
      const ref = localStorage.getItem(selectionKeyFor(convId))
      if (ref) {
        const sep = ref.indexOf('::')
        return modelByRef(ref) || {
          ref,
          label: sep >= 0 ? `${ref.slice(0, sep)} / ${ref.slice(sep + 2)}` : ref,
          providerId: sep >= 0 ? ref.slice(0, sep) : '',
          model: sep >= 0 ? ref.slice(sep + 2) : ref,
        }
      }
      if (isLandingRoute(convId)) {
        const sticky = localStorage.getItem(LAST_SELECTION_KEY)
        if (sticky) return modelByRef(sticky) || null
      }
      return null
    } catch { return null }
  }
  function loadStickyReasoning() {
    try {
      const value = localStorage.getItem(LAST_REASONING_KEY) || ''
      return EFFORTS.some(option => option.value === value) ? value : ''
    } catch { return '' }
  }
  function saveStickyReasoning(value) {
    const normalized = EFFORTS.some(option => option.value === value) ? value : ''
    try {
      if (normalized) localStorage.setItem(LAST_REASONING_KEY, normalized)
      else localStorage.removeItem(LAST_REASONING_KEY)
    } catch {}
    return normalized
  }
  function loadReasoning(ref) {
    if (!ref) return ''
    try {
      const raw = localStorage.getItem(reasoningKey(ref))
      if (raw !== null) {
        return EFFORTS.some(option => option.value === raw) ? raw : ''
      }
      return loadStickyReasoning()
    } catch { return '' }
  }
  function saveSelection(selection) {
    state.selected = selection
    if (selection && state.pendingReasoning !== null) {
      const chosen = EFFORTS.some(o => o.value === state.pendingReasoning) ? state.pendingReasoning : ''
      state.reasoning = chosen
      saveStickyReasoning(chosen)
      try {
        localStorage.setItem(reasoningKey(selection.ref), chosen)
      } catch {}
      state.pendingReasoning = chosen || null
    } else {
      state.reasoning = loadReasoning(selection?.ref)
    }
    try {
      if (selection) {
        localStorage.setItem(selectionKey(), selection.ref)
        localStorage.setItem(LAST_SELECTION_KEY, selection.ref)
      } else {
        localStorage.removeItem(selectionKey())
        localStorage.removeItem(LAST_SELECTION_KEY)
      }
    } catch {}
    syncSelectionToBridge(conversationId(), selection ? selection.ref : '')
    applyTrigger()
    refreshMenu(true)
    syncComposerGenerating()
  }
  function setReasoning(value) {
    const normalized = saveStickyReasoning(value)
    if (!state.selected) {
      state.pendingReasoning = normalized
      refreshMenu(true)
      return
    }
    state.reasoning = normalized
    state.pendingReasoning = normalized || null
    try {
      localStorage.setItem(reasoningKey(state.selected.ref), state.reasoning)
    } catch {}
    applyTrigger()
    refreshMenu(true)
    syncComposerGenerating()
  }
  function clearSupplierSelection() {
    if (!state.selected && state.pendingReasoning === null) return
    state.selected = null
    state.reasoning = ''
    state.pendingReasoning = loadStickyReasoning() || null
    try {
      localStorage.removeItem(selectionKey())
      localStorage.removeItem(LAST_SELECTION_KEY)
    } catch {}
    syncSelectionToBridge(conversationId(), '')
    setTimeout(() => {
      applyTrigger()
      refreshMenu(true)
      syncComposerGenerating()
    }, 0)
  }
  function convIdFromHistoryKey(key = historyKey()) {
    const prefix = 'agySupplierHistory:'
    return String(key || '').startsWith(prefix) ? String(key).slice(prefix.length) : conversationId()
  }
  function canSyncDiskBridge() {
    return typeof location !== 'undefined' && (location?.protocol === 'https:' || location?.protocol === 'http:')
  }
  function syncSelectionToBridge(convId, ref) {
    if (!convId || !canSyncDiskBridge() || !ensureBindings()) return
    try {
      globalThis.__agySupplierBridge?.(JSON.stringify({ type: 'saveSelection', conversationId: convId, ref: String(ref || '') }))
    } catch {}
  }
  function syncHistoryToBridge(convId, list, { immediate = false } = {}) {
    if (!convId || !canSyncDiskBridge() || !ensureBindings()) return
    const payload = Array.isArray(list) ? list.slice(-80) : []
    const sendNow = () => {
      state.diskSyncTimers.delete(convId)
      try {
        globalThis.__agySupplierBridge?.(JSON.stringify({ type: 'saveHistory', conversationId: convId, turns: payload }))
      } catch {}
    }
    const pending = payload.some(t => t?.pending)
    if (immediate || !pending) {
      const existing = state.diskSyncTimers.get(convId)
      if (existing) clearTimeout(existing)
      sendNow()
      return
    }
    if (state.diskSyncTimers.has(convId)) return
    const timer = setTimeout(() => {
      const currentList = readHistory(historyKeyFor(convId))
      state.diskSyncTimers.delete(convId)
      try {
        globalThis.__agySupplierBridge?.(JSON.stringify({ type: 'saveHistory', conversationId: convId, turns: currentList.slice(-80) }))
      } catch {}
    }, 1500)
    timer.unref?.()
    state.diskSyncTimers.set(convId, timer)
  }
  function requestHydrate(convId = conversationId()) {
    const clean = String(convId || '').trim()
    if (!clean || state.hydratedConvs.has(clean) || !canSyncDiskBridge()) return
    if (!ensureBindings()) return
    state.hydratedConvs.add(clean)
    try {
      globalThis.__agySupplierBridge?.(JSON.stringify({ type: 'loadHistory', conversationId: clean }))
    } catch {}
  }
  function readHistory(key = historyKey()) {
    try {
      const raw = localStorage.getItem(key) || '[]'
      const cached = state.historyCache.get(key)
      if (cached && cached.raw === raw) return cached.value.map(x => ({ ...x }))
      const parsed = JSON.parse(raw)
      const value = Array.isArray(parsed) ? parsed.filter(x => x && typeof x === 'object') : []
      if (state.historyCache.size > 16) state.historyCache.clear()
      state.historyCache.set(key, { raw, value })
      return value.map(x => ({ ...x }))
    } catch { return [] }
  }
  function writeHistory(history, key = historyKey(), { skipBridge = false } = {}) {
    const sliced = Array.isArray(history) ? history.slice(-80) : []
    const compact = sliced.map(turn => {
      if (!turn || typeof turn !== 'object' || !Array.isArray(turn.images) || !turn.images.length) return turn
      const { images, ...rest } = turn
      return { ...rest, imageCount: images.length }
    })
    try {
      const raw = JSON.stringify(compact)
      localStorage.setItem(key, raw)
      state.historyCache.set(key, { raw, value: compact.filter(x => x && typeof x === 'object') })
    } catch {
      try {
        const tail = compact.slice(-20)
        const rawTail = JSON.stringify(tail)
        localStorage.setItem(key, rawTail)
        state.historyCache.set(key, { raw: rawTail, value: tail.filter(x => x && typeof x === 'object') })
      } catch {}
    }
    if (!skipBridge) {
      syncHistoryToBridge(convIdFromHistoryKey(key), compact)
    }
  }
  function loadMixConfigLocal() {
    try {
      const parsed = JSON.parse(localStorage.getItem(MIX_KEY) || '{}')
      const mode = CHAT_TOOLS.some(t => t.value === parsed?.chatToolsMode) ? parsed.chatToolsMode : 'web_readonly'
      return { blindReviewMix: Boolean(parsed?.blindReviewMix), swarmMix: Boolean(parsed?.swarmMix), chatToolsMode: mode }
    } catch {
      return { blindReviewMix: false, swarmMix: false, chatToolsMode: 'web_readonly' }
    }
  }
  function saveMixConfigLocal(cfg) {
    const mode = CHAT_TOOLS.some(t => t.value === cfg?.chatToolsMode) ? cfg.chatToolsMode : (state.mixConfig?.chatToolsMode || 'web_readonly')
    const next = { blindReviewMix: Boolean(cfg?.blindReviewMix), swarmMix: Boolean(cfg?.swarmMix), chatToolsMode: mode }
    state.mixConfig = next
    try { localStorage.setItem(MIX_KEY, JSON.stringify(next)) } catch {}
    return next
  }
  function toggleMixConfig(key) {
    if (key !== 'blindReviewMix' && key !== 'swarmMix') return
    const next = saveMixConfigLocal({ ...state.mixConfig, [key]: !state.mixConfig[key] })
    try { globalThis.__agySupplierBridge?.(JSON.stringify({ type: 'setMixConfig', ...next })) } catch {}
    applyTrigger()
    refreshMenu(true)
    syncComposerGenerating()
  }
  function setChatToolsMode(mode) {
    if (!CHAT_TOOLS.some(t => t.value === mode)) return
    const next = saveMixConfigLocal({ ...state.mixConfig, chatToolsMode: mode })
    try { globalThis.__agySupplierBridge?.(JSON.stringify({ type: 'setMixConfig', ...next })) } catch {}
    refreshMenu(true)
  }
  const uid = () => `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

  function css() {
    if (document.getElementById('agy-supplier-style')) return
    const style = document.createElement('style')
    style.id = 'agy-supplier-style'
    style.textContent = `
      [data-agy-supplier-active="true"]{font-size:0!important;gap:0!important}
      [data-agy-supplier-active="true"] > *:not(.agy-supplier-selected-label){display:none!important}
      [data-agy-supplier-mix-on="true"]:not([data-agy-supplier-active="true"]){position:relative}
      [data-agy-supplier-mix-on="true"]:not([data-agy-supplier-active="true"])::after{content:'';position:absolute;top:2px;right:2px;width:6px;height:6px;border-radius:50%;background:#16a34a;border:1px solid var(--card,var(--background,#fff));pointer-events:none}
      .agy-supplier-selected-label{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:260px;font-size:13px!important;line-height:18px!important;font-weight:500}
      .agy-supplier-selected-label b{width:6px;height:6px;border-radius:50%;background:#16a34a;flex:none}
      .agy-supplier-selected-label span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .agy-supplier-selected-label span::after{content:attr(data-agy-label)}
      .agy-supplier-selected-label em{font-style:normal;font-weight:400;font-size:12px;color:var(--muted-foreground,#71717a);white-space:nowrap;flex:none}
      .agy-supplier-selected-label em:not([data-agy-effort]){display:none}
      .agy-supplier-selected-label em::after{content:attr(data-agy-effort)}
      .agy-supplier-chevron{display:inline-block;width:6px;height:6px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(45deg) translateY(-1.5px);opacity:.65;flex:none;margin-left:1px}
      [data-agy-supplier-menu]{border-top:1px solid var(--border,color-mix(in srgb,var(--foreground,#888) 12%,transparent));margin-top:4px;padding:6px 4px 8px;display:flex;flex-direction:column;gap:2px;min-height:0}
      [data-agy-supplier-menu][data-agy-supplier-scroll="self"]{overflow-y:auto;max-height:min(44vh,340px);overscroll-behavior:contain;flex:0 1 auto}
      [data-agy-supplier-generating="true"] [data-testid="send-button"],[data-agy-supplier-generating="true"] button[aria-label="Send message"],[data-agy-supplier-generating="true"] button[aria-label="Mesaj gönder"],[data-agy-supplier-generating="true"] button[data-agy-original-aria-label="Send message"],[data-agy-supplier-override-send="true"] [data-testid="send-button"],[data-agy-supplier-override-send="true"] button[aria-label="Send message"],[data-agy-supplier-override-send="true"] button[aria-label="Mesaj gönder"],[data-agy-supplier-override-send="true"] button[data-agy-original-aria-label="Send message"],[data-agy-supplier-hidden-anchor="true"]{display:none!important}
      [data-agy-supplier-has-floating="true"]{position:relative}
      .agy-supplier-composer-stop[data-agy-supplier-floating="true"],.agy-supplier-composer-send[data-agy-supplier-floating="true"]{position:absolute;right:10px;bottom:10px;z-index:20}
      .agy-supplier-composer-stop,.agy-supplier-composer-send{appearance:none;width:30px;height:30px;border-radius:999px;border:1px solid var(--border,color-mix(in srgb,var(--foreground,#888) 20%,transparent));background:var(--foreground,#18181b);color:var(--background,#fff);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;flex:none;transition:opacity .15s ease,transform .12s ease}
      .agy-supplier-composer-stop:hover,.agy-supplier-composer-send:hover{opacity:.88}
      .agy-supplier-composer-stop:active,.agy-supplier-composer-send:active{transform:scale(.95)}
      .agy-supplier-composer-stop[disabled],.agy-supplier-composer-send[disabled]{opacity:.5;cursor:default}
      .agy-supplier-composer-stop span{display:block;width:10px;height:10px;border-radius:2px;background:currentColor}
      .agy-supplier-composer-send span{display:block;font-size:15px;line-height:1;font-weight:600}
      .agy-supplier-user{display:flex;flex-direction:column;align-items:flex-end;gap:4px}
      .agy-supplier-user-images{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;margin-bottom:4px}
      .agy-supplier-user-images img{max-width:160px;max-height:120px;border-radius:8px;border:1px solid var(--border,rgba(128,128,128,.22));object-fit:cover}
      .agy-supplier-user-actions{display:flex;gap:4px;opacity:0;transition:opacity .14s ease}
      .agy-supplier-user:hover .agy-supplier-user-actions,.agy-supplier-user:focus-within .agy-supplier-user-actions{opacity:1}
      .agy-supplier-task{list-style:none;margin-left:-1.1em}
      .agy-supplier-task input{margin-right:6px;vertical-align:middle;pointer-events:none}
      [data-agy-supplier-heading]{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:2px 8px 4px;font-size:11px;line-height:16px;color:var(--muted-foreground,#71717a);font-weight:500}
      [data-agy-supplier-heading] small{font-size:11px;font-weight:400;font-variant-numeric:tabular-nums;opacity:.85}
      [data-agy-supplier-mix-box]{display:flex;flex-direction:column;gap:4px;padding:0 0 8px;border-bottom:1px solid var(--border,color-mix(in srgb,var(--foreground,#888) 12%,transparent));margin-bottom:4px}
      [data-agy-supplier-menu] .agy-sup-mix-row{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;padding:5px 8px;border-radius:7px;cursor:pointer;border:0!important;background:transparent;box-shadow:none!important;transition:background-color .15s ease}
      [data-agy-supplier-menu] .agy-sup-mix-row:hover{background:var(--secondary,color-mix(in srgb,var(--foreground,#888) 8%,transparent))}
      [data-agy-supplier-menu] .agy-sup-mix-copy{display:flex;flex-direction:column;min-width:0;flex:1;gap:1px;border:0!important;padding:0!important;margin:0!important;background:transparent!important;box-shadow:none!important;overflow:visible!important}
      [data-agy-supplier-menu] .agy-sup-mix-title{font-size:12.5px;line-height:17px;font-weight:500;color:var(--foreground,inherit);border:0!important;padding:0!important;background:transparent!important;box-shadow:none!important;white-space:normal}
      [data-agy-supplier-menu] .agy-sup-mix-note{font-size:11px;line-height:15px;color:var(--muted-foreground,#71717a);border:0!important;padding:0!important;background:transparent!important;box-shadow:none!important;white-space:normal;overflow:visible!important}
      [data-agy-supplier-menu] .agy-sup-switch{appearance:none!important;position:relative;flex:none;width:30px!important;height:17px!important;min-width:30px!important;padding:0!important;margin:0!important;border:0!important;border-radius:999px!important;background:color-mix(in srgb,var(--foreground,#888) 20%,transparent)!important;box-shadow:none!important;cursor:pointer;transition:background-color .18s ease}
      [data-agy-supplier-menu] .agy-sup-switch[aria-checked="true"]{background:#16a34a!important}
      [data-agy-supplier-menu] .agy-sup-switch-thumb{position:absolute!important;top:2px!important;left:2px!important;width:13px!important;height:13px!important;border:0!important;border-radius:50%!important;background:#fff!important;box-shadow:0 1px 2px rgba(0,0,0,.22)!important;pointer-events:none;transition:transform .18s cubic-bezier(.2,.8,.2,1)}
      [data-agy-supplier-menu] .agy-sup-switch[aria-checked="true"] .agy-sup-switch-thumb{transform:translateX(13px)!important}
      [data-agy-supplier-tools-row]{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 8px 2px}
      [data-agy-supplier-tools-row] > span{font-size:12px;line-height:17px;color:var(--foreground,inherit);font-weight:500;white-space:nowrap}
      [data-agy-supplier-tools-seg]{display:flex;gap:2px;padding:2px;border-radius:7px;background:var(--secondary,color-mix(in srgb,var(--foreground,#888) 8%,transparent))}
      [data-agy-supplier-chat-tools]{appearance:none;border:0;background:transparent;color:var(--muted-foreground,#71717a);border-radius:5px;padding:3px 7px;font-size:11px;line-height:15px;cursor:pointer;white-space:nowrap;transition:color .15s ease,background-color .15s ease}
      [data-agy-supplier-chat-tools]:hover{color:var(--foreground,inherit)}
      [data-agy-supplier-chat-tools][data-active]{background:var(--card,var(--background,#fff));color:var(--foreground,inherit);font-weight:500;box-shadow:0 1px 2px rgba(0,0,0,.08)}
      .agy-supplier-tools{margin:0 0 4px;border:1px solid var(--border,rgba(128,128,128,.2));border-radius:10px;background:var(--secondary,rgba(128,128,128,.06));overflow:hidden}
      .agy-supplier-tools summary{cursor:pointer;list-style:none;padding:6px 10px;font-size:11.5px;line-height:17px;color:var(--muted-foreground,#71717a);display:flex;align-items:center;gap:6px;user-select:none;font-weight:500}
      .agy-supplier-tools summary::-webkit-details-marker{display:none}
      .agy-supplier-tools summary::before{content:'▸';font-size:10px;transition:transform .12s;display:inline-block}
      .agy-supplier-tools[open] summary::before{transform:rotate(90deg)}
      .agy-supplier-tools-list{max-height:280px;overflow-y:auto;padding:6px 10px 8px;border-top:1px solid var(--border,rgba(128,128,128,.12));display:flex;flex-direction:column;gap:4px;font-size:11.5px;line-height:17px;color:var(--muted-foreground,#475569)}
      .agy-supplier-tool-item{display:flex;align-items:center;gap:7px;padding:1.5px 0;min-width:0}
      .agy-supplier-tool-item[data-batch="1"]{align-items:flex-start}
      .agy-supplier-tool-item[data-batch="1"] .agy-supplier-tool-icon,.agy-supplier-tool-item[data-batch="1"] .agy-supplier-tool-verb{margin-top:1px}
      .agy-supplier-tool-icon{width:14px;height:14px;flex:none;display:inline-flex;align-items:center;justify-content:center;color:var(--muted-foreground,#475569)}
      .agy-supplier-tool-item[data-kind="read"] .agy-supplier-tool-icon{color:#1d4ed8}
      .agy-supplier-tool-item[data-kind="write"] .agy-supplier-tool-icon{color:#047857}
      .agy-supplier-tool-item[data-kind="edit"] .agy-supplier-tool-icon{color:#b45309}
      .agy-supplier-tool-item[data-kind="delete"] .agy-supplier-tool-icon{color:#b91c1c}
      .agy-supplier-tool-item[data-kind="cmd"] .agy-supplier-tool-icon{color:#5b21b6}
      .agy-supplier-tool-item[data-kind="web"] .agy-supplier-tool-icon{color:#0f766e}
      .agy-supplier-tool-item[data-kind="verify"] .agy-supplier-tool-icon{color:#047857}
      .agy-supplier-tool-icon[data-status="running"]{color:#b45309!important}
      .agy-supplier-tool-icon[data-status="error"]{color:#b91c1c!important}
      .agy-supplier-tool-verb{flex:none;font-size:10.5px;font-weight:600;padding:0 5px;border-radius:4px;background:var(--secondary,rgba(15,23,42,.08));color:#334155}
      .agy-supplier-tool-item[data-kind="read"] .agy-supplier-tool-verb{color:#1e40af;background:rgba(37,99,235,.13)}
      .agy-supplier-tool-item[data-kind="write"] .agy-supplier-tool-verb{color:#065f46;background:rgba(5,150,105,.15)}
      .agy-supplier-tool-item[data-kind="edit"] .agy-supplier-tool-verb{color:#92400e;background:rgba(217,119,6,.16)}
      .agy-supplier-tool-item[data-kind="delete"] .agy-supplier-tool-verb{color:#991b1b;background:rgba(220,38,38,.15)}
      .agy-supplier-tool-item[data-kind="cmd"] .agy-supplier-tool-verb{color:#5b21b6;background:rgba(124,58,237,.14)}
      .agy-supplier-tool-item[data-kind="web"] .agy-supplier-tool-verb{color:#115e59;background:rgba(13,148,136,.15)}
      .agy-supplier-tool-item[data-kind="verify"] .agy-supplier-tool-verb{color:#065f46;background:rgba(5,150,105,.15)}
      .agy-supplier-tool-item[data-status="error"] .agy-supplier-tool-verb{color:#991b1b!important;background:rgba(220,38,38,.15)!important}
      .agy-supplier-tool-target{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,Consolas,monospace;font-size:11px;font-weight:500;color:#1e293b}
      .agy-supplier-tool-target[data-ext="py"]{color:#1e40af}
      .agy-supplier-tool-target[data-ext="js"],.agy-supplier-tool-target[data-ext="mjs"],.agy-supplier-tool-target[data-ext="ts"],.agy-supplier-tool-target[data-ext="tsx"],.agy-supplier-tool-target[data-ext="jsx"]{color:#92400e}
      .agy-supplier-tool-target[data-ext="cpp"],.agy-supplier-tool-target[data-ext="c"],.agy-supplier-tool-target[data-ext="h"],.agy-supplier-tool-target[data-ext="cs"],.agy-supplier-tool-target[data-ext="ps1"]{color:#5b21b6}
      .agy-supplier-batch-files{display:inline-flex;flex-wrap:wrap;align-items:center;gap:4px 8px;min-width:0;flex:1 1 auto}
      .agy-supplier-batch-file{display:inline-flex;align-items:center;gap:3px;min-width:0;max-width:100%}
      .agy-supplier-tool-meta{flex:none;font-size:10.5px;color:#475569;opacity:.92;white-space:nowrap}
      .agy-supplier-tool-diff{flex:none;display:inline-flex;align-items:center;gap:4px;font-family:ui-monospace,Consolas,monospace;font-size:10.5px;font-weight:600;background:transparent;border:1px solid transparent;border-radius:4px;padding:0 4px;margin:0;line-height:16px}
      button.agy-supplier-tool-diff{cursor:pointer;border-color:rgba(15,23,42,.12);background:rgba(15,23,42,.04)}
      button.agy-supplier-tool-diff:hover{background:rgba(15,23,42,.09);border-color:rgba(15,23,42,.22)}
      .agy-supplier-tool-diff .add{color:#047857}
      .agy-supplier-tool-diff .del{color:#b91c1c}
      .agy-supplier-tool-exit{flex:none;font-family:ui-monospace,Consolas,monospace;font-size:10px;padding:0 5px;border-radius:4px;background:rgba(5,150,105,.15);color:#065f46;font-weight:600}
      .agy-supplier-tool-exit[data-ok="false"]{color:#991b1b;background:rgba(220,38,38,.15)}
      :root[data-agy-theme="dark"] .agy-supplier-tools-list{color:#94a3b8}
      :root[data-agy-theme="dark"] .agy-supplier-tool-icon{color:#94a3b8}
      :root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="read"] .agy-supplier-tool-icon,:root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="read"] .agy-supplier-tool-verb{color:#60a5fa;background:rgba(96,165,250,.14)}
      :root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="read"] .agy-supplier-tool-icon{background:transparent}
      :root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="write"] .agy-supplier-tool-icon,:root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="write"] .agy-supplier-tool-verb,:root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="verify"] .agy-supplier-tool-icon,:root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="verify"] .agy-supplier-tool-verb{color:#4ade80;background:rgba(74,222,128,.14)}
      :root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="write"] .agy-supplier-tool-icon,:root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="verify"] .agy-supplier-tool-icon{background:transparent}
      :root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="edit"] .agy-supplier-tool-icon,:root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="edit"] .agy-supplier-tool-verb{color:#fbbf24;background:rgba(251,191,36,.14)}
      :root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="edit"] .agy-supplier-tool-icon{background:transparent}
      :root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="delete"] .agy-supplier-tool-icon,:root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="delete"] .agy-supplier-tool-verb{color:#f87171;background:rgba(248,113,113,.15)}
      :root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="delete"] .agy-supplier-tool-icon{background:transparent}
      :root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="cmd"] .agy-supplier-tool-icon,:root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="cmd"] .agy-supplier-tool-verb{color:#a78bfa;background:rgba(167,139,250,.14)}
      :root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="cmd"] .agy-supplier-tool-icon{background:transparent}
      :root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="web"] .agy-supplier-tool-icon,:root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="web"] .agy-supplier-tool-verb{color:#2dd4bf;background:rgba(45,212,191,.14)}
      :root[data-agy-theme="dark"] .agy-supplier-tool-item[data-kind="web"] .agy-supplier-tool-icon{background:transparent}
      :root[data-agy-theme="dark"] .agy-supplier-tool-item[data-status="error"] .agy-supplier-tool-verb{color:#fca5a5!important;background:rgba(248,113,113,.16)!important}
      :root[data-agy-theme="dark"] .agy-supplier-tool-target{color:#e2e8f0}
      :root[data-agy-theme="dark"] .agy-supplier-tool-target[data-ext="py"]{color:#93c5fd}
      :root[data-agy-theme="dark"] .agy-supplier-tool-target[data-ext="js"],:root[data-agy-theme="dark"] .agy-supplier-tool-target[data-ext="mjs"],:root[data-agy-theme="dark"] .agy-supplier-tool-target[data-ext="ts"],:root[data-agy-theme="dark"] .agy-supplier-tool-target[data-ext="tsx"],:root[data-agy-theme="dark"] .agy-supplier-tool-target[data-ext="jsx"]{color:#fcd34d}
      :root[data-agy-theme="dark"] .agy-supplier-tool-target[data-ext="cpp"],:root[data-agy-theme="dark"] .agy-supplier-tool-target[data-ext="c"],:root[data-agy-theme="dark"] .agy-supplier-tool-target[data-ext="h"],:root[data-agy-theme="dark"] .agy-supplier-tool-target[data-ext="cs"],:root[data-agy-theme="dark"] .agy-supplier-tool-target[data-ext="ps1"]{color:#c4b5fd}
      :root[data-agy-theme="dark"] .agy-supplier-tool-meta{color:#94a3b8}
      :root[data-agy-theme="dark"] button.agy-supplier-tool-diff{border-color:rgba(255,255,255,.12);background:rgba(255,255,255,.05)}
      :root[data-agy-theme="dark"] button.agy-supplier-tool-diff:hover{background:rgba(255,255,255,.11);border-color:rgba(255,255,255,.22)}
      :root[data-agy-theme="dark"] .agy-supplier-tool-diff .add{color:#4ade80}
      :root[data-agy-theme="dark"] .agy-supplier-tool-diff .del{color:#f87171}
      :root[data-agy-theme="dark"] .agy-supplier-tool-exit{color:#4ade80;background:rgba(74,222,128,.15)}
      :root[data-agy-theme="dark"] .agy-supplier-tool-exit[data-ok="false"]{color:#fca5a5;background:rgba(248,113,113,.16)}
      .agy-supplier-diff-drawer{position:fixed;top:44px;right:12px;bottom:84px;width:min(560px,48vw);z-index:2147483000;display:flex;flex-direction:column;border-radius:10px;border:1px solid var(--border,rgba(15,23,42,.14));background:var(--background,#ffffff);color:var(--foreground,#0f172a);box-shadow:0 18px 48px rgba(0,0,0,.18);overflow:hidden;font-family:system-ui,-apple-system,sans-serif}
      :root[data-agy-theme="dark"] .agy-supplier-diff-drawer{background:#18181b;color:#f4f4f5;border-color:rgba(255,255,255,.14);box-shadow:0 18px 48px rgba(0,0,0,.5)}
      .agy-supplier-diff-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border-bottom:1px solid var(--border,rgba(128,128,128,.16));background:var(--secondary,rgba(15,23,42,.04))}
      .agy-supplier-diff-titlewrap{display:flex;align-items:center;gap:8px;min-width:0;flex:1}
      .agy-supplier-diff-title{font-family:ui-monospace,Consolas,monospace;font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .agy-supplier-diff-counts{flex:none;display:inline-flex;gap:5px;font-family:ui-monospace,Consolas,monospace;font-size:11px;font-weight:600}
      .agy-supplier-diff-counts .add{color:#047857}
      .agy-supplier-diff-counts .del{color:#b91c1c}
      :root[data-agy-theme="dark"] .agy-supplier-diff-counts .add{color:#4ade80}
      :root[data-agy-theme="dark"] .agy-supplier-diff-counts .del{color:#f87171}
      .agy-supplier-diff-actions{display:flex;align-items:center;gap:6px;flex:none}
      .agy-supplier-diff-btn{border:1px solid var(--border,rgba(128,128,128,.22));background:transparent;color:inherit;border-radius:6px;padding:3px 9px;font-size:11px;font-weight:500;cursor:pointer;line-height:18px}
      .agy-supplier-diff-btn:hover{background:rgba(128,128,128,.12)}
      .agy-supplier-diff-subpath{padding:5px 12px;font-family:ui-monospace,Consolas,monospace;font-size:10.5px;color:#475569;border-bottom:1px solid var(--border,rgba(128,128,128,.1));overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      :root[data-agy-theme="dark"] .agy-supplier-diff-subpath{color:#94a3b8}
      .agy-supplier-diff-body{flex:1;overflow:auto;font-family:ui-monospace,Consolas,monospace;font-size:11.5px;line-height:18px;padding:6px 0}
      .agy-supplier-diff-line{display:grid;grid-template-columns:40px 40px 16px minmax(0,1fr);align-items:start;padding:0 10px 0 4px;white-space:pre-wrap;word-break:break-word}
      .agy-supplier-diff-line[data-type="add"]{background:rgba(16,185,129,.16);color:#064e3b}
      .agy-supplier-diff-line[data-type="del"]{background:rgba(239,68,68,.15);color:#7f1d1d}
      :root[data-agy-theme="dark"] .agy-supplier-diff-line[data-type="add"]{background:rgba(16,185,129,.18);color:#d1fae5}
      :root[data-agy-theme="dark"] .agy-supplier-diff-line[data-type="del"]{background:rgba(239,68,68,.2);color:#fee2e2}
      .agy-supplier-diff-ln{text-align:right;padding-right:6px;font-size:10.5px;opacity:.55;user-select:none}
      .agy-supplier-diff-sig{text-align:center;font-weight:700;user-select:none}
      .agy-supplier-diff-line[data-type="add"] .agy-supplier-diff-sig{color:#059669}
      .agy-supplier-diff-line[data-type="del"] .agy-supplier-diff-sig{color:#dc2626}
      :root[data-agy-theme="dark"] .agy-supplier-diff-line[data-type="add"] .agy-supplier-diff-sig{color:#4ade80}
      :root[data-agy-theme="dark"] .agy-supplier-diff-line[data-type="del"] .agy-supplier-diff-sig{color:#f87171}
      .agy-supplier-diff-gap{padding:4px 12px;font-size:10.5px;opacity:.55;background:rgba(128,128,128,.06);border-top:1px dashed rgba(128,128,128,.16);border-bottom:1px dashed rgba(128,128,128,.16)}
      .agy-supplier-diff-empty{padding:18px 14px;font-size:12px;line-height:1.5;opacity:.78;font-family:system-ui,-apple-system,sans-serif}
      .agy-supplier-action.agy-supplier-revert{color:#b45309;border:1px solid color-mix(in srgb,#d97706 32%,transparent);background:color-mix(in srgb,#d97706 8%,transparent);padding:1px 8px}
      .agy-supplier-action.agy-supplier-revert:hover{background:color-mix(in srgb,#d97706 16%,transparent)}
      .agy-supplier-revert-note{font-size:10.5px;color:#475569;padding:0 4px}
      :root[data-agy-theme="dark"] .agy-supplier-revert-note{color:#94a3b8}
      .agy-supplier-steers{display:flex;flex-direction:column;gap:5px;margin:4px 0 6px}
      .agy-supplier-steer-pill{align-self:flex-end;max-width:min(86%,740px);border:1px solid rgba(99,102,241,.28);background:rgba(99,102,241,.08);color:var(--foreground,#1e293b);border-radius:10px;padding:6px 10px;font-size:12.5px;line-height:18px;white-space:pre-wrap;word-break:break-word}
      :root[data-agy-theme="dark"] .agy-supplier-steer-pill{border-color:rgba(129,140,248,.32);background:rgba(129,140,248,.12);color:#e2e8f0}
      .agy-supplier-steer-tag{display:block;font-size:10.5px;font-weight:600;color:#4f46e5;margin-bottom:2px}
      :root[data-agy-theme="dark"] .agy-supplier-steer-tag{color:#a5b4fc}
      [data-agy-supplier-group]{padding:4px 8px 2px;font-size:11px;line-height:16px;font-weight:500;color:var(--muted-foreground,#71717a)}
      [data-agy-supplier-effort-row]{display:flex;flex-direction:column;gap:5px;padding:4px 8px 2px}
      [data-agy-supplier-effort-head]{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;line-height:16px;color:var(--muted-foreground,#71717a)}
      [data-agy-supplier-effort-head] span{font-size:12px;font-weight:500;color:var(--foreground,inherit)}
      [data-agy-supplier-effort-segment]{display:flex;gap:2px;padding:2px;border-radius:7px;background:var(--secondary,color-mix(in srgb,var(--foreground,#888) 8%,transparent))}
      [data-agy-supplier-effort]{flex:1;appearance:none;border:0;background:transparent;color:var(--muted-foreground,#71717a);border-radius:5px;padding:3px 6px;font-size:11px;line-height:15px;cursor:pointer;text-align:center;transition:color .15s ease,background-color .15s ease}
      [data-agy-supplier-effort]:hover{color:var(--foreground,inherit)}
      [data-agy-supplier-effort][data-active]{background:var(--card,var(--background,#fff));color:var(--foreground,inherit);font-weight:500;box-shadow:0 1px 2px rgba(0,0,0,.08)}
      [data-agy-supplier-effort-note]{font-size:10.5px;line-height:15px;color:var(--muted-foreground,#71717a);opacity:.85}
      [data-agy-supplier-effort-badge]{font-size:10.5px;line-height:16px;padding:0 5px;border-radius:4px;background:var(--secondary,color-mix(in srgb,var(--foreground,#888) 10%,transparent));color:var(--muted-foreground,#71717a);flex:none}
      [data-agy-supplier-suppress-native-check]{display:none!important}
      [data-agy-supplier-item]{appearance:none;border:0;background:transparent;color:inherit;text-align:left;width:100%;display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:7px;cursor:pointer;font-size:13px;line-height:18px;outline:none;transition:background-color .12s ease}
      [data-agy-supplier-item]:hover,[data-agy-supplier-item][data-active="true"]{background:var(--secondary,color-mix(in srgb,var(--foreground,#888) 8%,transparent));color:var(--foreground,inherit)}
      [data-agy-supplier-item] .model{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      [data-agy-supplier-item] .tick{width:14px;flex:none;text-align:center;color:var(--foreground,inherit);font-size:12px;font-weight:600}
      [data-agy-supplier-menu] :is(button):focus-visible{outline:2px solid var(--ring,color-mix(in srgb,var(--foreground,#888) 45%,transparent));outline-offset:1px}
      [data-agy-supplier-empty]{padding:8px;font-size:12px;color:var(--muted-foreground,#71717a);line-height:18px}
      [data-agy-supplier-hide-empty="true"]{display:none!important}
      [data-agy-supplier-thread]{width:min(100%,768px);margin:0 auto;display:flex;flex-direction:column;gap:12px;padding:16px 0 24px;flex-shrink:0}
      .agy-supplier-turn{width:100%;display:flex;flex-direction:column;gap:10px;padding-top:20px;flex-shrink:0}
      .agy-supplier-user>div:not(.agy-supplier-user-images):not(.agy-supplier-user-actions):not(.agy-supplier-effort-note){max-width:min(82%,760px);border-radius:14px;padding:9px 13px;background:var(--secondary,rgba(128,128,128,.14));white-space:pre-wrap;word-break:break-word;font-size:14px;line-height:21px;user-select:text}
      .agy-supplier-assistant{max-width:min(100%,900px);display:flex;flex-direction:column;gap:7px}
      .agy-supplier-meta{display:flex;align-items:center;gap:7px;font-size:11px;color:var(--muted-foreground,#71717a);line-height:18px;flex-wrap:wrap}
      .agy-supplier-meta b{color:var(--foreground,inherit);opacity:.75;font-size:11px}
      .agy-supplier-body{padding:2px 2px 0;font-size:14px;line-height:1.68;overflow-wrap:anywhere;user-select:text}
      .agy-supplier-body[data-error]{color:var(--error,#dc2626);white-space:pre-wrap}
      .agy-supplier-body p{margin:0 0 .55em}
      .agy-supplier-body p:last-child{margin-bottom:0}
      .agy-supplier-body h1,.agy-supplier-body h2,.agy-supplier-body h3,.agy-supplier-body h4,.agy-supplier-body h5,.agy-supplier-body h6{margin:.8em 0 .35em;font-weight:600;line-height:1.35}
      .agy-supplier-body h1{font-size:1.25em}.agy-supplier-body h2{font-size:1.15em}.agy-supplier-body h3,.agy-supplier-body h4{font-size:1.05em}.agy-supplier-body h5,.agy-supplier-body h6{font-size:1em;opacity:.9}
      .agy-supplier-body ul,.agy-supplier-body ol{margin:.35em 0 .65em;padding-left:1.35em}
      .agy-supplier-body li{margin:.18em 0}
      .agy-supplier-body hr{border:0;border-top:1px solid var(--border,rgba(128,128,128,.28));margin:.75em 0}
      .agy-supplier-body blockquote{margin:.45em 0;padding:.25em .75em;border-left:2px solid var(--border,rgba(128,128,128,.35));color:var(--muted-foreground,#71717a)}
      .agy-supplier-body table{border-collapse:collapse;margin:.55em 0;font-size:13px;width:auto;max-width:100%;display:block;overflow-x:auto}
      .agy-supplier-body th,.agy-supplier-body td{border:1px solid var(--border,rgba(128,128,128,.28));padding:5px 10px;text-align:left}
      .agy-supplier-body th{background:var(--secondary,rgba(128,128,128,.12));font-weight:600}
      .agy-supplier-body code{font-family:ui-monospace,Consolas,"SFMono-Regular",monospace;font-size:.9em;padding:.1em .3em;border-radius:3px;background:var(--secondary,rgba(128,128,128,.16))}
      .agy-supplier-codewrap{margin:.55em 0;border:1px solid var(--border,rgba(128,128,128,.22));border-radius:8px;overflow:hidden;background:var(--secondary,rgba(128,128,128,.1))}
      .agy-supplier-codehead{display:flex;justify-content:space-between;align-items:center;padding:4px 10px;font-size:11px;color:var(--muted-foreground,#71717a);border-bottom:1px solid var(--border,rgba(128,128,128,.16));background:var(--secondary,rgba(128,128,128,.08))}
      .agy-supplier-body pre{margin:0;padding:9px 11px;overflow:auto;white-space:pre}
      .agy-supplier-body pre code{padding:0;background:none;font-size:12px;line-height:18px}
      .agy-supplier-body a{color:var(--primary,#2563eb);text-decoration:underline}
      .agy-supplier-actions{display:flex;gap:8px;align-items:center;min-height:18px;flex-wrap:wrap}
      .agy-supplier-action{appearance:none;border:0;background:transparent;color:var(--muted-foreground,#71717a);cursor:pointer;font-size:11px;line-height:18px;border-radius:4px;padding:0 4px}
      .agy-supplier-action:hover{color:var(--foreground,inherit);background:var(--secondary,rgba(128,128,128,.12))}
      .agy-supplier-action.agy-supplier-resume{color:var(--primary,#2563eb);font-weight:600;border:1px solid color-mix(in srgb,var(--primary,#2563eb) 35%,transparent);background:color-mix(in srgb,var(--primary,#2563eb) 10%,transparent);padding:1px 8px}
      .agy-supplier-action.agy-supplier-resume:hover{background:color-mix(in srgb,var(--primary,#2563eb) 18%,transparent)}
      .agy-supplier-action[disabled]{opacity:.55;cursor:default}
      .agy-supplier-thinking{margin:0 0 4px;border:1px solid var(--border,rgba(128,128,128,.22));border-radius:8px;background:color-mix(in srgb,var(--secondary,rgba(128,128,128,.1)) 55%,transparent);overflow:hidden}
      .agy-supplier-thinking summary{cursor:pointer;list-style:none;padding:6px 9px;font-size:11px;line-height:16px;color:var(--muted-foreground,#71717a);display:flex;align-items:center;justify-content:space-between;gap:6px;user-select:none}
      .agy-supplier-thinking summary::-webkit-details-marker{display:none}
      .agy-supplier-thinking-label{display:flex;align-items:center;gap:6px}
      .agy-supplier-thinking-label::before{content:'▸';font-size:10px;transition:transform .12s;display:inline-block}
      .agy-supplier-thinking[open] .agy-supplier-thinking-label::before{transform:rotate(90deg)}
      .agy-supplier-thinking .trace{max-height:260px;overflow:auto;padding:6px 9px 8px;font-size:12px;line-height:18px;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--muted-foreground,#71717a);border-top:1px solid var(--border,rgba(128,128,128,.14))}
      .agy-supplier-effort-note{font-size:10px;color:var(--muted-foreground,#71717a);opacity:.85}
      .agy-supplier-caret{display:inline-block;width:6px;height:14px;margin-left:2px;vertical-align:-2px;background:currentColor;animation:agySupplierBlink 1s steps(2,end) infinite;opacity:.5}
      [data-agy-supplier-status]{position:fixed;left:50%;bottom:152px;transform:translateX(-50%);z-index:80;max-width:min(540px,90vw);padding:9px 12px;border-radius:10px;border:1px solid var(--border,color-mix(in srgb,var(--foreground,#888) 18%,transparent));background:var(--card,var(--popover,#fff));color:var(--foreground,#18181b);font-size:12px;line-height:18px;box-shadow:0 8px 24px rgba(0,0,0,.14);display:flex;align-items:center;gap:8px}
      [data-agy-supplier-status]::before{content:'';width:7px;height:7px;border-radius:50%;background:#16a34a;flex:none}
      [data-agy-supplier-status][data-error]::before{background:#dc2626}
      .agy-supplier-status-text{flex:1;min-width:0}
      .agy-supplier-status-close{appearance:none;border:0;background:transparent;color:var(--muted-foreground,#71717a);cursor:pointer;font-size:14px;line-height:1;padding:0 2px;flex:none}
      .agy-supplier-status-close:hover{color:var(--foreground,inherit)}
      @keyframes agySupplierBlink{50%{opacity:0}}
      @media (prefers-reduced-motion: reduce){
        [data-agy-supplier-menu] .agy-sup-mix-row,[data-agy-supplier-menu] .agy-sup-switch,[data-agy-supplier-menu] .agy-sup-switch-thumb,[data-agy-supplier-chat-tools],[data-agy-supplier-effort],[data-agy-supplier-item],.agy-supplier-tools summary::before,.agy-supplier-thinking-label::before,.agy-supplier-caret{transition:none!important;animation:none!important}
      }
    `
    document.head.appendChild(style)
  }

  function restoreTriggerAttributes(trigger) {
    if (!trigger) return
    if (trigger.hasAttribute('data-agy-orig-aria-saved')) {
      const origAria = trigger.getAttribute('data-agy-orig-aria-label')
      if (origAria === null) trigger.removeAttribute('aria-label')
      else trigger.setAttribute('aria-label', origAria)
      trigger.removeAttribute('data-agy-orig-aria-label')
      trigger.removeAttribute('data-agy-orig-aria-saved')
    }
    if (trigger.hasAttribute('data-agy-orig-title-saved')) {
      const origTitle = trigger.getAttribute('data-agy-orig-title')
      if (origTitle === null) trigger.removeAttribute('title')
      else trigger.setAttribute('title', origTitle)
      trigger.removeAttribute('data-agy-orig-title')
      trigger.removeAttribute('data-agy-orig-title-saved')
    }
  }

  function applyTrigger() {
    const trigger = findTrigger()
    if (!trigger) return
    const selected = state.selected
    const mixOn = Boolean(state.mixConfig?.blindReviewMix || state.mixConfig?.swarmMix)
    let label = trigger.querySelector(':scope > .agy-supplier-selected-label')
    if (!selected) {
      trigger.removeAttribute('data-agy-supplier-active')
      label?.remove()
      restoreTriggerAttributes(trigger)
      if (mixOn) trigger.setAttribute('data-agy-supplier-mix-on', 'true')
      else trigger.removeAttribute('data-agy-supplier-mix-on')
      return
    }
    trigger.removeAttribute('data-agy-supplier-mix-on')
    if (!trigger.hasAttribute('data-agy-orig-aria-saved')) {
      trigger.setAttribute('data-agy-orig-aria-saved', '1')
      const curAria = trigger.getAttribute('aria-label')
      if (curAria !== null) trigger.setAttribute('data-agy-orig-aria-label', curAria)
    }
    if (!trigger.hasAttribute('data-agy-orig-title-saved')) {
      trigger.setAttribute('data-agy-orig-title-saved', '1')
      const curTitle = trigger.getAttribute('title')
      if (curTitle !== null) trigger.setAttribute('data-agy-orig-title', curTitle)
    }
    trigger.setAttribute('data-agy-supplier-active', 'true')
    if (!label) {
      label = document.createElement('span')
      label.className = 'agy-supplier-selected-label'
      label.setAttribute('data-agy-ext-root', 'true')
      label.setAttribute('translate', 'no')
      const dot = document.createElement('b')
      const nameSpan = document.createElement('span')
      const effortEl = document.createElement('em')
      const chevron = document.createElement('i')
      chevron.className = 'agy-supplier-chevron'
      chevron.setAttribute('aria-hidden', 'true')
      label.append(dot, nameSpan, effortEl, chevron)
      trigger.appendChild(label)
    }
    const conciseLabel = (selected.providerName && selected.model && selected.providerName.toLowerCase() === selected.model.toLowerCase())
      ? selected.model
      : selected.label
    const labelSpan = label.querySelector('span')
    labelSpan.textContent = ''
    labelSpan.setAttribute('data-agy-label', conciseLabel)
    const effortEl = label.querySelector('em')
    if (effortEl) {
      effortEl.textContent = ''
      if (state.reasoning) effortEl.setAttribute('data-agy-effort', effortLabel(state.reasoning))
      else effortEl.removeAttribute('data-agy-effort')
    }
    trigger.setAttribute('aria-label', `Select model, current: ${selected.label}${state.reasoning ? `, reasoning ${effortLabel(state.reasoning)}` : ''}`)
    trigger.setAttribute('title', `Sağlayıcı Modeli: ${selected.label} · Akıl Yürütme: ${effortLabel(state.reasoning)}`)
  }

  function syncNativeModelMarks() {
    const panel = document.querySelector('[data-testid="model-selector-panel"]')
    if (!panel) return
    for (const row of panel.querySelectorAll('[role="menuitem"]:not([data-agy-supplier-item]), [role="menuitemradio"]:not([data-agy-supplier-item])')) {
      const check = row.querySelector('svg path[d^="M382-339.38"]')?.closest('span')
        || (row.getAttribute('aria-checked') === 'true' ? row.querySelector('svg')?.closest('span') : null)
      if (!check) continue
      if (state.selected) check.setAttribute('data-agy-supplier-suppress-native-check', '')
      else check.removeAttribute('data-agy-supplier-suppress-native-check')
    }
  }

  function findMenuMount(panel) {
    const nativeItem = [...panel.querySelectorAll('[role="menuitem"]:not([data-agy-supplier-item]), [role="menuitemradio"]:not([data-agy-supplier-item])')]
      .find(el => !el.closest?.('[data-agy-supplier-menu]'))
    for (let node = nativeItem?.parentElement; node && node !== panel; node = node.parentElement) {
      const cls = String(node.className || '')
      const ov = typeof getComputedStyle === 'function' ? getComputedStyle(node).overflowY : ''
      if (/\boverflow-(?:y-)?auto\b|\boverflow-(?:y-)?scroll\b/.test(cls) || ov === 'auto' || ov === 'scroll') {
        return { container: node, selfScroll: false }
      }
    }
    const scrollBox = [...panel.querySelectorAll('[class*="overflow-y-auto"], [class*="overflow-auto"]')]
      .find(el => !el.closest?.('[data-agy-supplier-menu]'))
    if (scrollBox) return { container: scrollBox, selfScroll: false }
    return { container: panel.querySelector('.flex.flex-col.flex-grow.min-h-0') || panel, selfScroll: true }
  }

  function refreshMenu(force = false) {
    const panel = document.querySelector('[data-testid="model-selector-panel"]')
    if (!panel) return
    const { container: scroll, selfScroll } = findMenuMount(panel)
    let section = panel.querySelector('[data-agy-supplier-menu]')
    const activeEffort = state.selected ? (state.reasoning || '') : (state.pendingReasoning ?? '')
    const signature = JSON.stringify([state.catalog, state.selected?.ref || '', activeEffort, state.pendingReasoning, state.mixConfig])
    if (section && section.parentElement !== scroll) {
      scroll.appendChild(section)
    }
    if (section) {
      section.setAttribute('data-agy-supplier-scroll', selfScroll ? 'self' : 'host')
    }
    if (section && !force && section.getAttribute('data-signature') === signature) return
    if (!section) {
      section = document.createElement('div')
      section.setAttribute('data-agy-supplier-menu', '')
      section.setAttribute('data-agy-ext-root', 'true')
      section.setAttribute('translate', 'no')
      section.setAttribute('data-agy-supplier-scroll', selfScroll ? 'self' : 'host')
      scroll.appendChild(section)
    }
    section.setAttribute('data-signature', signature)
    section.replaceChildren()
    const heading = document.createElement('div')
    heading.setAttribute('data-agy-supplier-heading', '')
    const title = document.createElement('span')
    title.textContent = 'Sağlayıcı Modelleri'
    const count = document.createElement('small')
    count.textContent = `${allModels().length} adet`
    heading.append(title, count)
    section.appendChild(heading)

    const mixBox = document.createElement('div')
    mixBox.setAttribute('data-agy-supplier-mix-box', '')
    const mixItems = [
      { key: 'blindReviewMix', title: 'Çoklu Model Paralel Kör İnceleme', note: 'Karmaşık tasarım/incelemelerde ana model harici modelleri paralel çağırır' },
      { key: 'swarmMix', title: 'Swarm Modunda Harici Ajanlar', note: 'Swarm / çoklu ajan görevlerinde ana model harici ajanlara iş böler' },
    ]
    for (const item of mixItems) {
      const checked = Boolean(state.mixConfig?.[item.key])
      const row = document.createElement('div')
      row.className = 'agy-sup-mix-row'
      row.setAttribute('data-agy-supplier-mix-row', item.key)
      const copy = document.createElement('div')
      copy.className = 'agy-sup-mix-copy'
      const t = document.createElement('div')
      t.className = 'agy-sup-mix-title'
      t.textContent = item.title
      const n = document.createElement('div')
      n.className = 'agy-sup-mix-note'
      n.textContent = item.note
      copy.append(t, n)
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'agy-sup-switch'
      btn.setAttribute('role', 'switch')
      btn.setAttribute('aria-checked', checked ? 'true' : 'false')
      btn.setAttribute('aria-label', item.title)
      btn.setAttribute('data-agy-supplier-mix-toggle', item.key)
      const thumb = document.createElement('span')
      thumb.className = 'agy-sup-switch-thumb'
      thumb.setAttribute('aria-hidden', 'true')
      btn.appendChild(thumb)
      row.append(copy, btn)
      mixBox.appendChild(row)
    }
    const toolsRow = document.createElement('div')
    toolsRow.setAttribute('data-agy-supplier-tools-row', '')
    const toolsLabel = document.createElement('span')
    toolsLabel.textContent = 'Doğrudan Araçlar'
    const toolsSeg = document.createElement('div')
    toolsSeg.setAttribute('data-agy-supplier-tools-seg', '')
    const curToolsMode = state.mixConfig?.chatToolsMode || 'web_readonly'
    for (const opt of CHAT_TOOLS) {
      const tb = document.createElement('button')
      tb.type = 'button'
      tb.setAttribute('data-agy-supplier-chat-tools', opt.value)
      if (curToolsMode === opt.value) tb.setAttribute('data-active', 'true')
      tb.textContent = opt.label
      toolsSeg.appendChild(tb)
    }
    toolsRow.append(toolsLabel, toolsSeg)
    mixBox.appendChild(toolsRow)

    const effortRow = document.createElement('div')
    effortRow.setAttribute('data-agy-supplier-effort-row', '')
    const effortHead = document.createElement('div')
    effortHead.setAttribute('data-agy-supplier-effort-head', '')
    const effortTitle = document.createElement('span')
    effortTitle.textContent = 'Akıl Yürütme'
    const effortCurrent = document.createElement('em')
    effortCurrent.textContent = state.selected
      ? `Aktif: ${effortLabel(state.reasoning)}`
      : (state.pendingReasoning !== null ? `Ön seçim: ${effortLabel(state.pendingReasoning)}` : 'Seçip doğrudan modele tıkla')
    effortCurrent.style.fontStyle = 'normal'
    effortHead.append(effortTitle, effortCurrent)
    effortRow.appendChild(effortHead)
    const segment = document.createElement('div')
    segment.setAttribute('data-agy-supplier-effort-segment', '')
    for (const option of EFFORTS) {
      const button = document.createElement('button')
      button.type = 'button'
      button.setAttribute('data-agy-supplier-effort', option.value)
      if (activeEffort === option.value) button.setAttribute('data-active', 'true')
      button.textContent = option.label
      if (option.hint) button.title = option.hint
      segment.appendChild(button)
    }
    const note = document.createElement('div')
    note.setAttribute('data-agy-supplier-effort-note', '')
    note.textContent = 'Sağlayıcı protokolüne göre eşlenir; desteklenmiyorsa yok sayılabilir veya hata verebilir.'
    effortRow.append(segment, note)
    mixBox.appendChild(effortRow)
    section.appendChild(mixBox)

    if (!state.catalog.length) {
      const empty = document.createElement('div')
      empty.setAttribute('data-agy-supplier-empty', '')
      empty.textContent = 'Sağlayıcı bulunamadı. Önce Powertools → Gelişmiş bölümünden sağlayıcı/model ekleyin veya ~/.gemini/antigravity/plugin_data/agy-supplier-models/config.json dosyasını düzenleyin.'
      section.appendChild(empty)
      return
    }

    for (const provider of state.catalog) {
      if (!provider.models?.length) continue
      const group = document.createElement('div')
      group.setAttribute('data-agy-supplier-group', '')
      group.textContent = provider.name
      section.appendChild(group)
      for (const model of provider.models) {
        const isActive = state.selected?.ref === model.ref
        const button = document.createElement('button')
        button.type = 'button'
        button.setAttribute('role', 'menuitem')
        button.setAttribute('data-agy-supplier-item', '')
        button.setAttribute('data-ref', model.ref)
        if (isActive) button.setAttribute('data-active', 'true')
        const text = document.createElement('span')
        text.className = 'model'
        text.textContent = model.model
        text.title = model.label
        button.appendChild(text)
        if (isActive) {
          const badge = document.createElement('span')
          badge.setAttribute('data-agy-supplier-effort-badge', '')
          badge.textContent = effortLabel(state.reasoning)
          button.appendChild(badge)
        }
        const tick = document.createElement('span')
        tick.className = 'tick'
        tick.setAttribute('aria-hidden', 'true')
        tick.textContent = isActive ? '✓' : ''
        button.appendChild(tick)
        section.appendChild(button)
      }
    }
  }

  function closeMenu() {
    const trigger = findTrigger()
    if (trigger?.getAttribute('aria-expanded') === 'true') {
      trigger.click()
      return
    }
    const panel = document.querySelector('[data-testid="model-selector-panel"]')
    if (panel) {
      panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: false }))
    }
  }

  function selectFromMenu(ref) {
    const model = modelByRef(ref)
    if (!model) return
    saveSelection(model)
    closeMenu()
  }

  function ensureBindings() {
    const bridge = globalThis.__agySupplierBridge
    if (typeof bridge === 'function') state.bridgeReady = true
    return state.bridgeReady
  }

  function escapeHtml(text) {
    return String(text || '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;')
  }

  function inlineMarkdown(text) {
    const placeholders = []
    const hold = html => {
      const token = `\x00AGY${placeholders.length}\x00`
      placeholders.push(html)
      return token
    }
    let work = String(text || '')
    work = work.replace(/(`+)([^`\n]+?)\1/g, (_, _ticks, code) => hold(`<code>${escapeHtml(code)}</code>`))
    work = work.replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, url) => {
      const safeLabel = escapeHtml(label)
        .replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>')
        .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
        .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
      return hold(`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${safeLabel}</a>`)
    })
    work = escapeHtml(work)
      .replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
      .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
    return work.replace(/\x00AGY(\d+)\x00/g, (_, idx) => placeholders[Number(idx)] || '')
  }

  function renderCodeBlock(codeLines, lang) {
    const cleanLang = String(lang || '').trim()
    const codeText = codeLines.join('\n')
    return `<div class="agy-supplier-codewrap"><div class="agy-supplier-codehead"><span>${cleanLang ? escapeHtml(cleanLang) : 'code'}</span><button type="button" class="agy-supplier-action" data-agy-supplier-copy-code>Kodu Kopyala</button></div><pre${cleanLang ? ` data-lang="${escapeHtml(cleanLang)}"` : ''}><code>${escapeHtml(codeText)}</code></pre></div>`
  }

  function splitTableCells(line) {
    const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
    return trimmed.split('|').map(cell => cell.trim())
  }

  function isTableSeparator(line) {
    return /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line)
  }

  function renderMarkdown(source) {
    const lines = String(source || '').replace(/\r\n?/g, '\n').split('\n')
    const html = []
    let paragraph = []
    let quoteLines = []
    let list = ''
    let inCode = false
    let fenceMarker = ''
    let codeLang = ''
    let code = []

    const flushParagraph = () => {
      if (!paragraph.length) return
      html.push(`<p>${paragraph.map(inlineMarkdown).join('<br>')}</p>`)
      paragraph = []
    }
    const flushQuote = () => {
      if (!quoteLines.length) return
      html.push(`<blockquote>${quoteLines.map(inlineMarkdown).join('<br>')}</blockquote>`)
      quoteLines = []
    }
    const closeList = () => {
      if (!list) return
      html.push(`</${list}>`)
      list = ''
    }
    const flushCode = () => {
      if (!inCode && !code.length) return
      html.push(renderCodeBlock(code, codeLang))
      code = []
      codeLang = ''
      fenceMarker = ''
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (inCode) {
        const closeRe = new RegExp(`^\\s*${fenceMarker[0]}{${fenceMarker.length},}\\s*$`)
        if (closeRe.test(line)) {
          inCode = false
          flushCode()
        } else {
          code.push(line)
        }
        continue
      }
      const fence = line.match(/^\s*(```+|~~~+)(.*)$/)
      if (fence) {
        flushParagraph()
        flushQuote()
        closeList()
        inCode = true
        fenceMarker = fence[1]
        codeLang = fence[2].trim()
        continue
      }
      if (!line.trim()) {
        flushParagraph()
        flushQuote()
        closeList()
        continue
      }
      if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        flushParagraph()
        flushQuote()
        closeList()
        html.push('<hr>')
        continue
      }
      const heading = line.match(/^(#{1,6})\s+(.+)$/)
      if (heading) {
        flushParagraph()
        flushQuote()
        closeList()
        const level = heading[1].length
        html.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`)
        continue
      }
      const quote = line.match(/^>\s?(.*)$/)
      if (quote) {
        flushParagraph()
        closeList()
        quoteLines.push(quote[1])
        continue
      }
      flushQuote()

      if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        flushParagraph()
        closeList()
        const headers = splitTableCells(line)
        i += 1
        const rows = []
        while (i + 1 < lines.length && lines[i + 1].includes('|') && lines[i + 1].trim()) {
          i += 1
          rows.push(splitTableCells(lines[i]))
        }
        const th = headers.map(h => `<th>${inlineMarkdown(h)}</th>`).join('')
        const tb = rows.map(r => `<tr>${headers.map((_, idx) => `<td>${inlineMarkdown(r[idx] || '')}</td>`).join('')}</tr>`).join('')
        html.push(`<table><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table>`)
        continue
      }

      const bullet = line.match(/^\s*[-*+]\s+(.+)$/)
      if (bullet) {
        flushParagraph()
        if (list !== 'ul') { closeList(); html.push('<ul>'); list = 'ul' }
        const task = bullet[1].match(/^\[([ xX])\]\s+(.+)$/)
        if (task) {
          const checked = task[1].toLowerCase() === 'x' ? ' checked' : ''
          html.push(`<li class="agy-supplier-task"><input type="checkbox" disabled${checked}>${inlineMarkdown(task[2])}</li>`)
        } else {
          html.push(`<li>${inlineMarkdown(bullet[1])}</li>`)
        }
        continue
      }
      const ordered = line.match(/^\s*\d+\.\s+(.+)$/)
      if (ordered) {
        flushParagraph()
        if (list !== 'ol') { closeList(); html.push('<ol>'); list = 'ol' }
        html.push(`<li>${inlineMarkdown(ordered[1])}</li>`)
        continue
      }
      closeList()
      paragraph.push(line)
    }
    if (inCode) flushCode()
    flushQuote()
    flushParagraph()
    closeList()
    return html.join('')
  }

  function isInsideSupplierOrComposer(node) {
    return Boolean(node?.closest?.('.agy-supplier-turn, [data-agy-supplier-thread], [data-testid="agent-input-box"]'))
  }

  function restoreEmptyPlaceholder(root) {
    if (!root) return
    root.querySelectorAll('[data-agy-supplier-hide-empty]').forEach(el => {
      el.removeAttribute('data-agy-supplier-hide-empty')
    })
  }

  function findThread() {
    const view = document.querySelector('[data-testid="conversation-view"]')
    if (!view) return null
    const lastUser = [...view.querySelectorAll('[data-testid="user-input-step"]')].at(-1)
    for (let node = lastUser?.parentElement; node && node !== view; node = node.parentElement) {
      const cls = String(node.className || '')
      if (cls.includes('gap-y-3') && node.querySelectorAll('[data-turn-content]').length) {
        restoreEmptyPlaceholder(view)
        return node
      }
    }
    const viewport = view.querySelector('[data-testid="autoscroll-viewport"]') || view.querySelector('.h-full.overflow-y-auto')
    const searchRoot = viewport || view
    const thread = [...searchRoot.querySelectorAll('.relative.flex.flex-col.gap-y-3, .flex.flex-col.gap-y-3')]
      .find(node => !isInsideSupplierOrComposer(node))
    if (thread) {
      restoreEmptyPlaceholder(view)
      return thread
    }
    if (!viewport) return null
    const col = viewport.querySelector('.mx-auto.w-full')
    const host = col || viewport
    let supThread = host.querySelector(':scope > [data-agy-supplier-thread]')
    if (!supThread) {
      supThread = document.createElement('div')
      supThread.setAttribute('data-agy-supplier-thread', '')
      supThread.setAttribute('data-agy-ext-root', 'true')
      supThread.setAttribute('translate', 'no')
      host.prepend(supThread)
    }
    return supThread
  }

  function getScrollContainers() {
    const containers = []
    const view = document.querySelector('[data-testid="conversation-view"]')
    const viewport = view?.querySelector('[data-testid="autoscroll-viewport"]') || view?.querySelector('.h-full.overflow-y-auto')
    if (viewport) containers.push(viewport)
    const thread = findThread()
    for (let node = thread?.parentElement; node && node !== view?.parentElement; node = node.parentElement) {
      if (containers.includes(node)) continue
      const overflow = typeof getComputedStyle === 'function' ? getComputedStyle(node).overflowY : 'auto'
      if (overflow === 'auto' || overflow === 'scroll') containers.push(node)
    }
    if (view && !containers.includes(view)) containers.push(view)
    return containers
  }

  function isNearBottom(threshold = 80) {
    if (state.scrollLockedByUser) return false
    const containers = getScrollContainers()
    if (!containers.length) return true
    const overflowing = containers.filter(c => (c.scrollHeight || 0) > (c.clientHeight || 0) + 4)
    if (!overflowing.length) return true
    const primary = overflowing[0]
    return (primary.scrollHeight - primary.scrollTop - primary.clientHeight) <= threshold
  }

  function scrollConversationToBottom() {
    state.autoScrolling = true
    try {
      for (const c of getScrollContainers()) {
        c.scrollTop = c.scrollHeight
      }
    } finally {
      state.autoScrolling = false
    }
  }

  const TOOL_VERB_MAP = {
    read_file: ['Analiz edildi', 'Analiz ediliyor'],
    read_files: ['Toplu okundu', 'Okunuyor'],
    edit_file: ['Düzenlendi', 'Düzenleniyor'],
    write_file: ['Oluşturuldu', 'Yazılıyor'],
    delete_file: ['Silindi', 'Siliniyor'],
    list_dir: ['Listelendi', 'Listeleniyor'],
    find_files: ['Bulundu', 'Aranıyor'],
    search_files: ['Arandı', 'Aranıyor'],
    batch_search: ['Toplu arandı', 'Toplu aranıyor'],
    quick_outline: ['Özet çıkarıldı', 'Özet çıkarılıyor'],
    run_command: ['Çalıştırıldı', 'Çalıştırılıyor'],
    web_search: ['Web\'de arandı', 'Web\'de aranıyor'],
    web_fetch: ['İndirildi', 'İndiriliyor'],
    verify_syntax: ['Doğrulandı', 'Doğrulanıyor'],
  }

  const TOOL_KIND_MAP = {
    read_file: 'read',
    read_files: 'read',
    list_dir: 'read',
    find_files: 'read',
    search_files: 'read',
    batch_search: 'read',
    quick_outline: 'read',
    write_file: 'write',
    edit_file: 'edit',
    delete_file: 'delete',
    run_command: 'cmd',
    web_search: 'web',
    web_fetch: 'web',
    verify_syntax: 'verify',
  }

  function formatUsageSummary(usage) {
    if (!usage || typeof usage !== 'object') return ''
    const fmtK = n => (n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(n))
    const parts = []
    if (usage.promptTokens > 0 || usage.completionTokens > 0) {
      parts.push(`${fmtK(usage.promptTokens || 0)} in / ${fmtK(usage.completionTokens || 0)} out`)
    }
    if (usage.tokPerSec > 0) parts.push(`${usage.tokPerSec} tok/sn`)
    else if (usage.charsPerSec > 0) parts.push(`${usage.charsPerSec} krk/sn`)
    return parts.join(' · ')
  }

  function toolSvgPathFor(name) {
    if (name === 'verify_syntax') return 'M20 6L9 17l-5-5'
    if (name === 'run_command') return 'M4 17l6-5-6-5M12 19h8'
    if (name === 'search_files' || name === 'find_files' || name === 'web_search') return 'M11 4a7 7 0 100 14 7 7 0 000-14zM20 20l-4-4'
    if (name === 'list_dir') return 'M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z'
    if (name === 'web_fetch') return 'M12 3a9 9 0 100 18 9 9 0 000-18zM3.6 9h16.8M3.6 15h16.8M12 3c2.5 2.7 2.5 15.3 0 18M12 3c-2.5 2.7-2.5 15.3 0 18'
    if (name === 'edit_file' || name === 'write_file') return 'M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4L16.5 3.5z'
    return 'M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8zM14 2v6h6'
  }

  function makeToolIconSvg(name, status) {
    const ns = 'http://www.w3.org/2000/svg'
    const wrap = document.createElement('span')
    wrap.className = 'agy-supplier-tool-icon'
    wrap.setAttribute('data-status', status || 'running')
    const svg = typeof document.createElementNS === 'function'
      ? document.createElementNS(ns, 'svg')
      : document.createElement('svg')
    svg.setAttribute('width', '13')
    svg.setAttribute('height', '13')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('fill', 'none')
    svg.setAttribute('stroke', 'currentColor')
    svg.setAttribute('stroke-width', '1.8')
    svg.setAttribute('stroke-linecap', 'round')
    svg.setAttribute('stroke-linejoin', 'round')
    const pathEl = typeof document.createElementNS === 'function'
      ? document.createElementNS(ns, 'path')
      : document.createElement('path')
    pathEl.setAttribute('d', toolSvgPathFor(name))
    svg.appendChild(pathEl)
    wrap.appendChild(svg)
    return wrap
  }

  // Resolve real rendered Antigravity UI theme rather than OS prefers-color-scheme,
  // because Windows dark mode otherwise triggers washed-out dark text on light IDE surfaces.
  function syncUiTheme() {
    const root = document.documentElement
    if (!root) return 'light'
    let theme = ''
    try {
      const targetEl = document.body || root
      const bg = typeof getComputedStyle === 'function' ? String(getComputedStyle(targetEl)?.backgroundColor || '') : ''
      const m = bg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i)
      if (m && (m[4] === undefined || Number(m[4]) > 0.05)) {
        const lum = (0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3])) / 255
        theme = lum < 0.45 ? 'dark' : 'light'
      }
    } catch {}
    if (!theme) {
      const attrTheme = String(root.getAttribute?.('data-theme') || document.body?.getAttribute?.('data-theme') || '').toLowerCase()
      const cls = `${root.className || ''} ${document.body?.className || ''}`
      theme = (attrTheme === 'dark' || /\bdark\b/i.test(cls)) ? 'dark' : 'light'
    }
    if (root.getAttribute?.('data-agy-theme') !== theme) {
      root.setAttribute?.('data-agy-theme', theme)
    }
    return theme
  }

  function toNativeFileTabId(absPath) {
    const norm = String(absPath || '').trim().replace(/\\/g, '/')
    if (!norm) return ''
    const uri = /^[a-zA-Z]:\//.test(norm)
      ? `file:///${norm.replace(/^([a-zA-Z]):/, (_, d) => `${d.toLowerCase()}%3A`)}`
      : `file:///${norm.replace(/^\/+/, '')}`
    return `file__${uri}`
  }

  async function openFileInNativeTab(absPath) {
    const tabId = toNativeFileTabId(absPath)
    const router = nativeRouter()
    if (!tabId || typeof router?.navigate !== 'function') return false
    try {
      await router.navigate({ search: prev => ({ ...(prev || {}), tab: tabId }) })
      return true
    } catch {
      return false
    }
  }

  function closeDiffDrawer() {
    state.activeDiffId = ''
    document.querySelectorAll('[data-agy-supplier-diff-drawer]').forEach(el => el.remove())
  }

  function openDiffDrawer(diffId) {
    const payload = state.diffPayloads.get(String(diffId || ''))
    if (!payload) return false
    closeDiffDrawer()
    state.activeDiffId = payload.id

    const drawer = document.createElement('aside')
    drawer.className = 'agy-supplier-diff-drawer'
    drawer.setAttribute('data-agy-supplier-diff-drawer', payload.id)
    drawer.setAttribute('role', 'dialog')
    drawer.setAttribute('aria-label', `${payload.title || 'Dosya'} fark görünümü`)

    const head = document.createElement('div')
    head.className = 'agy-supplier-diff-head'
    const titleWrap = document.createElement('div')
    titleWrap.className = 'agy-supplier-diff-titlewrap'
    const titleEl = document.createElement('span')
    titleEl.className = 'agy-supplier-diff-title'
    titleEl.textContent = payload.title || payload.targetPath || 'Değişiklik'
    titleWrap.appendChild(titleEl)

    const countsEl = document.createElement('span')
    countsEl.className = 'agy-supplier-diff-counts'
    const addSpan = document.createElement('span')
    addSpan.className = 'add'
    addSpan.textContent = `+${payload.addedLines || 0}`
    const delSpan = document.createElement('span')
    delSpan.className = 'del'
    delSpan.textContent = `-${payload.removedLines || 0}`
    countsEl.append(addSpan, delSpan)
    titleWrap.appendChild(countsEl)

    const actions = document.createElement('div')
    actions.className = 'agy-supplier-diff-actions'
    if (payload.absPath && typeof nativeRouter()?.navigate === 'function') {
      const openBtn = document.createElement('button')
      openBtn.type = 'button'
      openBtn.className = 'agy-supplier-diff-btn'
      openBtn.setAttribute('data-agy-supplier-diff-open', payload.id)
      openBtn.textContent = 'Sekmede Aç'
      actions.appendChild(openBtn)
    }
    const closeBtn = document.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'agy-supplier-diff-btn'
    closeBtn.setAttribute('data-agy-supplier-diff-close', '1')
    closeBtn.setAttribute('aria-label', 'Fark panelini kapat')
    closeBtn.textContent = 'Kapat'
    actions.appendChild(closeBtn)

    head.append(titleWrap, actions)
    drawer.appendChild(head)

    if (payload.absPath || payload.targetPath) {
      const subPath = document.createElement('div')
      subPath.className = 'agy-supplier-diff-subpath'
      subPath.textContent = payload.absPath || payload.targetPath
      subPath.title = payload.absPath || payload.targetPath
      drawer.appendChild(subPath)
    }

    const body = document.createElement('div')
    body.className = 'agy-supplier-diff-body'
    const hunks = Array.isArray(payload.hunks) ? payload.hunks : []
    if (hunks.length) {
      let prevOld = null
      let prevNew = null
      for (const h of hunks) {
        const curOld = typeof h.oldLine === 'number' ? h.oldLine : prevOld
        const curNew = typeof h.newLine === 'number' ? h.newLine : prevNew
        if (prevOld !== null && typeof h.oldLine === 'number' && h.oldLine > prevOld + 1 && prevNew !== null && typeof h.newLine === 'number' && h.newLine > prevNew + 1) {
          const gap = document.createElement('div')
          gap.className = 'agy-supplier-diff-gap'
          gap.textContent = '...'
          body.appendChild(gap)
        }
        const row = document.createElement('div')
        row.className = 'agy-supplier-diff-line'
        row.setAttribute('data-type', h.type || 'ctx')

        const oldLn = document.createElement('span')
        oldLn.className = 'agy-supplier-diff-ln'
        oldLn.textContent = h.oldLine != null ? String(h.oldLine) : ''

        const newLn = document.createElement('span')
        newLn.className = 'agy-supplier-diff-ln'
        newLn.textContent = h.newLine != null ? String(h.newLine) : ''

        const sig = document.createElement('span')
        sig.className = 'agy-supplier-diff-sig'
        sig.textContent = h.type === 'add' ? '+' : h.type === 'del' ? '-' : ' '

        const code = document.createElement('span')
        code.textContent = String(h.text ?? '')

        row.append(oldLn, newLn, sig, code)
        body.appendChild(row)
        if (curOld != null) prevOld = curOld
        if (curNew != null) prevNew = curNew
      }
    } else {
      const empty = document.createElement('div')
      empty.className = 'agy-supplier-diff-empty'
      empty.textContent = payload.absPath
        ? 'Bu işlem için satır içi diff kaydı saklanmadı; "Sekmede Aç" ile dosyayı sağda açabilirsin.'
        : 'Bu işlem için satır içi diff kaydı bulunmuyor.'
      body.appendChild(empty)
    }

    drawer.appendChild(body)
    document.body?.appendChild?.(drawer)
    return true
  }

  function buildToolRowElement(item) {
    const row = document.createElement('div')
    row.className = 'agy-supplier-tool-item'
    const name = String(item?.name || 'tool')
    const status = String(item?.status || 'running')
    const isRunning = status === 'running'
    row.setAttribute('data-kind', TOOL_KIND_MAP[name] || 'read')
    row.setAttribute('data-status', status)
    row.setAttribute('data-name', name)
    const verbs = TOOL_VERB_MAP[name]
    const verbText = verbs ? (isRunning ? verbs[1] : verbs[0]) : name

    row.appendChild(makeToolIconSvg(name, status))

    const verbEl = document.createElement('span')
    verbEl.className = 'agy-supplier-tool-verb'
    verbEl.textContent = verbText
    row.appendChild(verbEl)

    const metaFiles = name === 'read_files' && Array.isArray(item?.meta?.files) ? item.meta.files : null
    const argFiles = name === 'read_files' && Array.isArray(item?.args?.files) ? item.args.files : null
    if (name === 'read_files' && (metaFiles?.length || argFiles?.length)) {
      row.setAttribute('data-batch', '1')
      const batchEl = document.createElement('div')
      batchEl.className = 'agy-supplier-batch-files'
      const entries = metaFiles?.length
        ? metaFiles
        : argFiles.map(f => {
            const p = String(f?.path || '')
            const s = Number(f?.startLine || f?.start_line || 0)
            const e = Number(f?.endLine || f?.end_line || 0)
            return {
              name: p.split(/[\\/]/).pop() || p,
              path: p,
              range: s > 0 && e >= s ? `L${s}-${e}` : s > 0 ? `L${s}` : '',
              ok: true,
            }
          })
      for (const f of entries) {
        const chip = document.createElement('span')
        chip.className = 'agy-supplier-batch-file'
        const nameSpan = document.createElement('span')
        nameSpan.className = 'agy-supplier-tool-target'
        const fName = String(f?.name || String(f?.path || '').split(/[\\/]/).pop() || '')
        nameSpan.textContent = fName
        if (f?.path) nameSpan.title = String(f.path)
        const fExt = fName.match(/\.([a-z0-9]{1,5})$/i)
        if (fExt) nameSpan.setAttribute('data-ext', fExt[1].toLowerCase())
        chip.appendChild(nameSpan)
        if (f?.range || f?.ok === false) {
          const rSpan = document.createElement('span')
          rSpan.className = 'agy-supplier-tool-meta'
          rSpan.textContent = f?.range ? `#${f.range}` : 'Hata'
          chip.appendChild(rSpan)
        }
        batchEl.appendChild(chip)
      }
      row.appendChild(batchEl)
      if (item?.summary) {
        const sumEl = document.createElement('span')
        sumEl.className = 'agy-supplier-tool-meta'
        sumEl.textContent = String(item.summary)
        row.appendChild(sumEl)
      }
      return row
    }

    const rawArg = name === 'search_files'
      ? (item?.args?.query || item?.args?.pattern || item?.args?.path || '')
      : name === 'find_files'
        ? (item?.args?.pattern || item?.args?.path || item?.args?.query || '')
        : name === 'batch_search'
          ? (Array.isArray(item?.args?.queries) ? item.args.queries.map(q => q?.query).filter(Boolean).slice(0, 3).join(', ') : '')
          : name === 'quick_outline'
            ? (Array.isArray(item?.args?.paths) ? item.args.paths.map(p => String(p || '').split(/[\\/]/).pop()).filter(Boolean).slice(0, 3).join(', ') : '')
            : (item?.args?.path || item?.args?.query || item?.args?.url || item?.args?.pattern || item?.args?.command || '')
    let cleanArg = ''
    let displayArg = ''
    if (rawArg) {
      const targetEl = document.createElement('span')
      targetEl.className = 'agy-supplier-tool-target'
      cleanArg = String(rawArg).trim()
      displayArg = (name === 'read_file' || name === 'edit_file' || name === 'write_file' || name === 'delete_file')
        ? cleanArg.split(/[\\/]/).pop() || cleanArg
        : cleanArg.slice(0, 64)
      targetEl.textContent = displayArg
      targetEl.title = (name === 'search_files' && item?.args?.path)
        ? `${cleanArg} (${item.args.path})`
        : cleanArg
      const extMatch = displayArg.match(/\.([a-z0-9]{1,5})$/i)
      if (extMatch) targetEl.setAttribute('data-ext', extMatch[1].toLowerCase())
      row.appendChild(targetEl)
    }

    const lineMatch = String(item?.summary || '').match(/\b(L\d+(?:-\d+)?)\b/)
    const hasDiffMeta = (name === 'edit_file' || name === 'write_file')
      && item?.meta
      && (typeof item.meta.addedLines === 'number' || typeof item.meta.removedLines === 'number' || Array.isArray(item.meta.hunks))
    if (name === 'read_file' && lineMatch) {
      const metaEl = document.createElement('span')
      metaEl.className = 'agy-supplier-tool-meta'
      metaEl.textContent = `#${lineMatch[1]}`
      row.appendChild(metaEl)
    } else if (hasDiffMeta) {
      const diffKey = String(item?.id || `${name}:${cleanArg}:${Date.now()}:${state.diffPayloads.size}`)
      state.diffPayloads.set(diffKey, {
        id: diffKey,
        name,
        title: displayArg || cleanArg || 'Dosya',
        targetPath: cleanArg,
        absPath: item.meta.absPath || '',
        addedLines: Number(item.meta.addedLines || 0),
        removedLines: Number(item.meta.removedLines || 0),
        hunks: Array.isArray(item.meta.hunks) ? item.meta.hunks : [],
        summary: String(item.summary || ''),
      })
      const diffBtn = document.createElement('button')
      diffBtn.type = 'button'
      diffBtn.className = 'agy-supplier-tool-diff'
      diffBtn.setAttribute('data-agy-supplier-diff-id', diffKey)
      diffBtn.title = 'Satır değişikliklerini sağda aç'
      const addSpan = document.createElement('span')
      addSpan.className = 'add'
      addSpan.textContent = `+${item.meta.addedLines || 0}`
      const delSpan = document.createElement('span')
      delSpan.className = 'del'
      delSpan.textContent = `-${item.meta.removedLines || 0}`
      diffBtn.append(addSpan, delSpan)
      row.appendChild(diffBtn)
    } else if (name === 'run_command' && item?.summary) {
      const exitEl = document.createElement('span')
      exitEl.className = 'agy-supplier-tool-exit'
      exitEl.setAttribute('data-ok', status === 'error' ? 'false' : 'true')
      exitEl.textContent = String(item.summary)
      row.appendChild(exitEl)
    } else if (item?.summary) {
      const sumEl = document.createElement('span')
      sumEl.className = 'agy-supplier-tool-meta'
      sumEl.textContent = (name === 'search_files' && item?.args?.path)
        ? `${item.args.path.split(/[\\/]/).pop() || item.args.path} · ${item.summary}`
        : String(item.summary)
      row.appendChild(sumEl)
    }
    return row
  }

  function renderTurn(turn, { live = false, convId = conversationId() } = {}) {
    const section = document.createElement('section')
    section.className = 'agy-supplier-turn'
    section.setAttribute('data-agy-supplier-turn', turn.id)
    section.setAttribute('data-agy-supplier-conversation', convId)
    section.setAttribute('data-agy-ext-root', 'true')
    section.setAttribute('translate', 'no')
    if (turn.pending) section.setAttribute('data-agy-supplier-pending', 'true')
    const user = document.createElement('div')
    user.className = 'agy-supplier-user'
    if (Array.isArray(turn.images) && turn.images.length) {
      const imgWrap = document.createElement('div')
      imgWrap.className = 'agy-supplier-user-images'
      for (const src of turn.images) {
        if (typeof src !== 'string' || !src.startsWith('data:image/')) continue
        const img = document.createElement('img')
        img.setAttribute('src', src)
        img.setAttribute('alt', '')
        imgWrap.appendChild(img)
      }
      if (imgWrap.children.length) user.appendChild(imgWrap)
    } else if (turn.imageCount > 0) {
      const tagImg = document.createElement('div')
      tagImg.className = 'agy-supplier-effort-note'
      tagImg.setAttribute('data-agy-supplier-effort-note', '')
      tagImg.textContent = turn.imageCount > 1 ? `[Görsel] ×${turn.imageCount}` : '[Görsel]'
      user.appendChild(tagImg)
    }
    if (turn.prompt) {
      const bubble = document.createElement('div')
      bubble.textContent = turn.prompt
      user.appendChild(bubble)
      const uActions = document.createElement('div')
      uActions.className = 'agy-supplier-user-actions'
      const copyUser = document.createElement('button')
      copyUser.type = 'button'
      copyUser.className = 'agy-supplier-action'
      copyUser.setAttribute('data-agy-supplier-copy-user', turn.id)
      copyUser.textContent = 'Kopyala'
      uActions.appendChild(copyUser)
      user.appendChild(uActions)
    }
    const assistant = document.createElement('div')
    assistant.className = 'agy-supplier-assistant'
    const meta = document.createElement('div')
    meta.className = 'agy-supplier-meta'
    const mark = document.createElement('b')
    mark.textContent = '◆'
    const name = document.createElement('span')
    name.textContent = turn.label
    const tag = document.createElement('span')
    tag.textContent = '· Doğrudan Sağlayıcı'
    const time = document.createElement('span')
    time.textContent = new Date(turn.at || Date.now()).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })
    meta.append(mark, name, tag, time)
    if (!turn.pending && turn.durationMs >= 200) {
      const dur = document.createElement('span')
      dur.className = 'agy-supplier-effort-note'
      dur.textContent = `· ${formatSeconds(turn.durationMs)}`
      meta.appendChild(dur)
    }
    if (!turn.pending && turn.usage) {
      const usageTxt = formatUsageSummary(turn.usage)
      if (usageTxt) {
        const usageEl = document.createElement('span')
        usageEl.className = 'agy-supplier-effort-note'
        usageEl.textContent = `· ${usageTxt}`
        meta.appendChild(usageEl)
      }
    }
    if (turn.effort) {
      const effort = document.createElement('span')
      effort.textContent = `· Akıl Yürütme: ${effortLabel(turn.effort)}`
      meta.appendChild(effort)
      if (!turn.pending && !turn.trace && !turn.error && !turn.stopped) {
        const missing = document.createElement('span')
        missing.className = 'agy-supplier-effort-note'
        missing.textContent = '· Görünür düşünce akışı dönmedi'
        meta.appendChild(missing)
      }
    }
    if (turn.stopped) {
      const stopped = document.createElement('span')
      stopped.className = 'agy-supplier-effort-note'
      stopped.textContent = '· Durduruldu'
      meta.appendChild(stopped)
    }
    let details = null
    if (turn.trace && String(turn.trace).trim()) {
      details = document.createElement('details')
      details.className = 'agy-supplier-thinking'
      const summary = document.createElement('summary')
      const sLabel = document.createElement('span')
      sLabel.className = 'agy-supplier-thinking-label'
      sLabel.textContent = turn.thinkMs >= 500
        ? `Düşünme Süreci · ${formatSeconds(turn.thinkMs)} · ${String(turn.trace).length} karakter`
        : `Düşünme Süreci · ${String(turn.trace).length} karakter`
      const copyTrace = document.createElement('button')
      copyTrace.type = 'button'
      copyTrace.className = 'agy-supplier-action'
      copyTrace.setAttribute('data-agy-supplier-copy-trace', turn.id)
      copyTrace.textContent = 'Düşünceyi Kopyala'
      summary.append(sLabel, copyTrace)
      const trace = document.createElement('div')
      trace.className = 'trace'
      trace.textContent = turn.trace
      details.append(summary, trace)
    }
    let toolsEl = null
    if (Array.isArray(turn.tools) && turn.tools.length) {
      toolsEl = document.createElement('details')
      toolsEl.className = 'agy-supplier-tools'
      const tSum = document.createElement('summary')
      const running = turn.tools.find(t => t.status === 'running')
      const names = [...new Set(turn.tools.map(t => t.name))].slice(0, 4).join(', ')
      tSum.textContent = running
        ? `${running.name} çağrılıyor… (${turn.tools.length})`
        : `Araç Çağrısı · ${turn.tools.length} kez (${names})`
      const tList = document.createElement('div')
      tList.className = 'agy-supplier-tools-list'
      for (const item of turn.tools) tList.appendChild(buildToolRowElement(item))
      toolsEl.append(tSum, tList)
    }
    const body = document.createElement('div')
    body.className = 'agy-supplier-body'
    const runningTool = Array.isArray(turn.tools) ? turn.tools.find(t => t.status === 'running') : null
    if (turn.error) {
      body.setAttribute('data-error', '')
      body.textContent = turn.error
    } else if (turn.answer) {
      body.innerHTML = renderMarkdown(turn.answer)
    } else if (turn.pending && runningTool) {
      body.textContent = `${runningTool.name} çalıştırılıyor…`
    } else if (turn.pending && turn.trace) {
      body.textContent = 'Düşünüyor…'
    } else {
      body.textContent = turn.pending ? 'Sağlayıcıya bağlanılıyor…' : (turn.stopped ? 'Üretim durduruldu' : '')
    }
    if (turn.pending && !turn.error) {
      const caret = document.createElement('span')
      caret.className = 'agy-supplier-caret'
      body.appendChild(caret)
    }
    const actions = document.createElement('div')
    actions.className = 'agy-supplier-actions'
    if (turn.pending) {
      const stop = document.createElement('button')
      stop.type = 'button'
      stop.className = 'agy-supplier-action'
      stop.setAttribute('data-agy-supplier-stop', turn.id)
      stop.textContent = 'Durdur'
      actions.appendChild(stop)
    } else {
      if (turn.answer) {
        const copy = document.createElement('button')
        copy.type = 'button'
        copy.className = 'agy-supplier-action'
        copy.setAttribute('data-agy-supplier-copy', turn.id)
        copy.textContent = 'Kopyala'
        actions.appendChild(copy)
      }
      if (turn.stopped || turn.error) {
        const resume = document.createElement('button')
        resume.type = 'button'
        resume.className = 'agy-supplier-action agy-supplier-resume'
        resume.setAttribute('data-agy-supplier-resume', turn.id)
        resume.textContent = 'Devam Et'
        actions.appendChild(resume)
      }
      if (Array.isArray(turn.undoFiles) && turn.undoFiles.length && !turn.reverted) {
        const revertBtn = document.createElement('button')
        revertBtn.type = 'button'
        revertBtn.className = 'agy-supplier-action agy-supplier-revert'
        revertBtn.setAttribute('data-agy-supplier-revert', turn.id)
        revertBtn.textContent = `Değişiklikleri Geri Al (${turn.undoFiles.length})`
        actions.appendChild(revertBtn)
      } else if (turn.reverted) {
        const revNote = document.createElement('span')
        revNote.className = 'agy-supplier-revert-note'
        revNote.textContent = 'Değişiklikler geri alındı'
        actions.appendChild(revNote)
      }
      const retry = document.createElement('button')
      retry.type = 'button'
      retry.className = 'agy-supplier-action'
      retry.setAttribute('data-agy-supplier-retry', turn.id)
      retry.textContent = 'Yeniden Dene'
      const del = document.createElement('button')
      del.type = 'button'
      del.className = 'agy-supplier-action'
      del.setAttribute('data-agy-supplier-delete', turn.id)
      del.textContent = 'Sil'
      actions.append(retry, del)
    }
    let steersEl = buildSteerListElement(turn.steers)
    assistant.append(meta, ...(details ? [details] : []), ...(toolsEl ? [toolsEl] : []), ...(steersEl ? [steersEl] : []), body, actions)
    section.append(user, assistant)
    if (live) {
      const thread = findThread()
      if (thread) {
        thread.appendChild(section)
        scrollConversationToBottom()
      }
    }
    return section
  }

  function reconcileStalePending(convId = conversationId()) {
    const key = historyKeyFor(convId)
    const history = readHistory(key)
    let changed = false
    for (const turn of history) {
      if (turn.pending && !state.pending.has(turn.id)) {
        turn.pending = false
        if (Array.isArray(turn.tools)) {
          turn.tools = turn.tools.map(t => (t?.status === 'running' ? { ...t, status: 'error', summary: t.summary || 'kesildi' } : t))
        }
        if (!turn.error && !turn.stopped) {
          turn.error = 'Bağlantı kesildi veya sayfa yenilendi, istek tamamlanamadı'
        }
        changed = true
      }
    }
    if (changed) writeHistory(history, key)
  }

  function activePendingForConversation(convId = conversationId()) {
    let found = ''
    for (const id of state.pending) {
      if ((state.requestConversations.get(id) || conversationId()) === convId) found = id
    }
    return found
  }

  function findSendButton(composer) {
    if (!composer) return null
    const explicit = composer.querySelector('[data-testid="send-button"]')
    if (explicit) return explicit
    for (const btn of composer.querySelectorAll('button')) {
      if (btn.hasAttribute('data-agy-supplier-composer-stop') || btn.hasAttribute('data-agy-supplier-send')) continue
      const label = `${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('data-agy-original-aria-label') || ''} ${btn.title || ''} ${btn.getAttribute('data-testid') || ''} ${btn.getAttribute('data-tooltip-id') || ''} ${btn.textContent || ''}`
      if (/send|submit|gönder|gonder|发送|傳送|gửi|送信|전송/i.test(label) && !/record|voice|attach|upload|stop|cancel|kayıt|ses|ekle|yükle|durdur|iptal|停止|取消/i.test(label)) {
        return btn
      }
    }
    return null
  }

  function hasComposerDomImage(composer) {
    for (const img of composer?.querySelectorAll?.('img') || []) {
      if (img.closest?.('[data-agy-ext-root], [data-agy-powertools-root]')) continue
      const w = Number(img.width || 0)
      const h = Number(img.height || 0)
      if (w > 0 && w < 24 && h > 0 && h < 24) continue
      return true
    }
    return false
  }

  function hasComposerInput(composer) {
    const ed = findEditor(composer)
    if (readEditorText(ed).trim()) return true
    try { if ((nativeInputBox(composer)?.getMediaAttachments?.()?.length || 0) > 0) return true } catch {}
    return hasComposerDomImage(composer)
  }

  function clearHiddenAnchors(composer, keep = null) {
    if (!composer) return
    composer.querySelectorAll('[data-agy-supplier-hidden-anchor]').forEach(el => {
      if (el !== keep) el.removeAttribute('data-agy-supplier-hidden-anchor')
    })
  }

  function isButtonVisible(btn) {
    if (!btn || btn.hidden) return false
    if (btn.style?.display === 'none' || btn.getAttribute?.('aria-hidden') === 'true') return false
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(btn) : null
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false
    if (typeof btn.getBoundingClientRect === 'function') {
      const rect = btn.getBoundingClientRect()
      if (rect && rect.width === 0 && rect.height === 0) return false
    }
    return true
  }

  function isReplaceableRightSlotButton(btn) {
    if (!btn) return false
    const testId = btn.getAttribute('data-testid') || ''
    const label = `${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('data-agy-original-aria-label') || ''} ${btn.title || ''} ${testId}`
    if (/send|submit|gönder|gonder|发送|傳送|gửi|送信|전송/i.test(label) && !/attach|upload|stop|cancel|durdur|iptal|停止|取消/i.test(label)) return true
    if (/live|voice|talk|audio|dictat|speech|mic|ses|mikrofon|语音|实时|说话|通话|录音|麦克风/i.test(label)) return true
    const text = (btn.textContent || '').replace(/\s+/g, '').trim()
    if (!text && btn.querySelector?.('svg')) {
      if (typeof btn.getBoundingClientRect === 'function') {
        const r = btn.getBoundingClientRect()
        if (!r || ((r.width === 0 && r.height === 0) || (r.width <= 48 && r.height <= 48))) return true
      } else {
        return true
      }
    }
    return false
  }

  function findComposerActionAnchor(composer) {
    if (!composer) return { anchor: null, hideAnchor: false, container: null, size: 0 }
    const sendBtn = findSendButton(composer)
    if (sendBtn) {
      let size = 0
      if (!sendBtn.hasAttribute('data-agy-supplier-hidden-anchor') && typeof sendBtn.getBoundingClientRect === 'function') {
        const r = sendBtn.getBoundingClientRect()
        if (r && r.width >= 24 && r.width <= 38) size = Math.round(r.width)
      }
      return { anchor: sendBtn, hideAnchor: true, container: sendBtn.parentElement, size }
    }

    const prevAnchor = composer.querySelector('[data-agy-supplier-hidden-anchor="true"]')
    if (prevAnchor && prevAnchor.parentElement && composer.contains(prevAnchor)) {
      return { anchor: prevAnchor, hideAnchor: true, container: prevAnchor.parentElement, size: 0 }
    }

    const trigger = composer.querySelector('[data-testid="model-selector-trigger"]')
    const editor = findEditor(composer)
    const allBtns = [...composer.querySelectorAll('button')].filter(btn => {
      if (btn.hasAttribute('data-agy-supplier-composer-stop') || btn.hasAttribute('data-agy-supplier-send')) return false
      if (btn.closest?.('[data-agy-ext-root], [data-agy-supplier-menu]')) return false
      if (editor?.contains?.(btn)) return false
      if (trigger && (btn === trigger || trigger.contains?.(btn) || btn.contains?.(trigger))) return false
      return isButtonVisible(btn)
    })
    if (!allBtns.length) return { anchor: null, hideAnchor: false, container: null, size: 0 }

    const trigRect = typeof trigger?.getBoundingClientRect === 'function' ? trigger.getBoundingClientRect() : null
    const hasTrigLayout = Boolean(trigRect && trigRect.width > 0 && trigRect.height > 0)

    let candidates = allBtns
    if (trigger) {
      const afterTrigger = allBtns.filter(btn => {
        if (hasTrigLayout && typeof btn.getBoundingClientRect === 'function') {
          const r = btn.getBoundingClientRect()
          if (r && r.width > 0 && r.height > 0) {
            const sameRow = Math.abs((r.top + r.height / 2) - (trigRect.top + trigRect.height / 2)) < 48
            return sameRow && r.left >= trigRect.right - 4
          }
        }
        if (typeof trigger.compareDocumentPosition === 'function') {
          return Boolean(trigger.compareDocumentPosition(btn) & 4)
        }
        return true
      })
      if (afterTrigger.length) candidates = afterTrigger
    }

    let rightmost = candidates[candidates.length - 1]
    let bestRight = -Infinity
    let bestSize = 0
    for (const btn of candidates) {
      if (typeof btn.getBoundingClientRect === 'function') {
        const r = btn.getBoundingClientRect()
        if (r && r.width > 0 && r.height > 0 && r.right >= bestRight) {
          bestRight = r.right
          rightmost = btn
          bestSize = (r.width >= 24 && r.width <= 38) ? Math.round(r.width) : 0
        }
      }
    }

    const hideAnchor = isReplaceableRightSlotButton(rightmost)
    return { anchor: rightmost, hideAnchor, container: rightmost.parentElement, size: bestSize }
  }

  function mountComposerAction(composer, btn, slot) {
    const { anchor, hideAnchor, container, size } = slot || {}
    clearHiddenAnchors(composer, hideAnchor ? anchor : null)
    if (size >= 24 && size <= 38) {
      btn.style.width = `${size}px`
      btn.style.height = `${size}px`
    }
    if (hideAnchor && anchor) anchor.setAttribute('data-agy-supplier-hidden-anchor', 'true')
    if (anchor?.parentElement) {
      btn.removeAttribute('data-agy-supplier-floating')
      composer.removeAttribute('data-agy-supplier-has-floating')
      if (btn.parentElement !== anchor.parentElement || btn.previousSibling !== anchor) {
        anchor.parentElement.insertBefore(btn, anchor.nextSibling || null)
      }
      return
    }
    if (container && container !== composer) {
      btn.removeAttribute('data-agy-supplier-floating')
      composer.removeAttribute('data-agy-supplier-has-floating')
      if (btn.parentElement !== container) container.appendChild(btn)
      return
    }
    btn.setAttribute('data-agy-supplier-floating', 'true')
    composer.setAttribute('data-agy-supplier-has-floating', 'true')
    if (btn.parentElement !== composer) composer.appendChild(btn)
  }

  function syncComposerGenerating() {
    const activeId = activePendingForConversation()
    const composers = [...document.querySelectorAll('[data-testid="agent-input-box"], .surface-composer-card')]
      .filter((el, idx, arr) => !arr.some((other, j) => j !== idx && other.contains?.(el)))
    const primary = findComposer()
    for (const composer of composers) {
      const existingStop = composer.querySelector('[data-agy-supplier-composer-stop]')
      const existingSend = composer.querySelector('[data-agy-supplier-send]')
      const isPrimary = !primary || composer === primary
      if (activeId && isPrimary) {
        composer.removeAttribute('data-agy-supplier-override-send')
        existingSend?.remove()
        composer.setAttribute('data-agy-supplier-generating', 'true')
        let stopBtn = existingStop
        if (!stopBtn) {
          stopBtn = document.createElement('button')
          stopBtn.type = 'button'
          stopBtn.className = 'agy-supplier-composer-stop'
          stopBtn.setAttribute('data-agy-ext-root', 'true')
          stopBtn.setAttribute('translate', 'no')
          stopBtn.setAttribute('aria-label', 'Durdur')
          stopBtn.setAttribute('title', 'Üretimi durdur (Esc)')
          const sq = document.createElement('span')
          sq.setAttribute('aria-hidden', 'true')
          stopBtn.appendChild(sq)
        }
        stopBtn.setAttribute('data-agy-supplier-composer-stop', activeId)
        mountComposerAction(composer, stopBtn, findComposerActionAnchor(composer))
        continue
      }
      composer.removeAttribute('data-agy-supplier-generating')
      existingStop?.remove()
      const nativeSend = findSendButton(composer)
      const nativeDisabled = Boolean(nativeSend && (nativeSend.disabled || nativeSend.getAttribute('aria-disabled') === 'true'))
      if (state.selected && isPrimary && nativeDisabled && hasComposerInput(composer)) {
        composer.setAttribute('data-agy-supplier-override-send', 'true')
        let supSend = existingSend
        if (!supSend) {
          supSend = document.createElement('button')
          supSend.type = 'button'
          supSend.className = 'agy-supplier-composer-send'
          supSend.setAttribute('data-agy-supplier-send', 'true')
          supSend.setAttribute('data-agy-ext-root', 'true')
          supSend.setAttribute('translate', 'no')
          supSend.setAttribute('aria-label', 'Mesaj gönder')
          supSend.setAttribute('title', 'Harici modele gönder (Enter)')
          const arrow = document.createElement('span')
          arrow.setAttribute('aria-hidden', 'true')
          arrow.textContent = '→'
          supSend.appendChild(arrow)
        }
        mountComposerAction(composer, supSend, { anchor: nativeSend, hideAnchor: true, container: nativeSend?.parentElement, size: 0 })
      } else {
        composer.removeAttribute('data-agy-supplier-override-send')
        composer.removeAttribute('data-agy-supplier-has-floating')
        clearHiddenAnchors(composer)
        existingSend?.remove()
      }
    }
  }

  function stopRequest(id, buttonEl = null) {
    if (!id) return
    const convId = state.requestConversations.get(id) || conversationId()
    if (buttonEl) {
      buttonEl.disabled = true
      if (buttonEl.hasAttribute('data-agy-supplier-stop')) buttonEl.textContent = 'Durduruluyor…'
    }
    const turnStop = document.querySelector(`[data-agy-supplier-stop="${safeEscape(id)}"]`)
    if (turnStop) {
      turnStop.disabled = true
      turnStop.textContent = 'Durduruluyor…'
    }
    const compStop = document.querySelector(`[data-agy-supplier-composer-stop="${safeEscape(id)}"]`)
    if (compStop) compStop.disabled = true
    try { globalThis.__agySupplierBridge?.(JSON.stringify({ type: 'abort', requestId: id })) } catch {}
    if (!state.stopTimers.has(id)) {
      const timer = setTimeout(() => {
        state.stopTimers.delete(id)
        if (state.pending.has(id)) hostApi.stopped(id, convId)
      }, 2500)
      timer.unref?.()
      state.stopTimers.set(id, timer)
    }
  }

  function syncConversationChange() {
    if (state.creating) return false
    const current = conversationId()
    if (current === state.lastConversationId) return false
    state.lastConversationId = current
    state.scrollLockedByUser = false
    state.pendingReasoning = loadStickyReasoning() || null
    clearLandingStatus()
    state.selected = loadSelection(current)
    state.reasoning = loadReasoning(state.selected?.ref)
    reconcileStalePending(current)
    requestHydrate(current)
    applyTrigger()
    refreshMenu(true)
    syncNativeModelMarks()
    syncTurns()
    syncComposerGenerating()
    return true
  }

  function syncTurns() {
    const view = document.querySelector('[data-testid="conversation-view"]')
    if (!view) return
    const current = conversationId()
    for (const el of document.querySelectorAll('[data-agy-supplier-turn]')) {
      if (el.getAttribute('data-agy-supplier-conversation') !== current) el.remove()
    }
    const history = readHistory(historyKeyFor(current))
    if (!history.length) {
      restoreEmptyPlaceholder(view)
      view.querySelectorAll('[data-agy-supplier-thread]').forEach(el => { if (!el.children.length) el.remove() })
      applyTrigger()
      return
    }
    const thread = findThread()
    if (!thread) return
    if (thread.hasAttribute('data-agy-supplier-thread')) {
      const viewport = view.querySelector('[data-testid="autoscroll-viewport"]') || view.querySelector('.h-full.overflow-y-auto')
      for (const container of new Set([thread.parentElement, viewport].filter(Boolean))) {
        for (const sib of [...container.children]) {
          if (sib === thread || sib.contains?.(thread)) continue
          if (!sib.querySelector?.('[data-testid="user-input-step"], [data-testid="agent-response"], [data-turn-content], [data-agy-supplier-turn]')) {
            sib.setAttribute('data-agy-supplier-hide-empty', 'true')
          }
        }
      }
    } else {
      view.querySelectorAll('[data-agy-supplier-thread]').forEach(el => { if (el !== thread && !el.children.length) el.remove() })
    }
    let changed = false
    for (const stored of history) {
      const liveEntry = state.liveTurns.get(stored.id)
      const turn = liveEntry && liveEntry.convId === current ? liveEntry.turn : stored
      let node = document.querySelector(`[data-agy-supplier-turn="${safeEscape(turn.id)}"][data-agy-supplier-conversation="${safeEscape(current)}"]`)
      if (!node) {
        node = renderTurn(turn, { convId: current })
        thread.appendChild(node)
        changed = true
      } else if (node.parentElement !== thread) {
        thread.appendChild(node)
        changed = true
      }
    }
    if (changed && isNearBottom()) scrollConversationToBottom()
    applyTrigger()
  }

  const EMPTY_LEXICAL_STATE = '{"root":{"children":[{"children":[],"direction":null,"format":"","indent":0,"type":"paragraph","version":1}],"direction":null,"format":"","indent":0,"type":"root","version":1}}'

  function sendDiag(data) {
    if (location?.protocol !== 'https:' && location?.protocol !== 'http:') return
    try { globalThis.__agySupplierBridge?.(JSON.stringify({ type: 'diag', data })) } catch {}
  }

  function clearEditor(editor) {
    let diagInfo = {}
    let clearedByLexical = false
    try {
      if (String(editor?.tagName || '').toUpperCase() === 'TEXTAREA') {
        editor.value = ''
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }))
        return
      }
      let ibCtx = null
      for (const anchor of [editor, findComposer(), ...candidateAnchors()]) {
        if (!anchor) continue
        ibCtx = fiberValue(anchor, v => v?.inputBoxRef && typeof v?.getLexicalEditor === 'function')
        if (ibCtx) break
      }
      const box = ibCtx?.inputBoxRef?.current
      const lex = editor?.__lexicalEditor || box?.lexicalRef?.current || ibCtx?.getLexicalEditor?.()
      diagInfo = {
        hasLex: Boolean(lex),
        hasUpdate: typeof lex?.update === 'function',
        hasParse: typeof lex?.parseEditorState === 'function',
      }
      if (lex && typeof lex.parseEditorState === 'function' && typeof lex.setEditorState === 'function') {
        lex.setEditorState(lex.parseEditorState(EMPTY_LEXICAL_STATE))
        clearedByLexical = true
      } else if (lex && typeof lex.update === 'function') {
        lex.update(() => {
          const st = lex._pendingEditorState || lex.getEditorState?.()
          const root = st?._nodeMap?.get?.('root')
          if (typeof root?.clear === 'function') {
            root.clear()
            root.select?.(0, 0)
            clearedByLexical = true
          }
        }, { discrete: true })
        if (typeof lex.dispatchCommand === 'function' && lex._commands?.keys) {
          for (const cmd of lex._commands.keys()) {
            if (cmd?.type === 'CLEAR_EDITOR_COMMAND') {
              lex.dispatchCommand(cmd, undefined)
              break
            }
          }
        }
      }
      if (!clearedByLexical || (editor.innerText || '').trim()) {
        editor.focus?.()
        const sel = typeof window !== 'undefined' ? window.getSelection?.() : null
        if (sel && typeof document.createRange === 'function') {
          const range = document.createRange()
          range.selectNodeContents(editor)
          sel.removeAllRanges()
          sel.addRange(range)
        }
        if (typeof document.execCommand === 'function') {
          document.execCommand('selectAll', false)
          document.execCommand('delete', false)
        }
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }))
        if ((editor.innerText || '').trim()) editor.textContent = ''
      }
      diagInfo.clearedByLexical = clearedByLexical
      diagInfo.afterLen = (editor.innerText || '').trim().length
    } catch (err) {
      diagInfo.err = String(err?.message || err)
      editor.textContent = ''
    }
    sendDiag({ kind: 'clearEditor', ...diagInfo })
  }

  function buildSteerListElement(steers) {
    if (!Array.isArray(steers) || !steers.length) return null
    const steersEl = document.createElement('div')
    steersEl.className = 'agy-supplier-steers'
    for (const st of steers) {
      const pill = document.createElement('div')
      pill.className = 'agy-supplier-steer-pill'
      const stTag = document.createElement('span')
      stTag.className = 'agy-supplier-steer-tag'
      stTag.textContent = st.status === 'applied'
        ? 'Ara yönlendirme · Aktif ajana işlendi'
        : 'Ara yönlendirme · Aktif ajana iletildi (adım bitince işlenecek)'
      const stText = document.createElement('span')
      stText.textContent = String(st.prompt || '[Görsel]')
      pill.append(stTag, stText)
      steersEl.appendChild(pill)
    }
    return steersEl
  }

  function syncTurnSteersDom(targetId, steers) {
    const turnEl = document.querySelector(`[data-agy-supplier-turn="${safeEscape(targetId)}"]`)
    if (!turnEl) return
    const assistant = turnEl.querySelector('.agy-supplier-assistant')
    const body = turnEl.querySelector('.agy-supplier-body')
    turnEl.querySelector('.agy-supplier-steers')?.remove()
    const next = buildSteerListElement(steers)
    if (next && assistant) {
      if (body && body.parentElement === assistant) assistant.insertBefore(next, body)
      else assistant.appendChild(next)
    }
  }

  async function collectContext(prompt) {
    const native = await nativeDialogMessages()
    const validTurns = readHistory()
      .filter(t => !t.pending && (String(t.answer || '').trim() || (Array.isArray(t.tools) && t.tools.length)))
      .slice(-20)

    const buckets = new Map()
    const tailTurns = []
    for (const turn of validTurns) {
      if (typeof turn.nativeCountAtSend === 'number' && turn.nativeCountAtSend >= 0 && turn.nativeCountAtSend <= native.length) {
        const idx = turn.nativeCountAtSend
        if (!buckets.has(idx)) buckets.set(idx, [])
        buckets.get(idx).push(turn)
      } else {
        tailTurns.push(turn)
      }
    }

    const pushTurnTo = (target, t) => {
      const steerNotes = Array.isArray(t.steers) && t.steers.length
        ? `\n\n[Ara Yönlendirmeler]\n${t.steers.map(s => `- ${s.prompt || '[Görsel]'}`).join('\n')}`
        : ''
      const uText = `${t.prompt || '[Görsel]'}${steerNotes}`
      let aText = String(t.answer || '').trim()
      if (!aText && Array.isArray(t.tools) && t.tools.length) {
        aText = `[Önceki tur yarıda kaldı${t.error ? `: ${t.error}` : ''}]\nÇalıştırılan araçlar:\n${formatToolResumeSummary(t.tools)}`
      }
      if (uText && aText) {
        target.push({ role: 'user', content: uText })
        target.push({ role: 'assistant', content: aText })
      }
    }

    const interleaved = []
    for (let i = 0; i <= native.length; i++) {
      if (buckets.has(i)) {
        for (const t of buckets.get(i)) pushTurnTo(interleaved, t)
      }
      if (i < native.length) interleaved.push(native[i])
    }
    for (const t of tailTurns) pushTurnTo(interleaved, t)
    interleaved.push({ role: 'user', content: prompt })

    const budget = 120000
    let total = 0
    const trimmed = []
    for (let i = interleaved.length - 1; i >= 0; i--) {
      const message = interleaved[i]
      const content = String(message.content || '').trim()
      if (!content) continue
      const remaining = budget - total
      if (remaining <= 0) break
      trimmed.unshift({
        role: message.role === 'assistant' ? 'assistant' : 'user',
        content: content.length > remaining ? content.slice(-remaining) : content,
      })
      total += Math.min(content.length, remaining)
    }
    while (trimmed.length > 1 && trimmed[0].role === 'assistant') {
      trimmed.shift()
    }
    const merged = []
    for (const msg of trimmed) {
      const prev = merged[merged.length - 1]
      if (prev && prev.role === msg.role) prev.content = `${prev.content}\n\n${msg.content}`
      else merged.push({ ...msg })
    }
    return merged
  }

  function flushLiveTurn(requestId) {
    const live = state.liveTurns.get(requestId)
    if (!live) return
    const key = historyKeyFor(live.convId)
    const history = readHistory(key)
    const idx = history.findIndex(t => t.id === requestId)
    if (idx >= 0) {
      history[idx] = { ...history[idx], ...live.turn }
      writeHistory(history, key)
    }
    live.lastWrite = Date.now()
  }

  function clearRequestTimers(requestId) {
    const st = state.stopTimers.get(requestId)
    if (st) { clearTimeout(st); state.stopTimers.delete(requestId) }
    const wd = state.watchdogs.get(requestId)
    if (wd) { clearTimeout(wd); state.watchdogs.delete(requestId) }
  }

  function touchWatchdog(requestId, convId) {
    const existing = state.watchdogs.get(requestId)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      state.watchdogs.delete(requestId)
      if (!state.pending.has(requestId)) return
      try { globalThis.__agySupplierBridge?.(JSON.stringify({ type: 'abort', requestId })) } catch {}
      hostApi.error(requestId, 'Sağlayıcı yanıtı uzun süre hareketsiz kaldı, otomatik durduruldu', convId)
    }, 300_000)
    timer.unref?.()
    state.watchdogs.set(requestId, timer)
  }

  function updateTurn(id, patch, convId) {
    const targetConvId = convId || state.requestConversations.get(id) || conversationId()
    const key = historyKeyFor(targetConvId)
    const history = readHistory(key)
    const turn = history.find(t => t.id === id)
    if (!turn) return
    const live = state.liveTurns.get(id)
    if (live && live.convId === targetConvId) {
      if (live?.turn?.trace && !('trace' in patch)) turn.trace = live.turn.trace
      if (live?.turn?.answer && !('answer' in patch)) turn.answer = live.turn.answer
      if (Array.isArray(live?.turn?.tools) && !('tools' in patch)) turn.tools = live.turn.tools
    }
    Object.assign(turn, patch)
    writeHistory(history, key)

    if (targetConvId !== conversationId()) return
    const el = document.querySelector(`[data-agy-supplier-turn="${safeEscape(id)}"]`)
    const wasNearBottom = isNearBottom()
    if (el) {
      const oldDetails = el.querySelector('.agy-supplier-thinking')
      const wasOpen = Boolean(oldDetails && (oldDetails.open || oldDetails.hasAttribute('open')))
      const oldTraceScroll = oldDetails?.querySelector('.trace')?.scrollTop || 0
      const oldTools = el.querySelector('.agy-supplier-tools')
      const wasToolsOpen = Boolean(oldTools && (oldTools.open || oldTools.hasAttribute('open')))
      const replacement = renderTurn(turn, { convId: targetConvId })
      if (wasOpen) {
        const newDetails = replacement.querySelector('.agy-supplier-thinking')
        if (newDetails) {
          newDetails.open = true
          newDetails.setAttribute('open', '')
          const newTrace = newDetails.querySelector('.trace')
          if (newTrace) newTrace.scrollTop = oldTraceScroll
        }
      }
      if (wasToolsOpen) {
        const newTools = replacement.querySelector('.agy-supplier-tools')
        if (newTools) {
          newTools.open = true
          newTools.setAttribute('open', '')
        }
      }
      el.replaceWith(replacement)
    } else {
      findThread()?.appendChild(renderTurn(turn, { convId: targetConvId }))
    }
    if (wasNearBottom) scrollConversationToBottom()
  }

  function fileUriToLocalPath(uri) {
    try {
      const normalized = normalizeFileUri(uri)
      if (!normalized.startsWith('file://')) return normalized
      let p = decodeURIComponent(new URL(normalized).pathname || '')
      if (/^\/[a-zA-Z]:/.test(p)) p = p.slice(1).replace(/\//g, '\\')
      return p
    } catch {
      return uri
    }
  }
  function decodeMentionTarget(rawB64) {
    if (!rawB64 || typeof atob !== 'function') return ''
    try {
      const bin = atob(String(rawB64))
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      const text = typeof TextDecoder === 'function' ? new TextDecoder('utf-8', { fatal: false }).decode(bytes) : bin
      const fileMatch = text.match(/file:\/\/\/[^\x00-\x1f\x7f"'<>\\]+/i)
      if (fileMatch) return fileUriToLocalPath(fileMatch[0])
      const urlMatch = text.match(/https?:\/\/[^\x00-\x1f\x7f"'<>\\]+/i)
      if (urlMatch) return urlMatch[0]
    } catch {}
    return ''
  }
  function extractMentionRefs(editor) {
    const refs = []
    const seen = new Set()
    const addRef = (label, target) => {
      const cleanLabel = String(label || '').trim()
      const cleanTarget = String(target || '').trim()
      if (!cleanTarget && !cleanLabel) return
      const key = `${cleanLabel}|${cleanTarget}`
      if (seen.has(key)) return
      seen.add(key)
      refs.push({ label: cleanLabel, path: cleanTarget })
    }
    try {
      const lex = editor?.__lexicalEditor
      const json = lex?.getEditorState?.()?.toJSON?.()
      if (json?.root) {
        const stack = [json.root]
        let steps = 0
        while (stack.length && steps < 1000) {
          steps++
          const node = stack.pop()
          if (!node || typeof node !== 'object') continue
          if (node.type === 'contextScopeItemMention' || node.type === 'beautifulMention') {
            const target = decodeMentionTarget(node.data?.data)
            if (target) addRef(node.value || '@dosya', target)
          }
          if (Array.isArray(node.children)) {
            for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i])
          }
        }
      }
    } catch {}
    try {
      for (const el of editor?.querySelectorAll?.('[data-mention], [data-lexical-decorator]') || []) {
        const title = el.getAttribute?.('title') || el.getAttribute?.('data-uri') || el.getAttribute?.('data-path') || ''
        if (title && (title.startsWith('file://') || /^[a-zA-Z]:[\\/]|^\//.test(title))) {
          addRef((el.textContent || '').trim(), fileUriToLocalPath(title))
        }
      }
    } catch {}
    return refs
  }

  async function blobUrlToDataUrl(url) {
    if (typeof fetch !== 'function' || typeof FileReader !== 'function') return ''
    try {
      const res = await fetch(url)
      if (!res.ok) return ''
      const blob = await res.blob()
      if (!blob || blob.size <= 0 || blob.size > MAX_ATTACH_IMAGE_BYTES) return ''
      if (!/^image\/(?:png|jpeg|jpg|webp|gif)$/i.test(blob.type || '')) return ''
      return await new Promise(resolve => {
        const reader = new FileReader()
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
        reader.onerror = () => resolve('')
        reader.readAsDataURL(blob)
      })
    } catch { return '' }
  }

  function nativeInputBox(composer) {
    const fromFiber = fiberValue(composer || findComposer(), v => v?.inputBoxRef?.current)?.inputBoxRef?.current
    if (fromFiber) return fromFiber
    try { return globalThis.__agyNativeAdapter?.findComposer?.(composer)?.box || null } catch { return null }
  }

  function clearComposerAttachments(composer) {
    try {
      const box = nativeInputBox(composer)
      if (typeof box?.setMediaAttachments === 'function') box.setMediaAttachments([])
    } catch {}
  }

  function bytesToBase64(val) {
    if (typeof val === 'string') return val.trim()
    if (!val) return ''
    let bytes = null
    if (val instanceof Uint8Array) bytes = val
    else if (ArrayBuffer.isView(val)) bytes = new Uint8Array(val.buffer, val.byteOffset, val.byteLength)
    else if (val instanceof ArrayBuffer || Object.prototype.toString.call(val) === '[object ArrayBuffer]') bytes = new Uint8Array(val)
    if (!bytes || !bytes.length) return ''
    if (typeof btoa === 'function') {
      const chunks = []
      for (let i = 0; i < bytes.length; i += 0x8000) {
        chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)))
      }
      try { return btoa(chunks.join('')) } catch { return '' }
    }
    if (typeof Buffer === 'function') {
      try { return Buffer.from(bytes).toString('base64') } catch { return '' }
    }
    return ''
  }

  const IMAGE_FILE_EXT_RE = /\.(?:png|jpe?g|webp|gif)(?:[?#].*)?$/i

  async function extractNativeMediaItems(nativeMedia, images, imageUris = [], { allowBlob = true } = {}) {
    if (imageUris && !Array.isArray(imageUris)) {
      allowBlob = imageUris.allowBlob ?? true
      imageUris = []
    }
    let hasUnsupported = false
    if (!Array.isArray(nativeMedia) || !nativeMedia.length) return hasUnsupported
    const totalCount = () => images.length + imageUris.length
    const pushUri = uri => {
      if (totalCount() < MAX_ATTACH_IMAGES && uri && !imageUris.includes(uri)) {
        imageUris.push(uri)
        return true
      }
      return false
    }
    for (const item of nativeMedia) {
      if (!item || typeof item !== 'object') { hasUnsupported = true; continue }
      const mime = String(item.mimeType || item.inlineData?.mimeType || '').toLowerCase()
      const rawPayload = (item.payload?.case === 'inlineData' ? item.payload.value : null)
        ?? item.inlineData?.data
        ?? item.base64
        ?? item.data
        ?? item.thumbnail
      const b64OrUrl = bytesToBase64(rawPayload)
      const directUrl = b64OrUrl.startsWith('data:')
        ? b64OrUrl
        : String(item.dataUrl || item.url || item.uri || '').trim()
      if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i.test(directUrl)) {
        const norm = directUrl.replace(/^data:image\/jpg;base64,/i, 'data:image/jpeg;base64,')
        if (totalCount() < MAX_ATTACH_IMAGES && norm.length <= 5_600_000) images.push(norm)
        else hasUnsupported = true
      } else if (/^image\/(?:png|jpeg|jpg|webp|gif)$/.test(mime) && b64OrUrl) {
        const normMime = mime === 'image/jpg' ? 'image/jpeg' : mime
        const dataUrl = `data:${normMime};base64,${b64OrUrl}`
        if (totalCount() < MAX_ATTACH_IMAGES && dataUrl.length <= 5_600_000) images.push(dataUrl)
        else hasUnsupported = true
      } else if (allowBlob && directUrl.startsWith('blob:')) {
        const dataUrl = totalCount() < MAX_ATTACH_IMAGES ? await blobUrlToDataUrl(directUrl) : ''
        if (dataUrl) images.push(dataUrl.replace(/^data:image\/jpg;base64,/i, 'data:image/jpeg;base64,'))
        else hasUnsupported = true
      } else if (/^file:\/\//i.test(directUrl) && (IMAGE_FILE_EXT_RE.test(directUrl) || /^image\//.test(mime))) {
        if (!pushUri(directUrl)) hasUnsupported = true
      } else {
        hasUnsupported = true
      }
    }
    return hasUnsupported
  }

  async function extractComposerAttachments(composer) {
    if (!composer) return { images: [], imageUris: [], hasUnsupported: false }
    const images = []
    const imageUris = []
    let hasUnsupported = false
    let nativeCount = 0
    try {
      const nativeMedia = nativeInputBox(composer)?.getMediaAttachments?.()
      if (Array.isArray(nativeMedia) && nativeMedia.length) {
        nativeCount = nativeMedia.length
        hasUnsupported = await extractNativeMediaItems(nativeMedia, images, imageUris, { allowBlob: true })
        if (images.length || imageUris.length || hasUnsupported) return { images, imageUris, hasUnsupported }
      }
    } catch {}
    const imgNodes = [...composer.querySelectorAll('img')]
      .filter(img => !img.closest?.('[data-agy-ext-root], [data-agy-powertools-root]'))
    for (const img of imgNodes) {
      const w = Number(img.width || 0)
      const h = Number(img.height || 0)
      if (w > 0 && w < 24 && h > 0 && h < 24) continue
      const src = String(img.getAttribute('src') || '').trim()
      if (!src) continue
      if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i.test(src)) {
        const normalizedSrc = src.replace(/^data:image\/jpg;base64,/i, 'data:image/jpeg;base64,')
        if ((images.length + imageUris.length) < MAX_ATTACH_IMAGES && normalizedSrc.length <= 5_600_000) images.push(normalizedSrc)
        else hasUnsupported = true
      } else if (src.startsWith('blob:')) {
        const dataUrl = (images.length + imageUris.length) < MAX_ATTACH_IMAGES ? await blobUrlToDataUrl(src) : ''
        if (dataUrl) images.push(dataUrl.replace(/^data:image\/jpg;base64,/i, 'data:image/jpeg;base64,'))
        else hasUnsupported = true
      } else if (/^file:\/\//i.test(src) && IMAGE_FILE_EXT_RE.test(src)) {
        if ((images.length + imageUris.length) < MAX_ATTACH_IMAGES && !imageUris.includes(src)) imageUris.push(src)
        else hasUnsupported = true
      } else {
        hasUnsupported = true
      }
    }
    if (nativeCount === 0) {
      const chipNodes = [...composer.querySelectorAll('[data-testid*="attachment"], [data-testid*="file-chip"]')]
        .filter(node => !node.closest?.('[data-agy-ext-root], [data-agy-powertools-root]'))
      for (const chip of chipNodes) {
        const insideImg = chip.querySelector?.('img')
        if (!insideImg) hasUnsupported = true
      }
    }
    return { images, imageUris, hasUnsupported }
  }

  async function dispatchPrompt(prompt, selected, reasoning, { clearFromComposer = false, mentions = [], composer: explicitComposer = null, images: presetImages = null, imageUris: presetImageUris = null, isSteerFallback = false } = {}) {
    ensureSendGuard()
    const composer = explicitComposer || findComposer()
    const extracted = Array.isArray(presetImages) || Array.isArray(presetImageUris)
      ? { images: Array.isArray(presetImages) ? presetImages : [], imageUris: Array.isArray(presetImageUris) ? presetImageUris : [], hasUnsupported: false }
      : (clearFromComposer ? await extractComposerAttachments(composer) : { images: [], imageUris: [], hasUnsupported: false })
    const images = extracted.images
    const imageUris = extracted.imageUris || []
    const totalImages = images.length + imageUris.length
    if ((!prompt && !totalImages) || !selected) return
    if (state.creating) return

    const activeMentions = Array.isArray(mentions) && mentions.length
      ? mentions
      : (clearFromComposer ? extractMentionRefs(findEditor(composer)) : [])
    const currentConv = conversationId()
    const activeReqId = (!isSteerFallback && hasConversationView()) ? activePendingForConversation(currentConv) : ''
    if (activeReqId) {
      const steerId = uid()
      const mentionNote = activeMentions.length
        ? `\n\n[Eklenen @ Referansları]\n${activeMentions.map(m => `- ${m.label || '@ref'}: ${m.path}`).join('\n')}`
        : ''
      const steerPrompt = `${prompt}${mentionNote}`
      if (clearFromComposer) {
        const ed = findEditor(composer) || findEditor()
        if (ed) clearEditor(ed)
        if (totalImages) clearComposerAttachments(composer)
      }
      state.pendingSteers.set(steerId, {
        targetId: activeReqId,
        convId: currentConv,
        prompt,
        images,
        imageUris,
        mentions: activeMentions,
        selected,
        reasoning,
      })
      const steerEntry = { id: steerId, prompt: prompt || '[Görsel]', at: Date.now(), status: 'queued' }
      const live = state.liveTurns.get(activeReqId)
      if (live) {
        live.turn.steers = [...(Array.isArray(live.turn.steers) ? live.turn.steers : []), steerEntry]
      }
      const hist = readHistory(historyKeyFor(currentConv))
      const t = hist.find(item => item.id === activeReqId)
      if (t) {
        t.steers = [...(Array.isArray(t.steers) ? t.steers : []), steerEntry]
        writeHistory(hist, historyKeyFor(currentConv))
      }
      const turnSteers = live?.turn?.steers || t?.steers || []
      syncTurnSteersDom(activeReqId, turnSteers)
      scrollConversationToBottom()
      touchWatchdog(activeReqId, currentConv)
      showLandingStatus(
        extracted.hasUnsupported
          ? 'Ara mesaj aktif ajana iletildi (not: bazı ekler doğrudan sağlayıcıya iletilemiyor).'
          : 'Ara mesaj aktif ajana iletildi — mevcut adım bitince kaldığı yerden devam edecek.',
        false,
        { timeoutMs: 3500 },
      )
      if (ensureBindings()) {
        try {
          globalThis.__agySupplierBridge(JSON.stringify({
            type: 'steer',
            requestId: steerId,
            targetRequestId: activeReqId,
            conversationId: currentConv,
            prompt: steerPrompt,
            ...(images.length ? { images } : {}),
            ...(imageUris.length ? { imageUris } : {}),
          }))
        } catch {}
      }
      return
    }

    if (state.pending.size >= 2) {
      showLandingStatus('Devam eden birden fazla sağlayıcı isteği var; lütfen birinin bitmesini bekleyin veya durdurun.', true, { timeoutMs: 4000 })
      return
    }

    const hasAttachment = extracted.hasUnsupported
    if (hasAttachment) {
      showLandingStatus('Not: Bazı ekler doğrudan sağlayıcıya iletilemiyor; yalnızca metin ve desteklenen görseller gönderilir.', false, { timeoutMs: 4000 })
    }

    const landing = !hasConversationView()
    if (landing && !canCreateConversation()) {
      showLandingStatus('Bu sayfada otomatik yeni sohbet açılamıyor; lütfen soldan Yeni Sohbet açıp tekrar deneyin.', true)
      return
    }
    state.creating = true
    let targetConvId = conversationId()
    try {
      if (landing) {
        showLandingStatus('Yeni sağlayıcı oturumu oluşturuluyor…', false, { timeoutMs: 0 })
        try {
          await createLandingConversation(prompt || '[Görsel]', selected.ref)
          showLandingStatus('Yeni oturuma geçildi, sağlayıcıya istek gönderiliyor…', false, { timeoutMs: 3000 })
        } catch (error) {
          showLandingStatus(`Oturum oluşturulamadı: ${error?.message || error}`, true)
          return
        }
      }
      if (clearFromComposer) {
        const ed = findEditor(composer) || findEditor()
        if (ed) {
          clearEditor(ed)
          setTimeout(() => {
            const retryEd = findEditor(composer) || findEditor()
            if (retryEd && readEditorText(retryEd).trim() && readEditorText(retryEd).trim() === prompt.trim()) clearEditor(retryEd)
          }, 50)
        }
        if (totalImages) clearComposerAttachments(composer)
      }
      targetConvId = conversationId()
      if (landing) {
        const previous = readHistory('agySupplierHistory:/')
        if (previous.length) writeHistory(previous, historyKeyFor(targetConvId))
        try {
          localStorage.removeItem('agySupplierHistory:/')
          localStorage.removeItem('agySupplierSelection:/')
          localStorage.setItem(selectionKeyFor(targetConvId), selected.ref)
          localStorage.setItem(LAST_SELECTION_KEY, selected.ref)
        } catch {}
        state.lastConversationId = targetConvId
        state.selected = modelByRef(selected.ref) || selected
        state.reasoning = reasoning
        syncSelectionToBridge(targetConvId, selected.ref)
        applyTrigger()
        refreshMenu(true)
      }
    } finally {
      state.creating = false
    }

    const nativeSnapshot = await nativeDialogMessages()
    const key = historyKeyFor(targetConvId)
    const history = readHistory(key)
    const detectedCwd = detectWorkspaceUri(targetConvId)
    const resolvedProjectId = resolveProjectIdForConversation(targetConvId, detectedCwd)
    const svc = nativeService(composer)
    if (!landing && !isLandingRoute(targetConvId) && typeof svc?.updateConversationAnnotations === 'function') {
      const isFirstTurn = nativeSnapshot.length === 0 && history.length === 0
      const store = findReduxStore()
      const sum = store?.getState?.()?.trajectorySummaries?.summaries?.[targetConvId]
      const missingMetaProject = Boolean(resolvedProjectId && !sum?.trajectoryMetadata?.projectId)
      const title = isFirstTurn ? String(prompt || '').replace(/\s+/g, ' ').trim().slice(0, 60) : ''
      if (title || missingMetaProject) {
        try {
          void svc.updateConversationAnnotations([targetConvId], {
            ...(title ? { title } : {}),
            ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
          }, true)
        } catch {}
      }
    }
    const id = uid()
    const now = Date.now()
    const turn = {
      id,
      prompt,
      ...(images.length ? { images, imageCount: images.length } : {}),
      ...(!images.length && imageUris.length ? { imageCount: imageUris.length } : {}),
      label: selected.label,
      ref: selected.ref,
      effort: reasoning,
      trace: '',
      answer: '',
      at: now,
      nativeCountAtSend: nativeSnapshot.length,
      pending: true,
    }
    history.push(turn)
    writeHistory(history, key)

    state.scrollLockedByUser = false
    state.pending.add(id)
    state.requestConversations.set(id, targetConvId)
    state.liveTurns.set(id, { convId: targetConvId, turn: { ...turn }, startedAt: now, thinkStartAt: 0, lastWrite: now })
    touchWatchdog(id, targetConvId)
    renderTurn(turn, { live: true, convId: targetConvId })
    syncComposerGenerating()
    if (!landing && !hasAttachment) clearLandingStatus()

    if (!ensureBindings()) {
      state.pending.delete(id)
      state.requestConversations.delete(id)
      state.liveTurns.delete(id)
      clearRequestTimers(id)
      syncComposerGenerating()
      updateTurn(id, { pending: false, answer: '', error: 'Sağlayıcı köprüsü bağlı değil; sidecar enjeksiyonunun tamamlanması için Antigravity\'yi yeniden başlatın.' }, targetConvId)
      return
    }
    const mentionNote = activeMentions.length
      ? `\n\n[Eklenen @ Referansları]\n${activeMentions.map(m => `- ${m.label || '@ref'}: ${m.path}`).join('\n')}`
      : ''
    const contextMessages = await collectContext(`${prompt}${mentionNote}`)
    if (totalImages && !prompt && !mentionNote) {
      contextMessages.push({ role: 'user', content: '', ...(images.length ? { images } : {}) })
    } else if (images.length && contextMessages.length) {
      contextMessages[contextMessages.length - 1] = { ...contextMessages[contextMessages.length - 1], images }
    }
    const payload = {
      type: 'complete',
      requestId: id,
      conversationId: targetConvId,
      ...(detectedCwd ? { cwd: detectedCwd } : {}),
      ref: selected.ref,
      reasoning,
      toolsMode: state.mixConfig?.chatToolsMode || 'web_readonly',
      messages: contextMessages,
      ...(images.length ? { images } : {}),
      ...(imageUris.length ? { imageUris } : {}),
      system: 'You are a helpful assistant answering inside the Antigravity chat box through a custom supplier model. Be concise, accurate, and format code in Markdown fenced blocks.',
    }
    try {
      globalThis.__agySupplierBridge(JSON.stringify(payload))
    } catch (error) {
      state.pending.delete(id)
      state.requestConversations.delete(id)
      state.liveTurns.delete(id)
      clearRequestTimers(id)
      syncComposerGenerating()
      updateTurn(id, { pending: false, error: `Sağlayıcı köprüsü çağrılamadı: ${error?.message || error}` }, targetConvId)
    }
  }

  function formatToolResumeSummary(tools) {
    if (!Array.isArray(tools) || !tools.length) return ''
    return tools.slice(-40).map(item => {
      const argHint = item?.args?.query || item?.args?.url || item?.args?.path || item?.args?.pattern || item?.args?.command || ''
      return `- ${item.name}${argHint ? `(${String(argHint).slice(0, 60)})` : ''} -> ${item.summary || item.status || 'done'}`
    }).join('\n')
  }

  async function resumeTurn(id) {
    if (!id || state.creating || state.pending.has(id)) return
    if (state.pending.size >= 2) {
      showLandingStatus('Devam eden birden fazla sağlayıcı isteği var; lütfen birinin bitmesini bekleyin veya durdurun.', true, { timeoutMs: 4000 })
      return
    }
    const targetConvId = conversationId()
    const key = historyKeyFor(targetConvId)
    const history = readHistory(key)
    const turn = history.find(item => item.id === id)
    if (!turn) return
    const model = modelByRef(turn.ref) || state.selected || { ref: turn.ref, label: turn.label }
    const effort = turn.effort ?? state.reasoning ?? ''
    if (!model?.ref) return

    const now = Date.now()
    state.scrollLockedByUser = false
    turn.pending = true
    turn.error = null
    turn.stopped = false
    if (Array.isArray(turn.tools)) {
      turn.tools = turn.tools.map(t => (t?.status === 'running' ? { ...t, status: 'error', summary: t.summary || 'kesildi' } : t))
    }
    writeHistory(history, key)

    state.pending.add(id)
    state.requestConversations.set(id, targetConvId)
    state.liveTurns.set(id, { convId: targetConvId, turn: { ...turn }, startedAt: now, thinkStartAt: 0, lastWrite: now })
    touchWatchdog(id, targetConvId)

    const existingEl = document.querySelector(`[data-agy-supplier-turn="${safeEscape(id)}"][data-agy-supplier-conversation="${safeEscape(targetConvId)}"]`)
    if (existingEl) {
      existingEl.replaceWith(renderTurn(turn, { live: false, convId: targetConvId }))
      scrollConversationToBottom()
    } else {
      syncTurns()
    }
    syncComposerGenerating()

    if (!ensureBindings()) {
      state.pending.delete(id)
      state.requestConversations.delete(id)
      state.liveTurns.delete(id)
      clearRequestTimers(id)
      syncComposerGenerating()
      updateTurn(id, { pending: false, error: 'Sağlayıcı köprüsü bağlı değil; sidecar enjeksiyonunun tamamlanması için Antigravity\'yi yeniden başlatın.' }, targetConvId)
      return
    }

    const detectedCwd = detectWorkspaceUri(targetConvId)
    const contextMessages = await collectContext(turn.prompt || '[Görsel]')
    const imgs = Array.isArray(turn.images) ? turn.images : []
    if (imgs.length && !turn.prompt) {
      contextMessages.push({ role: 'user', content: '', images: imgs })
    } else if (imgs.length && contextMessages.length) {
      contextMessages[contextMessages.length - 1] = { ...contextMessages[contextMessages.length - 1], images: imgs }
    }
    const payload = {
      type: 'complete',
      requestId: id,
      resumeTurnId: id,
      conversationId: targetConvId,
      ...(detectedCwd ? { cwd: detectedCwd } : {}),
      ref: model.ref,
      reasoning: effort,
      toolsMode: state.mixConfig?.chatToolsMode || 'web_readonly',
      partialAnswer: turn.answer || '',
      partialReasoning: turn.trace || '',
      resumeToolSummary: formatToolResumeSummary(turn.tools),
      messages: contextMessages,
      ...(imgs.length ? { images: imgs } : {}),
      system: 'You are a helpful assistant answering inside the Antigravity chat box through a custom supplier model. Be concise, accurate, and format code in Markdown fenced blocks.',
    }
    try {
      globalThis.__agySupplierBridge(JSON.stringify(payload))
    } catch (error) {
      state.pending.delete(id)
      state.requestConversations.delete(id)
      state.liveTurns.delete(id)
      clearRequestTimers(id)
      syncComposerGenerating()
      updateTurn(id, { pending: false, error: `Sağlayıcı köprüsü çağrılamadı: ${error?.message || error}` }, targetConvId)
    }
  }

  async function submitCustom(composer = null) {
    const activeComposer = composer || findComposer()
    const editor = findEditor(activeComposer)
    const selected = state.selected
    if (!editor || !selected) return
    const prompt = readEditorText(editor).trim()
    const hasNativeMedia = (() => { try { return (nativeInputBox(activeComposer)?.getMediaAttachments?.()?.length || 0) > 0 } catch { return false } })()
    const hasImg = hasNativeMedia || hasComposerDomImage(activeComposer)
    if (!prompt && !hasImg) return
    const mentions = extractMentionRefs(editor)
    await dispatchPrompt(prompt, selected, state.reasoning, { clearFromComposer: true, mentions, composer: activeComposer })
  }

  async function copyTextWithFallback(text) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
        return true
      }
    } catch {}
    try {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select?.()
      const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false
      ta.remove()
      return Boolean(ok)
    } catch {
      return false
    }
  }

  function flashButtonLabel(btn, okText, failText, originalText, ok) {
    btn.textContent = ok ? okText : failText
    setTimeout(() => { btn.textContent = originalText }, 1500)
  }

  const hostApi = {
    version: VERSION,
    setCatalog(catalog) {
      state.catalog = Array.isArray(catalog) ? catalog : []
      state.lastConversationId = conversationId()
      if (!state.selected) {
        state.selected = loadSelection()
        state.reasoning = loadReasoning(state.selected?.ref)
      } else {
        state.selected = modelByRef(state.selected.ref) || state.selected
      }
      reconcileStalePending(state.lastConversationId)
      requestHydrate(state.lastConversationId)
      refreshMenu(true)
      applyTrigger()
      ensureSendGuard()
      syncTurns()
      return { ok: true, models: allModels().length }
    },
    delta(requestId, text, convId) {
      const targetConvId = convId || state.requestConversations.get(requestId) || conversationId()
      let live = state.liveTurns.get(requestId)
      if (!live) {
        const stored = readHistory(historyKeyFor(targetConvId)).find(t => t.id === requestId)
        if (!stored) return false
        live = { convId: targetConvId, turn: { ...stored }, lastWrite: 0 }
        state.liveTurns.set(requestId, live)
      }
      if (live.thinkStartAt && !live.turn.thinkMs) {
        live.turn.thinkMs = Math.max(1, Date.now() - live.thinkStartAt)
      }
      live.turn.answer = `${live.turn.answer || ''}${text || ''}`
      touchWatchdog(requestId, targetConvId)
      if (Date.now() - live.lastWrite >= 400) flushLiveTurn(requestId)
      if (targetConvId === conversationId()) {
        const body = document.querySelector(`[data-agy-supplier-turn="${safeEscape(requestId)}"] .agy-supplier-body`)
        if (body) {
          const shouldScroll = isNearBottom()
          body.innerHTML = renderMarkdown(live.turn.answer)
          const caret = document.createElement('span')
          caret.className = 'agy-supplier-caret'
          body.appendChild(caret)
          if (shouldScroll) scrollConversationToBottom()
        }
      }
      return true
    },
    reasoning(requestId, text, convId) {
      if (!text) return false
      const targetConvId = convId || state.requestConversations.get(requestId) || conversationId()
      let live = state.liveTurns.get(requestId)
      if (!live) {
        const stored = readHistory(historyKeyFor(targetConvId)).find(t => t.id === requestId)
        if (!stored) return false
        live = { convId: targetConvId, turn: { ...stored }, lastWrite: 0 }
        state.liveTurns.set(requestId, live)
      }
      if (!live.thinkStartAt) live.thinkStartAt = Date.now()
      live.turn.trace = `${live.turn.trace || ''}${text}`
      touchWatchdog(requestId, targetConvId)
      if (Date.now() - live.lastWrite >= 400) flushLiveTurn(requestId)
      if (targetConvId === conversationId()) {
        const turnEl = document.querySelector(`[data-agy-supplier-turn="${safeEscape(requestId)}"]`)
        if (turnEl) {
          const shouldScroll = isNearBottom()
          const assistant = turnEl.querySelector('.agy-supplier-assistant')
          const body = turnEl.querySelector('.agy-supplier-body')
          let details = turnEl.querySelector('.agy-supplier-thinking')
          if (!details) {
            details = document.createElement('details')
            details.className = 'agy-supplier-thinking'
            const summary = document.createElement('summary')
            const sLabel = document.createElement('span')
            sLabel.className = 'agy-supplier-thinking-label'
            const copyTrace = document.createElement('button')
            copyTrace.type = 'button'
            copyTrace.className = 'agy-supplier-action'
            copyTrace.setAttribute('data-agy-supplier-copy-trace', requestId)
            copyTrace.textContent = 'Düşünceyi Kopyala'
            summary.append(sLabel, copyTrace)
            const trace = document.createElement('div')
            trace.className = 'trace'
            details.append(summary, trace)
            assistant?.insertBefore(details, body)
          }
          details.querySelector('.agy-supplier-thinking-label').textContent = `Düşünme Süreci · ${live.turn.trace.length} karakter`
          const traceEl = details.querySelector('.trace')
          traceEl.textContent = live.turn.trace
          if (body && !live.turn.answer) {
            body.textContent = 'Düşünüyor…'
            const caret = document.createElement('span')
            caret.className = 'agy-supplier-caret'
            body.appendChild(caret)
          }
          if (shouldScroll) scrollConversationToBottom()
        }
      }
      return true
    },
    toolEvent(requestId, ev, convId) {
      if (!ev || !ev.name) return false
      const targetConvId = convId || state.requestConversations.get(requestId) || conversationId()
      let live = state.liveTurns.get(requestId)
      if (!live) {
        const stored = readHistory(historyKeyFor(targetConvId)).find(t => t.id === requestId)
        if (!stored) return false
        live = { convId: targetConvId, turn: { ...stored }, lastWrite: 0 }
        state.liveTurns.set(requestId, live)
      }
      const list = Array.isArray(live.turn.tools) ? [...live.turn.tools] : []
      const idx = list.findIndex(item => item.id === ev.id)
      if (idx >= 0) list[idx] = { ...list[idx], ...ev }
      else list.push(ev)
      live.turn.tools = list
      touchWatchdog(requestId, targetConvId)
      if (Date.now() - live.lastWrite >= 400) flushLiveTurn(requestId)
      if (targetConvId === conversationId()) {
        const turnEl = document.querySelector(`[data-agy-supplier-turn="${safeEscape(requestId)}"]`)
        if (turnEl) {
          const shouldScroll = isNearBottom()
          const assistant = turnEl.querySelector('.agy-supplier-assistant')
          const body = turnEl.querySelector('.agy-supplier-body')
          let toolsEl = turnEl.querySelector('.agy-supplier-tools')
          if (!toolsEl) {
            toolsEl = document.createElement('details')
            toolsEl.className = 'agy-supplier-tools'
            toolsEl.append(document.createElement('summary'), Object.assign(document.createElement('div'), { className: 'agy-supplier-tools-list' }))
            assistant?.insertBefore(toolsEl, body)
          }
          const running = list.find(t => t.status === 'running')
          const uniqueNames = [...new Set(list.map(t => t.name))]
          const names = uniqueNames.slice(0, 5).join(', ') + (uniqueNames.length > 5 ? ` +${uniqueNames.length - 5}` : '')
          toolsEl.querySelector('summary').textContent = running
            ? `${running.name} çağrılıyor… (${list.length})`
            : `Araç Çağrısı · ${list.length} kez (${names})`
          const tList = toolsEl.querySelector('.agy-supplier-tools-list')
          tList.replaceChildren(...list.map(buildToolRowElement))
          if (body && !live.turn.answer && running) {
            body.textContent = `${running.name} çalıştırılıyor…`
            const caret = document.createElement('span')
            caret.className = 'agy-supplier-caret'
            body.appendChild(caret)
          }
          if (shouldScroll) scrollConversationToBottom()
        }
      }
      return true
    },
    heartbeat(requestId, convId, statusText = '') {
      if (!state.pending.has(requestId)) return false
      const targetConvId = convId || state.requestConversations.get(requestId) || conversationId()
      touchWatchdog(requestId, targetConvId)
      if (statusText && targetConvId === conversationId()) {
        const live = state.liveTurns.get(requestId)
        if (live && !live.turn.answer) {
          const body = document.querySelector(`[data-agy-supplier-turn="${safeEscape(requestId)}"] .agy-supplier-body`)
          if (body) {
            body.textContent = statusText
            const caret = document.createElement('span')
            caret.className = 'agy-supplier-caret'
            body.appendChild(caret)
          }
        }
      }
      return true
    },
    complete(requestId, text, convId, trace, meta = null) {
      const targetConvId = convId || state.requestConversations.get(requestId) || conversationId()
      const live = state.liveTurns.get(requestId)
      if (!state.pending.has(requestId) && !live) return false
      state.pending.delete(requestId)
      state.requestConversations.delete(requestId)
      clearRequestTimers(requestId)
      const now = Date.now()
      const storedAt = live?.startedAt || live?.turn?.at || readHistory(historyKeyFor(targetConvId)).find(t => t.id === requestId)?.at || now
      const patch = { answer: text || '', pending: false, error: null, stopped: false, durationMs: Math.max(0, now - storedAt) }
      if (trace) patch.trace = trace
      else if (live?.turn?.trace) patch.trace = live.turn.trace
      if (live?.turn?.thinkMs) patch.thinkMs = live.turn.thinkMs
      else if (live?.thinkStartAt) patch.thinkMs = Math.max(1, now - live.thinkStartAt)
      if (Array.isArray(live?.turn?.steers) && live.turn.steers.length) patch.steers = live.turn.steers
      if (meta?.usage) patch.usage = meta.usage
      if (Array.isArray(meta?.undoFiles) && meta.undoFiles.length) {
        patch.undoFiles = meta.undoFiles
        patch.reverted = false
      }
      updateTurn(requestId, patch, targetConvId)
      state.liveTurns.delete(requestId)
      syncComposerGenerating()
      return true
    },
    stopped(requestId, convId, meta = null) {
      const targetConvId = convId || state.requestConversations.get(requestId) || conversationId()
      const live = state.liveTurns.get(requestId)
      if (!state.pending.has(requestId) && !live) return false
      state.pending.delete(requestId)
      state.requestConversations.delete(requestId)
      clearRequestTimers(requestId)
      const now = Date.now()
      const storedAt = live?.startedAt || live?.turn?.at || readHistory(historyKeyFor(targetConvId)).find(t => t.id === requestId)?.at || now
      const patch = { pending: false, error: null, stopped: true, durationMs: Math.max(0, now - storedAt) }
      if (live?.turn?.answer) patch.answer = live.turn.answer
      if (live?.turn?.trace) patch.trace = live.turn.trace
      if (live?.turn?.thinkMs) patch.thinkMs = live.turn.thinkMs
      else if (live?.thinkStartAt) patch.thinkMs = Math.max(1, now - live.thinkStartAt)
      if (Array.isArray(live?.turn?.steers) && live.turn.steers.length) patch.steers = live.turn.steers
      if (meta?.usage) patch.usage = meta.usage
      if (Array.isArray(meta?.undoFiles) && meta.undoFiles.length) {
        patch.undoFiles = meta.undoFiles
        patch.reverted = false
      }
      updateTurn(requestId, patch, targetConvId)
      state.liveTurns.delete(requestId)
      syncComposerGenerating()
      return true
    },
    error(requestId, message, convId, meta = null) {
      const targetConvId = convId || state.requestConversations.get(requestId) || conversationId()
      const live = state.liveTurns.get(requestId)
      if (!state.pending.has(requestId) && !live) return false
      state.pending.delete(requestId)
      state.requestConversations.delete(requestId)
      clearRequestTimers(requestId)
      const now = Date.now()
      const storedAt = live?.startedAt || live?.turn?.at || readHistory(historyKeyFor(targetConvId)).find(t => t.id === requestId)?.at || now
      const patch = { pending: false, error: String(message || 'Sağlayıcı çağrısı başarısız'), stopped: false, durationMs: Math.max(0, now - storedAt) }
      if (live?.turn?.answer) patch.answer = live.turn.answer
      if (live?.turn?.trace) patch.trace = live.turn.trace
      if (live?.turn?.thinkMs) patch.thinkMs = live.turn.thinkMs
      if (Array.isArray(live?.turn?.steers) && live.turn.steers.length) patch.steers = live.turn.steers
      if (meta?.usage) patch.usage = meta.usage
      if (Array.isArray(meta?.undoFiles) && meta.undoFiles.length) {
        patch.undoFiles = meta.undoFiles
        patch.reverted = false
      }
      updateTurn(requestId, patch, targetConvId)
      state.liveTurns.delete(requestId)
      syncComposerGenerating()
      return true
    },
    reverted(requestId, convId, result) {
      const targetConvId = convId || conversationId()
      if (result?.ok) {
        updateTurn(requestId, { reverted: true, undoFiles: [] }, targetConvId)
        const count = (result.restored?.length || 0) + (result.removed?.length || 0)
        showLandingStatus(`${count} dosya tur öncesi haline geri alındı.`, false, { timeoutMs: 3500 })
      } else {
        const btn = document.querySelector(`[data-agy-supplier-revert="${safeEscape(requestId)}"]`)
        if (btn) {
          btn.disabled = false
          btn.textContent = 'Geri Alınamadı'
        }
        showLandingStatus(result?.error || 'Değişiklikler geri alınamadı.', true, { timeoutMs: 4500 })
      }
      return Boolean(result?.ok)
    },
    steerAck(steerId, convId, targetId) {
      const targetConvId = convId || state.requestConversations.get(targetId) || conversationId()
      touchWatchdog(targetId, targetConvId)
      return true
    },
    steerApplied(steerIds, convId, targetId) {
      const ids = new Set(Array.isArray(steerIds) ? steerIds : [steerIds])
      for (const sid of ids) state.pendingSteers.delete(sid)
      const targetConvId = convId || state.requestConversations.get(targetId) || conversationId()
      const live = state.liveTurns.get(targetId)
      if (live && Array.isArray(live.turn.steers)) {
        live.turn.steers = live.turn.steers.map(s => (ids.has(s.id) ? { ...s, status: 'applied' } : s))
      }
      const key = historyKeyFor(targetConvId)
      const hist = readHistory(key)
      const t = hist.find(item => item.id === targetId)
      if (t && Array.isArray(t.steers)) {
        t.steers = t.steers.map(s => (ids.has(s.id) ? { ...s, status: 'applied' } : s))
        writeHistory(hist, key)
        if (targetConvId === conversationId()) {
          syncTurnSteersDom(targetId, live?.turn?.steers || t.steers)
        }
      }
      touchWatchdog(targetId, targetConvId)
      return true
    },
    steerMissed(steerId, convId, targetId) {
      const pending = state.pendingSteers.get(steerId)
      state.pendingSteers.delete(steerId)
      const targetConvId = convId || pending?.convId || conversationId()
      const live = state.liveTurns.get(targetId)
      if (live && Array.isArray(live.turn.steers)) {
        live.turn.steers = live.turn.steers.filter(s => s.id !== steerId)
      }
      const key = historyKeyFor(targetConvId)
      const hist = readHistory(key)
      const t = hist.find(item => item.id === targetId)
      if (t && Array.isArray(t.steers)) {
        t.steers = t.steers.filter(s => s.id !== steerId)
        writeHistory(hist, key)
        if (targetConvId === conversationId()) {
          syncTurnSteersDom(targetId, live?.turn?.steers || t.steers)
        }
      }
      if (pending && targetConvId === conversationId()) {
        void dispatchPrompt(pending.prompt, pending.selected, pending.reasoning, {
          clearFromComposer: false,
          mentions: pending.mentions || [],
          images: pending.images || [],
          imageUris: pending.imageUris || [],
          isSteerFallback: true,
        })
      }
      return true
    },
    setMixConfig(cfg) {
      saveMixConfigLocal(cfg)
      applyTrigger()
      refreshMenu(true)
      return { ok: true, mixConfig: { ...state.mixConfig } }
    },
    hydrate(convId, record) {
      const targetConvId = String(convId || '').trim()
      if (!targetConvId || !record || typeof record !== 'object') return false
      state.hydratedConvs.add(targetConvId)
      const key = historyKeyFor(targetConvId)
      const localTurns = readHistory(key)
      const diskTurns = Array.isArray(record.turns) ? record.turns : []
      const byId = new Map()
      for (const t of diskTurns) {
        if (t?.id) byId.set(t.id, { ...t, pending: false })
      }
      let localOnly = false
      for (const t of localTurns) {
        if (!t?.id) continue
        const disk = byId.get(t.id)
        if (!disk) localOnly = true
        if (!disk || state.pending.has(t.id) || (t.answer || '').length > (disk.answer || '').length) {
          byId.set(t.id, t)
        }
      }
      const merged = [...byId.values()].sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0)).slice(-80)
      if (merged.length) {
        writeHistory(merged, key, { skipBridge: !localOnly })
      }
      if (record.selectionRef && !loadSelection(targetConvId)) {
        try { localStorage.setItem(selectionKeyFor(targetConvId), record.selectionRef) } catch {}
        if (targetConvId === conversationId() && !state.selected) {
          state.selected = modelByRef(record.selectionRef) || {
            ref: record.selectionRef,
            label: record.selectionRef.replace('::', ' / '),
            providerId: record.selectionRef.split('::')[0],
            model: record.selectionRef.split('::')[1],
          }
          state.reasoning = loadReasoning(state.selected?.ref)
        }
      }
      if (targetConvId === conversationId()) {
        reconcileStalePending(targetConvId)
        applyTrigger()
        refreshMenu(false)
        syncTurns()
      }
      return true
    },
    state() {
      return { version: VERSION, conversationId: conversationId(), selected: state.selected, reasoning: state.reasoning, pendingReasoning: state.pendingReasoning, mixConfig: { ...state.mixConfig }, models: allModels().length, pending: [...state.pending], bridgeReady: state.bridgeReady, creating: state.creating }
    },
    ping() { ensureBindings(); return true },
    dispose() {
      clearInterval(state.timer)
      if (state.landingTimer) { clearTimeout(state.landingTimer); state.landingTimer = null }
      if (state.domScanTimer) { clearTimeout(state.domScanTimer); state.domScanTimer = null }
      if (state.composerSyncTimer) { clearTimeout(state.composerSyncTimer); state.composerSyncTimer = null }
      for (const id of [...state.stopTimers.keys()]) clearRequestTimers(id)
      for (const timer of state.diskSyncTimers.values()) clearTimeout(timer)
      state.diskSyncTimers.clear()
      state.historyCache.clear()
      state.pendingSteers.clear()
      for (const observer of state.observers) observer.disconnect()
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('input', onInput, true)
      document.removeEventListener('scroll', onScroll, SCROLL_OPT)
      document.removeEventListener('wheel', onWheel, SCROLL_OPT)
      window.removeEventListener?.('keydown', onKeyDown, true)
      window.removeEventListener('click', onClick, true)
      if (activeSendGuard) {
        activeSendGuard.disposed = true
        if (wrappedSendService && wrappedSendService.sendUserCascadeMessage === activeSendGuard.wrapper) {
          try { wrappedSendService.sendUserCascadeMessage = activeSendGuard.prev } catch {}
        }
        activeSendGuard = null
        wrappedSendService = null
      }
      window.removeEventListener?.('popstate', onPopState)
      document.querySelectorAll('[data-agy-supplier-active]').forEach(el => {
        el.removeAttribute('data-agy-supplier-active')
        el.querySelectorAll('.agy-supplier-selected-label').forEach(lbl => lbl.remove())
        restoreTriggerAttributes(el)
      })
      document.querySelectorAll('[data-agy-supplier-mix-on]').forEach(el => {
        el.removeAttribute('data-agy-supplier-mix-on')
      })
      document.querySelectorAll('[data-agy-supplier-suppress-native-check]').forEach(el => {
        el.removeAttribute('data-agy-supplier-suppress-native-check')
      })
      document.querySelectorAll('[data-agy-supplier-hide-empty]').forEach(el => {
        el.removeAttribute('data-agy-supplier-hide-empty')
      })
      document.querySelectorAll('[data-agy-supplier-generating]').forEach(el => {
        el.removeAttribute('data-agy-supplier-generating')
      })
      document.querySelectorAll('[data-agy-supplier-override-send]').forEach(el => {
        el.removeAttribute('data-agy-supplier-override-send')
      })
      document.querySelectorAll('[data-agy-supplier-hidden-anchor]').forEach(el => {
        el.removeAttribute('data-agy-supplier-hidden-anchor')
      })
      document.querySelectorAll('[data-agy-supplier-has-floating]').forEach(el => {
        el.removeAttribute('data-agy-supplier-has-floating')
      })
      closeDiffDrawer()
      state.diffPayloads.clear()
      document.documentElement?.removeAttribute?.('data-agy-theme')
      document.querySelectorAll('[data-agy-supplier-menu],[data-agy-supplier-thread],[data-agy-supplier-turn],[data-agy-supplier-status],[data-agy-supplier-composer-stop],[data-agy-supplier-send],#agy-supplier-style').forEach(el => el.remove())
      delete globalThis.__agySupplier
      delete globalThis.__agySupplierHost
    },
  }

  function isNativeModelPanelSelection(target) {
    if (!target || target.closest?.('[data-agy-supplier-menu]')) return false
    if (target.closest?.('[data-testid="model-selector-effort-option"]')) return true
    const panel = target.closest?.('[data-testid="model-selector-panel"]')
    const radio = target.closest?.('[role="menuitemradio"]')
    if (radio && !radio.hasAttribute('data-agy-supplier-item') && (panel || document.querySelector('[data-testid="model-selector-panel"]'))) {
      return true
    }
    const item = target.closest?.('[role="menuitem"]')
    if (panel && item && !item.hasAttribute('data-agy-supplier-item')) return true
    return false
  }

  function isOpenListbox() {
    for (const lb of document.querySelectorAll('[role="listbox"]')) {
      if (lb.hidden || lb.style?.display === 'none' || lb.getAttribute?.('aria-hidden') === 'true') continue
      const style = typeof getComputedStyle === 'function' ? getComputedStyle(lb) : null
      if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) continue
      if (typeof lb.getBoundingClientRect === 'function') {
        const rect = lb.getBoundingClientRect()
        if (!rect || rect.width <= 0 || rect.height <= 0) continue
        const hasOptions = typeof lb.querySelector === 'function'
          ? Boolean(lb.querySelector('[role="option"], [role="menuitem"], li, button'))
          : false
        const hasContent = hasOptions || Boolean(lb.children?.length) || Boolean((lb.textContent || '').trim())
        if (!hasContent) continue
      }
      if (typeof lb.getClientRects === 'function') {
        if (lb.getClientRects().length > 0) return true
      } else {
        return true
      }
    }
    return false
  }

  function isInlineMessageEdit(target) {
    return Boolean(target?.closest?.(
      '[data-agy-ext-root], [data-powertools-edit], [data-agy-powertools-edit], [data-agy-inline-edit], .agy-inline-edit, [data-testid="user-input-step"]',
    ))
  }

  function isSendWithModEnterEnabled() {
    if (globalThis.__agySendWithModEnter === true) return true
    try {
      for (const key of ['sendWithModEnter', 'antigravity.sendWithModEnter']) {
        if (localStorage?.getItem?.(key) === 'true') return true
      }
    } catch {}
    return false
  }

  const SEND_GUARD_SYM = Symbol.for('agySupplierSendGuard')
  let wrappedSendService = null
  let activeSendGuard = null

  function extractCascadePrompt(payload) {
    const items = Array.isArray(payload?.items) ? payload.items : []
    const parts = []
    for (const item of items) {
      if (typeof item?.text === 'string' && item.text.trim()) parts.push(item.text)
      else if (typeof item?.item?.value === 'string' && item.item.value.trim()) parts.push(item.item.value)
    }
    return parts.join('\n').trim()
  }

  function ensureSendGuard() {
    const svc = nativeService()
    if (!svc || typeof svc.sendUserCascadeMessage !== 'function') return
    if (wrappedSendService === svc && activeSendGuard && svc.sendUserCascadeMessage?.[SEND_GUARD_SYM] === activeSendGuard) return

    if (activeSendGuard) activeSendGuard.disposed = true
    const prevSend = svc.sendUserCascadeMessage
    const guard = { disposed: false, prev: prevSend, wrapper: null }
    const wrapper = function (payload, ...args) {
      if (guard.disposed) return prevSend.call(this, payload, ...args)
      const hasPrompt = extractCascadePrompt(payload)
      const hasMedia = Array.isArray(payload?.media) && payload.media.length > 0
      const isSideOrCommit = Boolean(payload?.sideQuestion || payload?.isAutoCommit || payload?.trajectoryType === 22)
      if (state.selected && !state.creating && (hasPrompt || hasMedia) && !isSideOrCommit) {
        if (hasMedia) {
          const collected = []
          const collectedUris = []
          void extractNativeMediaItems(payload.media, collected, collectedUris, { allowBlob: true }).then(() => {
            void dispatchPrompt(hasPrompt, state.selected, state.reasoning, {
              clearFromComposer: true,
              ...(collected.length ? { images: collected } : {}),
              ...(collectedUris.length ? { imageUris: collectedUris } : {}),
            })
          })
        } else {
          void dispatchPrompt(hasPrompt, state.selected, state.reasoning, { clearFromComposer: true })
        }
        return Promise.resolve()
      }
      return prevSend.call(this, payload, ...args)
    }
    try { wrapper[SEND_GUARD_SYM] = guard } catch {}
    guard.wrapper = wrapper
    wrappedSendService = svc
    activeSendGuard = guard
    try { svc.sendUserCascadeMessage = wrapper } catch {}
  }

  const handledKeyEvents = new WeakSet()

  function onKeyDown(event) {
    if (handledKeyEvents.has(event)) return
    if ((event.key === 'Enter' || event.key === ' ') && isNativeModelPanelSelection(event.target)) {
      clearSupplierSelection()
      return
    }
    if (
      event.key === 'Escape'
      && !event.defaultPrevented
      && !event.isComposing
      && event.keyCode !== 229
      && document.querySelector('[data-agy-supplier-diff-drawer]')
    ) {
      handledKeyEvents.add(event)
      event.preventDefault()
      event.stopImmediatePropagation()
      closeDiffDrawer()
      return
    }
    if (
      event.key === 'Escape'
      && !event.defaultPrevented
      && !event.isComposing
      && event.keyCode !== 229
      && !isOpenListbox()
      && !isInlineMessageEdit(event.target)
      && !document.querySelector('[data-testid="model-selector-panel"], [role="dialog"], [role="menu"], [aria-modal="true"]')
    ) {
      const tag = String(event.target?.tagName || '').toUpperCase()
      const inOtherInput = (tag === 'INPUT' || tag === 'TEXTAREA') && !findComposer(event.target)?.contains(event.target)
      const inIdeWidget = Boolean(event.target?.closest?.('.monaco-editor, .xterm, .terminal-wrapper, [role="tooltip"], [data-sonner-toast]'))
      const activeId = (inOtherInput || inIdeWidget) ? '' : activePendingForConversation()
      if (activeId) {
        handledKeyEvents.add(event)
        event.preventDefault()
        event.stopImmediatePropagation()
        stopRequest(activeId)
        return
      }
    }
    if (event.key !== 'Enter') return
    if (event.shiftKey || event.altKey || event.isComposing || event.keyCode === 229 || event.key === 'Process') return
    if (isOpenListbox() || isInlineMessageEdit(event.target)) return
    if (isSendWithModEnterEnabled() && !(event.ctrlKey || event.metaKey)) return
    const comp = findComposer(event.target)
    if (!state.selected || !comp?.contains(event.target)) return
    if (!hasConversationView() && !canCreateConversation()) return
    handledKeyEvents.add(event)
    event.preventDefault()
    event.stopImmediatePropagation()
    void submitCustom(comp)
  }

  function onClick(event) {
    const diffClose = event.target.closest?.('[data-agy-supplier-diff-close]')
    if (diffClose) {
      event.preventDefault()
      event.stopImmediatePropagation()
      closeDiffDrawer()
      return
    }
    const diffOpenTab = event.target.closest?.('[data-agy-supplier-diff-open]')
    if (diffOpenTab) {
      event.preventDefault()
      event.stopImmediatePropagation()
      const id = diffOpenTab.getAttribute('data-agy-supplier-diff-open')
      const payload = state.diffPayloads.get(String(id || ''))
      if (payload?.absPath) void openFileInNativeTab(payload.absPath)
      return
    }
    const diffTrigger = event.target.closest?.('[data-agy-supplier-diff-id]')
    if (diffTrigger) {
      event.preventDefault()
      event.stopImmediatePropagation()
      openDiffDrawer(diffTrigger.getAttribute('data-agy-supplier-diff-id'))
      return
    }
    const closeStatus = event.target.closest?.('[data-agy-supplier-close-status]')
    if (closeStatus) {
      event.preventDefault()
      event.stopImmediatePropagation()
      clearLandingStatus()
      return
    }
    const composerSend = event.target.closest?.('[data-agy-supplier-send]')
    if (composerSend) {
      event.preventDefault()
      event.stopImmediatePropagation()
      void submitCustom(findComposer(composerSend))
      return
    }
    const composerStop = event.target.closest?.('[data-agy-supplier-composer-stop]')
    if (composerStop) {
      event.preventDefault()
      event.stopImmediatePropagation()
      stopRequest(composerStop.getAttribute('data-agy-supplier-composer-stop'), composerStop)
      return
    }
    const stop = event.target.closest?.('[data-agy-supplier-stop]')
    if (stop) {
      event.preventDefault()
      event.stopImmediatePropagation()
      stopRequest(stop.getAttribute('data-agy-supplier-stop'), stop)
      return
    }
    const copyUser = event.target.closest?.('[data-agy-supplier-copy-user]')
    if (copyUser) {
      event.preventDefault()
      event.stopImmediatePropagation()
      const id = copyUser.getAttribute('data-agy-supplier-copy-user')
      const turn = readHistory().find(item => item.id === id)
      if (turn?.prompt) {
        void copyTextWithFallback(turn.prompt).then(ok => flashButtonLabel(copyUser, 'Kopyalandı', 'Kopyalanamadı', 'Kopyala', ok))
      }
      return
    }
    const copyCode = event.target.closest?.('[data-agy-supplier-copy-code]')
    if (copyCode) {
      event.preventDefault()
      event.stopImmediatePropagation()
      const wrap = copyCode.closest('.agy-supplier-codewrap')
      const codeText = wrap?.querySelector('pre code')?.textContent || ''
      if (codeText) {
        void copyTextWithFallback(codeText).then(ok => flashButtonLabel(copyCode, 'Kopyalandı', 'Kopyalanamadı', 'Kodu Kopyala', ok))
      }
      return
    }
    const copyTrace = event.target.closest?.('[data-agy-supplier-copy-trace]')
    if (copyTrace) {
      event.preventDefault()
      event.stopImmediatePropagation()
      const id = copyTrace.getAttribute('data-agy-supplier-copy-trace')
      const live = state.liveTurns.get(id)?.turn
      const turn = live || readHistory().find(item => item.id === id)
      if (turn?.trace) {
        void copyTextWithFallback(turn.trace).then(ok => flashButtonLabel(copyTrace, 'Kopyalandı', 'Kopyalanamadı', 'Düşünceyi Kopyala', ok))
      }
      return
    }
    const copy = event.target.closest?.('[data-agy-supplier-copy]')
    if (copy) {
      event.preventDefault()
      event.stopImmediatePropagation()
      const id = copy.getAttribute('data-agy-supplier-copy')
      const turn = readHistory().find(item => item.id === id)
      if (turn?.answer) {
        void copyTextWithFallback(turn.answer).then(ok => flashButtonLabel(copy, 'Kopyalandı', 'Kopyalanamadı', 'Kopyala', ok))
      }
      return
    }
    const resumeBtn = event.target.closest?.('[data-agy-supplier-resume]')
    if (resumeBtn) {
      event.preventDefault()
      event.stopImmediatePropagation()
      const id = resumeBtn.getAttribute('data-agy-supplier-resume')
      if (id) void resumeTurn(id)
      return
    }
    const revertBtn = event.target.closest?.('[data-agy-supplier-revert]')
    if (revertBtn) {
      event.preventDefault()
      event.stopImmediatePropagation()
      const id = revertBtn.getAttribute('data-agy-supplier-revert')
      if (id) {
        revertBtn.disabled = true
        revertBtn.textContent = 'Geri Alınıyor…'
        try {
          globalThis.__agySupplierBridge?.(JSON.stringify({
            type: 'revertTurn',
            requestId: id,
            conversationId: conversationId(),
          }))
        } catch {}
      }
      return
    }
    const retry = event.target.closest?.('[data-agy-supplier-retry]')
    if (retry) {
      event.preventDefault()
      event.stopImmediatePropagation()
      const id = retry.getAttribute('data-agy-supplier-retry')
      const turn = readHistory().find(item => item.id === id)
      if (turn && (turn.prompt || turn.images?.length)) {
        const model = modelByRef(turn.ref) || state.selected || { ref: turn.ref, label: turn.label }
        const effort = turn.effort ?? state.reasoning ?? ''
        void dispatchPrompt(turn.prompt || '', model, effort, { clearFromComposer: false, images: turn.images || [] })
      }
      return
    }
    const del = event.target.closest?.('[data-agy-supplier-delete]')
    if (del) {
      event.preventDefault()
      event.stopImmediatePropagation()
      const id = del.getAttribute('data-agy-supplier-delete')
      const key = historyKey()
      const next = readHistory(key).filter(item => item.id !== id)
      writeHistory(next, key)
      document.querySelector(`[data-agy-supplier-turn="${safeEscape(id)}"]`)?.remove()
      syncTurns()
      return
    }
    const mixToggle = event.target.closest?.('[data-agy-supplier-mix-toggle]') || event.target.closest?.('[data-agy-supplier-mix-row]')
    if (mixToggle) {
      event.preventDefault()
      event.stopImmediatePropagation()
      toggleMixConfig(mixToggle.getAttribute('data-agy-supplier-mix-toggle') || mixToggle.getAttribute('data-agy-supplier-mix-row'))
      return
    }
    const chatToolsBtn = event.target.closest?.('[data-agy-supplier-chat-tools]')
    if (chatToolsBtn) {
      event.preventDefault()
      event.stopImmediatePropagation()
      setChatToolsMode(chatToolsBtn.getAttribute('data-agy-supplier-chat-tools'))
      return
    }
    const effort = event.target.closest?.('[data-agy-supplier-effort]')
    if (effort) {
      event.preventDefault()
      event.stopImmediatePropagation()
      setReasoning(effort.getAttribute('data-agy-supplier-effort') || '')
      return
    }
    const custom = event.target.closest?.('[data-agy-supplier-item]')
    if (custom) {
      event.preventDefault()
      event.stopImmediatePropagation()
      selectFromMenu(custom.getAttribute('data-ref'))
      return
    }
    if (isNativeModelPanelSelection(event.target)) {
      clearSupplierSelection()
      return
    }
    if (!state.selected) return
    const button = event.target.closest?.('button')
    const composer = findComposer(button || event.target)
    if (!button || !composer?.contains(button)) return
    const testId = button.getAttribute('data-testid') || ''
    if (button.hasAttribute('data-agy-supplier-composer-stop') || /cancel|stop|voice|record|attach/i.test(testId)) return
    const isExplicitSend = testId === 'send-button' || button.getAttribute('type') === 'submit'
    const label = `${button.getAttribute('aria-label') || ''} ${button.getAttribute('data-agy-original-aria-label') || ''} ${button.title || ''} ${testId} ${button.getAttribute('data-tooltip-id') || ''} ${button.textContent || ''}`
    if (isExplicitSend || (/send|submit|gönder|gonder|发送|傳送|gửi|送信|전송/i.test(label) && !/record|voice|mic|dictat|attach|upload|stop|cancel|feedback|queue|schedule|retry|kayıt|ses|ekle|yükle|durdur|iptal|停止|取消/i.test(label))) {
      if (!hasConversationView() && !canCreateConversation()) return
      event.preventDefault()
      event.stopImmediatePropagation()
      void submitCustom(composer)
    }
  }

  function onInput(event) {
    if (!state.selected && !activePendingForConversation()) return
    const target = event?.target
    if (!target) return
    if (target.closest?.('[data-testid="agent-input-box"], .surface-composer-card') || findComposer(target)?.contains?.(target)) {
      scheduleComposerSync(75)
    }
  }

  function onScroll(event) {
    if (state.autoScrolling) return
    const target = event.target
    if (!target || typeof target.scrollHeight !== 'number' || typeof target.clientHeight !== 'number') return
    if (target.closest?.('.agy-supplier-tools-list, .agy-supplier-thinking')) return
    const view = document.querySelector('[data-testid="conversation-view"]')
    if (view && !view.contains(target)) return
    if (target.scrollHeight > target.clientHeight + 4) {
      state.scrollLockedByUser = (target.scrollHeight - target.scrollTop - target.clientHeight) > 80
    }
  }

  function onWheel(event) {
    if (!(event?.deltaY < 0)) return
    if (event.target?.closest?.('.agy-supplier-tools-list, .agy-supplier-thinking')) return
    const view = document.querySelector('[data-testid="conversation-view"]')
    if (view?.contains(event.target)) {
      state.scrollLockedByUser = true
    }
  }

  function onPopState() {
    syncConversationChange()
  }

  function tick() {
    css()
    syncUiTheme()
    ensureBindings()
    ensureSendGuard()
    if (syncConversationChange()) return
    applyTrigger()
    refreshMenu(false)
    syncNativeModelMarks()
    syncTurns()
    syncComposerGenerating()
  }

  const SCROLL_OPT = { capture: true, passive: true }
  window.addEventListener?.('keydown', onKeyDown, true)
  document.addEventListener('keydown', onKeyDown, true)
  document.addEventListener('input', onInput, true)
  document.addEventListener('scroll', onScroll, SCROLL_OPT)
  document.addEventListener('wheel', onWheel, SCROLL_OPT)
  window.addEventListener('click', onClick, true)
  window.addEventListener?.('popstate', onPopState)
  let menuScheduled = false
  let turnsScheduled = false
  const scheduleTurnsSync = () => {
    if (turnsScheduled) return
    turnsScheduled = true
    setTimeout(() => { turnsScheduled = false; syncTurns() }, 40)
  }
  const scheduleComposerSync = (delayMs = 30) => {
    if (state.composerSyncTimer) return
    state.composerSyncTimer = setTimeout(() => {
      state.composerSyncTimer = null
      syncComposerGenerating()
    }, delayMs)
    state.composerSyncTimer.unref?.()
  }
  const isEditorOnlyMutation = records => {
    if (!Array.isArray(records) || !records.length) return false
    for (const r of records) {
      const node = r?.target
      const el = node?.nodeType === 3 ? node.parentElement : node
      if (!el?.closest?.('[contenteditable="true"], textarea')) return false
      if (r.addedNodes) {
        for (const n of r.addedNodes) {
          if (n?.getAttribute?.('data-agy-ext-root') || n?.querySelector?.('[data-agy-ext-root]')) return false
        }
      }
    }
    return true
  }
  const runDomScan = () => {
    ensureSendGuard()
    syncConversationChange()
    if (activePendingForConversation() || state.selected) scheduleComposerSync(30)
    const view = document.querySelector('[data-testid="conversation-view"]')
    if (view) {
      const current = conversationId()
      const hist = readHistory(historyKeyFor(current))
      if (hist.length) {
        const thread = findThread()
        const needsSync = !thread || hist.some(t => {
          const el = document.querySelector(`[data-agy-supplier-turn="${safeEscape(t.id)}"][data-agy-supplier-conversation="${safeEscape(current)}"]`)
          return !el || el.parentElement !== thread
        })
        if (needsSync) scheduleTurnsSync()
      }
    }
    const trigger = findTrigger()
    if (trigger && state.selected && !trigger.hasAttribute('data-agy-supplier-active')) applyTrigger()
    const panel = document.querySelector('[data-testid="model-selector-panel"]')
    if (panel && !panel.querySelector('[data-agy-supplier-menu]') && !menuScheduled) {
      menuScheduled = true
      setTimeout(() => { menuScheduled = false; refreshMenu(true); syncNativeModelMarks() }, 30)
    }
  }
  const scheduleDomScan = (delayMs = 80) => {
    if (state.domScanTimer) return
    state.domScanTimer = setTimeout(() => {
      state.domScanTimer = null
      runDomScan()
    }, delayMs)
    state.domScanTimer.unref?.()
  }
  state.observers.push(new MutationObserver(records => {
    if (isEditorOnlyMutation(records)) {
      if (state.selected || activePendingForConversation()) scheduleComposerSync(75)
      return
    }
    const panel = document.querySelector('[data-testid="model-selector-panel"]')
    if (panel && !panel.querySelector('[data-agy-supplier-menu]') && !menuScheduled) {
      menuScheduled = true
      setTimeout(() => { menuScheduled = false; refreshMenu(true); syncNativeModelMarks() }, 20)
    }
    scheduleDomScan(80)
  }))
  state.observers[0].observe(document.documentElement, { childList: true, subtree: true })
  state.timer = setInterval(tick, 1200)
  state.timer.unref?.()
  globalThis.__agySupplier = hostApi
  globalThis.__agySupplierHost = {
    delta: (id, text, convId) => hostApi.delta(id, text, convId),
    reasoning: (id, text, convId) => hostApi.reasoning(id, text, convId),
    toolEvent: (id, ev, convId) => hostApi.toolEvent(id, ev, convId),
    heartbeat: (id, convId, statusText) => hostApi.heartbeat(id, convId, statusText),
    stopped: (id, convId, meta) => hostApi.stopped(id, convId, meta),
    complete: (id, text, convId, trace, meta) => hostApi.complete(id, text, convId, trace, meta),
    error: (id, message, convId, meta) => hostApi.error(id, message, convId, meta),
    reverted: (id, convId, result) => hostApi.reverted(id, convId, result),
    steerAck: (steerId, convId, targetId) => hostApi.steerAck(steerId, convId, targetId),
    steerApplied: (steerIds, convId, targetId) => hostApi.steerApplied(steerIds, convId, targetId),
    steerMissed: (steerId, convId, targetId) => hostApi.steerMissed(steerId, convId, targetId),
    hydrate: (convId, record) => hostApi.hydrate(convId, record),
  }
  state.lastConversationId = conversationId()
  state.mixConfig = loadMixConfigLocal()
  state.selected = loadSelection()
  state.reasoning = loadReasoning(state.selected?.ref)
  state.pendingReasoning = loadStickyReasoning() || null
  reconcileStalePending(state.lastConversationId)
  tick()
  return { ok: true, version: VERSION, models: allModels().length }
})()
