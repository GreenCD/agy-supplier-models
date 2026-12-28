import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { webFetch, webSearch } from './web_tools.mjs'

const SKIP_DIRS = new Set(['.git', 'node_modules', '.next', 'dist', 'build', '.venv', 'venv', '__pycache__', 'target'])
const MAX_READ_BYTES = 64 * 1024
const MAX_READ_LINES = 800
const DEFAULT_READ_LINES = 400
const MAX_SEARCH_FILE_BYTES = 2 * 1024 * 1024
const MAX_CMD_BYTES = 48 * 1024
const MAX_DIFF_PREVIEW_CHARS = 2400

const DANGEROUS_COMMAND_PATTERNS = [
  { re: /\brm\s+-[a-z]*r[a-z]*f\s+(?:\/|~|\.\.|[a-z]:\\)/i, reason: '禁止递归强制删除根目录、上级目录或盘符路径' },
  { re: /\bRemove-Item\b[^\n]*-Recurse[^\n]*(?:\.\.|[a-z]:\\)/i, reason: '禁止递归删除工作区外路径' },
  { re: /\b(?:del|erase)\s+\/[sqf]/i, reason: '禁止批量强制删除命令' },
  { re: /\b(?:rd|rmdir)\s+\/s/i, reason: '禁止递归目录删除命令' },
  { re: /\b(?:format\s+[a-z]:|mkfs\.)/i, reason: '禁止磁盘格式化命令' },
  { re: /\bgit\s+push\s+(?:--force|-f)\b/i, reason: '禁止 git 强推 (push --force)' },
  { re: /\bgit\s+reset\s+--hard\b/i, reason: '禁止 git reset --hard 破坏工作区' },
  { re: /\bgit\s+clean\s+-[a-z]*f[a-z]*d/i, reason: '禁止 git clean 强制清扫未跟踪文件' },
  { re: /ai-providers\.json|\.gemini[\\/](?:antigravity[\\/](?:plugin_data|sidecar_data|lib|browser_sandbox)|config[\\/])|\.ssh[\\/]id_|\.aws[\\/]credentials|ANTIGRAVITY_CSRF_TOKEN/i, reason: '禁止访问敏感凭据或 Antigravity 内部配置路径' },
]

export function checkCommandPolicy(command) {
  const cmd = String(command || '').trim()
  if (!cmd) return { allowed: false, reason: '空命令' }
  for (const rule of DANGEROUS_COMMAND_PATTERNS) {
    if (rule.re.test(cmd)) return { allowed: false, reason: rule.reason }
  }
  return { allowed: true }
}

export function buildSafeEnv(baseEnv = process.env) {
  const clean = {}
  for (const [k, v] of Object.entries(baseEnv || {})) {
    if (/(?:API_KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL|PRIVATE_KEY|COOKIE|BEARER)/i.test(k)) continue
    if (v !== undefined) clean[k] = v
  }
  return clean
}

export function defaultAuditLog() {
  return process.env.AGY_SUPPLIER_AUDIT_LOG
    || path.join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-supplier-models', 'command-audit.jsonl')
}

function appendCommandAudit(entry, auditLog = defaultAuditLog()) {
  try {
    mkdirSync(path.dirname(auditLog), { recursive: true })
    appendFileSync(auditLog, `${JSON.stringify(entry)}\n`, 'utf8')
  } catch {}
}

const SENSITIVE_PATH_RE = /ai-providers\.json|\.gemini[\\/](?:antigravity[\\/](?:plugin_data|sidecar_data|lib|browser_sandbox)|config[\\/])|\.ssh[\\/]id_|\.aws[\\/]credentials|ANTIGRAVITY_CSRF_TOKEN/i

export function resolveSafePath(rootDir, targetPath = '.', { allowOutside = false } = {}) {
  if (!rootDir) throw new Error('cwd 不能为空')
  const rootReal = realpathSync(String(rootDir))
  if (!statSync(rootReal).isDirectory()) throw new Error(`cwd 不是目录：${rootDir}`)

  let raw = String(targetPath || '.').trim() || '.'
  if (allowOutside && (raw === '~' || raw.startsWith('~/') || raw.startsWith('~\\'))) {
    raw = path.join(homedir(), raw.slice(1))
  }
  const resolved = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(rootReal, raw)

  const tail = []
  let cur = resolved
  while (!existsSync(cur)) {
    const parent = path.dirname(cur)
    if (parent === cur) break
    tail.unshift(path.basename(cur))
    cur = parent
  }
  const baseReal = existsSync(cur) ? realpathSync(cur) : cur
  const canonical = tail.length ? path.join(baseReal, ...tail) : baseReal

  if (SENSITIVE_PATH_RE.test(canonical)) {
    throw new Error(`Güvenlik politikası: hassas yapılandırma/kimlik bilgisi yoluna erişilemez (${raw})`)
  }

  const rel = path.relative(rootReal, canonical)
  const isOutside = rel.startsWith('..') || path.isAbsolute(rel)
  if (!allowOutside && isOutside) {
    throw new Error(`路径越界：禁止访问工作区之外的路径 (${raw})`)
  }
  return {
    absPath: canonical,
    relPath: isOutside ? canonical.replace(/\\/g, '/') : (rel ? rel.replace(/\\/g, '/') : '.'),
  }
}

export function getToolDefinitions({ mode = 'read_only', allowCommands = false, allowWeb = true, hasWorkspace = true } = {}) {
  const defs = []

  if (allowWeb) {
    defs.push(
      {
        name: 'web_search',
        description: 'Search the public internet for current documentation, news, errors, or references.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Search query keywords.' },
            maxResults: { type: 'integer', description: 'Number of results (1-10, default 6).' },
          },
          required: ['query'],
        },
      },
      {
        name: 'web_fetch',
        description: 'Fetch and extract readable text from a public http/https webpage or JSON endpoint. Large pages return a structural Document Map and cache for 30 min; pass query or startLine/endLine for fast filtered follow-ups.',
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string', description: 'Public http:// or https:// URL to fetch.' },
            maxChars: { type: 'integer', description: 'Max characters to return (500-40000, default 16000).' },
            query: { type: 'string', description: 'Optional case-insensitive keyword filter to extract matching sections from the page (uses cached body when available).' },
            startLine: { type: 'integer', description: 'Optional 1-based start line for reading a specific section from cached/fetched page.' },
            endLine: { type: 'integer', description: 'Optional 1-based end line.' },
            fresh: { type: 'boolean', description: 'Bypass 30-min cache and re-fetch live (default false).' },
          },
          required: ['url'],
        },
      },
    )
  }

  if (hasWorkspace) {
    defs.push(
      {
        name: 'list_dir',
        description: 'List files and subdirectories inside the workspace.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Relative directory path inside workspace (default ".").' },
            maxDepth: { type: 'integer', description: 'Max recursion depth (1-6, default 3).' },
            maxEntries: { type: 'integer', description: 'Max entries to return (1-1000, default 400).' },
          },
        },
      },
      {
        name: 'find_files',
        description: 'Find files in the workspace by filename substring or glob pattern (e.g. "*.mjs", "config").',
        parameters: {
          type: 'object',
          properties: {
            pattern: { type: 'string', description: 'Filename glob (with * / ?) or case-insensitive substring.' },
            path: { type: 'string', description: 'Relative subdirectory inside workspace (default ".").' },
            maxResults: { type: 'integer', description: 'Max paths to return (1-500, default 150).' },
          },
          required: ['pattern'],
        },
      },
      {
        name: 'search_files',
        description: 'Search text or regex matches across files inside the workspace.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Search string or regex pattern.' },
            path: { type: 'string', description: 'Relative subdirectory or file path (default ".").' },
            isRegex: { type: 'boolean', description: 'Interpret query as RegExp (default false).' },
            maxResults: { type: 'integer', description: 'Max matched lines (1-500, default 120).' },
          },
          required: ['query'],
        },
      },
      {
        name: 'batch_search',
        description: 'Run 1-10 text or regex queries in a single tool call to avoid extra turns.',
        parameters: {
          type: 'object',
          properties: {
            queries: {
              type: 'array',
              description: 'Queries to execute ({ query, path?, isRegex?, outputMode?, maxResults? }, max 10).',
              items: {
                type: 'object',
                properties: {
                  query: { type: 'string', description: 'Search string or regex pattern.' },
                  path: { type: 'string', description: 'Relative subdirectory or file path (default ".").' },
                  isRegex: { type: 'boolean', description: 'Interpret query as RegExp (default false).' },
                  outputMode: { type: 'string', description: '"content" (default), "files_with_matches", or "count".' },
                  maxResults: { type: 'integer', description: 'Max results per query (1-200, default 40).' },
                },
                required: ['query'],
              },
            },
          },
          required: ['queries'],
        },
      },
      {
        name: 'quick_outline',
        description: 'List functions, classes, structs, or headings with line numbers across 1-20 files (including nested IIFE functions) before targeted read_file.',
        parameters: {
          type: 'object',
          properties: {
            paths: {
              type: 'array',
              description: 'Workspace file paths to outline (1-20 items).',
              items: { type: 'string' },
            },
          },
          required: ['paths'],
        },
      },
      {
        name: 'read_file',
        description: 'Read line-numbered UTF-8 file contents from the workspace (up to 400 lines by default, max 800 lines / 64 KB per call).',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Relative file path inside workspace.' },
            startLine: { type: 'integer', description: '1-based start line (default 1).' },
            endLine: { type: 'integer', description: '1-based inclusive end line (default startLine + 399, max startLine + 799).' },
          },
          required: ['path'],
        },
      },
      {
        name: 'read_files',
        description: 'Read 1-8 workspace files in a single tool call (up to 64 KB total). Reduces round trips when inspecting multiple related files.',
        parameters: {
          type: 'object',
          properties: {
            files: {
              type: 'array',
              description: 'List of files to read ({ path, startLine?, endLine? }, max 8 items).',
              items: {
                type: 'object',
                properties: {
                  path: { type: 'string', description: 'Relative or allowed file path.' },
                  startLine: { type: 'integer', description: '1-based start line (default 1).' },
                  endLine: { type: 'integer', description: '1-based inclusive end line (default startLine + 399).' },
                },
                required: ['path'],
              },
            },
          },
          required: ['files'],
        },
      },
    )

    if (mode === 'workspace_write') {
      defs.push(
        {
          name: 'write_file',
          description: 'Create, overwrite, or append to a UTF-8 file inside the workspace.',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Relative file path inside workspace.' },
              content: { type: 'string', description: 'Full file content (or chunk when append=true).' },
              append: { type: 'boolean', description: 'Append content to existing file instead of overwriting (default false).' },
            },
            required: ['path', 'content'],
          },
        },
        {
          name: 'edit_file',
          description: 'Replace one exact target string or multiple edits atomically in an existing workspace file.',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Relative file path inside workspace.' },
              target: { type: 'string', description: 'Exact existing text to replace (for single edit).' },
              replacement: { type: 'string', description: 'Replacement text (for single edit).' },
              replaceAll: { type: 'boolean', description: 'Replace all occurrences (default false).' },
              edits: {
                type: 'array',
                description: 'Multiple { target, replacement, replaceAll? } edits applied atomically in order.',
                items: {
                  type: 'object',
                  properties: {
                    target: { type: 'string', description: 'Exact existing text to replace.' },
                    replacement: { type: 'string', description: 'Replacement text.' },
                    replaceAll: { type: 'boolean', description: 'Replace all occurrences (default false).' },
                  },
                  required: ['target', 'replacement'],
                },
              },
            },
            required: ['path'],
          },
        },
        {
          name: 'delete_file',
          description: 'Delete an existing file inside the workspace.',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Relative file path inside workspace.' },
            },
            required: ['path'],
          },
        },
      )
      if (allowCommands) {
        const shellDesc = process.platform === 'win32'
          ? 'Run a command on Windows (cwd = workspace root). Runs via cmd.exe by default (dir, type, where, echo, git, node, python, npm) or automatically via powershell.exe when PowerShell cmdlets ($env:, Get-ChildItem, Get-Content, etc.) are detected. Use search_files instead of findstr /s. Do NOT use bash commands like ls, pwd, cat, grep, or rm -rf.'
          : `Run a POSIX /bin/sh shell command on ${process.platform} (cwd = workspace root).`
        defs.push({
          name: 'run_command',
          description: shellDesc,
          parameters: {
            type: 'object',
            properties: {
              command: { type: 'string', description: 'Shell command to execute.' },
              timeoutMs: { type: 'integer', description: 'Timeout in ms (5000-300000, default 60000).' },
            },
            required: ['command'],
          },
        })
      }
    }
  }
  return defs
}

function clamp(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.floor(n)))
}

function globToRegex(pattern) {
  const raw = String(pattern || '').trim()
  if (!raw) return null
  if (!/[*?]/.test(raw)) return null
  const escaped = raw.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp(`^${escaped}$`, 'i')
}

function execShell(command, cwd, timeout, env) {
  return new Promise(resolve => {
    if (process.platform !== 'win32') {
      const child = execFile('/bin/sh', ['-c', command], { cwd, timeout, maxBuffer: 2 * 1024 * 1024, env }, (error, stdout, stderr) => {
        const code = error
          ? (typeof error.code === 'number' ? error.code : (error.killed ? 'TIMEOUT' : 1))
          : 0
        resolve({ code, stdout: String(stdout || ''), stderr: String(stderr || ''), killed: Boolean(error?.killed) })
      })
      try { child.stdin?.end?.() } catch {}
      return
    }
    const needsPowerShell = /\b(?:Get|Set|New|Remove|Test|Select|Out|ForEach|Where|ConvertTo|ConvertFrom|Invoke|Start|Stop)-[A-Za-z]+|\$env:|\$PSVersionTable|\|\s*Out-String/i.test(command)
    const file = needsPowerShell ? 'powershell.exe' : (process.env.COMSPEC || 'cmd.exe')
    const args = needsPowerShell
      ? ['-NoProfile', '-NonInteractive', '-Command', command]
      : ['/d', '/s', '/c', `"${command}"`]
    const child = execFile(file, args, {
      cwd,
      timeout,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      windowsVerbatimArguments: !needsPowerShell,
      env,
    }, (error, stdout, stderr) => {
      const code = error
        ? (typeof error.code === 'number' ? error.code : (error.killed ? 'TIMEOUT' : 1))
        : 0
      resolve({ code, stdout: String(stdout || ''), stderr: String(stderr || ''), killed: Boolean(error?.killed) })
    })
    // Close stdin immediately so tools like findstr/sort never hang waiting for EOF on Windows.
    try { child.stdin?.end?.() } catch {}
  })
}

function buildCompactDiff(beforeText, afterText) {
  const before = beforeText === null ? [] : String(beforeText).split(/\r?\n/)
  const after = afterText === null ? [] : String(afterText).split(/\r?\n/)
  let prefix = 0
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++
  let suffix = 0
  while (
    suffix < (before.length - prefix)
    && suffix < (after.length - prefix)
    && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) suffix++
  const removed = before.slice(prefix, before.length - suffix)
  const added = after.slice(prefix, after.length - suffix)
  const lines = [
    ...removed.slice(0, 12).map(l => `- ${l}`),
    ...(removed.length > 12 ? [`- ... (${removed.length - 12} more lines)`] : []),
    ...added.slice(0, 12).map(l => `+ ${l}`),
    ...(added.length > 12 ? [`+ ... (${added.length - 12} more lines)`] : []),
  ]
  const MAX_HUNK_ROWS = 120
  const hunks = []
  const ctxStart = Math.max(0, prefix - 3)
  for (let i = ctxStart; i < prefix && hunks.length < MAX_HUNK_ROWS; i++) {
    hunks.push({ type: 'ctx', oldLine: i + 1, newLine: i + 1, text: String(before[i] ?? '').slice(0, 240) })
  }
  for (let i = 0; i < removed.length && hunks.length < MAX_HUNK_ROWS; i++) {
    hunks.push({ type: 'del', oldLine: prefix + i + 1, newLine: null, text: String(removed[i] ?? '').slice(0, 240) })
  }
  for (let i = 0; i < added.length && hunks.length < MAX_HUNK_ROWS; i++) {
    hunks.push({ type: 'add', oldLine: null, newLine: prefix + i + 1, text: String(added[i] ?? '').slice(0, 240) })
  }
  const afterTailIdx = after.length - suffix
  const beforeTailIdx = before.length - suffix
  const ctxEndCount = Math.min(3, suffix)
  for (let i = 0; i < ctxEndCount && hunks.length < MAX_HUNK_ROWS; i++) {
    hunks.push({ type: 'ctx', oldLine: beforeTailIdx + i + 1, newLine: afterTailIdx + i + 1, text: String(after[afterTailIdx + i] ?? '').slice(0, 240) })
  }
  return {
    addedLines: added.length,
    removedLines: removed.length,
    preview: lines.join('\n').slice(0, MAX_DIFF_PREVIEW_CHARS),
    hunks,
  }
}

export function createToolExecutor({
  cwd = '',
  mode = 'read_only',
  allowCommands = false,
  allowWeb = true,
  allowOutsideWorkspace = false,
  redact = s => s,
  auditLog = defaultAuditLog(),
  fetchFn,
} = {}) {
  const explicitCwd = String(cwd || '').trim()
  const allowOutside = Boolean(allowOutsideWorkspace)
  const effectiveCwd = explicitCwd || (allowOutside ? homedir() : '')
  const hasWorkspace = Boolean(effectiveCwd)
  const rootReal = hasWorkspace ? resolveSafePath(effectiveCwd, '.', { allowOutside }).absPath : ''
  const normalizedMode = mode === 'workspace_write' ? 'workspace_write' : 'read_only'
  const canCmd = hasWorkspace && normalizedMode === 'workspace_write' && Boolean(allowCommands)
  const canWeb = allowWeb !== false
  const definitions = getToolDefinitions({ mode: normalizedMode, allowCommands: canCmd, allowWeb: canWeb, hasWorkspace })
  const resolveTarget = (target = '.') => resolveSafePath(rootReal, target, { allowOutside })
  const filesModified = new Set()
  const unverifiedFiles = new Set()
  const originalSnapshots = new Map()
  const snapshotAbsPaths = new Map()

  const captureSnapshot = (absPath, relPath) => {
    snapshotAbsPaths.set(relPath, absPath)
    if (originalSnapshots.has(relPath)) return
    originalSnapshots.set(relPath, existsSync(absPath) ? readFileSync(absPath, 'utf8') : null)
  }

  const readOneFile = (rawPath, startLine, endLine, budgetBytes = MAX_READ_BYTES) => {
    if (!rawPath) return { ok: false, output: 'Error: path boş olamaz', summary: 'Eksik yol', bytes: 0 }
    const { absPath, relPath } = resolveTarget(rawPath)
    if (!existsSync(absPath)) {
      return { ok: false, output: `File not found: ${relPath}. Use find_files or list_dir to locate the right path.`, summary: 'Dosya yok', bytes: 0 }
    }
    const st = statSync(absPath)
    if (!st.isFile()) return { ok: false, output: `Error: ${relPath} bir klasördür; dosya yerine list_dir kullanın.`, summary: 'Dosya değil', bytes: 0 }
    const lines = readFileSync(absPath, 'utf8').split(/\r?\n/)
    const start = clamp(startLine, 1, Math.max(1, lines.length), 1)
    const maxAllowedEnd = Math.min(lines.length, start + MAX_READ_LINES - 1)
    const defaultEnd = Math.min(lines.length, start + DEFAULT_READ_LINES - 1)
    const end = clamp(endLine, start, maxAllowedEnd, defaultEnd)
    let out = ''
    let lastRead = start - 1
    for (let i = start; i <= end; i++) {
      const line = `${i}: ${lines[i - 1]}\n`
      if (out.length + line.length > budgetBytes) {
        out += `... [truncated at ${budgetBytes} bytes, read up to line ${i - 1}; use startLine=${i} to continue]\n`
        break
      }
      out += line
      lastRead = i
    }
    const effectiveEnd = Math.max(start, lastRead)
    return {
      ok: true,
      output: `File ${relPath} (lines ${start}-${effectiveEnd} of ${lines.length}):\n${out}`,
      summary: `${relPath} L${start}-${effectiveEnd}`,
      bytes: out.length,
    }
  }

  async function execute(name, args = {}) {
    try {
      if (name === 'web_search') {
        if (!canWeb) return { ok: false, output: 'Permission denied: İnternet araçları devre dışı.', summary: 'İzin reddedildi' }
        const res = await webSearch({ query: args.query, maxResults: args.maxResults, fetchFn })
        const lines = res.results.map((r, i) => `${i + 1}. ${r.title}\n   URL: ${r.url}${r.snippet ? `\n   ${r.snippet}` : ''}`).join('\n\n')
        return {
          ok: true,
          output: `Search results via ${res.source} for "${res.query}":\n\n${lines}`,
          summary: `${res.results.length} sonuç (${res.source})`,
        }
      }

      if (name === 'web_fetch') {
        if (!canWeb) return { ok: false, output: 'Permission denied: İnternet araçları devre dışı.', summary: 'İzin reddedildi' }
        const res = await webFetch({
          url: args.url,
          maxChars: args.maxChars,
          query: args.query,
          startLine: args.startLine ?? args.start_line,
          endLine: args.endLine ?? args.end_line,
          fresh: Boolean(args.fresh),
          fetchFn,
        })
        const cacheTag = res.cached ? ', cached' : ''
        return {
          ok: true,
          output: `Fetched ${res.url} (${res.status}, ${res.contentType || 'unknown'}${cacheTag}, ${res.totalLines || 0} lines):\n\n${res.text}`,
          summary: `${res.status} (${res.text.length} krk${res.cached ? ', önbellek' : ''})`,
        }
      }

      if (!hasWorkspace) {
        return { ok: false, output: `Tool unavailable (${name}): Bu oturumda yerel çalışma alanı (workspace) bağlı değil; yalnızca web araçları (web_search / web_fetch) aktif.`, summary: 'Çalışma alanı yok' }
      }

      if (name === 'list_dir') {
        const { absPath, relPath } = resolveTarget(args.path || '.')
        const maxDepth = clamp(args.maxDepth, 1, 6, 3)
        const maxEntries = clamp(args.maxEntries, 1, 1000, 400)
        const lines = []
        const walk = (dir, prefix, depth) => {
          if (lines.length >= maxEntries) return
          const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
          for (const ent of entries) {
            if (lines.length >= maxEntries) break
            const isExplicitTarget = prefix === '' && ent.name === path.basename(absPath)
            if (ent.isDirectory() && SKIP_DIRS.has(ent.name) && !isExplicitTarget) continue
            const rel = prefix ? `${prefix}/${ent.name}` : ent.name
            lines.push(ent.isDirectory() ? `${rel}/` : rel)
            if (ent.isDirectory() && depth < maxDepth) {
              walk(path.join(dir, ent.name), rel, depth + 1)
            }
          }
        }
        walk(absPath, '', 1)
        const header = `Directory ${relPath} (${lines.length} entries):`
        return { ok: true, output: `${header}\n${lines.join('\n')}`, summary: `${relPath} (${lines.length} öğe)` }
      }

      if (name === 'find_files') {
        const pattern = String(args.pattern || '').trim()
        if (!pattern) return { ok: false, output: 'Error: pattern boş olamaz', summary: 'Boş desen' }
        const { absPath, relPath } = resolveTarget(args.path || '.')
        const maxResults = clamp(args.maxResults, 1, 500, 150)
        const globRe = globToRegex(pattern)
        const lower = pattern.toLowerCase()
        const hits = []
        const walk = (dir, prefix) => {
          if (hits.length >= maxResults) return
          for (const ent of readdirSync(dir, { withFileTypes: true })) {
            if (hits.length >= maxResults) break
            if (ent.isDirectory() && SKIP_DIRS.has(ent.name)) continue
            const childRel = prefix === '.' ? ent.name : `${prefix}/${ent.name}`
            if (ent.isDirectory()) {
              walk(path.join(dir, ent.name), childRel)
            } else if (ent.isFile()) {
              const matched = globRe
                ? (globRe.test(ent.name) || globRe.test(childRel))
                : childRel.toLowerCase().includes(lower)
              if (matched) hits.push(childRel)
            }
          }
        }
        walk(absPath, relPath)
        return {
          ok: true,
          output: hits.length ? hits.join('\n') : `No files matched "${pattern}".`,
          summary: `${hits.length} dosya`,
        }
      }

      if (name === 'search_files') {
        const query = String(args.query || '')
        if (!query) return { ok: false, output: 'Error: query boş olamaz', summary: 'Boş sorgu' }
        const { absPath, relPath } = resolveTarget(args.path || '.')
        const maxResults = clamp(args.maxResults, 1, 500, 120)
        const regex = args.isRegex ? new RegExp(query) : null
        const matches = []
        const scanFile = (fileAbs, fileRel) => {
          if (matches.length >= maxResults) return
          const st = statSync(fileAbs)
          if (!st.isFile() || st.size > MAX_SEARCH_FILE_BYTES) return
          const buf = readFileSync(fileAbs)
          if (buf.includes(0)) return
          const lines = buf.toString('utf8').split(/\r?\n/)
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i]
            const hit = regex ? regex.test(line) : line.includes(query)
            if (hit) {
              matches.push(`${fileRel}:${i + 1}: ${line.slice(0, 400)}`)
              if (matches.length >= maxResults) break
            }
          }
        }
        const walk = (dir, prefix) => {
          if (matches.length >= maxResults) return
          const st = statSync(dir)
          if (st.isFile()) {
            scanFile(dir, relPath)
            return
          }
          for (const ent of readdirSync(dir, { withFileTypes: true })) {
            if (matches.length >= maxResults) break
            if (ent.isDirectory() && SKIP_DIRS.has(ent.name)) continue
            const childAbs = path.join(dir, ent.name)
            const childRel = prefix === '.' ? ent.name : `${prefix}/${ent.name}`
            if (ent.isDirectory()) walk(childAbs, childRel)
            else if (ent.isFile()) scanFile(childAbs, childRel)
          }
        }
        walk(absPath, relPath)
        return {
          ok: true,
          output: matches.length ? matches.join('\n') : 'No matches found.',
          summary: `${matches.length} eşleşme`,
        }
      }

      if (name === 'batch_search') {
        const rawQueries = Array.isArray(args.queries) ? args.queries.slice(0, 10) : []
        if (!rawQueries.length) return { ok: false, output: 'Error: queries dizisi boş olamaz', summary: 'Boş sorgu listesi' }
        const sections = []
        let totalHits = 0
        for (let qi = 0; qi < rawQueries.length; qi++) {
          const qObj = rawQueries[qi] || {}
          const query = String(qObj.query || '')
          if (!query) {
            sections.push(`## Query ${qi + 1}: Error: boş sorgu`)
            continue
          }
          const { absPath, relPath } = resolveTarget(qObj.path || '.')
          const outputMode = ['files_with_matches', 'count', 'content'].includes(qObj.outputMode) ? qObj.outputMode : 'content'
          const maxResults = clamp(qObj.maxResults, 1, 200, 40)
          const regex = qObj.isRegex ? new RegExp(query) : null
          const hits = []
          const fileSet = new Set()
          let matchCount = 0
          const scanFile = (fileAbs, fileRel) => {
            if (outputMode === 'content' && hits.length >= maxResults) return
            if (outputMode === 'files_with_matches' && fileSet.size >= maxResults) return
            const st = statSync(fileAbs)
            if (!st.isFile() || st.size > MAX_SEARCH_FILE_BYTES) return
            const buf = readFileSync(fileAbs)
            if (buf.includes(0)) return
            const lines = buf.toString('utf8').split(/\r?\n/)
            let fileMatched = false
            for (let i = 0; i < lines.length; i++) {
              const line = lines[i]
              if (regex ? regex.test(line) : line.includes(query)) {
                matchCount++
                fileMatched = true
                if (outputMode === 'content' && hits.length < maxResults) {
                  hits.push(`${fileRel}:${i + 1}: ${line.slice(0, 300)}`)
                } else if (outputMode === 'files_with_matches') {
                  break
                }
              }
            }
            if (fileMatched) fileSet.add(fileRel)
          }
          const walk = (dir, prefix) => {
            if (outputMode === 'content' && hits.length >= maxResults) return
            if (outputMode === 'files_with_matches' && fileSet.size >= maxResults) return
            const st = statSync(dir)
            if (st.isFile()) { scanFile(dir, relPath); return }
            for (const ent of readdirSync(dir, { withFileTypes: true })) {
              if (outputMode === 'content' && hits.length >= maxResults) break
              if (outputMode === 'files_with_matches' && fileSet.size >= maxResults) break
              if (ent.isDirectory() && SKIP_DIRS.has(ent.name)) continue
              const childAbs = path.join(dir, ent.name)
              const childRel = prefix === '.' ? ent.name : `${prefix}/${ent.name}`
              if (ent.isDirectory()) walk(childAbs, childRel)
              else if (ent.isFile()) scanFile(childAbs, childRel)
            }
          }
          walk(absPath, relPath)
          totalHits += matchCount
          if (outputMode === 'count') {
            sections.push(`## Query ${qi + 1} [count] "${query}" (${relPath}): ${matchCount} matches across ${fileSet.size} files`)
          } else if (outputMode === 'files_with_matches') {
            const list = [...fileSet]
            sections.push(`## Query ${qi + 1} [files] "${query}" (${relPath}):\n${list.length ? list.join('\n') : 'No matches found.'}`)
          } else {
            sections.push(`## Query ${qi + 1} "${query}" (${relPath}):\n${hits.length ? hits.join('\n') : 'No matches found.'}`)
          }
        }
        return {
          ok: true,
          output: sections.join('\n\n'),
          summary: `${rawQueries.length} sorgu (${totalHits} eşleşme)`,
        }
      }

      if (name === 'quick_outline') {
        const paths = Array.isArray(args.paths) ? args.paths.slice(0, 20) : []
        if (!paths.length) return { ok: false, output: 'Error: paths dizisi boş olamaz', summary: 'Boş liste' }
        const blocks = []
        let okFiles = 0
        for (const rawPath of paths) {
          const { absPath, relPath } = resolveTarget(rawPath)
          if (!existsSync(absPath) || !statSync(absPath).isFile()) {
            blocks.push(`## ${relPath}: File not found`)
            continue
          }
          okFiles++
          const lines = readFileSync(absPath, 'utf8').split(/\r?\n/)
          const ext = path.extname(relPath).toLowerCase()
          const syms = []
          for (let i = 0; i < lines.length && syms.length < 180; i++) {
            const line = lines[i]
            let m
            if (ext === '.py') {
              m = line.match(/^(\s*)(async\s+def|def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/)
              if (m && m[1].length <= 8) syms.push(`L${i + 1} [${m[2].replace(/\s+/g, ' ')}] ${m[3]}`)
            } else if (ext === '.md' || ext === '.markdown') {
              m = line.match(/^(#{1,4})\s+(.+?)\s*$/)
              if (m) syms.push(`L${i + 1} [h${m[1].length}] ${m[2]}`)
            } else if (ext === '.rs' || ext === '.go') {
              m = line.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(fn|func|struct|enum|trait|impl|interface|type)\s+(?:\([^)]+\)\s*)?([A-Za-z_][A-Za-z0-9_]*)/)
              if (m) syms.push(`L${i + 1} [${m[1]}] ${m[2]}`)
            } else {
              m = line.match(/^(\s*)(?:export\s+(?:default\s+)?)?(?:async\s+)?(function\*?|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)/)
                || line.match(/^(\s*)(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>/)
              if (m && m[1].length <= 8) {
                const kind = m[3] ? m[2] : 'fn=>'
                const symName = m[3] || m[2]
                syms.push(`L${i + 1} [${kind}] ${symName}`)
              }
            }
          }
          blocks.push(`## Outline: ${relPath} (${lines.length} lines)\n${syms.length ? syms.join('\n') : '(no symbols detected)'}`)
        }
        return {
          ok: okFiles > 0,
          output: blocks.join('\n\n'),
          summary: `${okFiles}/${paths.length} dosya özeti`,
        }
      }

      if (name === 'read_file') {
        const res = readOneFile(args.path, args.startLine ?? args.start_line, args.endLine ?? args.end_line, MAX_READ_BYTES)
        return { ok: res.ok, output: res.output, summary: res.summary }
      }

      if (name === 'read_files') {
        const items = Array.isArray(args.files) ? args.files.slice(0, 8) : []
        if (!items.length) return { ok: false, output: 'Error: files dizisi boş olamaz', summary: 'Boş liste' }
        let remaining = MAX_READ_BYTES
        let okCount = 0
        const sections = []
        const fileDetails = []
        for (let idx = 0; idx < items.length; idx++) {
          const item = items[idx] || {}
          const perFileBudget = Math.max(2048, Math.floor(remaining / Math.max(1, items.length - idx)))
          try {
            const res = readOneFile(item.path, item.startLine ?? item.start_line, item.endLine ?? item.end_line, perFileBudget)
            if (res.ok) okCount++
            remaining = Math.max(0, remaining - res.bytes)
            sections.push(`=== [${idx + 1}/${items.length}] ${res.summary} ===\n${res.output}`)
            const baseName = String(item.path || '?').split(/[\\/]/).pop() || String(item.path || '?')
            const rngMatch = String(res.summary || '').match(/\b(L\d+(?:-\d+)?)\b/)
            fileDetails.push({
              name: baseName,
              path: String(item.path || ''),
              range: rngMatch ? rngMatch[1] : (res.ok ? '' : String(res.summary || 'hata')),
              ok: res.ok,
            })
          } catch (err) {
            const baseName = String(item.path || '?').split(/[\\/]/).pop() || '?'
            fileDetails.push({ name: baseName, path: String(item.path || ''), range: 'hata', ok: false })
            sections.push(`=== [${idx + 1}/${items.length}] ${String(item.path || '?')} ===\nError: ${redact(err?.message || err)}`)
          }
        }
        return {
          ok: okCount > 0,
          output: sections.join('\n\n'),
          summary: `${okCount}/${items.length} dosya`,
          meta: { files: fileDetails },
        }
      }

      if (name === 'write_file') {
        if (normalizedMode !== 'workspace_write') {
          return { ok: false, output: 'Permission denied: Şu anda read_only modundasınız, dosya yazılamaz.', summary: 'İzin reddedildi' }
        }
        if (!args.path) return { ok: false, output: 'Error: path boş olamaz', summary: 'Eksik yol' }
        const { absPath, relPath } = resolveTarget(args.path)
        captureSnapshot(absPath, relPath)
        const prevContent = existsSync(absPath) ? readFileSync(absPath, 'utf8') : null
        const content = String(args.content ?? '')
        const append = Boolean(args.append)
        mkdirSync(path.dirname(absPath), { recursive: true })
        if (append) {
          appendFileSync(absPath, content, 'utf8')
        } else {
          writeFileSync(absPath, content, 'utf8')
        }
        const finalContent = append ? `${prevContent || ''}${content}` : content
        const diffStats = buildCompactDiff(prevContent, finalContent)
        filesModified.add(relPath)
        unverifiedFiles.add(relPath)
        const lineCount = content ? content.split(/\r?\n/).length : 0
        const verb = append ? 'Appended to' : 'Wrote'
        const summaryVerb = append ? 'eklendi' : 'yazıldı'
        return {
          ok: true,
          output: `${verb} ${relPath} (${Buffer.byteLength(content, 'utf8')} bytes, ${lineCount} lines).`,
          summary: `${summaryVerb}: ${relPath}`,
          meta: {
            lines: lineCount,
            append,
            addedLines: diffStats.addedLines,
            removedLines: diffStats.removedLines,
            absPath,
            hunks: diffStats.hunks,
          },
        }
      }

      if (name === 'edit_file') {
        if (normalizedMode !== 'workspace_write') {
          return { ok: false, output: 'Permission denied: Şu anda read_only modundasınız, dosya düzenlenemez.', summary: 'İzin reddedildi' }
        }
        if (!args.path) return { ok: false, output: 'Error: path boş olamaz', summary: 'Eksik yol' }
        const { absPath, relPath } = resolveTarget(args.path)
        const ops = Array.isArray(args.edits) && args.edits.length
          ? args.edits.map(e => ({
            target: String(e?.target ?? ''),
            replacement: String(e?.replacement ?? ''),
            replaceAll: Boolean(e?.replaceAll),
          }))
          : [{ target: String(args.target ?? ''), replacement: String(args.replacement ?? ''), replaceAll: Boolean(args.replaceAll) }]
        if (ops.some(op => !op.target)) return { ok: false, output: 'Error: target boş olamaz', summary: 'Boş hedef' }
        captureSnapshot(absPath, relPath)
        const beforeEdit = readFileSync(absPath, 'utf8')
        let updated = beforeEdit
        let totalReplacements = 0
        for (let idx = 0; idx < ops.length; idx++) {
          const op = ops[idx]
          const count = updated.split(op.target).length - 1
          if (count === 0) {
            const label = ops.length > 1 ? ` (edit #${idx + 1})` : ''
            return { ok: false, output: `Error: target ${relPath} içinde bulunamadı${label}`, summary: 'Hedef bulunamadı' }
          }
          if (count > 1 && !op.replaceAll) {
            const label = ops.length > 1 ? `edit #${idx + 1}: ` : ''
            return { ok: false, output: `Error: ${label}target ${relPath} içinde ${count} kez geçiyor; daha belirgin bağlam verin veya replaceAll: true gönderin`, summary: `Çoklu eşleşme (${count})` }
          }
          updated = op.replaceAll ? updated.split(op.target).join(op.replacement) : updated.replace(op.target, op.replacement)
          totalReplacements += op.replaceAll ? count : 1
        }
        writeFileSync(absPath, updated, 'utf8')
        filesModified.add(relPath)
        unverifiedFiles.add(relPath)
        const diffStats = buildCompactDiff(beforeEdit, updated)
        return {
          ok: true,
          output: `Edited ${relPath} (${ops.length} edit(s), ${totalReplacements} replacement(s)).`,
          summary: `düzenlendi: ${relPath} (+${diffStats.addedLines} -${diffStats.removedLines})`,
          meta: {
            addedLines: diffStats.addedLines,
            removedLines: diffStats.removedLines,
            absPath,
            hunks: diffStats.hunks,
          },
        }
      }

      if (name === 'delete_file') {
        if (normalizedMode !== 'workspace_write') {
          return { ok: false, output: 'Permission denied: Şu anda read_only modundasınız, dosya silinemez.', summary: 'İzin reddedildi' }
        }
        if (!args.path) return { ok: false, output: 'Error: path boş olamaz', summary: 'Eksik yol' }
        const { absPath, relPath } = resolveTarget(args.path)
        if (!existsSync(absPath) || !statSync(absPath).isFile()) {
          return { ok: false, output: `Error: Dosya bulunamadı veya klasör: ${relPath}`, summary: 'Dosya yok' }
        }
        captureSnapshot(absPath, relPath)
        unlinkSync(absPath)
        filesModified.add(relPath)
        unverifiedFiles.delete(relPath)
        return { ok: true, output: `Deleted ${relPath}.`, summary: `silindi: ${relPath}` }
      }

      if (name === 'run_command') {
        if (!canCmd) {
          return { ok: false, output: 'Permission denied: allowCommands kapalı veya read_only modundasınız.', summary: 'İzin reddedildi' }
        }
        const command = String(args.command || '').trim()
        const policy = checkCommandPolicy(command)
        if (!policy.allowed) {
          appendCommandAudit({ at: new Date().toISOString(), cwd: rootReal, command: redact(command), allowed: false, reason: policy.reason }, auditLog)
          return { ok: false, output: `Command blocked by safety policy: ${policy.reason}`, summary: 'Güvenlik engeli' }
        }
        const timeout = clamp(args.timeoutMs, 5000, 300_000, 60_000)
        const startedAt = Date.now()
        const res = await execShell(command, rootReal, timeout, buildSafeEnv())
        if (res.code === 0) unverifiedFiles.clear()
        appendCommandAudit({ at: new Date().toISOString(), cwd: rootReal, command: redact(command), allowed: true, exitCode: res.code, ms: Date.now() - startedAt }, auditLog)
        const combined = redact([
          `exitCode: ${res.code}${res.killed ? ' (timed out)' : ''}`,
          res.stdout ? `stdout:\n${res.stdout}` : '',
          res.stderr ? `stderr:\n${res.stderr}` : '',
        ].filter(Boolean).join('\n\n')).slice(0, MAX_CMD_BYTES)
        return { ok: res.code === 0, output: combined, summary: `exit=${res.code}` }
      }

      return { ok: false, output: `Unknown tool: ${name}`, summary: 'Bilinmeyen araç' }
    } catch (error) {
      return { ok: false, output: redact(`Tool error (${name}): ${error?.message || error}`), summary: 'Çalıştırma hatası' }
    }
  }

  function getFileDiffs() {
    const out = []
    for (const relPath of [...filesModified].slice(0, 10)) {
      const before = originalSnapshots.has(relPath) ? originalSnapshots.get(relPath) : null
      let after = null
      let deleted = false
      try {
        const { absPath } = resolveTarget(relPath)
        if (existsSync(absPath)) after = readFileSync(absPath, 'utf8')
        else deleted = true
      } catch {
        continue
      }
      const diff = buildCompactDiff(before, after)
      out.push({
        path: relPath,
        action: deleted ? 'deleted' : (before === null ? 'created' : 'modified'),
        addedLines: diff.addedLines,
        removedLines: diff.removedLines,
        preview: diff.preview,
      })
    }
    return out
  }

  function getSnapshots() {
    const out = []
    let totalBytes = 0
    for (const [relPath, before] of originalSnapshots.entries()) {
      const absPath = snapshotAbsPaths.get(relPath)
      if (!absPath) continue
      const len = before === null ? 0 : before.length
      if (len > 1024 * 1024 || totalBytes + len > 5 * 1024 * 1024) continue
      totalBytes += len
      out.push({
        relPath,
        absPath,
        existed: before !== null,
        beforeContent: before,
      })
    }
    return out
  }

  async function verifyModifiedSyntax() {
    const targets = [...unverifiedFiles]
    unverifiedFiles.clear()
    const checked = []
    const errors = []
    const runCheck = (file, args) => new Promise(resolve => {
      const child = execFile(file, args, { cwd: rootReal, timeout: 10_000, windowsHide: true, env: buildSafeEnv() }, (err, _out, errOut) => {
        if (err && err.code === 'ENOENT') { resolve({ skipped: true }); return }
        resolve({ skipped: false, ok: !err, err: String(errOut || err?.message || '').trim() })
      })
      try { child.stdin?.end?.() } catch {}
    })
    for (const relPath of targets.slice(0, 15)) {
      const absPath = snapshotAbsPaths.get(relPath)
      if (!absPath || !existsSync(absPath)) continue
      const ext = path.extname(relPath).toLowerCase()
      if (ext === '.json') {
        checked.push(relPath)
        try { JSON.parse(readFileSync(absPath, 'utf8')) }
        catch (err) { errors.push({ path: relPath, message: `JSON syntax error: ${err?.message || err}` }) }
      } else if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
        checked.push(relPath)
        const r = await runCheck(process.execPath, ['--check', absPath])
        if (!r.skipped && !r.ok) errors.push({ path: relPath, message: r.err.slice(0, 600) })
      } else if (ext === '.py') {
        const pyCmd = process.platform === 'win32' ? 'python' : 'python3'
        const r = await runCheck(pyCmd, ['-m', 'py_compile', absPath])
        if (!r.skipped) {
          checked.push(relPath)
          if (!r.ok) errors.push({ path: relPath, message: r.err.slice(0, 600) })
        }
      }
    }
    return { checked, errors }
  }

  return {
    cwd: rootReal,
    hasWorkspace,
    hasExplicitWorkspace: Boolean(explicitCwd),
    allowOutsideWorkspace: allowOutside,
    mode: normalizedMode,
    allowCommands: canCmd,
    allowWeb: canWeb,
    definitions,
    execute,
    getModifiedFiles: () => [...filesModified],
    getFileDiffs,
    getSnapshots,
    verifyModifiedSyntax,
  }
}
