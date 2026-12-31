import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { compactProtocolToolOutputs, createSupplierInjector, readLocalImageDataUrl } from '../injector.mjs'
import { loadChatRecord, saveChatHistory } from '../chat_store.mjs'
import { SIDE_PANEL_HTML } from '../main.mjs'

const PKG_VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

function makeWsFrame(str) {
  const payload = Buffer.from(str, 'utf8')
  const len = payload.length
  let header
  if (len < 126) header = Buffer.from([0x81, len])
  else if (len < 65536) {
    header = Buffer.alloc(4)
    header[0] = 0x81; header[1] = 126; header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x81; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2)
  }
  return Buffer.concat([header, payload])
}

function attachWs(socket, onMessage) {
  let buf = Buffer.alloc(0)
  socket.on('data', chunk => {
    buf = Buffer.concat([buf, chunk])
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f
      const masked = (buf[1] & 0x80) !== 0
      let len = buf[1] & 0x7f
      let offset = 2
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); offset = 4 }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); offset = 10 }
      const maskLen = masked ? 4 : 0
      if (buf.length < offset + maskLen + len) return
      let data = buf.subarray(offset + maskLen, offset + maskLen + len)
      if (masked) {
        const mask = buf.subarray(offset, offset + 4)
        const out = Buffer.alloc(len)
        for (let i = 0; i < len; i++) out[i] = data[i] ^ mask[i % 4]
        data = out
      }
      buf = buf.subarray(offset + maskLen + len)
      if (opcode === 8) { socket.end(); return }
      if (opcode === 1) onMessage(data.toString('utf8'))
    }
  })
  return {
    send: obj => {
      if (!socket.destroyed) socket.write(makeWsFrame(JSON.stringify(obj)))
    },
  }
}

describe('injector.mjs CDP orchestration and main.mjs Web UI safety', () => {
  let tmpAppData = ''
  let prevAppData
  let provServer
  let provPort = 0
  let cdpServer
  let cdpPort = 0
  let wsClient = null
  let delayDeltaEval = false
  const evalLog = []
  let injector = null
  let openAbortRes = null
  let mixStorePath = ''

  before(async () => {
    tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-inj-test-'))
    const agyDir = path.join(tmpAppData, 'Antigravity')
    fs.mkdirSync(agyDir, { recursive: true })
    prevAppData = process.env.APPDATA
    process.env.APPDATA = tmpAppData

    provServer = http.createServer((req, res) => {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}')
        const text = parsed.messages?.find(m => m.role === 'user')?.content || ''
        if (parsed.messages?.some(m => Array.isArray(m.content) && m.content.some(p => p.type === 'text' && p.text === 'vision-ok') && m.content.some(p => p.type === 'image_url'))) {
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.write('data: {"choices":[{"delta":{"content":"vision:true"}}]}\n\n')
          res.end('data: [DONE]\n\n')
          return
        }
        if (parsed.messages?.some(m => Array.isArray(m.content) && m.content.some(p => p.type === 'image_url'))) {
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'This model does not support image_url / vision input' } }))
          return
        }
        if (text === 'tools-12-turns') {
          const toolCount = parsed.messages.filter(m => m.role === 'tool').length
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          if (toolCount < 12) {
            res.end(`data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"tc_${toolCount + 1}","function":{"name":"read_file","arguments":"{\\"path\\":\\"hello.txt\\"}"}}]}}]}\n\ndata: [DONE]\n\n`)
            return
          }
          res.write(`data: {"choices":[{"delta":{"content":"Completed 12 tool rounds OK"}}]}\n\n`)
          res.end('data: [DONE]\n\n')
          return
        }
        if (text === 'tools-limit-wrapup') {
          const sysMsg = parsed.messages.find(m => m.role === 'system')?.content || ''
          const toolCount = parsed.messages.filter(m => m.role === 'tool').length
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          if (!sysMsg.includes('Araç çağırma adım sınırına')) {
            res.end(`data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"tcl_${toolCount + 1}","function":{"name":"read_file","arguments":"{\\"path\\":\\"hello.txt\\"}"}}]}}]}\n\ndata: [DONE]\n\n`)
            return
          }
          const hasCustom = sysMsg.includes('CUSTOM_ZANTERES_SYS')
          const hasAgents = sysMsg.includes('AGENTS_RULE_TOKEN')
          res.write(`data: {"choices":[{"delta":{"content":"Wrapup sys=${hasCustom} agents=${hasAgents} tools=${toolCount}"}}]}\n\n`)
          res.end('data: [DONE]\n\n')
          return
        }
        if (text === 'syntax-undo-usage-flow') {
          const toolOut = parsed.messages.filter(m => m.role === 'tool')
          const userMsgs = parsed.messages.filter(m => m.role === 'user')
          const hasSyntaxErr = userMsgs.some(m => String(m.content || '').includes('Otomatik Sözdizimi Doğrulaması Başarısız'))
          if (!toolOut.length) {
            res.writeHead(200, { 'content-type': 'text/event-stream' })
            res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"syn_tc1","function":{"name":"edit_file","arguments":"{\\"path\\":\\"app.js\\",\\"target\\":\\"const v = \\\\\\"OK_ORIG\\\\\\";\\",\\"replacement\\":\\"function broken( {\\"}"}}]}}]}\n\n')
            res.end('data: {"choices":[],"usage":{"prompt_tokens":1200,"completion_tokens":30}}\n\ndata: [DONE]\n\n')
            return
          }
          if (!hasSyntaxErr) {
            res.writeHead(200, { 'content-type': 'text/event-stream' })
            res.write('data: {"choices":[{"delta":{"content":"Written bad file"}}],"usage":{"prompt_tokens":1500,"completion_tokens":20}}\n\n')
            res.end('data: [DONE]\n\n')
            return
          }
          if (toolOut.length === 1) {
            res.writeHead(200, { 'content-type': 'text/event-stream' })
            res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"syn_tc2","function":{"name":"write_file","arguments":"{\\"path\\":\\"app.js\\",\\"content\\":\\"const fixed = 1;\\\\n\\"}"}}]}}]}\n\n')
            res.end('data: {"choices":[],"usage":{"prompt_tokens":1800,"completion_tokens":25}}\n\ndata: [DONE]\n\n')
            return
          }
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.write('data: {"choices":[{"delta":{"content":"AUTO_FIXED_SYNTAX_OK"}}],"usage":{"prompt_tokens":2000,"completion_tokens":40}}\n\n')
          res.end('data: [DONE]\n\n')
          return
        }
        if (text === 'checkpoint-resume-flow') {
          const hasTool = parsed.messages.some(m => m.role === 'tool' && String(m.content || '').includes('WORLD_FROM_FILE'))
          const hasResume = parsed.messages.some(m => m.role === 'user' && String(m.content || '').includes('Oturum kaldığı yerden devam ediyor'))
          if (!hasTool) {
            res.writeHead(200, { 'content-type': 'text/event-stream' })
            res.end('data: {"choices":[{"delta":{"reasoning_content":"THINK_PART_1","tool_calls":[{"index":0,"id":"cp_tc1","function":{"name":"read_file","arguments":"{\\"path\\":\\"hello.txt\\"}"}}]}}]}\n\ndata: [DONE]\n\n')
            return
          }
          if (!hasResume) {
            res.writeHead(500, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: { message: 'upstream dropped after tool round' } }))
            return
          }
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.write('data: {"choices":[{"delta":{"reasoning_content":"THINK_PART_2","content":"RESUMED_WITH_TOOL_STATE"}}]}\n\n')
          res.end('data: [DONE]\n\n')
          return
        }
        if (text === 'tools-chat') {
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          if (!parsed.messages.some(m => m.role === 'tool')) {
            res.end('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"chat_tc1","function":{"name":"read_file","arguments":"{\\"path\\":\\"hello.txt\\"}"}}]}}]}\n\ndata: [DONE]\n\n')
            return
          }
          const toolContent = parsed.messages.at(-1)?.content || ''
          res.write(`data: {"choices":[{"delta":{"content":"File says: ${toolContent.includes('WORLD_FROM_FILE') ? 'OK' : 'NO'}"}}]}\n\n`)
          res.end('data: [DONE]\n\n')
          return
        }
        if (text === 'unsupported-tools') {
          if (parsed.tools?.length) {
            res.writeHead(400, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: { message: 'This model does not support tool_choice or tools' } }))
            return
          }
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.write('data: {"choices":[{"delta":{"content":"Fallback without tools OK"}}]}\n\n')
          res.end('data: [DONE]\n\n')
          return
        }
        if (text === 'empty-drop-once') {
          const sysMsg = parsed.messages.find(m => m.role === 'system')?.content || ''
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          if (!sysMsg.includes('Önceki adımda model yanıt veya araç çağrısı üretmeden durdu')) {
            res.write('data: {"choices":[{"delta":{"reasoning_content":"stale think"}}]}\n\n')
            res.end('data: [DONE]\n\n')
            return
          }
          res.write('data: {"choices":[{"delta":{"content":"Recovered after empty drop"}}]}\n\n')
          res.end('data: [DONE]\n\n')
          return
        }
        if (text === 'empty-drop-always') {
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.write('data: {"choices":[{"delta":{"reasoning_content":"stuck"}}]}\n\n')
          res.end('data: [DONE]\n\n')
          return
        }
        if (text === 'secret-err') {
          res.writeHead(500)
          res.end(`fail raw=sk-key/with+plus enc=${encodeURIComponent('sk-key/with+plus')}`)
          return
        }
        if (text === 'keepalive-and-tool-progress') {
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          if (!parsed.messages.some(m => m.role === 'tool')) {
            res.write(': keepalive\n\n')
            res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"kp1","function":{"name":"read_file","arguments":"{\\"path\\":\\"hello.txt\\"}"}}]}}]}\n\n')
            res.end('data: [DONE]\n\n')
            return
          }
          res.write('data: {"choices":[{"delta":{"content":"Done after keepalive"}}]}\n\n')
          res.end('data: [DONE]\n\n')
          return
        }
        if (text === 'hang-for-stop') {
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.write('data: {"choices":[{"delta":{"content":"started"}}]}\n\n')
          openAbortRes = res
          return
        }
        if (text === 'steer-mid-tools') {
          const toolCount = parsed.messages.filter(m => m.role === 'tool').length
          const hasSteer = parsed.messages.some(m => m.role === 'user' && String(m.content || '').includes('STEER_FOLLOWUP_42'))
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          if (toolCount === 0) {
            setTimeout(() => {
              res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"st_tc1","function":{"name":"read_file","arguments":"{\\"path\\":\\"hello.txt\\"}"}}]}}]}\n\n')
              res.end('data: [DONE]\n\n')
            }, 80)
            return
          }
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: hasSteer ? 'STEER_SEEN_WITH_TOOL' : 'NO_STEER' } }] })}\n\n`)
          res.end('data: [DONE]\n\n')
          return
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        if (text === 'req1') {
          res.write('data: {"choices":[{"delta":{"reasoning_content":"r1"}}]}\n\n')
          setTimeout(() => {
            res.write('data: {"choices":[{"delta":{"content":"A1"}}]}\n\n')
            res.end('data: [DONE]\n\n')
          }, 120)
          return
        }
        if (text === 'req2') {
          res.write('data: {"choices":[{"delta":{"content":"B2"}}]}\n\n')
          setTimeout(() => res.end('data: [DONE]\n\n'), 30)
          return
        }
        res.write('data: {"choices":[{"delta":{"content":"T1"}}]}\n\n')
        res.write('data: {"choices":[{"delta":{"content":"T2"}}]}\n\n')
        res.end('data: [DONE]\n\n')
      })
    })
    await new Promise(resolve => provServer.listen(0, '127.0.0.1', resolve))
    provPort = provServer.address().port

    cdpServer = http.createServer((req, res) => {
      if (req.url === '/json/list') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify([{
          id: 'page-1',
          type: 'page',
          title: 'Antigravity',
          url: 'https://127.0.0.1:443/c/conv1',
          webSocketDebuggerUrl: `ws://127.0.0.1:${cdpPort}/devtools/page/page-1`,
        }]))
        return
      }
      res.writeHead(404); res.end()
    })
    cdpServer.on('upgrade', (req, socket) => {
      const key = req.headers['sec-websocket-key']
      const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
      wsClient = attachWs(socket, raw => {
        const msg = JSON.parse(raw)
        if (msg.method === 'Runtime.evaluate') {
          const expr = msg.params.expression
          if (expr.includes('__agySupplier?.version')) {
            wsClient.send({ id: msg.id, result: { result: { value: PKG_VERSION } } })
            return
          }
          if (expr.includes('__agySupplierHost?.delta') && delayDeltaEval) {
            setTimeout(() => {
              evalLog.push({ kind: 'delta', expr })
              wsClient.send({ id: msg.id, result: { result: { value: 1 } } })
            }, 60)
            return
          }
          if (expr.includes('__agySupplierHost?.complete')) evalLog.push({ kind: 'complete', expr })
          else if (expr.includes('__agySupplierHost?.delta')) evalLog.push({ kind: 'delta', expr })
          else if (expr.includes('__agySupplierHost?.reasoning')) evalLog.push({ kind: 'reasoning', expr })
          else if (expr.includes('__agySupplierHost?.toolEvent')) evalLog.push({ kind: 'toolEvent', expr })
          else if (expr.includes('__agySupplierHost?.error')) evalLog.push({ kind: 'error', expr })
          else if (expr.includes('__agySupplierHost?.stopped')) evalLog.push({ kind: 'stopped', expr })
          else if (expr.includes('__agySupplierHost?.heartbeat')) evalLog.push({ kind: 'heartbeat', expr })
          else if (expr.includes('__agySupplierHost?.reverted')) evalLog.push({ kind: 'reverted', expr })
          else if (expr.includes('__agySupplierHost?.hydrate')) evalLog.push({ kind: 'hydrate', expr })
          else if (expr.includes('__agySupplierHost?.steerAck')) evalLog.push({ kind: 'steerAck', expr })
          else if (expr.includes('__agySupplierHost?.steerApplied')) evalLog.push({ kind: 'steerApplied', expr })
          else if (expr.includes('__agySupplierHost?.steerMissed')) evalLog.push({ kind: 'steerMissed', expr })
          wsClient.send({ id: msg.id, result: { result: { value: { ok: true } } } })
          return
        }
        wsClient.send({ id: msg.id, result: {} })
      })
    })
    await new Promise(resolve => cdpServer.listen(0, '127.0.0.1', resolve))
    cdpPort = cdpServer.address().port
    const portFilePath = path.join(agyDir, 'DevToolsActivePort')
    mixStorePath = path.join(tmpAppData, 'mix-settings.json')
    fs.writeFileSync(portFilePath, `${cdpPort}\n/devtools/browser/test\n`)

    const catalog = [{
      id: 'p1', name: 'Mock', protocol: 'openai',
      baseUrl: `http://127.0.0.1:${provPort}/v1`,
      apiKey: 'sk-key/with+plus',
      models: ['m1'],
    }]
    injector = createSupplierInjector({
      getCatalog: () => catalog,
      log: () => {},
      flushIntervalMs: 15,
      portFile: portFilePath,
      mixStore: mixStorePath,
      healthStore: path.join(tmpAppData, 'health.json'),
      chatDir: path.join(tmpAppData, 'chat-history'),
      auditLog: path.join(tmpAppData, 'audit.jsonl'),
    })
    for (let i = 0; i < 30 && !wsClient; i++) {
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    assert.ok(wsClient, 'Mock CDP WebSocket should connect')
  })

  after(async () => {
    try { openAbortRes?.end?.() } catch {}
    injector?.stop()
    await new Promise(resolve => setTimeout(resolve, 80))
    await new Promise(resolve => cdpServer.close(resolve))
    await new Promise(resolve => provServer.close(resolve))
    if (prevAppData === undefined) delete process.env.APPDATA
    else process.env.APPDATA = prevAppData
    fs.rmSync(tmpAppData, { recursive: true, force: true })
  })

  it('keeps plugin.json, package.json, runtime.js, and injector status versions aligned', () => {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    const man = JSON.parse(fs.readFileSync(new URL('../../../plugin.json', import.meta.url), 'utf8'))
    const rt = fs.readFileSync(new URL('../runtime.js', import.meta.url), 'utf8')
    assert.equal(pkg.version, man.version)
    assert.ok(rt.includes(`const VERSION = '${pkg.version}'`))
    assert.equal(injector.status().version, pkg.version)
  })

  it('serializes delta evaluations so delta NEVER fires after complete and propagates conversationId', async () => {
    evalLog.length = 0
    delayDeltaEval = true
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'complete', requestId: 'r_order', conversationId: 'convX', ref: 'p1::m1',
          messages: [{ role: 'user', content: 'fast' }],
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 180))
    delayDeltaEval = false
    const completeIdx = evalLog.findIndex(x => x.kind === 'complete')
    const lastDeltaIdx = evalLog.map(x => x.kind).lastIndexOf('delta')
    assert.ok(completeIdx !== -1)
    assert.ok(lastDeltaIdx < completeIdx, `Expected no delta after complete, got: ${evalLog.map(x => x.kind).join(',')}`)
    assert.ok(evalLog[completeIdx].expr.includes('"convX"'))
  })

  it('isolates concurrent requests so slow request keeps its own reasoning metadata', async () => {
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'complete', requestId: 'r_slow', conversationId: 'conv1', ref: 'p1::m1', reasoning: 'high',
          messages: [{ role: 'user', content: 'req1' }],
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 20))
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'complete', requestId: 'r_fast', conversationId: 'conv2', ref: 'p1::m1', reasoning: 'low',
          messages: [{ role: 'user', content: 'req2' }],
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 220))
    const lr = injector.status().lastRequest
    assert.equal(lr.id, 'r_slow')
    assert.equal(lr.reasoning, 'high')
    assert.equal(lr.status, 'ok')
  })

  it('redacts both raw and URL-encoded API keys in error messages', async () => {
    evalLog.length = 0
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'complete', requestId: 'r_err', conversationId: 'conv1', ref: 'p1::m1',
          messages: [{ role: 'user', content: 'secret-err' }],
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 100))
    const errCall = evalLog.find(x => x.kind === 'error')
    assert.ok(errCall)
    assert.equal(errCall.expr.includes('sk-key'), false)
    assert.equal(errCall.expr.includes('sk-key%2F'), false)
    assert.ok(errCall.expr.includes('[REDACTED]'))
  })

  it('handles abort requests cleanly', async () => {
    evalLog.length = 0
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'complete', requestId: 'r_abort', conversationId: 'conv1', ref: 'p1::m1',
          messages: [{ role: 'user', content: 'hang-for-stop' }],
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 40))
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({ type: 'abort', requestId: 'r_abort' }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 80))
    assert.ok(evalLog.some(x => x.kind === 'stopped' && x.expr.includes('"r_abort"')))
  })

  it('uses safe DOM APIs (no innerHTML XSS) and renders lastRequest.error in sidecar Web UI', () => {
    assert.equal(SIDE_PANEL_HTML.includes('.innerHTML'), false)
    assert.ok(SIDE_PANEL_HTML.includes('textContent'))
    assert.ok(SIDE_PANEL_HTML.includes('lastRequest?.error'))
    const inlineScript = SIDE_PANEL_HTML.split('<script>')[1].split('</script>')[0]
    assert.doesNotThrow(() => new Function(inlineScript))
  })

  it('persists setMixConfig from CDP bridge and exposes it in injector.status()', async () => {
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({ type: 'setMixConfig', blindReviewMix: true, swarmMix: true }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 60))
    const saved = JSON.parse(fs.readFileSync(mixStorePath, 'utf8'))
    assert.equal(saved.blindReviewMix, true)
    assert.equal(saved.swarmMix, true)
    assert.equal(injector.status().mixConfig.blindReviewMix, true)
    assert.equal(injector.status().mixConfig.swarmMix, true)
  })

  it('runs chat-box tool loop with activeWorkspace and falls back cleanly if gateway rejects tools', async () => {
    const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-chat-ws-'))
    fs.writeFileSync(path.join(wsDir, 'hello.txt'), 'WORLD_FROM_FILE')
    injector.setWorkspace(wsDir)
    evalLog.length = 0

    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'complete', requestId: 'r_tools', conversationId: 'convT', ref: 'p1::m1',
          toolsMode: 'web_readonly',
          messages: [{ role: 'user', content: 'tools-chat' }],
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 160))
    assert.ok(evalLog.some(x => x.kind === 'toolEvent' && x.expr.includes('read_file')))
    assert.ok(evalLog.some(x => x.kind === 'complete' && x.expr.includes('File says: OK')))

    // Graceful fallback when model rejects tools
    evalLog.length = 0
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'complete', requestId: 'r_notool', conversationId: 'convT', ref: 'p1::m1',
          toolsMode: 'web_readonly',
          messages: [{ role: 'user', content: 'unsupported-tools' }],
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 140))
    assert.ok(evalLog.some(x => x.kind === 'complete' && x.expr.includes('Fallback without tools OK')))

    fs.rmSync(wsDir, { recursive: true, force: true })
  })

  it('supports >10 tool turns, customSystemPrompt, AGENTS.md loading, and clean wrap-up when maxToolTurns is hit', async () => {
    const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-chat-custom-'))
    fs.writeFileSync(path.join(wsDir, 'hello.txt'), 'WORLD_FROM_FILE')
    fs.writeFileSync(path.join(wsDir, 'AGENTS.md'), 'AGENTS_RULE_TOKEN: always verify carefully.')
    injector.setWorkspace(wsDir)

    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'setMixConfig',
          chatMaxToolTurns: 15,
          chatTimeoutSec: 900,
          useAgentsMd: true,
          customSystemPrompt: 'CUSTOM_ZANTERES_SYS',
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 60))

    // 1. Runs 12 consecutive tool rounds (> old limit of 10)
    evalLog.length = 0
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'complete',
          requestId: 'r_12turns',
          conversationId: 'conv12',
          ref: 'p1::m1',
          toolsMode: 'web_readonly',
          messages: [{ role: 'user', content: 'tools-12-turns' }],
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 450))
    assert.ok(evalLog.some(x => x.kind === 'complete' && x.expr.includes('Completed 12 tool rounds OK')))

    // 2. When maxToolTurns (e.g. 2) is reached while still emitting tool calls, injects customSystem + AGENTS.md + finishes cleanly
    evalLog.length = 0
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'complete',
          requestId: 'r_wrapup',
          conversationId: 'convW',
          ref: 'p1::m1',
          toolsMode: 'web_readonly',
          maxToolTurns: 2,
          messages: [{ role: 'user', content: 'tools-limit-wrapup' }],
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 250))
    assert.ok(evalLog.some(x => x.kind === 'complete' && x.expr.includes('Wrapup sys=true agents=true tools=2')))

    // Reset mix config back so later assertions stay unaffected
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'setMixConfig',
          useAgentsMd: false,
          customSystemPrompt: '',
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 40))

    fs.rmSync(wsDir, { recursive: true, force: true })
  })

  it('persists chat history and selection to disk via bridge and hydrates on loadHistory', async () => {
    evalLog.length = 0
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({ type: 'saveSelection', conversationId: 'conv_disk_1', ref: 'p1::m1' }),
      },
    })
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'saveHistory',
          conversationId: 'conv_disk_1',
          turns: [{
            id: 't_saved_1',
            prompt: 'merhaba kalıcı',
            label: 'Mock / m1',
            ref: 'p1::m1',
            answer: 'kalıcı cevap',
            at: 12345,
          }],
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 60))

    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({ type: 'loadHistory', conversationId: 'conv_disk_1' }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 80))
    const hydrateCall = evalLog.find(x => x.kind === 'hydrate')
    assert.ok(hydrateCall, 'Expected loadHistory to push hydrate payload back to page')
    assert.ok(hydrateCall.expr.includes('kalıcı cevap'))
    assert.ok(hydrateCall.expr.includes('p1::m1'))
  })

  it('resolves DevToolsActivePort across win32, darwin, linux, and WSL2', async () => {
    const { resolvePortFile } = await import('../injector.mjs')
    assert.equal(
      resolvePortFile({ platform: 'darwin', env: {}, home: '/Users/alice', exists: () => false }),
      path.join('/Users/alice', 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'),
    )
    assert.equal(
      resolvePortFile({ platform: 'linux', env: { XDG_CONFIG_HOME: '/home/alice/.cfg' }, home: '/home/alice', exists: () => true }),
      path.join('/home/alice/.cfg', 'Antigravity', 'DevToolsActivePort'),
    )
    assert.equal(
      resolvePortFile({
        platform: 'linux',
        env: { WSL_DISTRO_NAME: 'Ubuntu' },
        home: '/home/alice',
        exists: p => p === '/mnt/c/Users' || p.includes('aliceWin'),
        readDir: () => ['Public', 'aliceWin'],
      }),
      path.join('/mnt/c/Users', 'aliceWin', 'AppData', 'Roaming', 'Antigravity', 'DevToolsActivePort'),
    )
  })

  it('retries once on empty stream drop, fails loudly if repeated, and compacts stale large tool outputs', async () => {
    // 1. Auto-recovers when upstream drops once with reasoning-only empty text
    evalLog.length = 0
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'complete',
          requestId: 'r_drop_once',
          conversationId: 'convDrop',
          ref: 'p1::m1',
          toolsMode: 'web_readonly',
          messages: [{ role: 'user', content: 'empty-drop-once' }],
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 160))
    assert.ok(evalLog.some(x => x.kind === 'complete' && x.expr.includes('Recovered after empty drop')))

    // 2. Reports explicit error instead of silent 0-char completion if upstream keeps dropping empty
    evalLog.length = 0
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'complete',
          requestId: 'r_drop_always',
          conversationId: 'convDrop',
          ref: 'p1::m1',
          toolsMode: 'web_readonly',
          messages: [{ role: 'user', content: 'empty-drop-always' }],
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 160))
    assert.ok(evalLog.some(x => x.kind === 'error' && x.expr.includes('akışı sonlandırdı')))

    // 3. Compacts old huge tool outputs while keeping recent ones verbatim
    const msgs = [
      { role: 'user', content: 'go' },
      ...Array.from({ length: 8 }, (_, idx) => ({
        role: 'tool',
        tool_call_id: `tc_${idx}`,
        content: `FILE_${idx}_CONTENT_` + 'x'.repeat(2000),
      })),
    ]
    const count = compactProtocolToolOutputs('openai', msgs, { maxTotalChars: 5000, keepRecent: 3, maxStaleChars: 400 })
    assert.equal(count, 5)
    assert.match(msgs[1].content, /kısaltıldı/)
    assert.equal(msgs.at(-1).content.startsWith('FILE_7_CONTENT_'), true)
  })

  it('tracks activeRequests(), falls back cleanly on unsupported image input, and forwards keepalive/tool-delta heartbeats', async () => {
    assert.equal(injector.activeRequests(), 0)
    evalLog.length = 0
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'complete',
          requestId: 'r_img_fallback',
          conversationId: 'convImg',
          ref: 'p1::m1',
          toolsMode: 'off',
          messages: [{ role: 'user', content: 'describe pic', images: ['data:image/png;base64,iVBORw0KGgo='] }],
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 140))
    assert.ok(evalLog.some(x => (x.kind === 'delta' || x.kind === 'complete') && x.expr.includes('görsel girdiyi desteklemiyor')))
    assert.ok(evalLog.some(x => x.kind === 'complete' && x.expr.includes('T1T2')))

    evalLog.length = 0
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'complete',
          requestId: 'r_keepalive_hb',
          conversationId: 'convHb',
          ref: 'p1::m1',
          toolsMode: 'web_readonly',
          messages: [{ role: 'user', content: 'keepalive-and-tool-progress' }],
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 140))
    assert.ok(evalLog.some(x => x.expr.includes('heartbeat') && x.expr.includes('argüman üretiliyor')))
    assert.equal(injector.activeRequests(), 0)

    const { targetPage } = await import('../injector.mjs')
    assert.equal(targetPage({ type: 'page', url: 'http://127.0.0.1:61468/c/abc' }), true)
    assert.equal(targetPage({ type: 'page', url: 'https://127.0.0.1:443/c/abc' }), true)
    assert.equal(targetPage({ type: 'page', url: 'http://example.com/c/abc' }), false)
  })

  it('persists tool-level protocol checkpoint on failure and resumes seamlessly via resumeTurnId without re-running completed tools', async () => {
    const cpWork = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cp-work-'))
    fs.writeFileSync(path.join(cpWork, 'hello.txt'), 'WORLD_FROM_FILE\n', 'utf8')
    evalLog.length = 0

    // 1. Initial call executes read_file (tool turn 1), then fails at turn 2 -> checkpoint saved on disk
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'complete',
          requestId: 'r_cp_1',
          conversationId: 'convCp1',
          cwd: cpWork,
          ref: 'p1::m1',
          toolsMode: 'web_readonly',
          messages: [{ role: 'user', content: 'checkpoint-resume-flow' }],
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 250))
    assert.ok(evalLog.some(x => x.kind === 'error' && x.expr.includes('upstream dropped')))
    const { loadTurnCheckpoint } = await import('../chat_store.mjs')
    const testChatDir = path.join(tmpAppData, 'chat-history')
    const savedCp = loadTurnCheckpoint('convCp1', 'r_cp_1', testChatDir)
    assert.ok(savedCp)
    assert.ok(savedCp.protocolMessages.some(m => m.role === 'tool' && String(m.content).includes('WORLD_FROM_FILE')))

    // 2. Resume with resumeTurnId restores saved protocolMessages + skips completed read_file, then deletes checkpoint on finish
    evalLog.length = 0
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'complete',
          requestId: 'r_cp_1',
          resumeTurnId: 'r_cp_1',
          conversationId: 'convCp1',
          cwd: cpWork,
          ref: 'p1::m1',
          toolsMode: 'web_readonly',
          partialReasoning: 'THINK_PART_1',
          messages: [{ role: 'user', content: 'checkpoint-resume-flow' }],
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 250))
    assert.ok(evalLog.some(x => x.kind === 'complete' && x.expr.includes('RESUMED_WITH_TOOL_STATE')))
    assert.equal(evalLog.some(x => x.expr.includes('toolEvent') && x.expr.includes('cp_tc1')), false)
    assert.equal(loadTurnCheckpoint('convCp1', 'r_cp_1', testChatDir), null)

    fs.rmSync(cpWork, { recursive: true, force: true })
  })

  it('auto-verifies syntax errors, forwards SSE token usage telemetry, and reverts turn file edits via revertTurn', async () => {
    const synWork = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-syn-work-'))
    fs.writeFileSync(path.join(synWork, 'app.js'), 'const v = "OK_ORIG";\n', 'utf8')
    evalLog.length = 0

    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'complete',
          requestId: 'r_syn_1',
          conversationId: 'convSyn1',
          cwd: synWork,
          ref: 'p1::m1',
          toolsMode: 'full',
          messages: [{ role: 'user', content: 'syntax-undo-usage-flow' }],
        }),
      },
    })
    for (let i = 0; i < 60 && !evalLog.some(x => x.kind === 'complete' || x.kind === 'error'); i++) {
      await new Promise(resolve => setTimeout(resolve, 50))
    }

    assert.ok(evalLog.some(x => x.kind === 'complete' && x.expr.includes('AUTO_FIXED_SYNTAX_OK')), `evalLog=${JSON.stringify(evalLog.slice(-6))}`)
    assert.ok(evalLog.some(x => x.kind === 'complete' && x.expr.includes('"promptTokens":2000') && x.expr.includes('"undoFiles":["app.js"]')))
    assert.match(fs.readFileSync(path.join(synWork, 'app.js'), 'utf8'), /const fixed = 1/)

    // Now trigger revertTurn via bridge -> must restore original app.js verbatim and emit reverted()
    evalLog.length = 0
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'revertTurn',
          requestId: 'r_syn_1',
          conversationId: 'convSyn1',
        }),
      },
    })
    for (let i = 0; i < 40 && !evalLog.some(x => x.kind === 'reverted'); i++) {
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    assert.ok(evalLog.some(x => x.kind === 'reverted' && x.expr.includes('"ok":true') && x.expr.includes('app.js')))
    assert.equal(fs.readFileSync(path.join(synWork, 'app.js'), 'utf8'), 'const v = "OK_ORIG";\n')

    fs.rmSync(synWork, { recursive: true, force: true })
  })

  it('reads safe file:// local images via readLocalImageDataUrl and persists imageCount / image-only turns in chat_store', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-img-store-'))
    const pngPath = path.join(tmp, 'shot.png')
    const txtPath = path.join(tmp, 'note.txt')
    fs.writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]))
    fs.writeFileSync(txtPath, 'not an image', 'utf8')

    const dataUrl = readLocalImageDataUrl(`file:///${pngPath.replace(/\\/g, '/')}`)
    assert.ok(dataUrl.startsWith('data:image/png;base64,'))
    assert.equal(readLocalImageDataUrl(`file:///${txtPath.replace(/\\/g, '/')}`), '')
    assert.equal(readLocalImageDataUrl('file:///C:/Users/dev/.ssh/id_rsa.png'), '')

    evalLog.length = 0
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'complete',
          requestId: 'r_img_uri_1',
          conversationId: 'convImgUri1',
          ref: 'p1::m1',
          toolsMode: 'off',
          imageUris: [`file:///${pngPath.replace(/\\/g, '/')}`],
          messages: [{ role: 'user', content: 'vision-ok' }],
        }),
      },
    })
    for (let i = 0; i < 60 && !evalLog.some(x => x.kind === 'complete' && x.expr.includes('"r_img_uri_1"')); i++) {
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    assert.ok(evalLog.some(x => x.kind === 'complete' && x.expr.includes('"r_img_uri_1"') && x.expr.includes('vision:true')))

    saveChatHistory('convImgSave', [
      { id: 't_img_only', prompt: '', imageCount: 2, label: 'p1 / m1', ref: 'p1::m1', at: 1000 },
      { id: 't_img_text', prompt: 'merhaba', images: ['data:image/png;base64,abc'], label: 'p1 / m1', ref: 'p1::m1', at: 2000 },
    ], tmp)
    const loaded = loadChatRecord('convImgSave', tmp)
    assert.equal(loaded.turns.length, 2)
    assert.equal(loaded.turns[0].imageCount, 2)
    assert.equal(loaded.turns[1].imageCount, 1)

    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('merges steers cleanly across protocol formats and applies live mid-tool-loop steers without spawning a second turn', async () => {
    const { appendSteerMessagesToProtocol } = await import('../injector.mjs')

    const anthMsgs = [
      { role: 'user', content: 'start' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'read_file', input: { path: 'a.txt' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'OK' }] },
    ]
    appendSteerMessagesToProtocol('anthropic', anthMsgs, '', [{ prompt: 'also check b.txt' }])
    assert.equal(anthMsgs.length, 3)
    assert.equal(anthMsgs[2].role, 'user')
    assert.equal(anthMsgs[2].content[0].type, 'tool_result')
    assert.ok(anthMsgs[2].content.some(p => p.type === 'text' && p.text.includes('also check b.txt')))

    const gemMsgs = [
      { role: 'user', parts: [{ text: 'start' }] },
      { role: 'model', parts: [{ functionCall: { name: 'read_file', args: { path: 'a.txt' } } }] },
      { role: 'user', parts: [{ functionResponse: { name: 'read_file', response: { output: 'OK' } } }] },
    ]
    appendSteerMessagesToProtocol('gemini', gemMsgs, '', [{ prompt: 'also check b.txt' }])
    assert.equal(gemMsgs.length, 3)
    assert.equal(gemMsgs[2].role, 'user')
    assert.equal(Boolean(gemMsgs[2].parts[0].functionResponse), true)
    assert.ok(gemMsgs[2].parts.some(p => typeof p.text === 'string' && p.text.includes('also check b.txt')))

    const oaiMsgs = [{ role: 'user', content: 'start' }]
    appendSteerMessagesToProtocol('openai', oaiMsgs, 'partial ans', [{ prompt: 'steer oai' }])
    assert.equal(oaiMsgs.length, 3)
    assert.equal(oaiMsgs[1].role, 'assistant')
    assert.equal(oaiMsgs[2].role, 'user')
    assert.ok(oaiMsgs[2].content.includes('steer oai'))

    const steerWork = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-steer-work-'))
    fs.writeFileSync(path.join(steerWork, 'hello.txt'), 'WORLD\n', 'utf8')
    evalLog.length = 0

    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'complete',
          requestId: 'r_steer_1',
          conversationId: 'convSteer',
          cwd: steerWork,
          ref: 'p1::m1',
          toolsMode: 'web_readonly',
          messages: [{ role: 'user', content: 'steer-mid-tools' }],
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 25))
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'steer',
          requestId: 'st_1',
          targetRequestId: 'r_steer_1',
          conversationId: 'convSteer',
          prompt: 'STEER_FOLLOWUP_42',
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 250))

    assert.ok(evalLog.some(x => x.kind === 'steerAck' && x.expr.includes('"st_1"')))
    assert.ok(evalLog.some(x => x.kind === 'steerApplied' && x.expr.includes('"st_1"')))
    assert.ok(evalLog.some(x => x.kind === 'complete' && x.expr.includes('STEER_SEEN_WITH_TOOL')))
    assert.equal(injector.activeRequests(), 0)

    evalLog.length = 0
    wsClient.send({
      method: 'Runtime.bindingCalled',
      params: {
        name: '__agySupplierBridge',
        payload: JSON.stringify({
          type: 'steer',
          requestId: 'st_miss',
          targetRequestId: 'r_nonexistent',
          conversationId: 'convSteer',
          prompt: 'too late',
        }),
      },
    })
    await new Promise(resolve => setTimeout(resolve, 60))
    assert.ok(evalLog.some(x => x.kind === 'steerMissed' && x.expr.includes('"st_miss"')))

    fs.rmSync(steerWork, { recursive: true, force: true })
  })
})
