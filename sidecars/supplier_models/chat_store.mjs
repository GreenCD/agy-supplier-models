import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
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
  const imageCountRaw = Number(raw.imageCount)
  const imageCount = Number.isFinite(imageCountRaw) && imageCountRaw > 0
    ? Math.min(20, Math.floor(imageCountRaw))
    : (Array.isArray(raw.images) && raw.images.length ? Math.min(20, raw.images.length) : 0)
  if (!id || (!prompt && imageCount === 0)) return null
  return {
    id,
    prompt,
    ...(imageCount > 0 ? { imageCount } : {}),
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
    ...(Array.isArray(raw.tools) ? { tools: raw.tools.slice(0, 600) } : {}),
    ...(Array.isArray(raw.steers) && raw.steers.length ? { steers: raw.steers.slice(0, 20) } : {}),
    ...(raw.usage && typeof raw.usage === 'object' ? { usage: raw.usage } : {}),
    ...(Array.isArray(raw.undoFiles) && raw.undoFiles.length ? { undoFiles: raw.undoFiles.slice(0, 60) } : {}),
    ...(raw.reverted ? { reverted: true } : {}),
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

const MAX_CHECKPOINTS_PER_CONV = 10

function checkpointFilePath(convId, turnId, chatDir = defaultChatDir()) {
  const safeConv = sanitizeConversationId(convId)
  const cleanTurn = String(turnId || '').trim()
  if (!safeConv || !/^[a-zA-Z0-9_-]{3,80}$/.test(cleanTurn)) return null
  return join(chatDir, `${safeConv}.cp-${cleanTurn}.json`)
}

export function saveTurnCheckpoint(convId, turnId, checkpoint, chatDir = defaultChatDir()) {
  const file = checkpointFilePath(convId, turnId, chatDir)
  if (!file || !checkpoint || typeof checkpoint !== 'object') return false
  try {
    mkdirSync(chatDir, { recursive: true })
    writeAtomicJson(file, JSON.stringify({ ...checkpoint, savedAt: Date.now() }))
    const safeConv = sanitizeConversationId(convId)
    const prefix = `${safeConv}.cp-`
    const files = readdirSync(chatDir)
      .filter(f => f.startsWith(prefix) && f.endsWith('.json'))
      .map(f => {
        const full = join(chatDir, f)
        try { return { full, mtime: statSync(full).mtimeMs } } catch { return { full, mtime: 0 } }
      })
      .sort((a, b) => b.mtime - a.mtime)
    for (const stale of files.slice(MAX_CHECKPOINTS_PER_CONV)) {
      try { unlinkSync(stale.full) } catch {}
    }
    return true
  } catch {
    return false
  }
}

export function loadTurnCheckpoint(convId, turnId, chatDir = defaultChatDir()) {
  const file = checkpointFilePath(convId, turnId, chatDir)
  if (!file || !existsSync(file)) return null
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    return raw && typeof raw === 'object' ? raw : null
  } catch {
    return null
  }
}

export function deleteTurnCheckpoint(convId, turnId, chatDir = defaultChatDir()) {
  const file = checkpointFilePath(convId, turnId, chatDir)
  if (!file) return false
  try {
    if (existsSync(file)) unlinkSync(file)
    return true
  } catch {
    return false
  }
}

const MAX_UNDO_PER_CONV = 15

function undoFilePath(convId, turnId, chatDir = defaultChatDir()) {
  const safeConv = sanitizeConversationId(convId)
  const cleanTurn = String(turnId || '').trim()
  if (!safeConv || !/^[a-zA-Z0-9_-]{3,80}$/.test(cleanTurn)) return null
  return join(chatDir, `${safeConv}.undo-${cleanTurn}.json`)
}

export function saveTurnUndo(convId, turnId, snapshots, chatDir = defaultChatDir()) {
  const file = undoFilePath(convId, turnId, chatDir)
  if (!file || !Array.isArray(snapshots) || !snapshots.length) return false
  try {
    mkdirSync(chatDir, { recursive: true })
    writeAtomicJson(file, JSON.stringify({ files: snapshots, savedAt: Date.now() }))
    const safeConv = sanitizeConversationId(convId)
    const prefix = `${safeConv}.undo-`
    const files = readdirSync(chatDir)
      .filter(f => f.startsWith(prefix) && f.endsWith('.json'))
      .map(f => {
        const full = join(chatDir, f)
        try { return { full, mtime: statSync(full).mtimeMs } } catch { return { full, mtime: 0 } }
      })
      .sort((a, b) => b.mtime - a.mtime)
    for (const stale of files.slice(MAX_UNDO_PER_CONV)) {
      try { unlinkSync(stale.full) } catch {}
    }
    return true
  } catch {
    return false
  }
}

export function applyTurnUndo(convId, turnId, chatDir = defaultChatDir()) {
  const file = undoFilePath(convId, turnId, chatDir)
  if (!file || !existsSync(file)) {
    return { ok: false, error: 'Bu tur için geri alma yedeği bulunamadı', restored: [], removed: [] }
  }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    const entries = Array.isArray(raw?.files) ? raw.files : []
    const restored = []
    const removed = []
    for (const entry of entries) {
      if (!entry?.absPath) continue
      if (!entry.existed) {
        if (existsSync(entry.absPath)) {
          unlinkSync(entry.absPath)
          removed.push(entry.relPath || entry.absPath)
        }
      } else {
        mkdirSync(join(entry.absPath, '..'), { recursive: true })
        writeFileSync(entry.absPath, String(entry.beforeContent ?? ''), 'utf8')
        restored.push(entry.relPath || entry.absPath)
      }
    }
    try { unlinkSync(file) } catch {}
    return { ok: true, restored, removed }
  } catch (err) {
    return { ok: false, error: `Geri alma başarısız: ${err?.message || err}`, restored: [], removed: [] }
  }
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
