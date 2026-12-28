import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { htmlToReadableText, isBlockedWebHost, parseBingResults, parseDuckDuckGoResults, webFetch, webSearch } from '../web_tools.mjs'

describe('web_tools.mjs SSRF guard, Bing/Wiki search, and HTML readable fetch', () => {
  it('blocks loopback, private IPv4/IPv6, and .local hosts while allowing public hosts', () => {
    assert.equal(isBlockedWebHost('localhost'), true)
    assert.equal(isBlockedWebHost('127.0.0.1'), true)
    assert.equal(isBlockedWebHost('10.0.0.1'), true)
    assert.equal(isBlockedWebHost('172.16.0.1'), true)
    assert.equal(isBlockedWebHost('192.168.1.10'), true)
    assert.equal(isBlockedWebHost('169.254.169.254'), true)
    assert.equal(isBlockedWebHost('::1'), true)
    assert.equal(isBlockedWebHost('[::ffff:127.0.0.1]'), true)
    assert.equal(isBlockedWebHost('internal.local'), true)

    assert.equal(isBlockedWebHost('example.com'), false)
    assert.equal(isBlockedWebHost('nodejs.org'), false)
  })

  it('parses Bing search results, filters ad links, and falls back to Wikipedia', async () => {
    const sampleHtml = `
      <ul>
        <li class="b_algo"><h2><a href="https://www.bing.com/aclick?u=ad">Ad</a></h2><p>Ad text</p></li>
        <li class="b_algo"><h2><a href="https://nodejs.org/en">Node.js &amp; Docs</a></h2><div class="b_caption"><p>Run &quot;JS&quot; everywhere.</p></div></li>
      </ul>
    `
    const parsed = parseBingResults(sampleHtml, 5)
    assert.equal(parsed.length, 1)
    assert.equal(parsed[0].title, 'Node.js & Docs')
    assert.equal(parsed[0].url, 'https://nodejs.org/en')
    assert.equal(parsed[0].snippet, 'Run "JS" everywhere.')

    const resBing = await webSearch({
      query: 'Node.js',
      fetchFn: async () => ({ ok: true, status: 200, text: async () => sampleHtml }),
    })
    assert.equal(resBing.source, 'bing')
    assert.equal(resBing.results.length, 1)

    // Fallback to Wikipedia when Bing returns empty
    let call = 0
    const resWiki = await webSearch({
      query: 'TypeScript',
      fetchFn: async () => {
        call++
        if (call === 1) return { ok: true, status: 200, text: async () => '<html>no results</html>' }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify(['TypeScript', ['TypeScript'], ['Typed JS'], ['https://en.wikipedia.org/wiki/TypeScript']]),
        }
      },
    })
    assert.equal(resWiki.source, 'wikipedia')
    assert.equal(resWiki.results[0].url, 'https://en.wikipedia.org/wiki/TypeScript')

    // Unwraps Bing ck/a base64 tracking links and multi-class b_algo items
    const encodedTarget = Buffer.from('https://react.dev/reference/react', 'utf8').toString('base64url')
    const bingCkHtml = `<li class="b_algo b_vtl_deeplinks"><h2><a href="https://www.bing.com/ck/a?!&amp;&amp;p=1&amp;u=a1${encodedTarget}">React Docs</a></h2><p>Official reference</p></li>`
    const unwrappedBing = parseBingResults(bingCkHtml, 5)
    assert.equal(unwrappedBing.length, 1)
    assert.equal(unwrappedBing[0].url, 'https://react.dev/reference/react')

    // Falls back to DuckDuckGo HTML and unwraps /l/?uddg= redirect links
    const ddgHtml = `
      <div class="result">
        <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent('https://vitest.dev/guide/')}&rut=123">Vitest Guide</a>
        <a class="result__snippet" href="#">Next generation testing framework</a>
      </div>
    `
    const parsedDdg = parseDuckDuckGoResults(ddgHtml, 5)
    assert.equal(parsedDdg.length, 1)
    assert.equal(parsedDdg[0].url, 'https://vitest.dev/guide/')
    assert.equal(parsedDdg[0].snippet, 'Next generation testing framework')

    const resDdg = await webSearch({
      query: 'Vitest',
      fetchFn: async (url) => {
        if (url.includes('bing.com')) return { ok: false, status: 429, text: async () => '' }
        return { ok: true, status: 200, text: async () => ddgHtml }
      },
    })
    assert.equal(resDdg.source, 'duckduckgo')
    assert.equal(resDdg.results[0].url, 'https://vitest.dev/guide/')
  })

  it('converts HTML to readable text and rejects internal/redirected SSRF targets', async () => {
    await assert.rejects(webFetch({ url: 'http://127.0.0.1:8317/v1/models' }), /安全策略拦截/)
    await assert.rejects(webFetch({ url: 'file:///C:/Windows/win.ini' }), /仅支持 http\/https/)
    await assert.rejects(webFetch({
      url: 'https://public.example.com/redir',
      fetchFn: async () => ({
        ok: true,
        status: 200,
        url: 'http://169.254.169.254/latest/meta-data',
        headers: { get: () => 'text/plain' },
        text: async () => 'secret',
      }),
    }), /安全策略拦截/)

    const readable = htmlToReadableText('<html><head><style>.x{}</style><script>alert(1)</script></head><body><h1>Title</h1><p>Hello &amp; World</p></body></html>')
    assert.equal(readable, 'Title\n\nHello & World')

    const fetched = await webFetch({
      url: 'https://example.com/doc',
      fetchFn: async () => ({
        ok: true,
        status: 200,
        url: 'https://example.com/doc',
        headers: { get: () => 'text/html; charset=utf-8' },
        text: async () => '<html><body><p>Doc body</p></body></html>',
      }),
    })
    assert.equal(fetched.ok, true)
    assert.equal(fetched.text, 'Doc body')

    // Large page returns Document Map, caches for 30m, and supports instant query / startLine follow-ups
    let networkHits = 0
    const longBody = [
      '<h1>Main Guide</h1>',
      ...Array.from({ length: 40 }, (_, i) => `<p>Intro filler paragraph number ${i} with enough padding text to exceed cap easily.</p>`),
      '<h2>Chapter Six Secret</h2>',
      '<p>ANSWER_TOKEN_42 is located inside section six.</p>',
    ].join('\n')
    const mockFetch = async () => {
      networkHits++
      return {
        ok: true,
        status: 200,
        url: 'https://example.com/long-guide',
        headers: { get: () => 'text/html; charset=utf-8' },
        text: async () => `<html><body>${longBody}</body></html>`,
      }
    }
    const first = await webFetch({ url: 'https://example.com/long-guide', maxChars: 700, fetchFn: mockFetch })
    assert.equal(first.truncated, true)
    assert.equal(networkHits, 1)
    assert.match(first.text, /=== Document Map ===/)
    assert.match(first.text, /Chapter Six Secret/)

    const filtered = await webFetch({ url: 'https://example.com/long-guide', query: 'ANSWER_TOKEN_42', maxChars: 700, fetchFn: mockFetch })
    assert.equal(filtered.cached, true)
    assert.equal(networkHits, 1)
    assert.match(filtered.text, /ANSWER_TOKEN_42/)

    const mapLineMatch = first.text.match(/L(\d+): Chapter Six Secret/)
    assert.ok(mapLineMatch)
    const targetLn = Number(mapLineMatch[1])
    const sliced = await webFetch({ url: 'https://example.com/long-guide', startLine: targetLn, endLine: targetLn + 3, maxChars: 700, fetchFn: mockFetch })
    assert.equal(sliced.cached, true)
    assert.equal(networkHits, 1)
    assert.match(sliced.text, /Chapter Six Secret/)
    assert.match(sliced.text, /ANSWER_TOKEN_42/)
  })
})
