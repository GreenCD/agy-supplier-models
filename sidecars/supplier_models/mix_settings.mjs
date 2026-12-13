import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { loadHealthStore } from './health.mjs'
import { loadCatalog, publicCatalog } from './provider.mjs'

export function defaultMixStore() {
  return process.env.AGY_SUPPLIER_MIX_STORE
    || join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-supplier-models', 'mix-settings.json')
}

const CHAT_TOOLS_MODES = new Set(['off', 'web_readonly', 'full'])
export const DEFAULT_CHAT_TOOL_TURNS = 30
export const DEFAULT_CHAT_TIMEOUT_SEC = 600
export const MAX_CUSTOM_SYSTEM_CHARS = 32_000

function clampInt(value, min, max, fallback) {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.max(min, Math.min(max, Math.floor(num)))
}

export function normalizeMixConfig(raw) {
  const mode = String(raw?.chatToolsMode || '').trim()
  return {
    blindReviewMix: Boolean(raw?.blindReviewMix),
    swarmMix: Boolean(raw?.swarmMix),
    chatToolsMode: CHAT_TOOLS_MODES.has(mode) ? mode : 'web_readonly',
    chatMaxToolTurns: clampInt(raw?.chatMaxToolTurns, 1, 500, DEFAULT_CHAT_TOOL_TURNS),
    chatTimeoutSec: clampInt(raw?.chatTimeoutSec, 60, 7200, DEFAULT_CHAT_TIMEOUT_SEC),
    useAgentsMd: Boolean(raw?.useAgentsMd),
    allowOutsideWorkspace: Boolean(raw?.allowOutsideWorkspace),
    autoSyntaxCheck: raw?.autoSyntaxCheck !== false,
    customSystemPrompt: typeof raw?.customSystemPrompt === 'string'
      ? raw.customSystemPrompt.slice(0, MAX_CUSTOM_SYSTEM_CHARS)
      : '',
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : '',
  }
}

export function loadMixConfig(storePath = defaultMixStore()) {
  try {
    const parsed = JSON.parse(readFileSync(storePath, 'utf8'))
    return normalizeMixConfig(parsed)
  } catch {
    return normalizeMixConfig(null)
  }
}

export function saveMixConfig(patch = {}, storePath = defaultMixStore()) {
  const prev = loadMixConfig(storePath)
  const next = normalizeMixConfig({
    ...prev,
    ...(typeof patch === 'object' && patch ? patch : {}),
    updatedAt: new Date().toISOString(),
  })
  const dir = dirname(storePath)
  mkdirSync(dir, { recursive: true })
  const tmp = `${storePath}.${process.pid}.${Date.now()}.tmp`
  const payload = JSON.stringify(next, null, 2)
  try {
    writeFileSync(tmp, payload, 'utf8')
    renameSync(tmp, storePath)
  } catch {
    try { unlinkSync(tmp) } catch {}
    writeFileSync(storePath, payload, 'utf8')
  }
  return next
}

export function buildMixPolicyMessage(mixConfig, catalog = loadCatalog(), healthData = loadHealthStore()) {
  const cfg = normalizeMixConfig(mixConfig)
  if (!cfg.blindReviewMix && !cfg.swarmMix) return ''

  const now = Date.now()
  const pub = publicCatalog(catalog)
  const formatModel = m => {
    const h = healthData?.[m.ref]
    if (h?.cooldownUntil > now) {
      const mins = Math.max(1, Math.ceil((h.cooldownUntil - now) / 60_000))
      return `${m.model} (${m.ref}) [beklemede, ~${mins} dk sonra açılır; mümkünse atla]`
    }
    if (h?.ewmaMs > 0) {
      return `${m.model} (${m.ref}) [~${Math.round(h.ewmaMs / 100) / 10}s]`
    }
    return `${m.model} (${m.ref})`
  }
  const modelLines = pub.length
    ? pub.map(p => `- ${p.name} [${p.protocol}]: ${p.models.map(formatModel).join(', ')}`).join('\n')
    : '- Kullanılabilir harici sağlayıcı modeli bulunamadı (önce `supplier_list_models` ile kontrol edebilirsin).'

  const lines = [
    '[Sağlayıcı Hibrit İşbirliği Politikası Aktif — Ana Model Otonom Yönlendirmesi]',
    `Mevcut anahtarlar: Çoklu Model Paralel Kör İnceleme=${cfg.blindReviewMix ? 'Açık' : 'Kapalı'}; Swarm Harici Ajanlar=${cfg.swarmMix ? 'Açık' : 'Kapalı'}.`,
    'Model seçim ve görev dağılımı kararı tamamen ana modele aittir; kullanıcıya tek tek model sormana gerek yok.',
    '',
    'Kullanılabilir harici sağlayıcı modelleri:',
    modelLines,
    '',
    'Otonom kurallar:',
  ]

  if (cfg.blindReviewMix) {
    lines.push(
      '1. [Paralel Kör İnceleme Aktif] Karmaşık mimari tasarım, Code Review, zor hata ayıklama, alternatif kıyaslaması veya yüksek riskli değişikliklerde yukarıdaki tamamlayıcı 2–3 modeli seçip `supplier_parallel` (veya tekil karşılaştırma için `supplier_ask`) çağır; sonuçları çapraz doğrulayıp nihai kararı kendin uygula. Basit tek satırlık işlerde gereksiz yere tetikleme.',
    )
  }
  if (cfg.swarmMix) {
    lines.push(
      `${cfg.blindReviewMix ? '2' : '1'}. [Swarm Harici Ajanlar Aktif] /swarm, paralel çoklu ajan geliştirme veya run_workflow orkestrasyonunda salt okunur denetim için \`supplier_agent_run(mode="read_only")\`, bağımsız kod/test için \`mode="workspace_write"\` (aynı dosyalara paralel yazmaktan kaçınarak) veya ara doğrulama için \`supplier_parallel\` kullan.`,
    )
  }
  lines.push('Özyineleme sınırı: Eğer şu an zaten alt görev veya MCP araçsız sade bir ortamdaysan gereksiz alt çağrı yapmadan işini doğrudan tamamla.')
  return lines.join('\n')
}
