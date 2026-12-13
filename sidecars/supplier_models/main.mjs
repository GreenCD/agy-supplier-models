import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, realpathSync, watch } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listAgentSessions } from './agent.mjs'
import { loadHealthStore, resetHealth } from './health.mjs'
import { createSupplierInjector } from './injector.mjs'
import { saveMixConfig } from './mix_settings.mjs'
import { loadCatalog, probeModel, publicCatalog } from './provider.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const VERSION = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version
const CORE_FILES = /^(?:main\.mjs|injector\.mjs|provider\.mjs|mix_settings\.mjs|health\.mjs|chat_store\.mjs|web_tools\.mjs|agent\.mjs|agent_tools\.mjs|runtime\.js|package\.json)$/i

export function snapshotCoreFiles(dir = here) {
  const out = {}
  try {
    for (const name of readdirSync(dir).sort()) {
      if (!CORE_FILES.test(name)) continue
      try {
        out[name] = createHash('sha256').update(readFileSync(join(dir, name))).digest('hex')
      } catch {}
    }
  } catch {}
  return JSON.stringify(out)
}
const isMain = (() => {
  try { return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) }
  catch { return false }
})()

export function parseWorkspaceUri(uriOrPath) {
  const raw = String(uriOrPath || '').trim()
  if (!raw) return ''
  if (/^file:\/\//i.test(raw)) {
    try { return fileURLToPath(raw) } catch { return '' }
  }
  return raw
}

export const SIDE_PANEL_HTML = `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sağlayıcı Kontrol Paneli</title><script src="/preload.js"></script><style>
:root{
  color-scheme:light dark;
  --ag-bg:var(--background,#f8fafc);
  --ag-fg:var(--foreground,#0f172a);
  --ag-muted:var(--muted-foreground,#64748b);
  --ag-border:var(--border,color-mix(in srgb,var(--ag-fg) 10%,transparent));
  --ag-surface:color-mix(in srgb,var(--ag-fg) 4%,transparent);
  --ag-surface-hover:color-mix(in srgb,var(--ag-fg) 7.5%,transparent);
  --ag-elevated:var(--card,var(--ag-bg));
  --ag-ok:#16a34a;--ag-ok-fg:#15803d;
  --ag-warn:#d97706;--ag-warn-fg:#b45309;
  --ag-bad:#dc2626;--ag-bad-fg:#dc2626;
}
@media (prefers-color-scheme: dark){
  :root{
    --ag-bg:var(--background,#111318);
    --ag-fg:var(--foreground,#f1f5f9);
    --ag-muted:var(--muted-foreground,#94a3b8);
    --ag-ok-fg:#4ade80;--ag-warn-fg:#fbbf24;--ag-bad-fg:#f87171;
  }
}
:root[data-theme="light"]{--ag-ok-fg:#15803d;--ag-warn-fg:#b45309;--ag-bad-fg:#dc2626}
:root[data-theme="dark"]{--ag-ok-fg:#4ade80;--ag-warn-fg:#fbbf24;--ag-bad-fg:#f87171}
*{box-sizing:border-box;margin:0;padding:0}
body{padding:12px 14px 20px;background:var(--ag-bg);color:var(--ag-fg);font:12.5px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Google Sans Flex",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
.app{max-width:600px;margin:0 auto;display:flex;flex-direction:column;gap:14px}
.topbar{display:flex;align-items:center;justify-content:space-between;gap:10px;padding-bottom:10px;border-bottom:1px solid var(--ag-border)}
.brand{display:flex;align-items:center;gap:8px;min-width:0}
h1{font-size:14px;line-height:20px;font-weight:600;letter-spacing:-.01em}
.conn{font-size:11px;line-height:18px;padding:0 7px;border-radius:999px;background:var(--ag-surface);color:var(--ag-muted);font-weight:500}
.conn.ok{color:var(--ag-ok-fg);background:color-mix(in srgb,var(--ag-ok) 12%,transparent)}
.conn.bad{color:var(--ag-bad-fg);background:color-mix(in srgb,var(--ag-bad) 12%,transparent)}
.sec{display:flex;flex-direction:column;gap:6px;padding-bottom:12px;border-bottom:1px solid var(--ag-border)}
.sec:last-child{border-bottom:0;padding-bottom:0}
.card{border:1px solid var(--ag-border);border-radius:12px;padding:12px;margin-bottom:10px;background:var(--ag-elevated)}
.head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:24px;margin-bottom:6px}
h2{font-size:11.5px;line-height:16px;font-weight:600;color:var(--ag-muted)}
.muted{color:var(--ag-muted);font-size:11px;line-height:16px}
.row{display:flex;justify-content:space-between;align-items:center;gap:12px;min-height:28px;padding:4px 0;border-bottom:1px solid var(--ag-border)}.row:last-child{border:0}
.dot{width:7px;height:7px;border-radius:50%;display:inline-block;background:color-mix(in srgb,var(--ag-muted) 60%,transparent);margin-right:6px;flex:none}.dot.ok{background:var(--ag-ok)}.dot.bad{background:var(--ag-bad)}.dot.warn{background:var(--ag-warn)}
code{font:11px ui-monospace,Consolas,monospace;color:var(--ag-fg);word-break:break-all}
.err{margin-top:4px;padding:7px 10px;border-radius:8px;background:color-mix(in srgb,var(--ag-bad) 9%,transparent);color:var(--ag-bad-fg);white-space:pre-wrap;word-break:break-word;font-size:11.5px;line-height:17px}
.btn{appearance:none;border:1px solid var(--ag-border);background:var(--ag-surface);color:var(--ag-fg);border-radius:6px;padding:3px 9px;font-size:11px;line-height:16px;cursor:pointer;transition:background-color .15s ease,border-color .15s ease}
.btn:hover{background:var(--ag-surface-hover)}.btn[disabled]{opacity:.55;cursor:default}.btn.active{background:var(--ag-elevated);border-color:var(--ag-ok);color:var(--ag-ok-fg);font-weight:500}
.btns{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.switch{appearance:none;border:0;background:transparent;color:inherit;width:100%;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px;margin:0 -6px;border-radius:8px;cursor:pointer;text-align:left;transition:background-color .15s ease}
.switch:hover{background:var(--ag-surface)}
.pill{position:relative;width:30px;height:17px;border-radius:999px;background:color-mix(in srgb,var(--ag-fg) 20%,transparent);flex:none;transition:background-color .18s ease}
.pill::after{content:'';position:absolute;top:2px;left:2px;width:13px;height:13px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.22);transition:transform .18s cubic-bezier(.2,.8,.2,1)}
.switch[aria-checked="true"] .pill{background:var(--ag-ok)}.switch[aria-checked="true"] .pill::after{transform:translateX(13px)}
.tools-seg{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:4px 0}
.prov-title{font-size:11px;font-weight:500;color:var(--ag-muted);margin:6px 0 2px}
.model-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:5px 0;border-bottom:1px solid var(--ag-border)}.model-row:last-child{border:0}
.model-name{display:flex;align-items:center;min-width:0;flex:1}.model-name span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.badge{font-size:11px;color:var(--ag-muted);white-space:nowrap;font-variant-numeric:tabular-nums}
.sysbox{width:100%;min-height:94px;resize:vertical;border:1px solid var(--ag-border);border-radius:8px;padding:8px;margin-top:4px;background:var(--ag-bg);color:var(--ag-fg);font:11.5px/1.45 ui-monospace,Consolas,monospace}
.sysbox:focus{outline:1px solid #8b5cf6;border-color:#8b5cf6}
</style></head><body>
<div class="card"><div class="head"><div class="brand"><span id="connDot" class="dot"></span><h1>Sağlayıcı Kontrol Paneli</h1><span id="connBadge" class="conn">…</span></div><span id="ver" class="muted"></span></div><div id="statusMain" class="muted">Durum okunuyor…</div><div id="mixBox" style="margin-top:8px;border-top:1px solid var(--ag-border);padding-top:6px"></div></div>
<div class="card"><div class="head"><h2>Ana Sistem Promptu</h2><div class="btns"><button id="saveSys" type="button" class="btn">Kaydet</button><button id="clearSys" type="button" class="btn">Varsayılana Dön</button></div></div><div class="muted">Boşsa varsayılan Antigravity sohbet kimliği gönderilir. Doldurulursa ana sistem promptu olarak doğrudan harici modele bu metin gider.</div><textarea id="sysPrompt" class="sysbox" placeholder="Örn: Sen Zanteres kurallarıyla çalışan kıdemli sistem geliştiricisisin..."></textarea><div id="sysNote" class="muted" style="margin-top:5px"></div></div>
<div class="card"><div class="head"><h2>Model Sağlığı ve Hız Testi</h2><div class="btns"><button id="probeAll" type="button" class="btn">Tümünü Test Et</button><button id="resetHealth" type="button" class="btn">Beklemeyi Sıfırla</button></div></div><div id="probeNote" class="muted"></div><div id="healthList"></div></div>
<div class="card"><div class="head"><h2>Son Alt Ajan Oturumları</h2></div><div id="sessionList" class="muted">Henüz oturum yok</div></div>
<script>
const token = new URLSearchParams(location.search).get('token') || ''
let probing = false
let promptDirty = false
let promptInitialized = false
function syncTheme() {
  try {
    const bg = getComputedStyle(document.body).backgroundColor
    const m = String(bg || '').match(/[0-9]+/g)
    if (!m || m.length < 3) return
    const [r, g, b] = [Number(m[0]), Number(m[1]), Number(m[2])].map(v => {
      const c = v / 255
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
    })
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
    document.documentElement.dataset.theme = lum < 0.4 ? 'dark' : 'light'
  } catch {}
}
async function postApi(path, body) {
  const headers = { 'content-type': 'application/json' }
  if (token) headers['x-sidecar-token'] = token
  const res = await fetch(path, { method: 'POST', headers, body: JSON.stringify(body || {}) })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  return res.json()
}
function el(tag, cls, text) {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = String(text)
  return node
}
function makeRow(label, value, dotCls) {
  const row = el('div', 'row')
  const left = el('span')
  if (dotCls) left.appendChild(el('span', 'dot ' + dotCls))
  left.appendChild(document.createTextNode(label))
  row.append(left, el('code', '', value ?? ''))
  return row
}
function makeSwitch(key, title, note, checked) {
  const btn = el('button', 'switch')
  btn.type = 'button'
  btn.setAttribute('role', 'switch')
  btn.setAttribute('aria-checked', checked ? 'true' : 'false')
  const info = el('span')
  info.append(el('div', '', title), el('div', 'muted', note))
  btn.append(info, el('span', 'pill'))
  btn.addEventListener('click', async () => {
    btn.disabled = true
    try { await postApi('/api/mix', { [key]: !checked }); await tick() }
    catch (e) { document.getElementById('probeNote').textContent = 'Anahtar güncellenemedi: ' + e.message }
    finally { btn.disabled = false }
  })
  return btn
}
function makeSegmentRow(key, title, note, options, currentVal) {
  const wrap = el('div', 'tools-seg')
  const left = el('div')
  left.append(el('div', '', title), el('div', 'muted', note))
  const btns = el('div', 'btns')
  for (const [val, label] of options) {
    const b = el('button', 'btn' + (currentVal === val ? ' active' : ''), label)
    b.type = 'button'
    b.addEventListener('click', async () => {
      b.disabled = true
      try { await postApi('/api/mix', { [key]: val }); await tick() }
      catch (e) { document.getElementById('probeNote').textContent = 'Güncelleme başarısız: ' + e.message }
      finally { b.disabled = false }
    })
    btns.appendChild(b)
  }
  wrap.append(left, btns)
  return wrap
}
function renderHealth(d) {
  const box = document.getElementById('healthList')
  const health = d.health || {}
  const now = Date.now()
  const nodes = []
  for (const p of (d.catalog || [])) {
    nodes.push(el('div', 'prov-title', p.name + ' [' + p.protocol + ']'))
    for (const m of (p.models || [])) {
      const ref = p.id + '::' + m
      const h = health[ref]
      const cooling = h?.cooldownUntil > now
      const dotCls = cooling ? 'warn' : (h?.status === 'ok' ? 'ok' : (h?.status === 'error' ? 'bad' : ''))
      const statusText = cooling
        ? ('Bekleme ' + Math.max(1, Math.ceil((h.cooldownUntil - now) / 60000)) + 'dk')
        : (h?.ewmaMs ? (h.ewmaMs + 'ms') : (h?.status === 'error' ? 'Hata' : 'Test edilmedi'))
      const row = el('div', 'model-row')
      const nameWrap = el('div', 'model-name')
      nameWrap.append(el('span', 'dot ' + (dotCls || '')), el('span', '', m))
      if (h?.lastError) row.title = h.lastError
      const right = el('div', 'btns')
      right.appendChild(el('span', 'badge', statusText))
      const pBtn = el('button', 'btn', 'Test Et')
      pBtn.type = 'button'
      pBtn.addEventListener('click', async () => {
        pBtn.disabled = true
        pBtn.textContent = 'Test ediliyor'
        try { await postApi('/api/probe', { ref }); await tick() }
        catch (e) { document.getElementById('probeNote').textContent = 'Test başarısız: ' + e.message }
        finally { pBtn.disabled = false; pBtn.textContent = 'Test Et' }
      })
      right.appendChild(pBtn)
      row.append(nameWrap, right)
      nodes.push(row)
    }
  }
  box.replaceChildren(...(nodes.length ? nodes : [el('div', 'muted', 'Sağlayıcı modeli yüklenemedi')]))
}
function renderSessions(d) {
  const box = document.getElementById('sessionList')
  const list = d.sessions || []
  if (!list.length) { box.replaceChildren(el('div', 'muted', 'Henüz harici alt ajan oturumu yok')); return }
  const nodes = list.slice(0, 6).map(s => {
    const dotCls = s.status === 'completed' ? 'ok' : (s.status === 'error' ? 'bad' : 'warn')
    const desc = (s.status || '') + ' · ' + (s.toolCalls || 0) + ' adım · ' + ((s.filesModified || []).length) + ' dosya değişti'
    return makeRow(s.ref || s.sessionId, desc, dotCls)
  })
  box.replaceChildren(...nodes)
}
async function tick() {
  syncTheme()
  try {
    const d = await (await fetch('/api/status', { cache: 'no-store' })).json()
    document.getElementById('ver').textContent = 'v' + (d.version || '')
    const ok = d.cdpState === 'ok'
    const connDot = document.getElementById('connDot')
    const connBadge = document.getElementById('connBadge')
    connDot.className = 'dot ' + (ok ? 'ok' : 'bad')
    connBadge.className = 'conn ' + (ok ? 'ok' : 'bad')
    connBadge.textContent = d.cdpState || 'unknown'
    const mainNodes = [
      makeRow('Hata Ayıklama Portu', d.cdpState || 'unknown', ok ? 'ok' : 'bad'),
      makeRow('Bağlı Sayfa', d.installedPages ?? 0),
      makeRow('Aktif Çalışma Alanı', d.activeWorkspace || 'Klasör açık değil (yalnızca web)'),
      makeRow('Sağlayıcı / Model', (d.providers?.length ?? 0) + ' / ' + (d.models ?? 0)),
      makeRow('Son Doğrudan Çağrı', d.lastRequest ? (d.lastRequest.status + ' · ' + (d.lastRequest.ms || 0) + 'ms' + (d.lastRequest.ref ? ' (' + d.lastRequest.ref + ')' : '')) : 'Henüz çağrı yok'),
    ]
    if (d.lastRequest?.error) mainNodes.push(el('div', 'err', 'Son istek hatası: ' + d.lastRequest.error))
    if (d.lastError) mainNodes.push(el('div', 'err', String(d.lastError)))
    document.getElementById('statusMain').replaceChildren(...mainNodes)

    const mix = d.mixConfig || {}
    document.getElementById('mixBox').replaceChildren(
      makeSwitch('blindReviewMix', 'Çoklu Model Paralel Kör İnceleme', 'Ana model gerektiğinde supplier_parallel ile harici modelleri çağırır', Boolean(mix.blindReviewMix)),
      makeSwitch('swarmMix', 'Swarm Modunda Harici Ajanlar', 'Swarm / çoklu ajan görevlerinde harici alt ajanlara iş dağıtır', Boolean(mix.swarmMix)),
      makeSwitch('useAgentsMd', 'AGENTS.md Kurallarını Otomatik Yükle', '~/.gemini/AGENTS.md ve aktif klasör kurallarını sistem promptuna ekler', Boolean(mix.useAgentsMd)),
      makeSwitch('allowOutsideWorkspace', 'Proje Dışında Tam Araç Yetkisi', 'Klasör açık olmasa da (veya proje dışı @ dosya yollarında) tüm dosya ve komut araçlarına izin verir', Boolean(mix.allowOutsideWorkspace)),
      makeSwitch('autoSyntaxCheck', 'Otomatik Sözdizimi Doğrulaması', 'Değiştirilen .py / .js / .mjs / .json dosyalarını yanıt bitmeden otomatik doğrular', mix.autoSyntaxCheck !== false),
      makeSegmentRow('chatToolsMode', 'Doğrudan Araç Yetkisi', 'Sohbette harici model seçildiğinde geçerlidir', [
        ['off', 'Kapalı'],
        ['web_readonly', 'Web + Salt Okunur'],
        ['full', 'Web + Okuma/Yazma'],
      ], mix.chatToolsMode || 'web_readonly'),
      makeSegmentRow('chatMaxToolTurns', 'Maksimum Araç Adımı', 'Tek yanıt içindeki en fazla araç turu sayısı', [
        [30, '30 Adım'],
        [60, '60 Adım'],
        [150, '150 Adım'],
        [300, '300 Adım'],
        [500, '500 Adım'],
      ], mix.chatMaxToolTurns || 30),
      makeSegmentRow('chatTimeoutSec', 'Yanıt Zaman Aşımı', 'Toplam çalışma süresi üst limiti', [
        [600, '10 dk'],
        [1800, '30 dk'],
        [3600, '60 dk'],
        [5400, '90 dk'],
        [7200, '120 dk'],
      ], mix.chatTimeoutSec || 600),
    )
    const sysEl = document.getElementById('sysPrompt')
    const sysNote = document.getElementById('sysNote')
    if (sysEl && !promptDirty && document.activeElement !== sysEl) {
      sysEl.value = mix.customSystemPrompt || ''
      promptInitialized = true
    }
    if (sysNote && promptInitialized && !promptDirty) {
      const len = (mix.customSystemPrompt || '').trim().length
      sysNote.textContent = len ? ('Özel ana prompt aktif (' + len + ' karakter)') : 'Varsayılan Antigravity promptu aktif'
    }
    renderHealth(d)
    renderSessions(d)
  } catch (e) {
    document.getElementById('statusMain').textContent = 'Durum okunamadı: ' + (e?.message || e)
  }
}
document.getElementById('sysPrompt').addEventListener('input', () => {
  promptDirty = true
  document.getElementById('sysNote').textContent = 'Kaydedilmemiş değişiklik var…'
})
document.getElementById('saveSys').addEventListener('click', async () => {
  const sysEl = document.getElementById('sysPrompt')
  const sysNote = document.getElementById('sysNote')
  const btn = document.getElementById('saveSys')
  btn.disabled = true
  try {
    const res = await postApi('/api/mix', { customSystemPrompt: sysEl.value })
    promptDirty = false
    const len = (res?.mixConfig?.customSystemPrompt || '').trim().length
    sysNote.textContent = len ? ('Kaydedildi (' + len + ' karakter aktif)') : 'Kaydedildi (varsayılan prompt aktif)'
    await tick()
  } catch (e) {
    sysNote.textContent = 'Kaydedilemedi: ' + e.message
  } finally {
    btn.disabled = false
  }
})
document.getElementById('clearSys').addEventListener('click', async () => {
  const sysEl = document.getElementById('sysPrompt')
  const sysNote = document.getElementById('sysNote')
  const btn = document.getElementById('clearSys')
  btn.disabled = true
  try {
    await postApi('/api/mix', { customSystemPrompt: '' })
    sysEl.value = ''
    promptDirty = false
    sysNote.textContent = 'Varsayılan Antigravity promptuna dönüldü'
    await tick()
  } catch (e) {
    sysNote.textContent = 'Sıfırlanamadı: ' + e.message
  } finally {
    btn.disabled = false
  }
})
document.getElementById('probeAll').addEventListener('click', async () => {
  if (probing) return
  probing = true
  const btn = document.getElementById('probeAll')
  const note = document.getElementById('probeNote')
  btn.disabled = true
  note.textContent = 'Kullanılabilir tüm modeller test ediliyor…'
  try {
    const res = await postApi('/api/probe', {})
    const okN = (res.results || []).filter(r => r.ok).length
    note.textContent = 'Test tamamlandı: ' + okN + '/' + (res.results || []).length + ' erişilebilir'
    await tick()
  } catch (e) {
    note.textContent = 'Test başarısız: ' + e.message
  } finally {
    probing = false
    btn.disabled = false
  }
})
document.getElementById('resetHealth').addEventListener('click', async () => {
  await postApi('/api/health/reset', {})
  document.getElementById('probeNote').textContent = 'Tüm bekleme ve sağlık önbelleği temizlendi'
  await tick()
})
if (window.sidecar?.onWorkspaceChange) {
  window.sidecar.onWorkspaceChange(uris => {
    void postApi('/api/workspace', { workspaceUris: uris }).catch(() => {})
  })
}
tick()
setInterval(tick, 3000)
</script></body></html>`

async function probeAllCatalog(providers) {
  const targets = publicCatalog(providers).flatMap(p => p.models.map(m => m.ref))
  const results = new Array(targets.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(4, Math.max(1, targets.length)) }, async () => {
    while (cursor < targets.length) {
      const idx = cursor++
      results[idx] = await probeModel(targets[idx], { providers })
    }
  })
  await Promise.all(workers)
  return results
}

if (isMain) {
  const injector = createSupplierInjector()
  console.log('[agy-supplier] sidecar started')

  const status = () => {
    const providers = loadCatalog()
    const pub = publicCatalog(providers)
    return {
      version: VERSION,
      plugin: 'agy-supplier-models',
      ...injector.status(),
      health: loadHealthStore(),
      sessions: listAgentSessions({ limit: 8 }),
      catalog: pub.map(p => ({ id: p.id, name: p.name, protocol: p.protocol, models: p.models.map(m => m.model) })),
    }
  }

  if (process.env.ANTIGRAVITY_SIDECAR_WEB_PORT) {
    try {
      const { SidecarApp } = await import('sidecar_sdk')
      const app = new SidecarApp()
      app.page('/', () => SIDE_PANEL_HTML)
      app.api('/api/status', status, 'GET')
      app.api('/api/workspace', data => {
        const first = Array.isArray(data?.workspaceUris) ? data.workspaceUris[0] : data?.cwd
        const dir = parseWorkspaceUri(first)
        injector.setWorkspace(dir)
        return { ok: true, activeWorkspace: dir }
      }, 'POST')
      app.api('/api/mix', data => {
        const mixConfig = saveMixConfig({
          ...(typeof data?.blindReviewMix === 'boolean' ? { blindReviewMix: data.blindReviewMix } : {}),
          ...(typeof data?.swarmMix === 'boolean' ? { swarmMix: data.swarmMix } : {}),
          ...(data?.chatToolsMode ? { chatToolsMode: String(data.chatToolsMode) } : {}),
          ...(data?.chatMaxToolTurns !== undefined ? { chatMaxToolTurns: data.chatMaxToolTurns } : {}),
          ...(data?.chatTimeoutSec !== undefined ? { chatTimeoutSec: data.chatTimeoutSec } : {}),
          ...(typeof data?.useAgentsMd === 'boolean' ? { useAgentsMd: data.useAgentsMd } : {}),
          ...(typeof data?.allowOutsideWorkspace === 'boolean' ? { allowOutsideWorkspace: data.allowOutsideWorkspace } : {}),
          ...(typeof data?.autoSyntaxCheck === 'boolean' ? { autoSyntaxCheck: data.autoSyntaxCheck } : {}),
          ...(typeof data?.customSystemPrompt === 'string' ? { customSystemPrompt: data.customSystemPrompt } : {}),
        })
        injector.syncMixConfig()
        return { ok: true, mixConfig }
      }, 'POST')
      app.api('/api/probe', async data => {
        const providers = loadCatalog()
        if (data?.ref) {
          const single = await probeModel(String(data.ref), { providers })
          return { ok: true, results: [single], health: loadHealthStore() }
        }
        const results = await probeAllCatalog(providers)
        return { ok: true, results, health: loadHealthStore() }
      }, 'POST')
      app.api('/api/health/reset', data => {
        const health = resetHealth(String(data?.ref || ''))
        return { ok: true, health }
      }, 'POST')
      app.run()
    } catch (error) {
      console.error('[agy-supplier] sidecar web UI failed:', error?.message || error)
    }
  }

  const initialCoreSnapshot = snapshotCoreFiles(here)
  let reloadTimer = null
  let deferTimer = null
  let reloading = false
  const triggerReloadWhenIdle = () => {
    if (reloading) return
    if ((injector.activeRequests?.() || 0) > 0) {
      if (!deferTimer) {
        deferTimer = setInterval(() => {
          if (reloading) { clearInterval(deferTimer); deferTimer = null; return }
          if ((injector.activeRequests?.() || 0) === 0) {
            clearInterval(deferTimer)
            deferTimer = null
            triggerReloadWhenIdle()
          }
        }, 2000)
        deferTimer.unref?.()
      }
      return
    }
    reloading = true
    console.log('[agy-supplier] core file contents changed; restarting sidecar')
    injector.stop()
    setTimeout(() => process.exit(0), 200)
  }
  try {
    const watcher = watch(here, (_eventType, filename) => {
      if (reloading) return
      if (filename && !CORE_FILES.test(String(filename))) return
      clearTimeout(reloadTimer)
      reloadTimer = setTimeout(() => {
        if (reloading) return
        if (snapshotCoreFiles(here) === initialCoreSnapshot) return
        triggerReloadWhenIdle()
      }, 300)
    })
    watcher.unref?.()
  } catch {}

  const shutdown = () => {
    injector.stop()
    setTimeout(() => process.exit(0), 100)
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  setInterval(() => {}, 1 << 30)
}
