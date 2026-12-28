import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { clearMemorySessionsForTest, continueSupplierAgent, getAgentSession, listAgentSessions, runSupplierAgent } from '../agent.mjs'
import { buildSafeEnv, checkCommandPolicy, createToolExecutor, resolveSafePath } from '../agent_tools.mjs'
import { resolveModelRef } from '../provider.mjs'

let server
let baseUrl = ''
const protocolTurns = new Map()

before(async () => {
  server = http.createServer((req, res) => {
    let body = ''
    req.on('data', c => { body += c })
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}')
      const url = req.url || ''
      const key = `${url}:${parsed.model || 'gem'}`
      const n = (protocolTurns.get(key) || 0) + 1
      protocolTurns.set(key, n)

      res.writeHead(200, { 'content-type': 'application/json' })

      if (url.endsWith('/chat/completions')) {
        if (parsed.model === 'loop-forever') {
          res.end(JSON.stringify({
            choices: [{
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [{ id: `tc_${n}`, type: 'function', function: { name: 'list_dir', arguments: '{}' } }],
              },
            }],
          }))
          return
        }
        // Check if this is a continued turn (last user message asks for follow-up)
        const lastMsg = parsed.messages?.at(-1)
        if (lastMsg?.role === 'user' && String(lastMsg.content).includes('follow-up check')) {
          res.end(JSON.stringify({
            choices: [{ message: { role: 'assistant', content: `Continued OK; historyLen=${parsed.messages.length}` } }],
          }))
          return
        }
        if (n === 1) {
          res.end(JSON.stringify({
            choices: [{
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  { id: 'c1', type: 'function', function: { name: 'list_dir', arguments: '{}' } },
                  { id: 'c2', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'app.js' }) } },
                ],
              },
            }],
          }))
          return
        }
        if (n === 2) {
          res.end(JSON.stringify({
            choices: [{
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  { id: 'c3', type: 'function', function: { name: 'edit_file', arguments: JSON.stringify({ path: 'app.js', target: 'world', replacement: 'supplier' }) } },
                  { id: 'c4', type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: 'node -e "console.log(require(\'./app.js\').greet())"' }) } },
                ],
              },
            }],
          }))
          return
        }
        const toolOut = parsed.messages?.at(-1)?.content || ''
        res.end(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: `<think>verified command output</think>Done OpenAI: ${toolOut.includes('hello supplier') ? 'VERIFIED' : 'MISSING'}`,
            },
          }],
        }))
        return
      }

      if (url.endsWith('/responses')) {
        if (n === 1) {
          res.end(JSON.stringify({
            output: [
              { type: 'reasoning', summary: [{ type: 'summary_text', text: 'inspecting workspace' }] },
              { type: 'function_call', call_id: 'rc1', name: 'search_files', arguments: JSON.stringify({ query: 'supplier' }) },
            ],
          }))
          return
        }
        if (n === 2) {
          res.end(JSON.stringify({
            output: [
              { type: 'function_call', call_id: 'rc2', name: 'edit_file', arguments: JSON.stringify({ path: 'app.js', target: 'supplier', replacement: 'responses' }) },
            ],
          }))
          return
        }
        res.end(JSON.stringify({
          output_text: 'Done Responses',
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'Done Responses' }] }],
        }))
        return
      }

      if (url.endsWith('/v1/messages')) {
        if (n === 1) {
          res.end(JSON.stringify({
            content: [
              { type: 'thinking', thinking: 'claude inspecting' },
              { type: 'tool_use', id: 'tu1', name: 'read_file', input: { path: 'app.js' } },
            ],
          }))
          return
        }
        if (n === 2) {
          res.end(JSON.stringify({
            content: [
              { type: 'tool_use', id: 'tu2', name: 'write_file', input: { path: 'note.txt', content: 'from anthropic' } },
            ],
          }))
          return
        }
        res.end(JSON.stringify({
          content: [{ type: 'text', text: 'Done Anthropic' }],
        }))
        return
      }

      if (/:(?:stream)?generateContent/i.test(url)) {
        if (n === 1) {
          res.end(JSON.stringify({
            candidates: [{
              content: {
                parts: [
                  { thought: true, text: 'gem planning' },
                  { functionCall: { name: 'read_file', args: { path: 'app.js' } } },
                ],
              },
            }],
          }))
          return
        }
        res.end(JSON.stringify({
          candidates: [{
            content: {
              parts: [{ text: 'Done Gemini' }],
            },
          }],
        }))
        return
      }

      res.writeHead(404); res.end('unknown')
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  await new Promise(resolve => server.close(resolve))
})

describe('agent_tools.mjs path sandboxing and permission modes', () => {
  it('blocks ../ traversal, external absolute paths, and directory junction escapes', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-safe-'))
    const work = path.join(tmp, 'workspace')
    const outside = path.join(tmp, 'outside')
    fs.mkdirSync(work)
    fs.mkdirSync(outside)
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'nope')

    assert.throws(() => resolveSafePath(work, '../outside/secret.txt'), /路径越界/)
    assert.throws(() => resolveSafePath(work, outside), /路径越界/)

    const linkPath = path.join(work, 'escape-link')
    try {
      fs.symlinkSync(outside, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
      assert.throws(() => resolveSafePath(work, 'escape-link/secret.txt'), /路径越界/)
    } catch {
      // Skip symlink check only if platform denies link creation
    }

    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('enforces read_only and workspace_write tool permissions strictly', async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-perm-'))
    fs.writeFileSync(path.join(work, 'a.txt'), 'hello')

    const ro = createToolExecutor({ cwd: work, mode: 'read_only', allowCommands: true })
    assert.deepEqual(ro.definitions.map(d => d.name), ['web_search', 'web_fetch', 'list_dir', 'find_files', 'search_files', 'batch_search', 'quick_outline', 'read_file', 'read_files'])
    const wDenied = await ro.execute('write_file', { path: 'b.txt', content: 'x' })
    assert.equal(wDenied.ok, false)
    assert.match(wDenied.output, /Permission denied/)
    const cDenied = await ro.execute('run_command', { command: 'echo hi' })
    assert.equal(cDenied.ok, false)

    const ww = createToolExecutor({ cwd: work, mode: 'workspace_write', allowCommands: false })
    assert.deepEqual(ww.definitions.map(d => d.name), ['web_search', 'web_fetch', 'list_dir', 'find_files', 'search_files', 'batch_search', 'quick_outline', 'read_file', 'read_files', 'write_file', 'edit_file', 'delete_file'])
    assert.equal((await ww.execute('write_file', { path: 'sub/b.txt', content: 'ok' })).ok, true)
    const found = await ww.execute('find_files', { pattern: '*.txt' })
    assert.equal(found.ok, true)
    assert.match(found.output, /sub\/b\.txt/)
    assert.equal((await ww.execute('delete_file', { path: 'sub/b.txt' })).ok, true)
    assert.equal((await ww.execute('run_command', { command: 'echo hi' })).ok, false)
    assert.deepEqual(ww.getModifiedFiles(), ['sub/b.txt'])

    fs.rmSync(work, { recursive: true, force: true })
  })

  it('allows scratch workspace paths & && chained commands on Windows while protecting internal plugin_data/config', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-sec-'))
    const work = path.join(tmp, 'work')
    const audit = path.join(tmp, 'audit.jsonl')
    fs.mkdirSync(work)
    fs.writeFileSync(path.join(work, 'demo.txt'), 'line1\nold line\nline3\n')

    assert.equal(checkCommandPolicy('cd "C:\\Users\\dev\\.gemini\\antigravity\\scratch\\omni3d-studio" && python -V').allowed, true)
    assert.equal(checkCommandPolicy('git push --force origin main').allowed, false)
    assert.equal(checkCommandPolicy('cat ~/.gemini/antigravity/plugin_data/agy-powertools/ai-providers.json').allowed, false)
    assert.equal(checkCommandPolicy('cat ~/.gemini/config/plugins/agy-supplier-models/plugin.json').allowed, false)
    assert.equal(checkCommandPolicy('rm -rf /').allowed, false)
    assert.equal(checkCommandPolicy('node -v').allowed, true)

    const exec = createToolExecutor({ cwd: work, mode: 'workspace_write', allowCommands: true, auditLog: audit })
    const chained = await exec.execute('run_command', { command: 'node -e "console.log(1)" && node -e "console.log(2)"' })
    assert.equal(chained.ok, true)
    assert.match(chained.output, /1[\s\S]*2/)

    // Web-only executor without cwd
    const webOnly = createToolExecutor({ cwd: '', allowWeb: true })
    assert.deepEqual(webOnly.definitions.map(d => d.name), ['web_search', 'web_fetch'])
    const noWs = await webOnly.execute('read_file', { path: 'demo.txt' })
    assert.equal(noWs.ok, false)
    assert.match(noWs.output, /yerel çalışma alanı/)

    // Outside-workspace opt-in enables tools without open folder while still protecting sensitive configs
    const extFile = path.join(tmp, 'outside-note.txt')
    fs.writeFileSync(extFile, 'OUTSIDE_OK')
    const outsideExec = createToolExecutor({ cwd: '', mode: 'workspace_write', allowCommands: true, allowWeb: true, allowOutsideWorkspace: true, auditLog: audit })
    assert.ok(outsideExec.definitions.some(d => d.name === 'read_file'))
    assert.ok(outsideExec.definitions.some(d => d.name === 'run_command'))
    const outsideRead = await outsideExec.execute('read_file', { path: extFile })
    assert.equal(outsideRead.ok, true)
    assert.match(outsideRead.output, /OUTSIDE_OK/)
    const sensRead = await outsideExec.execute('read_file', { path: path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-powertools', 'ai-providers.json') })
    assert.equal(sensRead.ok, false)
    assert.match(sensRead.output, /Güvenlik politikası/)

    const scrubbed = buildSafeEnv({ PATH: '/bin', OPENAI_API_KEY: 'sk-123', ANTIGRAVITY_CSRF_TOKEN: 'tok', MY_VAR: 'keep' })
    assert.equal(scrubbed.MY_VAR, 'keep')
    assert.equal('OPENAI_API_KEY' in scrubbed, false)
    assert.equal('ANTIGRAVITY_CSRF_TOKEN' in scrubbed, false)

    const blocked = await exec.execute('run_command', { command: 'git reset --hard HEAD' })
    assert.equal(blocked.ok, false)
    assert.match(blocked.output, /safety policy/i)

    await exec.execute('edit_file', { path: 'demo.txt', target: 'old line', replacement: 'new line' })
    const diffs = exec.getFileDiffs()
    assert.equal(diffs.length, 1)
    assert.equal(diffs[0].path, 'demo.txt')
    assert.match(diffs[0].preview, /- old line/)
    assert.match(diffs[0].preview, /\+ new line/)

    const prevToken = process.env.TEST_SECRET_TOKEN
    process.env.TEST_SECRET_TOKEN = 'must-not-leak'
    const envCheck = await exec.execute('run_command', { command: 'node -e "console.log(Boolean(process.env.TEST_SECRET_TOKEN))"' })
    if (prevToken === undefined) delete process.env.TEST_SECRET_TOKEN
    else process.env.TEST_SECRET_TOKEN = prevToken
    assert.equal(envCheck.ok, true)
    assert.match(envCheck.output, /false/)

    const auditLines = fs.readFileSync(audit, 'utf8').trim().split(/\r?\n/).map(JSON.parse)
    assert.equal(auditLines.length, 3)
    assert.equal(auditLines[0].allowed, true)
    assert.equal(auditLines[1].allowed, false)
    assert.equal(auditLines[2].allowed, true)

    fs.rmSync(tmp, { recursive: true, force: true })
  })
})

describe('provider.mjs resolveModelRef and agent.mjs 4-protocol tool loops', () => {
  it('resolves exact ref and unambiguous short model name, rejecting ambiguous ones', () => {
    const providers = [
      { id: 'p1', name: 'WB', protocol: 'openai', baseUrl: `${baseUrl}/v1`, apiKey: 'k1', models: ['shared', 'unique-a'] },
      { id: 'p2', name: 'BD', protocol: 'openai', baseUrl: `${baseUrl}/v1`, apiKey: 'k2', models: ['shared'] },
    ]
    assert.equal(resolveModelRef('unique-a', providers).model, 'unique-a')
    assert.equal(resolveModelRef('BD / shared', providers).id, 'p2')
    assert.throws(() => resolveModelRef('shared', providers), /ambiguous/)
    assert.throws(() => resolveModelRef('missing', providers), /not found/)
  })

  it('runs multi-turn tool loop across OpenAI (with edit + run_command + continue), Responses, Anthropic, and Gemini', async () => {
    protocolTurns.clear()
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-loop-'))
    const work = path.join(tmp, 'work')
    const sessionsDir = path.join(tmp, 'sessions')
    const healthStore = path.join(tmp, 'health.json')
    const auditLog = path.join(tmp, 'audit.jsonl')
    fs.mkdirSync(work)
    fs.writeFileSync(path.join(work, 'app.js'), 'exports.greet = () => "hello world";\n')

    const providers = [
      { id: 'oai', name: 'OAI', protocol: 'openai', baseUrl: `${baseUrl}/v1`, apiKey: 'sk-1', models: ['m-oai', 'loop-forever'] },
      { id: 'resp', name: 'Resp', protocol: 'openai-responses', baseUrl: `${baseUrl}/v1`, apiKey: 'sk-2', models: ['m-resp'] },
      { id: 'anth', name: 'Anth', protocol: 'anthropic', baseUrl: `${baseUrl}`, apiKey: 'sk-3', models: ['m-anth'] },
      { id: 'gem', name: 'Gem', protocol: 'gemini', baseUrl: `${baseUrl}/v1beta`, apiKey: 'sk-4', models: ['m-gem'] },
    ]

    // 1. OpenAI: list_dir + read_file -> edit_file + run_command -> final answer (slim reasoning by default)
    const oaiRes = await runSupplierAgent({
      ref: 'oai::m-oai',
      task: 'Inspect app.js, change world to supplier, and run node verification.',
      cwd: work,
      mode: 'workspace_write',
      allowCommands: true,
      includeReasoning: true,
      providers,
      sessionsDir,
      healthStore,
      auditLog,
    })
    assert.equal(oaiRes.status, 'completed')
    assert.match(oaiRes.answer, /Done OpenAI: VERIFIED/)
    assert.equal(oaiRes.reasoning, 'verified command output')
    assert.deepEqual(oaiRes.filesModified, ['app.js'])
    assert.equal(oaiRes.fileDiffs.length, 1)
    assert.equal(oaiRes.toolTrace.length, 4)
    assert.match(fs.readFileSync(path.join(work, 'app.js'), 'utf8'), /hello supplier/)

    // Clear in-memory sessions to verify disk hydration on continue & status!
    clearMemorySessionsForTest()
    const hydratedStatus = getAgentSession(oaiRes.sessionId, { sessionsDir })
    assert.equal(hydratedStatus.sessionId, oaiRes.sessionId)
    assert.deepEqual(hydratedStatus.filesModified, ['app.js'])
    assert.equal(listAgentSessions({ sessionsDir }).length, 1)

    const contRes = await continueSupplierAgent({
      sessionId: oaiRes.sessionId,
      prompt: 'follow-up check please',
      providers,
      sessionsDir,
      healthStore,
      auditLog,
    })
    assert.equal(contRes.status, 'completed')
    assert.match(contRes.answer, /Continued OK/)
    assert.equal(getAgentSession(oaiRes.sessionId, { sessionsDir }).status, 'completed')

    // 2. OpenAI Responses: search_files -> edit_file -> Done
    const respRes = await runSupplierAgent({
      ref: 'resp::m-resp',
      task: 'Search and edit app.js',
      cwd: work,
      mode: 'workspace_write',
      includeReasoning: true,
      providers,
      sessionsDir,
      healthStore,
      auditLog,
    })
    assert.equal(respRes.status, 'completed')
    assert.equal(respRes.answer, 'Done Responses')
    assert.equal(respRes.reasoning, 'inspecting workspace')
    assert.match(fs.readFileSync(path.join(work, 'app.js'), 'utf8'), /hello responses/)

    // 3. Anthropic: read_file -> write_file -> Done
    const anthRes = await runSupplierAgent({
      ref: 'anth::m-anth',
      task: 'Read app.js and write note.txt',
      cwd: work,
      mode: 'workspace_write',
      includeReasoning: true,
      providers,
      sessionsDir,
      healthStore,
      auditLog,
    })
    assert.equal(anthRes.status, 'completed')
    assert.equal(anthRes.answer, 'Done Anthropic')
    assert.equal(anthRes.reasoning, 'claude inspecting')
    assert.equal(fs.readFileSync(path.join(work, 'note.txt'), 'utf8'), 'from anthropic')

    // 4. Gemini: read_file -> Done (test default slim includeReasoning: false)
    const gemRes = await runSupplierAgent({
      ref: 'gem::m-gem',
      task: 'Read app.js',
      cwd: work,
      mode: 'read_only',
      providers,
      sessionsDir,
      healthStore,
      auditLog,
    })
    assert.equal(gemRes.status, 'completed')
    assert.equal(gemRes.answer, 'Done Gemini')
    assert.equal('reasoning' in gemRes, false)
    assert.ok(gemRes.reasoningChars > 0)

    // 5. maxTurns cap
    const maxRes = await runSupplierAgent({
      ref: 'oai::loop-forever',
      task: 'Loop',
      cwd: work,
      maxTurns: 2,
      providers,
      sessionsDir,
      healthStore,
      auditLog,
    })
    assert.equal(maxRes.status, 'max_turns')
    assert.equal(maxRes.turns, 2)
    assert.equal(maxRes.toolTrace.length, 2)

    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('supports 400-line default / 800-line max read_file, write_file append, atomic multi-edit edit_file, and closes run_command stdin', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cap-'))
    const bigLines = Array.from({ length: 850 }, (_, i) => `line_${i + 1}`)
    fs.writeFileSync(path.join(tmp, 'big.txt'), bigLines.join('\n'), 'utf8')
    fs.writeFileSync(path.join(tmp, 'multi.txt'), 'alpha\nbeta\ngamma\ndelta\n', 'utf8')

    const exec = createToolExecutor({ cwd: tmp, mode: 'workspace_write', allowCommands: true, auditLog: path.join(tmp, 'audit.jsonl') })

    // 1. Default read_file reads 400 lines in one shot
    const defRead = await exec.execute('read_file', { path: 'big.txt' })
    assert.equal(defRead.ok, true)
    assert.equal(defRead.summary, 'big.txt L1-400')
    assert.match(defRead.output, /400: line_400/)

    // 2. Explicit range allows up to 800 lines in one call
    const maxRead = await exec.execute('read_file', { path: 'big.txt', startLine: 1, endLine: 850 })
    assert.equal(maxRead.ok, true)
    assert.equal(maxRead.summary, 'big.txt L1-800')

    // 3. write_file append mode
    const appRes = await exec.execute('write_file', { path: 'multi.txt', content: 'epsilon\n', append: true })
    assert.equal(appRes.ok, true)
    assert.equal(fs.readFileSync(path.join(tmp, 'multi.txt'), 'utf8'), 'alpha\nbeta\ngamma\ndelta\nepsilon\n')

    // 4. Atomic multi-edit: fails cleanly without partial mutation if any edit misses
    const badMulti = await exec.execute('edit_file', {
      path: 'multi.txt',
      edits: [
        { target: 'alpha', replacement: 'ALPHA' },
        { target: 'MISSING_NEEDLE', replacement: 'NOPE' },
      ],
    })
    assert.equal(badMulti.ok, false)
    assert.equal(fs.readFileSync(path.join(tmp, 'multi.txt'), 'utf8'), 'alpha\nbeta\ngamma\ndelta\nepsilon\n')

    const goodMulti = await exec.execute('edit_file', {
      path: 'multi.txt',
      edits: [
        { target: 'alpha', replacement: 'ALPHA' },
        { target: 'gamma', replacement: 'GAMMA' },
      ],
    })
    assert.equal(goodMulti.ok, true)
    assert.equal(fs.readFileSync(path.join(tmp, 'multi.txt'), 'utf8'), 'ALPHA\nbeta\nGAMMA\ndelta\nepsilon\n')
    assert.ok(Array.isArray(goodMulti.meta?.hunks) && goodMulti.meta.hunks.length >= 4)
    assert.ok(goodMulti.meta.hunks.some(h => h.type === 'del' && h.text === 'alpha' && h.oldLine === 1))
    assert.ok(goodMulti.meta.hunks.some(h => h.type === 'add' && h.text === 'GAMMA' && h.newLine === 3))
    assert.equal(goodMulti.meta.absPath, path.join(tmp, 'multi.txt'))

    // 5. run_command closes stdin immediately so EOF arrives cleanly
    const eofRes = await exec.execute('run_command', {
      command: 'node -e "process.stdin.resume(); process.stdin.on(\'end\', () => console.log(\'STDIN_EOF\'))"',
      timeoutMs: 5000,
    })
    assert.equal(eofRes.ok, true)
    assert.match(eofRes.output, /STDIN_EOF/)

    // 6. read_files batch reader reads multiple files + returns per-file line ranges + skips missing cleanly
    fs.writeFileSync(path.join(tmp, 'f1.txt'), 'ONE_CONTENT\n', 'utf8')
    fs.writeFileSync(path.join(tmp, 'f2.txt'), 'TWO_CONTENT\nSECOND_LINE\n', 'utf8')
    const batchRead = await exec.execute('read_files', {
      files: [{ path: 'f1.txt' }, { path: 'f2.txt', startLine: 2, endLine: 2 }, { path: 'missing.txt' }],
    })
    assert.equal(batchRead.ok, true)
    assert.equal(batchRead.summary, '2/3 dosya')
    assert.match(batchRead.output, /ONE_CONTENT/)
    assert.match(batchRead.output, /SECOND_LINE/)
    assert.match(batchRead.output, /File not found/)
    assert.deepEqual(
      batchRead.meta?.files?.map(f => ({ name: f.name, range: f.range, ok: f.ok })),
      [
        { name: 'f1.txt', range: 'L1-2', ok: true },
        { name: 'f2.txt', range: 'L2-2', ok: true },
        { name: 'missing.txt', range: 'Dosya yok', ok: false },
      ],
    )

    // 7. verifyModifiedSyntax detects JS/JSON errors and getSnapshots captures original state
    const badJsWrite = await exec.execute('write_file', { path: 'broken.js', content: 'function bad( {' })
    assert.ok(Array.isArray(badJsWrite.meta?.hunks) && badJsWrite.meta.hunks.some(h => h.type === 'add'))
    await exec.execute('write_file', { path: 'bad.json', content: '{invalid' })
    const synBad = await exec.verifyModifiedSyntax()
    assert.equal(synBad.checked.length, 2)
    assert.equal(synBad.errors.length, 2)

    await exec.execute('write_file', { path: 'broken.js', content: 'function good() { return 1 }\n' })
    await exec.execute('write_file', { path: 'bad.json', content: '{"ok":true}\n' })
    const synOk = await exec.verifyModifiedSyntax()
    assert.equal(synOk.checked.length, 2)
    assert.equal(synOk.errors.length, 0)
    const snaps = exec.getSnapshots()
    assert.ok(snaps.some(s => s.relPath === 'multi.txt' && s.existed && s.beforeContent.includes('alpha')))
    assert.ok(snaps.some(s => s.relPath === 'broken.js' && s.existed === false))

    // 8. quick_outline detects IIFE nested JS functions + Python + Markdown, and batch_search bundles count/files/content queries
    fs.writeFileSync(path.join(tmp, 'iife.js'), '(() => {\n  function nestedHelper(a) { return a }\n  const arrowFn = async (x) => x\n})();\n', 'utf8')
    fs.writeFileSync(path.join(tmp, 'mod.py'), 'class Runner:\n    def execute(self):\n        return 1\n', 'utf8')
    const outline = await exec.execute('quick_outline', { paths: ['iife.js', 'mod.py'] })
    assert.equal(outline.ok, true)
    assert.match(outline.output, /L2 \[function\] nestedHelper/)
    assert.match(outline.output, /L3 \[fn=>\] arrowFn/)
    assert.match(outline.output, /L1 \[class\] Runner/)
    assert.match(outline.output, /L2 \[def\] execute/)

    const batch = await exec.execute('batch_search', {
      queries: [
        { query: 'nestedHelper', outputMode: 'count' },
        { query: 'Runner', outputMode: 'files_with_matches' },
        { query: 'execute', path: 'mod.py' },
      ],
    })
    assert.equal(batch.ok, true)
    assert.match(batch.output, /1 matches across 1 files/)
    assert.match(batch.output, /Query 2 \[files\][\s\S]*mod\.py/)
    assert.match(batch.output, /mod\.py:2:/)

    fs.rmSync(tmp, { recursive: true, force: true })
  })
})
