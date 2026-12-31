import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appendToolRoundToProtocol } from './agent.mjs'
import { createToolExecutor } from './agent_tools.mjs'
import {
  applyTurnUndo,
  defaultChatDir,
  deleteTurnCheckpoint,
  loadChatRecord,
  loadTurnCheckpoint,
  saveChatHistory,
  saveChatSelection,
  saveTurnCheckpoint,
  saveTurnUndo,
} from './chat_store.mjs'
import { defaultHealthStore, recordFailure, recordSuccess } from './health.mjs'
import {
  DEFAULT_CHAT_TIMEOUT_SEC,
  DEFAULT_CHAT_TOOL_TURNS,
  defaultMixStore,
  loadMixConfig,
  saveMixConfig,
} from './mix_settings.mjs'
import { cleanImages, formatProtocolMessages, loadCatalog, publicCatalog, resolveModelRef, streamCompletion, streamTurnWithTools } from './provider.mjs'

const VERSION = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version

export function resolvePortFile({
  platform = process.platform,
  env = process.env,
  home = homedir(),
  exists = existsSync,
  readDir = readdirSync,
} = {}) {
  if (env.AGY_DEVTOOLS_PORT_FILE) return env.AGY_DEVTOOLS_PORT_FILE
  if (platform === 'win32') {
    return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'Antigravity', 'DevToolsActivePort')
  }
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort')
  }
  const xdg = join(env.XDG_CONFIG_HOME || join(home, '.config'), 'Antigravity', 'DevToolsActivePort')
  if (exists(xdg)) return xdg
  const isWsl = Boolean(env.WSL_DISTRO_NAME || env.WSL_INTEROP) || exists('/mnt/c/Users')
  if (isWsl && exists('/mnt/c/Users')) {
    try {
      const skip = new Set(['Public', 'Default', 'Default User', 'All Users', 'desktop.ini'])
      for (const entry of readDir('/mnt/c/Users')) {
        if (skip.has(entry)) continue
        const candidate = join('/mnt/c/Users', entry, 'AppData', 'Roaming', 'Antigravity', 'DevToolsActivePort')
        if (exists(candidate)) return candidate
      }
    } catch {}
  }
  return xdg
}

const defaultPortFile = () => resolvePortFile()
const RUNTIME = readFileSync(new URL('./runtime.js', import.meta.url), 'utf8')
const MAX_PROMPT = 200_000
const MAX_MESSAGES = 50
const MAX_CHAT_SYSTEM = 48_000
const IMAGE_EXT_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}
const SENSITIVE_IMAGE_PATH_RE = /(?:^|[\\/])\.(?:ssh|aws|gnupg|kube|npmrc|netrc)(?:[\\/]|$)|[\\/]plugin_data[\\/]agy-powertools[\\/]/i
const MAX_LOCAL_IMAGE_BYTES = 4 * 1024 * 1024

export function readLocalImageDataUrl(rawUri) {
  const raw = String(rawUri || '').trim()
  if (!raw) return ''
  let localPath = ''
  if (/^file:\/\//i.test(raw)) {
    try {
      const normalized = raw.replace(/^file:\/\/\/([a-zA-Z])%3A/i, 'file:///$1:')
      const u = new URL(normalized)
      u.hash = ''
      u.search = ''
      localPath = fileURLToPath(u)
    } catch { return '' }
  } else if (/^[a-zA-Z]:[\\/]/.test(raw) || raw.startsWith('/')) {
    localPath = raw
  } else {
    return ''
  }
  if (!localPath || SENSITIVE_IMAGE_PATH_RE.test(localPath)) return ''
  const mime = IMAGE_EXT_MIME[extname(localPath).toLowerCase()]
  if (!mime) return ''
  try {
    const st = statSync(localPath)
    if (!st.isFile() || st.size <= 0 || st.size > MAX_LOCAL_IMAGE_BYTES) return ''
    const buf = readFileSync(localPath)
    return `data:${mime};base64,${buf.toString('base64')}`
  } catch {
    return ''
  }
}

function clampInt(value, min, max, fallback) {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.max(min, Math.min(max, Math.floor(num)))
}

export function loadAgentsRules({ cwd = '', homeDir = homedir(), maxChars = 24_000 } = {}) {
  const candidates = []
  if (homeDir) candidates.push({ label: 'Global AGENTS.md', file: join(homeDir, '.gemini', 'AGENTS.md') })
  const cleanCwd = String(cwd || '').trim()
  if (cleanCwd) {
    candidates.push({ label: 'Workspace AGENTS.md', file: join(cleanCwd, 'AGENTS.md') })
    candidates.push({ label: 'Workspace Rules.md', file: join(cleanCwd, 'Rules.md') })
  }
  const seen = new Set()
  const chunks = []
  let used = 0
  for (const item of candidates) {
    if (used >= maxChars) break
    try {
      if (!existsSync(item.file)) continue
      const real = realpathSync(item.file)
      if (seen.has(real)) continue
      seen.add(real)
      const content = readFileSync(real, 'utf8').trim()
      if (!content) continue
      const remaining = maxChars - used
      const slice = content.length > remaining ? `${content.slice(0, remaining)}\n... [truncated]` : content
      chunks.push(`[${item.label}]\n${slice}`)
      used += slice.length
    } catch {}
  }
  return chunks.join('\n\n')
}

export function targetPage(target) {
  try {
    const url = new URL(target.url)
    return target.type === 'page' && (url.protocol === 'https:' || url.protocol === 'http:') && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  } catch { return false }
}

function connectCdp(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    const pending = new Map()
    const listeners = new Set()
    const closeListeners = new Set()
    let sequence = 0
    let opened = false
    const timer = setTimeout(() => { socket.close(); reject(new Error('CDP connect timeout')) }, 5000)
    socket.addEventListener('error', () => { clearTimeout(timer); if (!opened) reject(new Error('CDP unavailable')) }, { once: true })
    socket.addEventListener('message', event => {
      let msg
      try { msg = JSON.parse(event.data) } catch { return }
      const item = pending.get(msg.id)
      if (item) {
        clearTimeout(item.timer)
        pending.delete(msg.id)
        msg.error ? item.reject(new Error(msg.error.message || 'CDP error')) : item.resolve(msg.result)
        return
      }
      for (const listener of listeners) { try { listener(msg) } catch {} }
    })
    socket.addEventListener('close', () => {
      clearTimeout(timer)
      for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error('CDP closed')) }
      pending.clear()
      for (const listener of closeListeners) { try { listener() } catch {} }
    })
    socket.addEventListener('open', () => {
      opened = true
      clearTimeout(timer)
      resolve({
        onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener) },
        onClose(listener) { closeListeners.add(listener); return () => closeListeners.delete(listener) },
        send(method, params = {}) {
          if (socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('CDP closed'))
          return new Promise((resolve, reject) => {
            const id = ++sequence
            const wait = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timeout`)) }, 30000)
            pending.set(id, { resolve, reject, timer: wait })
            socket.send(JSON.stringify({ id, method, params }))
          })
        },
        close() { try { socket.close() } catch {} },
      })
    })
  })
}

function isToolsUnsupportedError(errText) {
  return /\b(?:400|422)\b[\s\S]*(?:tool|function|function_declarations|tool_choice)|not\s+support(?:ed)?[\s\S]*tool|unsupported[\s\S]*tool/i.test(String(errText || ''))
}

function isImagesUnsupportedError(errText) {
  return /\b(?:400|422)\b[\s\S]*(?:image|vision|multimodal|image_url|input_image|inlineData|content.*string)|not\s+support(?:ed)?[\s\S]*(?:image|vision|multimodal)|unsupported[\s\S]*(?:image|vision)/i.test(String(errText || ''))
}

export function compactProtocolToolOutputs(protocol, protocolMessages, { maxTotalChars = 180_000, keepRecent = 8, maxStaleChars = 800 } = {}) {
  if (!Array.isArray(protocolMessages) || !protocolMessages.length) return 0
  if (JSON.stringify(protocolMessages).length <= maxTotalChars) return 0
  const slots = []
  for (let i = 0; i < protocolMessages.length; i++) {
    const msg = protocolMessages[i]
    if (!msg) continue
    if (protocol === 'openai' && msg.role === 'tool' && typeof msg.content === 'string') {
      slots.push({ kind: 'openai', msg })
    } else if (protocol === 'openai-responses' && msg.type === 'function_call_output' && typeof msg.output === 'string') {
      slots.push({ kind: 'responses', msg })
    } else if (protocol === 'anthropic' && msg.role === 'user' && Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block?.type === 'tool_result' && typeof block.content === 'string') slots.push({ kind: 'anthropic', block })
      }
    } else if (protocol === 'gemini' && msg.role === 'user' && Array.isArray(msg.parts)) {
      for (const part of msg.parts) {
        if (part?.functionResponse?.response && typeof part.functionResponse.response.output === 'string') {
          slots.push({ kind: 'gemini', part })
        }
      }
    }
  }
  const cutoff = Math.max(0, slots.length - keepRecent)
  let compacted = 0
  for (let i = 0; i < cutoff; i++) {
    const s = slots[i]
    const trim = txt => {
      if (txt.length <= maxStaleChars) return txt
      compacted++
      const head = txt.slice(0, 260).replace(/\s+/g, ' ')
      return `[Önceki araç çıktısı bağlam için kısaltıldı (${txt.length} krk): ${head} … — gerekirse aracı tekrar çağırabilirsiniz]`
    }
    if (s.kind === 'openai') s.msg.content = trim(s.msg.content)
    else if (s.kind === 'responses') s.msg.output = trim(s.msg.output)
    else if (s.kind === 'anthropic') s.block.content = trim(s.block.content)
    else if (s.kind === 'gemini') s.part.functionResponse.response.output = trim(s.part.functionResponse.response.output)
  }
  return compacted
}

function appendContinuationUserMessage(protocol, protocolMessages, assistantText, followUpText) {
  if (protocol === 'gemini') {
    if (assistantText) protocolMessages.push({ role: 'model', parts: [{ text: assistantText }] })
    const last = protocolMessages[protocolMessages.length - 1]
    if (last?.role === 'user' && Array.isArray(last.parts)) {
      last.parts.push({ text: followUpText })
    } else {
      protocolMessages.push({ role: 'user', parts: [{ text: followUpText }] })
    }
    return
  }
  if (assistantText) protocolMessages.push({ role: 'assistant', content: assistantText })
  if (protocol === 'anthropic') {
    const last = protocolMessages[protocolMessages.length - 1]
    if (last?.role === 'user' && Array.isArray(last.content)) {
      last.content.push({ type: 'text', text: followUpText })
      return
    }
    if (last?.role === 'user' && typeof last.content === 'string') {
      last.content = `${last.content}\n\n${followUpText}`
      return
    }
  }
  protocolMessages.push({ role: 'user', content: followUpText })
}

function isPlainUserTail(protocol, msg) {
  if (!msg) return false
  if (protocol === 'gemini') {
    return msg.role === 'user' && Array.isArray(msg.parts) && !msg.parts.some(p => p?.functionResponse)
  }
  if (protocol === 'anthropic') {
    return msg.role === 'user' && !(Array.isArray(msg.content) && msg.content.some(b => b?.type === 'tool_result'))
  }
  return msg.role === 'user'
}

function appendResumeDirectives(protocol, protocolMessages, partialAnswer, resumeNote) {
  if (!protocolMessages.length) return
  const tail = protocolMessages[protocolMessages.length - 1]
  if (isPlainUserTail(protocol, tail)) {
    if (partialAnswer) {
      appendContinuationUserMessage(protocol, protocolMessages, partialAnswer, resumeNote)
    } else if (tail && typeof tail.content === 'string' && !tail.content.includes(resumeNote)) {
      tail.content = `${tail.content}\n\n${resumeNote}`
    } else if (tail && Array.isArray(tail.parts)) {
      tail.parts.push({ text: `\n\n${resumeNote}` })
    }
    return
  }
  appendContinuationUserMessage(protocol, protocolMessages, '', resumeNote)
}

export function appendSteerMessagesToProtocol(protocol, protocolMessages, assistantText, steerItems = []) {
  const items = Array.isArray(steerItems) ? steerItems.filter(Boolean) : []
  if (!items.length) return false
  if (assistantText) {
    if (protocol === 'gemini') protocolMessages.push({ role: 'model', parts: [{ text: assistantText }] })
    else protocolMessages.push({ role: 'assistant', content: assistantText })
  }
  const combinedPrompt = items.map(s => {
    const body = String(s?.prompt || '').trim() || '[Görsel]'
    return `[Kullanıcıdan canlı ara yönlendirme — mevcut görev bağlamını koruyarak bu mesajı da yanıtla ve gerekirse adımını güncelle]:\n${body}`
  }).join('\n\n')
  const combinedImages = items.flatMap(s => (Array.isArray(s?.images) ? s.images : [])).slice(0, 4)
  const formatted = formatProtocolMessages(
    [{ role: 'user', content: combinedPrompt, ...(combinedImages.length ? { images: combinedImages } : {}) }],
    protocol,
  )[0]
  if (!formatted) return false

  const tail = protocolMessages[protocolMessages.length - 1]
  if (protocol === 'gemini' && tail?.role === 'user' && Array.isArray(tail.parts) && Array.isArray(formatted.parts)) {
    tail.parts.push(...formatted.parts)
    return true
  }
  if (protocol === 'anthropic' && tail?.role === 'user') {
    const newBlocks = Array.isArray(formatted.content) ? formatted.content : [{ type: 'text', text: String(formatted.content || '') }]
    if (Array.isArray(tail.content)) {
      tail.content.push(...newBlocks)
    } else {
      tail.content = [{ type: 'text', text: String(tail.content || '') }, ...newBlocks]
    }
    return true
  }
  if ((protocol === 'openai' || protocol === 'openai-responses') && tail?.role === 'user') {
    if (typeof tail.content === 'string' && typeof formatted.content === 'string') {
      tail.content = `${tail.content}\n\n${formatted.content}`
      return true
    }
    const prevParts = Array.isArray(tail.content)
      ? tail.content
      : [{ type: protocol === 'openai-responses' ? 'input_text' : 'text', text: String(tail.content || '') }]
    const nextParts = Array.isArray(formatted.content)
      ? formatted.content
      : [{ type: protocol === 'openai-responses' ? 'input_text' : 'text', text: String(formatted.content || '') }]
    tail.content = [...prevParts, ...nextParts]
    return true
  }
  protocolMessages.push(formatted)
  return true
}

function buildChatSystem(baseSystem, executor, { agentsRules = '' } = {}) {
  const parts = [baseSystem || 'You are a helpful assistant answering inside the Antigravity chat box through a custom supplier model.']
  if (agentsRules) {
    parts.push(`[Kurallar / AGENTS.md]\n${agentsRules}`)
  }
  const osHint = process.platform === 'win32'
    ? `Host OS: Windows (${process.arch}). For run_command use Windows cmd.exe or PowerShell syntax; never use bash commands like ls, pwd, cat, or grep.`
    : `Host OS: ${process.platform} (${process.arch}).`
  parts.push(osHint)
  if (executor.allowWeb) {
    parts.push('You have live internet access via `web_search` and `web_fetch`. Use them whenever the user asks for current events, online docs, URLs, or facts you need to verify.')
  }
  if (executor.hasWorkspace) {
    if (executor.allowOutsideWorkspace && !executor.hasExplicitWorkspace) {
      parts.push(`No explicit project folder is attached (Outside of Project), and full outside-workspace tool access is ENABLED (default cwd: ${executor.cwd}). Use explicit absolute paths (or @-referenced paths) directly.`)
    } else if (executor.allowOutsideWorkspace) {
      parts.push(`Current workspace root: ${executor.cwd}. Outside-workspace file/command access is also ENABLED, so you can read/write explicit paths outside the workspace too.`)
    } else {
      parts.push(`Current workspace root: ${executor.cwd}.`)
    }
    parts.push(executor.mode === 'workspace_write'
      ? 'You have workspace file read/search/write/edit/delete and `run_command` tools available.'
      : 'You have read-only inspection tools (`list_dir`, `find_files`, `search_files`, `read_file`).')
  }
  parts.push('Never claim you cannot access the internet or files when these tools are provided—call the tools directly.')
  return parts.join('\n\n').slice(0, MAX_CHAT_SYSTEM)
}

export function createSupplierInjector({
  getCatalog = loadCatalog,
  log = console.error,
  flushIntervalMs = 45,
  portFile = defaultPortFile(),
  mixStore = defaultMixStore(),
  healthStore = defaultHealthStore(),
  chatDir = defaultChatDir(),
  auditLog,
} = {}) {
  const sockets = new Map()
  const catalogSignature = new Map()
  const mixSignature = new Map()
  let stopped = false
  let busy = false
  let cdpState = 'unknown'
  let lastError = ''
  let lastRequest = null
  let installedPages = 0
  let catalogPushRevision = 0
  let activeWorkspace = ''

  const note = message => {
    const text = String(message || '')
    if (text && text !== lastError) { lastError = text; log?.(`[agy-supplier] ${text}`) }
  }
  const redact = message => {
    let text = String(message || '')
    for (const provider of getCatalog()) {
      const key = provider.apiKey
      if (!key || key.length < 4) continue
      text = text.split(key).join('[REDACTED]')
      const encoded = encodeURIComponent(key)
      if (encoded !== key) text = text.split(encoded).join('[REDACTED]')
    }
    return text.slice(0, 1000)
  }

  async function evaluate(entry, expression) {
    const result = await entry.cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result?.exceptionDetails) throw new Error(result.exceptionDetails.text || result.exceptionDetails.exception?.description || 'evaluate failed')
    return result?.result?.value
  }

  function publicModels() {
    return publicCatalog(getCatalog())
  }

  async function pushCatalog(entry, force = false) {
    const catalog = publicModels()
    const signature = JSON.stringify(catalog)
    if (!force && catalogSignature.get(entry.id) === signature && entry.lastCatalogRevision === catalogPushRevision) return
    await evaluate(entry, `globalThis.__agySupplier?.setCatalog(${JSON.stringify(catalog)}) ?? null`)
    catalogSignature.set(entry.id, signature)
    entry.lastCatalogRevision = catalogPushRevision
  }

  async function pushMixConfig(entry, force = false) {
    const cfg = loadMixConfig(mixStore)
    const compact = {
      blindReviewMix: cfg.blindReviewMix,
      swarmMix: cfg.swarmMix,
      chatToolsMode: cfg.chatToolsMode,
      chatMaxToolTurns: cfg.chatMaxToolTurns,
      chatTimeoutSec: cfg.chatTimeoutSec,
      useAgentsMd: cfg.useAgentsMd,
      allowOutsideWorkspace: cfg.allowOutsideWorkspace,
      autoSyntaxCheck: cfg.autoSyntaxCheck !== false,
      hasCustomSystemPrompt: Boolean(cfg.customSystemPrompt.trim()),
    }
    const signature = JSON.stringify(compact)
    if (!force && mixSignature.get(entry.id) === signature) return
    await evaluate(entry, `globalThis.__agySupplier?.setMixConfig?.(${JSON.stringify(compact)}) ?? null`)
    mixSignature.set(entry.id, signature)
  }

  async function pushHydrate(entry, convId) {
    const cleanConv = String(convId || '').slice(0, 120)
    if (!cleanConv) return
    const record = loadChatRecord(cleanConv, chatDir)
    if (!record) return
    await evaluate(entry, `globalThis.__agySupplierHost?.hydrate?.(${JSON.stringify(cleanConv)}, ${JSON.stringify(record)}) ?? null`).catch(() => {})
  }

  async function install(entry) {
    await entry.cdp.send('Runtime.enable', {}).catch(() => {})
    await entry.cdp.send('Runtime.addBinding', { name: '__agySupplierBridge' }).catch(() => {})
    const marker = await evaluate(entry, 'globalThis.__agySupplier?.version ?? null').catch(() => null)
    if (marker !== VERSION) {
      await evaluate(entry, RUNTIME)
    }
    await pushCatalog(entry, true)
    await pushMixConfig(entry, true)
    const activeConv = await evaluate(entry, 'globalThis.__agySupplier?.state?.()?.conversationId ?? ""').catch(() => '')
    if (activeConv) await pushHydrate(entry, activeConv)
    entry.injected = true
    installedPages = [...sockets.values()].filter(x => x.injected).length
  }

  function cleanupEntry(id) {
    const entry = sockets.get(id)
    if (!entry) return
    entry.injected = false
    for (const controller of entry.aborts.values()) controller.abort(new Error('Sayfa kapatıldı'))
    entry.aborts.clear()
    entry.steers?.clear()
    entry.requestMeta?.clear()
    try { entry.cdp.close() } catch {}
    sockets.delete(id)
    catalogSignature.delete(id)
    mixSignature.delete(id)
    installedPages = [...sockets.values()].filter(x => x.injected).length
  }

  async function handleRequest(entry, payload) {
    if (!payload) return
    if (payload.type === 'diag') {
      log?.(`[agy-supplier][diag] ${JSON.stringify(payload.data || {})}`)
      return
    }
    if (payload.type === 'saveHistory') {
      const conv = String(payload.conversationId || '').slice(0, 120)
      if (conv) saveChatHistory(conv, payload.turns, chatDir)
      return
    }
    if (payload.type === 'saveSelection') {
      const conv = String(payload.conversationId || '').slice(0, 120)
      if (conv) saveChatSelection(conv, payload.ref || '', chatDir)
      return
    }
    if (payload.type === 'loadHistory') {
      const conv = String(payload.conversationId || '').slice(0, 120)
      if (conv) await pushHydrate(entry, conv)
      return
    }
    if (payload.type === 'setMixConfig') {
      saveMixConfig({
        ...(typeof payload.blindReviewMix === 'boolean' ? { blindReviewMix: payload.blindReviewMix } : {}),
        ...(typeof payload.swarmMix === 'boolean' ? { swarmMix: payload.swarmMix } : {}),
        ...(payload.chatToolsMode ? { chatToolsMode: String(payload.chatToolsMode) } : {}),
        ...(payload.chatMaxToolTurns !== undefined ? { chatMaxToolTurns: payload.chatMaxToolTurns } : {}),
        ...(payload.chatTimeoutSec !== undefined ? { chatTimeoutSec: payload.chatTimeoutSec } : {}),
        ...(typeof payload.useAgentsMd === 'boolean' ? { useAgentsMd: payload.useAgentsMd } : {}),
        ...(typeof payload.allowOutsideWorkspace === 'boolean' ? { allowOutsideWorkspace: payload.allowOutsideWorkspace } : {}),
        ...(typeof payload.autoSyntaxCheck === 'boolean' ? { autoSyntaxCheck: payload.autoSyntaxCheck } : {}),
        ...(typeof payload.customSystemPrompt === 'string' ? { customSystemPrompt: payload.customSystemPrompt } : {}),
      }, mixStore)
      for (const targetEntry of sockets.values()) {
        await pushMixConfig(targetEntry, true).catch(() => {})
      }
      return
    }
    const id = String(payload.requestId || '').slice(0, 80)
    if (!id) return
    if (payload.type === 'revertTurn') {
      const conv = String(payload.conversationId || '').slice(0, 120)
      const res = applyTurnUndo(conv, id, chatDir)
      await evaluate(entry, `globalThis.__agySupplierHost?.reverted?.(${JSON.stringify(id)}, ${JSON.stringify(conv)}, ${JSON.stringify(res)}) ? 1 : 0`).catch(() => {})
      return
    }
    if (payload.type === 'abort') {
      const controller = entry.aborts.get(id)
      if (controller) controller.abort(new Error('Kullanıcı üretimi durdurdu'))
      return
    }
    if (payload.type === 'steer') {
      const steerId = id
      const targetId = String(payload.targetRequestId || '').trim()
      const steerConvId = String(payload.conversationId || '').slice(0, 120)
      const steerPrompt = String(payload.prompt || '').slice(0, MAX_PROMPT)
      const rawImgs = [
        ...(Array.isArray(payload.images) ? payload.images : []),
        ...(Array.isArray(payload.imageUris) ? payload.imageUris.slice(0, 4).map(readLocalImageDataUrl).filter(Boolean) : []),
      ]
      const steerImgs = cleanImages(rawImgs).map(i => i.dataUrl)
      if (!targetId || !entry.aborts.has(targetId)) {
        await evaluate(entry, `globalThis.__agySupplierHost?.steerMissed?.(${JSON.stringify(steerId)}, ${JSON.stringify(steerConvId)}, ${JSON.stringify(targetId)}) ?? 0`).catch(() => {})
        return
      }
      if (!steerPrompt && !steerImgs.length) return
      let q = entry.steers.get(targetId)
      if (!q) { q = []; entry.steers.set(targetId, q) }
      q.push({ id: steerId, prompt: steerPrompt, images: steerImgs })
      await evaluate(entry, `globalThis.__agySupplierHost?.steerAck?.(${JSON.stringify(steerId)}, ${JSON.stringify(steerConvId)}, ${JSON.stringify(targetId)}) ?? 0`).catch(() => {})
      return
    }
    if (payload.type !== 'complete') return
    const convId = String(payload.conversationId || '').slice(0, 120)
    const ref = String(payload.ref || '')
    const resumeTurnId = String(payload.resumeTurnId || '').trim().slice(0, 80)
    const checkpoint = resumeTurnId ? loadTurnCheckpoint(convId, resumeTurnId, chatDir) : null
    const rawTopImages = [
      ...(Array.isArray(payload.images) ? payload.images : []),
      ...(Array.isArray(payload.imageUris) ? payload.imageUris.slice(0, 4).map(readLocalImageDataUrl).filter(Boolean) : []),
    ]
    const topImages = cleanImages(rawTopImages)
    const messages = Array.isArray(payload.messages) ? payload.messages.slice(-MAX_MESSAGES).map(m => {
      const imgs = cleanImages(m?.images)
      return {
        role: m?.role === 'assistant' ? 'assistant' : 'user',
        content: String(m?.content || '').slice(0, MAX_PROMPT),
        ...(imgs.length ? { images: imgs } : {}),
      }
    }).filter(m => m.content || m.images?.length) : []
    if (topImages.length && messages.length) {
      const last = messages[messages.length - 1]
      if (last.role === 'user' && !last.images?.length) last.images = topImages
    }
    if (resumeTurnId && !checkpoint) {
      const fallbackPartial = String(payload.partialAnswer || '').slice(0, 60_000)
      const toolSummary = String(payload.resumeToolSummary || '').slice(0, 12_000)
      if (fallbackPartial || toolSummary) {
        const lastIdx = messages.length - 1
        const noteParts = [
          '[Önceki yanıt yarıda kesildi; kaldığın yerden devam et. Başarılı adımları veya okuduğun dosyaları baştan yapma.]',
          toolSummary ? `[Önceki araç adımları]\n${toolSummary}` : '',
        ].filter(Boolean).join('\n\n')
        if (fallbackPartial) {
          messages.push({ role: 'assistant', content: fallbackPartial })
          messages.push({ role: 'user', content: noteParts })
        } else if (lastIdx >= 0 && messages[lastIdx].role === 'user') {
          messages[lastIdx] = { ...messages[lastIdx], content: `${messages[lastIdx].content}\n\n${noteParts}` }
        }
      }
    }
    const hasImages = messages.some(m => m.images?.length)
    const textOnlyMessages = () => messages
      .map(m => ({ role: m.role, content: m.content || (m.images?.length ? '[Görsel eki]' : '') }))
      .filter(m => m.content)
    if (!messages.length) {
      await evaluate(entry, `globalThis.__agySupplierHost?.error(${JSON.stringify(id)}, "Boş mesaj", ${JSON.stringify(convId)})`).catch(() => {})
      return
    }
    if (entry.aborts.has(id)) return

    const mixCfg = loadMixConfig(mixStore)
    const chatTimeoutMs = clampInt(
      process.env.AGY_SUPPLIER_CHAT_TIMEOUT_MS || (mixCfg.chatTimeoutSec * 1000),
      60_000,
      7_200_000,
      DEFAULT_CHAT_TIMEOUT_SEC * 1000,
    )
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(new Error(`Sağlayıcı çağrısı zaman aşımına uğradı (${Math.round(chatTimeoutMs / 1000)} sn)`)), chatTimeoutMs)
    const fmtElapsed = ms => {
      const sec = Math.max(1, Math.round(Number(ms || 0) / 1000))
      return sec >= 60 ? `${Math.floor(sec / 60)}dk ${sec % 60}sn` : `${sec}sn`
    }
    let connected = false
    let keepaliveSeen = false
    let hasToolStream = false
    let answer = resumeTurnId ? String(checkpoint?.partialAnswer ?? payload.partialAnswer ?? '') : ''
    let reasoningFull = resumeTurnId ? String(checkpoint?.partialReasoning ?? payload.partialReasoning ?? '') : ''
    let reasoningNeedsSep = Boolean(reasoningFull)
    let pendingDelta = ''
    let pendingReasoning = ''
    let flushTimer = null
    let flushChain = Promise.resolve()
    let finished = false
    let saveCheckpointFn = null
    let undoSnapshotsFn = null
    const usageSummary = { promptTokens: 0, completionTokens: 0, reasoningTokens: 0, genMs: 0, rounds: 0, outChars: 0 }
    const trackUsage = (u, genMs = 0, outChars = 0) => {
      usageSummary.rounds += 1
      usageSummary.genMs += Math.max(0, Number(genMs) || 0)
      usageSummary.outChars += Math.max(0, Number(outChars) || 0)
      if (!u || typeof u !== 'object') return
      if (u.promptTokens > 0) usageSummary.promptTokens = Number(u.promptTokens)
      if (u.completionTokens > 0) usageSummary.completionTokens += Number(u.completionTokens)
      if (u.reasoningTokens > 0) usageSummary.reasoningTokens += Number(u.reasoningTokens)
    }
    const buildUsageMeta = () => {
      const sec = usageSummary.genMs / 1000
      const tokPerSec = (usageSummary.completionTokens > 0 && sec > 0.15)
        ? Math.round((usageSummary.completionTokens / sec) * 10) / 10
        : 0
      const charsPerSec = (usageSummary.outChars > 0 && sec > 0.15)
        ? Math.round(usageSummary.outChars / sec)
        : 0
      if (!usageSummary.promptTokens && !usageSummary.completionTokens && !charsPerSec) return null
      return {
        promptTokens: usageSummary.promptTokens,
        completionTokens: usageSummary.completionTokens,
        reasoningTokens: usageSummary.reasoningTokens,
        tokPerSec,
        charsPerSec,
        rounds: usageSummary.rounds,
      }
    }
    const reqState = {
      id,
      ref,
      reasoning: String(payload.reasoning || ''),
      reasoningChars: 0,
      startedAt: Date.now(),
      status: 'running',
    }
    const sendWaitStatus = () => {
      if (finished || controller.signal.aborted || answer || reasoningFull || hasToolStream) return
      const elapsed = fmtElapsed(Date.now() - reqState.startedAt)
      const statusText = keepaliveSeen
        ? `Üst akışa bağlandı, ilk yanıt bekleniyor (keepalive aktif · ${elapsed})`
        : (connected ? `Üst akışa bağlandı, model çıktısı bekleniyor… (${elapsed})` : '')
      void evaluate(entry, `globalThis.__agySupplierHost?.heartbeat?.(${JSON.stringify(id)}, ${JSON.stringify(convId)}, ${JSON.stringify(statusText)}) ? 1 : 0`).catch(() => {})
    }
    const onConnected = () => {
      if (connected) return
      connected = true
      sendWaitStatus()
    }
    const onKeepalive = () => {
      connected = true
      keepaliveSeen = true
      sendWaitStatus()
    }
    const heartbeatTimer = setInterval(() => {
      if (finished || controller.signal.aborted) return
      if (!answer && !reasoningFull && !hasToolStream && (connected || Date.now() - reqState.startedAt >= 12_000)) {
        sendWaitStatus()
      } else {
        void evaluate(entry, `globalThis.__agySupplierHost?.heartbeat?.(${JSON.stringify(id)}, ${JSON.stringify(convId)}) ? 1 : 0`).catch(() => {})
      }
    }, 10_000)
    heartbeatTimer.unref?.()
    entry.aborts.set(id, controller)
    entry.steers.set(id, [])
    entry.requestMeta.set(id, { convId })

    const drainPendingSteers = (protocol, targetList, assistantText = '') => {
      const q = entry.steers.get(id)
      if (!q || !q.length) return false
      const drained = q.splice(0, q.length)
      const applied = appendSteerMessagesToProtocol(protocol, targetList, assistantText, drained)
      if (applied) {
        const appliedIds = drained.map(s => s.id).filter(Boolean)
        if (answer.trim()) pushDelta('\n\n---\n\n')
        void evaluate(entry, `globalThis.__agySupplierHost?.steerApplied?.(${JSON.stringify(appliedIds)}, ${JSON.stringify(convId)}, ${JSON.stringify(id)}) ?? 0`).catch(() => {})
      }
      return applied
    }

    lastRequest = { ...reqState }

    const flushChunks = () => {
      flushTimer = null
      const d = pendingDelta
      const r = pendingReasoning
      pendingDelta = ''
      pendingReasoning = ''
      if (!d && !r) return
      flushChain = flushChain.then(async () => {
        if (finished || controller.signal.aborted) return
        if (r) {
          await evaluate(entry, `globalThis.__agySupplierHost?.reasoning(${JSON.stringify(id)}, ${JSON.stringify(r)}, ${JSON.stringify(convId)}) ? 1 : 0`).catch(() => {})
        }
        if (d && !finished && !controller.signal.aborted) {
          await evaluate(entry, `globalThis.__agySupplierHost?.delta(${JSON.stringify(id)}, ${JSON.stringify(d)}, ${JSON.stringify(convId)}) ? 1 : 0`).catch(() => {})
        }
      })
    }

    const scheduleFlush = () => {
      if (flushTimer || finished) return
      flushTimer = setTimeout(flushChunks, flushIntervalMs)
    }

    const pushDelta = delta => {
      if (!delta) return
      answer += delta
      pendingDelta += delta
      scheduleFlush()
    }
    const pushReasoning = delta => {
      if (!delta) return
      const chunk = reasoningNeedsSep ? `\n\n${delta}` : delta
      reasoningNeedsSep = false
      reasoningFull += chunk
      reqState.reasoningChars = reasoningFull.length
      pendingReasoning += chunk
      scheduleFlush()
    }

    const emitToolEvent = async ev => {
      flushChunks()
      await flushChain.catch(() => {})
      await evaluate(entry, `globalThis.__agySupplierHost?.toolEvent?.(${JSON.stringify(id)}, ${JSON.stringify(ev)}, ${JSON.stringify(convId)}) ? 1 : 0`).catch(() => {})
    }

    try {
      const providers = getCatalog()
      const toolsMode = String(payload.toolsMode || mixCfg.chatToolsMode || 'web_readonly')
      let cwd = String(payload.cwd || activeWorkspace || '').trim()
      if (/^file:\/\//i.test(cwd)) {
        try { cwd = fileURLToPath(cwd) } catch { cwd = '' }
      }
      const customSystem = mixCfg.customSystemPrompt.trim()
      const baseSystem = customSystem || String(payload.system || '').slice(0, 8000)
      const agentsRules = mixCfg.useAgentsMd ? loadAgentsRules({ cwd }) : ''
      const plainSystem = [baseSystem, agentsRules ? `[Kurallar / AGENTS.md]\n${agentsRules}` : '']
        .filter(Boolean)
        .join('\n\n')
        .slice(0, MAX_CHAT_SYSTEM)

      if (toolsMode === 'off') {
        const plainRef = resolveModelRef(ref, providers)
        let plainMessages = messages.map(m => ({ ...m }))
        let plainRound = 0
        while (!controller.signal.aborted && plainRound < 12) {
          plainRound += 1
          let roundAnswer = ''
          const onPlainDelta = d => {
            roundAnswer += d
            pushDelta(d)
          }
          try {
            await streamCompletion({
              ref,
              messages: plainMessages,
              system: plainSystem,
              reasoning: String(payload.reasoning || '').slice(0, 16),
              signal: controller.signal,
              providers,
              onDelta: onPlainDelta,
              onReasoning: pushReasoning,
              onUsage: u => trackUsage(u, u?.genMs, answer.length + reasoningFull.length),
              onConnected,
              onKeepalive,
            })
          } catch (err) {
            if (plainRound === 1 && hasImages && !answer && isImagesUnsupportedError(err?.message || err)) {
              pushDelta('> Mevcut model görsel girdiyi desteklemiyor; otomatik olarak salt metin moduna geçildi.\n\n')
              plainMessages = textOnlyMessages()
              plainRound -= 1
              continue
            }
            throw err
          }
          const q = entry.steers.get(id)
          if (q && q.length && !controller.signal.aborted) {
            const drained = q.splice(0, q.length)
            if (roundAnswer) plainMessages.push({ role: 'assistant', content: roundAnswer })
            for (const s of drained) {
              plainMessages.push({
                role: 'user',
                content: String(s.prompt || '').trim() || '[Görsel]',
                ...(Array.isArray(s.images) && s.images.length ? { images: s.images } : {}),
              })
            }
            if (answer.trim()) pushDelta('\n\n---\n\n')
            const appliedIds = drained.map(s => s.id).filter(Boolean)
            void evaluate(entry, `globalThis.__agySupplierHost?.steerApplied?.(${JSON.stringify(appliedIds)}, ${JSON.stringify(convId)}, ${JSON.stringify(id)}) ?? 0`).catch(() => {})
            continue
          }
          break
        }
      } else {
        let executor = null
        const allowOutsideWorkspace = Boolean(mixCfg.allowOutsideWorkspace)
        try {
          executor = createToolExecutor({
            cwd,
            mode: toolsMode === 'full' ? 'workspace_write' : 'read_only',
            allowCommands: toolsMode === 'full',
            allowWeb: true,
            allowOutsideWorkspace,
            redact,
            auditLog,
          })
        } catch {
          executor = createToolExecutor({ cwd: '', mode: 'read_only', allowCommands: false, allowWeb: true, allowOutsideWorkspace, redact, auditLog })
        }

        const provider = resolveModelRef(ref, providers)
        const hasCheckpointMsgs = Boolean(
          checkpoint
          && Array.isArray(checkpoint.protocolMessages)
          && checkpoint.protocolMessages.length
          && checkpoint.protocol === provider.protocol,
        )
        let protocolMessages = hasCheckpointMsgs
          ? checkpoint.protocolMessages.map(m => (m && typeof m === 'object' ? { ...m } : m))
          : formatProtocolMessages(messages, provider.protocol)
        let imagesStripped = false
        const systemPrompt = (hasCheckpointMsgs && checkpoint.systemPrompt)
          ? checkpoint.systemPrompt
          : buildChatSystem(baseSystem, executor, { agentsRules })
        const toolTurnOffset = hasCheckpointMsgs ? (Number(checkpoint.toolRoundOffset) || 0) : (resumeTurnId ? 1000 : 0)
        if (hasCheckpointMsgs) {
          appendResumeDirectives(
            provider.protocol,
            protocolMessages,
            checkpoint.partialAnswer || '',
            '[Oturum kaldığı yerden devam ediyor] Yukarıdaki son araç çıktılarından (ve yarım kalan adımdan) devam et. Zaten okuduğun dosyaları veya başarıyla yazdığın değişiklikleri tekrar baştan yapma.',
          )
        }
        const maxToolTurns = clampInt(
          payload.maxToolTurns ?? process.env.AGY_SUPPLIER_MAX_TOOL_TURNS ?? mixCfg.chatMaxToolTurns,
          1,
          500,
          DEFAULT_CHAT_TOOL_TURNS,
        )
        const streamIdleMs = Math.min(240_000, chatTimeoutMs)
        let endedOnTools = false
        let emptyRetries = 0
        let lengthRetries = 0
        let syntaxRetries = 0
        let systemOverride = systemPrompt
        let lastToolProgressAt = 0
        let currentRoundTurn = toolTurnOffset
        let activeToolRes = null
        let activeToolResults = []

        undoSnapshotsFn = () => {
          try {
            const snaps = executor.getSnapshots?.() || []
            if (!snaps.length) return []
            saveTurnUndo(convId, id, snaps, chatDir)
            return snaps.map(s => s.relPath)
          } catch {
            return []
          }
        }

        saveCheckpointFn = (includePendingTools = false) => {
          try {
            const snapshot = protocolMessages.map(m => (m && typeof m === 'object' ? structuredClone(m) : m))
            if (includePendingTools && activeToolRes && Array.isArray(activeToolRes.toolCalls) && activeToolRes.toolCalls.length) {
              const padded = activeToolRes.toolCalls.map((tc, idx) => activeToolResults[idx] || {
                id: tc.id,
                name: tc.name,
                ok: false,
                output: '[Araç yürütmesi kesildi veya durduruldu — buradan devam edebilirsiniz]',
              })
              appendToolRoundToProtocol(provider.protocol, snapshot, activeToolRes, padded)
            }
            compactProtocolToolOutputs(provider.protocol, snapshot, { maxTotalChars: 200_000, keepRecent: 10, maxStaleChars: 800 })
            const queued = entry.steers.get(id)
            if (queued && queued.length && includePendingTools) {
              const drained = queued.splice(0, queued.length)
              appendSteerMessagesToProtocol(provider.protocol, snapshot, '', drained)
            }
            saveTurnCheckpoint(convId, id, {
              protocol: provider.protocol,
              ref,
              cwd: executor.cwd,
              toolsMode,
              systemPrompt,
              protocolMessages: snapshot,
              partialAnswer: answer,
              partialReasoning: reasoningFull,
              toolRoundOffset: currentRoundTurn,
            }, chatDir)
          } catch {}
        }

        for (let turn = 1; turn <= maxToolTurns; turn++) {
          currentRoundTurn = toolTurnOffset + turn
          if (turn > 1 || hasCheckpointMsgs) compactProtocolToolOutputs(provider.protocol, protocolMessages)
          let sepAdded = false
          const turnHadAnswerBefore = answer.length > 0
          const onTurnDelta = d => {
            if (turnHadAnswerBefore && !sepAdded && d) {
              sepAdded = true
              pushDelta('\n\n')
            }
            pushDelta(d)
          }
          const onToolDelta = info => {
            if (finished || controller.signal.aborted || !info?.name || !(info.argsChars > 0)) return
            hasToolStream = true
            const now = Date.now()
            if (now - lastToolProgressAt < 700) return
            lastToolProgressAt = now
            const statusText = `${info.name} · argüman üretiliyor (${info.argsChars} krk)`
            void evaluate(entry, `globalThis.__agySupplierHost?.heartbeat?.(${JSON.stringify(id)}, ${JSON.stringify(convId)}, ${JSON.stringify(statusText)}) ? 1 : 0`).catch(() => {})
          }

          let res
          try {
            res = await streamTurnWithTools({
              ref: provider,
              messages: protocolMessages,
              system: systemOverride,
              reasoning: String(payload.reasoning || '').slice(0, 16),
              tools: executor.definitions,
              idleTimeoutMs: streamIdleMs,
              signal: controller.signal,
              providers,
              onDelta: onTurnDelta,
              onReasoning: pushReasoning,
              onToolDelta,
              onConnected,
              onKeepalive,
            })
            systemOverride = systemPrompt
            trackUsage(res.usage, res.genMs, (res.text?.length || 0) + (res.reasoning?.length || 0))
          } catch (err) {
            if (turn === 1 && !answer && hasImages && !imagesStripped && isImagesUnsupportedError(err?.message || err)) {
              imagesStripped = true
              protocolMessages = formatProtocolMessages(textOnlyMessages(), provider.protocol)
              pushDelta('> Mevcut model görsel girdiyi desteklemiyor; otomatik olarak salt metin moduna geçildi.\n\n')
              turn -= 1
              continue
            }
            if (turn === 1 && !answer && isToolsUnsupportedError(err?.message || err)) {
              const fallbackMsgs = imagesStripped ? textOnlyMessages() : messages
              await streamCompletion({
                ref,
                messages: fallbackMsgs,
                system: plainSystem,
                reasoning: String(payload.reasoning || '').slice(0, 16),
                signal: controller.signal,
                providers,
                onDelta: pushDelta,
                onReasoning: pushReasoning,
                onConnected,
                onKeepalive,
              })
              endedOnTools = false
              break
            }
            throw err
          }

          if (!res.toolCalls?.length) {
            const hasTurnText = Boolean(String(res.text || '').trim())
            if (!hasTurnText && !controller.signal.aborted) {
              if (emptyRetries < 1 && turn < maxToolTurns) {
                emptyRetries += 1
                systemOverride = `${systemPrompt}\n\n[Sistem Notu] Önceki adımda model yanıt veya araç çağrısı üretmeden durdu; kaldığın yerden devam et.`
                continue
              }
              if (!answer.trim()) {
                throw new Error('Sağlayıcı modeli geçerli bir yanıt veya araç çağrısı üretmeden akışı sonlandırdı (üst akış duraksaması veya zaman aşımı).')
              }
              pushDelta('\n\n> [Uyarı: Sağlayıcı sonraki adımda boş yanıt döndürdü; "Devam Et" veya "Yeniden Dene" ile sürdürebilirsiniz.]')
              endedOnTools = false
              break
            }
            if ((res.finishReason === 'length' || res.finishReason === 'max_tokens' || res.finishReason === 'MAX_TOKENS') && lengthRetries < 2 && turn < maxToolTurns) {
              lengthRetries += 1
              appendContinuationUserMessage(provider.protocol, protocolMessages, res.text || '', 'Yanıt çıktı sınırında kesildi; kaldığın yerden devam et ve kalan dosya veya adımları tamamla.')
              saveCheckpointFn()
              continue
            }
            if (toolsMode === 'full' && mixCfg.autoSyntaxCheck !== false && !controller.signal.aborted && syntaxRetries < 2 && turn < maxToolTurns) {
              const syn = await executor.verifyModifiedSyntax?.()
              if (syn?.checked?.length) {
                const synEvId = `${toolTurnOffset + turn}_verify_syntax`
                await emitToolEvent({
                  id: synEvId,
                  name: 'verify_syntax',
                  args: { path: syn.checked.join(', ') },
                  status: syn.errors.length ? 'error' : 'ok',
                  summary: syn.errors.length ? `${syn.errors.length} hata` : `${syn.checked.length} dosya temiz`,
                })
                if (syn.errors.length) {
                  syntaxRetries += 1
                  const errDetail = syn.errors.map(e => `- ${e.path}: ${e.message}`).join('\n')
                  appendContinuationUserMessage(
                    provider.protocol,
                    protocolMessages,
                    res.text || '',
                    `[Otomatik Sözdizimi Doğrulaması Başarısız] Değiştirdiğin dosyalarda sözdizimi hatası yakalandı:\n${errDetail}\nLütfen hatayı düzeltip doğrulamayı tamamla.`,
                  )
                  saveCheckpointFn()
                  continue
                }
              }
            }
            if (drainPendingSteers(provider.protocol, protocolMessages, res.text || '')) {
              saveCheckpointFn()
              continue
            }
            endedOnTools = false
            break
          }
          emptyRetries = 0
          endedOnTools = true

          activeToolRes = res
          activeToolResults = []
          for (const tc of res.toolCalls) {
            if (controller.signal.aborted) break
            const evId = `${toolTurnOffset + turn}_${tc.id || tc.name}`
            await emitToolEvent({ id: evId, name: tc.name, args: tc.arguments, status: 'running' })
            const result = await executor.execute(tc.name, tc.arguments)
            await emitToolEvent({
              id: evId,
              name: tc.name,
              args: tc.arguments,
              status: result.ok ? 'ok' : 'error',
              summary: result.summary,
              ...(result.meta ? { meta: result.meta } : {}),
            })
            activeToolResults.push({ id: tc.id, name: tc.name, ok: result.ok, output: result.output })
          }
          if (controller.signal.aborted) {
            throw controller.signal.reason || new Error('İstek iptal edildi')
          }
          appendToolRoundToProtocol(provider.protocol, protocolMessages, res, activeToolResults)
          activeToolRes = null
          activeToolResults = []
          drainPendingSteers(provider.protocol, protocolMessages, '')
          saveCheckpointFn()
        }

        if (endedOnTools && !controller.signal.aborted) {
          let sepAdded = false
          const turnHadAnswerBefore = answer.length > 0
          await streamTurnWithTools({
            ref: provider,
            messages: protocolMessages,
            system: `${systemPrompt}\n\n[Sistem Notu] Araç çağırma adım sınırına (${maxToolTurns}) ulaşıldı. Yeni araç çağırmadan elde ettiğin verilerle yanıtı özetleyip tamamla.`,
            reasoning: String(payload.reasoning || '').slice(0, 16),
            tools: executor.definitions,
            idleTimeoutMs: streamIdleMs,
            signal: controller.signal,
            providers,
            onDelta: d => {
              if (turnHadAnswerBefore && !sepAdded && d) {
                sepAdded = true
                pushDelta('\n\n')
              }
              pushDelta(d)
            },
            onReasoning: pushReasoning,
            onConnected,
            onKeepalive,
          }).catch(() => {})
        }
      }

      finished = true
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null }
      pendingDelta = ''
      pendingReasoning = ''
      await flushChain.catch(() => {})
      recordSuccess(ref, Date.now() - reqState.startedAt, healthStore)
      deleteTurnCheckpoint(convId, id, chatDir)
      if (resumeTurnId && resumeTurnId !== id) deleteTurnCheckpoint(convId, resumeTurnId, chatDir)
      const usageMeta = buildUsageMeta()
      const undoFiles = typeof undoSnapshotsFn === 'function' ? undoSnapshotsFn() : []
      const completeMeta = {
        ...(usageMeta ? { usage: usageMeta } : {}),
        ...(undoFiles.length ? { undoFiles } : {}),
      }
      await evaluate(entry, `globalThis.__agySupplierHost?.complete(${JSON.stringify(id)}, ${JSON.stringify(answer)}, ${JSON.stringify(convId)}, ${JSON.stringify(reasoningFull)}, ${JSON.stringify(completeMeta)}) ? 1 : 0`).catch(() => {})
      lastRequest = { ...reqState, ms: Date.now() - reqState.startedAt, status: 'ok', chars: answer.length, ...(usageMeta ? { usage: usageMeta } : {}) }
    } catch (error) {
      finished = true
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null }
      pendingDelta = ''
      pendingReasoning = ''
      await flushChain.catch(() => {})
      if (typeof saveCheckpointFn === 'function') {
        saveCheckpointFn(true)
      }
      const usageMeta = buildUsageMeta()
      const undoFiles = typeof undoSnapshotsFn === 'function' ? undoSnapshotsFn() : []
      const failMeta = {
        ...(usageMeta ? { usage: usageMeta } : {}),
        ...(undoFiles.length ? { undoFiles } : {}),
      }
      const reasonMsg = controller.signal.reason?.message || ''
      const userStopped = controller.signal.aborted && reasonMsg === 'Kullanıcı üretimi durdurdu'
      if (userStopped) {
        await evaluate(entry, `globalThis.__agySupplierHost?.stopped(${JSON.stringify(id)}, ${JSON.stringify(convId)}, ${JSON.stringify(failMeta)}) ? 1 : 0`).catch(() => {})
        lastRequest = { ...reqState, ms: Date.now() - reqState.startedAt, status: 'stopped', chars: answer.length }
      } else {
        const rawErr = error?.name === 'AbortError' ? (reasonMsg || error.message || 'İstek iptal edildi veya zaman aşımına uğradı') : (error?.message || error)
        const message = redact(rawErr)
        recordFailure(ref, message, healthStore)
        await evaluate(entry, `globalThis.__agySupplierHost?.error(${JSON.stringify(id)}, ${JSON.stringify(message)}, ${JSON.stringify(convId)}, ${JSON.stringify(failMeta)}) ? 1 : 0`).catch(() => {})
        lastRequest = { ...reqState, ms: Date.now() - reqState.startedAt, status: 'error', error: message }
      }
    } finally {
      clearTimeout(timeout)
      clearInterval(heartbeatTimer)
      entry.aborts.delete(id)
      entry.steers.delete(id)
      entry.requestMeta.delete(id)
    }
  }

  async function connect(target) {
    const cdp = await connectCdp(target.webSocketDebuggerUrl)
    const entry = {
      id: target.id,
      title: target.title || '',
      url: target.url || '',
      cdp,
      injected: false,
      aborts: new Map(),
      steers: new Map(),
      requestMeta: new Map(),
      lastCatalogRevision: -1,
    }
    entry.cdp.onEvent(message => {
      if (message.method !== 'Runtime.bindingCalled' || message.params?.name !== '__agySupplierBridge') return
      let payload
      try { payload = JSON.parse(message.params.payload || '') } catch { return }
      void handleRequest(entry, payload)
    })
    entry.cdp.onClose(() => {
      if (sockets.get(target.id) === entry) cleanupEntry(target.id)
    })
    sockets.set(target.id, entry)
    await install(entry)
    return entry
  }

  async function pages() {
    let port
    try {
      port = readFileSync(portFile, 'utf8').split(/\r?\n/)[0].trim()
    } catch {
      cdpState = 'missing'
      note(`DevToolsActivePort bulunamadı: ${portFile}`)
      return []
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(4000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const list = await response.json()
      cdpState = 'ok'
      return list.filter(targetPage).filter(t => t.webSocketDebuggerUrl)
    } catch (error) {
      cdpState = 'unreachable'
      note(`CDP sayfa listesi okunamadı: ${error?.message || error}`)
      return []
    }
  }

  async function tick() {
    if (stopped || busy) return
    busy = true
    try {
      const list = await pages()
      const ids = new Set(list.map(t => t.id))
      for (const id of [...sockets.keys()]) {
        if (!ids.has(id)) cleanupEntry(id)
      }
      let hadError = false
      for (const target of list) {
        if (stopped) break
        try {
          let entry = sockets.get(target.id)
          if (!entry) {
            entry = await connect(target)
            continue
          }
          entry.title = target.title || entry.title
          entry.url = target.url || entry.url
          const marker = await evaluate(entry, 'globalThis.__agySupplier?.version ?? null').catch(() => null)
          if (marker !== VERSION) {
            entry.injected = false
            catalogSignature.delete(entry.id)
            mixSignature.delete(entry.id)
            entry.lastCatalogRevision = -1
            await install(entry)
          } else {
            await pushCatalog(entry)
            await pushMixConfig(entry)
          }
        } catch (error) {
          hadError = true
          cleanupEntry(target.id)
          note(redact(error))
        }
      }
      if (!hadError && list.length > 0) lastError = ''
      installedPages = [...sockets.values()].filter(x => x.injected).length
    } finally {
      busy = false
    }
  }

  const timer = setInterval(() => void tick(), 1500)
  timer.unref?.()
  void tick()

  const activeRequests = () => {
    let count = 0
    for (const entry of sockets.values()) count += entry.aborts.size
    return count
  }

  return {
    setCatalog() { catalogPushRevision++; void tick() },
    activeRequests,
    setWorkspace(dir) {
      activeWorkspace = String(dir || '').trim()
      return activeWorkspace
    },
    syncMixConfig() {
      for (const entry of sockets.values()) {
        void pushMixConfig(entry, true).catch(() => {})
      }
    },
    stop() {
      stopped = true
      clearInterval(timer)
      for (const entry of [...sockets.values()]) {
        for (const [id, controller] of entry.aborts.entries()) {
          const convId = entry.requestMeta.get(id)?.convId || ''
          void evaluate(entry, `globalThis.__agySupplierHost?.error(${JSON.stringify(id)}, "Eklenti servisi yeniden başlatıldı veya durduruldu, lütfen tekrar deneyin", ${JSON.stringify(convId)}) ? 1 : 0`).catch(() => {})
          controller.abort(new Error('Eklenti servisi yeniden başlatıldı veya durduruldu, lütfen tekrar deneyin'))
        }
        entry.aborts.clear()
        entry.requestMeta.clear()
        setTimeout(() => { try { entry.cdp.close() } catch {} }, 40).unref?.()
      }
      sockets.clear()
      catalogSignature.clear()
      mixSignature.clear()
      installedPages = 0
    },
    status() {
      const pub = publicCatalog(getCatalog())
      return {
        version: VERSION,
        cdpState,
        installedPages,
        activeRequests: activeRequests(),
        activeWorkspace,
        pages: [...sockets.values()].map(entry => ({ id: entry.id, title: entry.title, injected: entry.injected })),
        models: pub.reduce((count, p) => count + p.models.length, 0),
        providers: pub.map(p => ({ id: p.id, name: p.name, protocol: p.protocol, models: p.models.length })),
        mixConfig: loadMixConfig(mixStore),
        lastRequest,
        lastError,
        portFile,
      }
    },
  }
}
