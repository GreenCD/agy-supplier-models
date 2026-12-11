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
    chatMaxToolTurns: clampInt(raw?.chatMaxToolTurns, 1, 150, DEFAULT_CHAT_TOOL_TURNS),
    chatTimeoutSec: clampInt(raw?.chatTimeoutSec, 60, 1800, DEFAULT_CHAT_TIMEOUT_SEC),
    useAgentsMd: Boolean(raw?.useAgentsMd),
    allowOutsideWorkspace: Boolean(raw?.allowOutsideWorkspace),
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
      return `${m.model} (${m.ref}) [冷却中，约${mins}分钟后恢复，优先避开]`
    }
    if (h?.ewmaMs > 0) {
      return `${m.model} (${m.ref}) [~${Math.round(h.ewmaMs / 100) / 10}s]`
    }
    return `${m.model} (${m.ref})`
  }
  const modelLines = pub.length
    ? pub.map(p => `- ${p.name} [${p.protocol}]: ${p.models.map(formatModel).join(', ')}`).join('\n')
    : '- 当前未检测到可用第三方模型（可先用 supplier_list_models 复查）。'

  const lines = [
    '[供应商混合协作策略已开启 — 主力模型自主调度指令]',
    `当前开关状态：多模型并发盲评混合第三方=${cfg.blindReviewMix ? '开启' : '关闭'}；蜂群模式混合启用第三方=${cfg.swarmMix ? '开启' : '关闭'}。`,
    '调度权全权交给当前主力模型自行判断，无需向用户逐一询问具体模型或分工。',
    '',
    '可用第三方供应商模型清单：',
    modelLines,
    '',
    '自主协作规则：',
  ]

  if (cfg.blindReviewMix) {
    lines.push(
      '1. 【并发盲评混合启用】面对复杂架构设计、Code Review、疑难排障、多方案权衡、高风险改动或对比评审类请求时，请主动从中挑选 2–3 个互补的第三方模型，调用 `supplier_parallel` 并发盲评（或 `supplier_ask` 专项对照），交叉去重后由你做最终裁决并落盘。简单事实问答或单行机械操作无需强行触发。',
    )
  }
  if (cfg.swarmMix) {
    lines.push(
      `${cfg.blindReviewMix ? '2' : '1'}. 【蜂群模式混合启用】执行 /swarm（蜂群）、多智能体并行开发或 run_workflow 编排时，请主动采用「Gemini 原生智能体 + 第三方模型」混合编排：根据子任务性质自主将适合的模型分派给 \`supplier_agent_run\`（只读审计用 mode="read_only"，独立编码与单测用 mode="workspace_write" 并按需开启 allowCommands=true，严格避免与原生工人并发编辑同一批文件）或用 \`supplier_parallel\` 做阶段交叉验收，无需用户手动指定模型分工。`,
    )
  }
  lines.push('防套娃约束：若当前你本身已处于单轮受委派子任务或无 MCP 工具的精简环境，请直接完成本职工作，勿做无意义递归调用。')
  return lines.join('\n')
}
