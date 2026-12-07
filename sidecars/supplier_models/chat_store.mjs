import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const MAX_SAVED_TURNS = 80
const MAX_TURN_CHARS = 200_000

export function defaultChatDir() {
  return process.env.AGY_SUPPLIER_CHAT_DIR
    || join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-supplier-models', 'chat-history')
}

export function sanitizeConversationId(convId) {
  const raw = String(convId || '').trim()
  if (!raw || raw === '/') return '__landing__'
  if (!/^[a-zA-Z0-9_-]{3,120}$/.test(raw)) return null
  return raw
}

function chatFilePath(convId, chatDir = defaultChatDir()) {
  const safeId = sanitizeConversationId(convId)
  if (!safeId) return null
  return join(chatDir, `${safeId}.json`)
}

function normalizeTurn(raw) {
  if (!raw || typeof raw !== 'object') return null
  const id = String(raw.id || '').trim().slice(0, 80)
  const prompt = String(raw.prompt || '').slice(0, MAX_TURN_CHARS)
  if (!id || !prompt) return null
  return {
    id,
    prompt,
    label: String(raw.label || '').slice(0, 200),
    ref: String(raw.ref || '').slice(0, 200),
    effort: String(raw.effort || '').slice(0, 32),
    trace: String(raw.trace || '').slice(0, MAX_TURN_CHARS),
    answer: String(raw.answer || '').slice(0, MAX_TURN_CHARS),
    at: Number(raw.at) || 0,
    nativeCountAtSend: typeof raw.nativeCountAtSend === 'number' ? raw.nativeCountAtSend : 0,
    pending: false,
    error: raw.error ? String(raw.error).slice(0, 2000) : null,
    stopped: Boolean(raw.stopped),
    ...(Array.isArray(raw.tools) ? { tools: raw.tools.slice(0, 120) } : {}),
  }
}

function writeAtomicJson(file, payload) {
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`
  try {
    writeFileSync(tmp, payload, 'utf8')
    renameSync(tmp, file)
  } catch {
    try { unlinkSync(tmp) } catch {}
    writeFileSync(file, payload, 'utf8')
  }
}

export function loadChatRecord(convId, chatDir = defaultChatDir()) {
  const file = chatFilePath(convId, chatDir)
  if (!file || !existsSync(file)) return null
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (!raw || typeof raw !== 'object') return null
    const turns = Array.isArray(raw.turns) ? raw.turns.map(normalizeTurn).filter(Boolean).slice(-MAX_SAVED_TURNS) : []
    return {
      conversationId: String(raw.conversationId || convId),
      selectionRef: String(raw.selectionRef || ''),
      turns,
      updatedAt: String(raw.updatedAt || ''),
    }
  } catch {
    return null
  }
}

export function saveChatHistory(convId, turns, chatDir = defaultChatDir()) {
  const file = chatFilePath(convId, chatDir)
  if (!file) return null
  const existing = loadChatRecord(convId, chatDir)
  const normalized = (Array.isArray(turns) ? turns : []).map(normalizeTurn).filter(Boolean).slice(-MAX_SAVED_TURNS)
  const record = {
    conversationId: String(convId || '/'),
    selectionRef: existing?.selectionRef || '',
    turns: normalized,
    updatedAt: new Date().toISOString(),
  }
  mkdirSync(chatDir, { recursive: true })
  writeAtomicJson(file, JSON.stringify(record, null, 2))
  return record
}

export function saveChatSelection(convId, selectionRef, chatDir = defaultChatDir()) {
  const file = chatFilePath(convId, chatDir)
  if (!file) return null
  const existing = loadChatRecord(convId, chatDir)
  const record = {
    conversationId: String(convId || '/'),
    selectionRef: String(selectionRef || '').slice(0, 200),
    turns: existing?.turns || [],
    updatedAt: new Date().toISOString(),
  }
  mkdirSync(chatDir, { recursive: true })
  writeAtomicJson(file, JSON.stringify(record, null, 2))
  return record
}
