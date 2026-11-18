import http from 'node:http';
export async function adversarialRelay(upstream) {
  const rules = [],
    held = [],
    requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    let body;
    try {
      body = JSON.parse(raw);
    } catch {}
    const role = body?.tools?.some((t) => (t.function?.name || t.name) === 'conversation_decision')
      ? 'foreground'
      : body?.stream
        ? 'worker'
        : 'other';
    const row = { at: new Date().toISOString(), role, path: req.url, stream: !!body?.stream };
    requests.push(row);
    const rule = rules.find((r) => r.remaining > 0 && (r.role === 'any' || r.role === role));
    if (rule) {
      rule.remaining--;
      row.injected = rule.kind;
    }
    if (rule?.kind === '429') {
      row.status = 429;
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '0' });
      res.end(JSON.stringify({ error: { message: 'Injected QA rate limit', type: 'rate_limit_error' } }));
      return;
    }
    if (rule?.kind === '500') {
      row.status = 500;
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Injected QA provider outage' } }));
      return;
    }
    try {
      const url = new URL(upstream);
      url.pathname = url.pathname.replace(/\/$/, '') + req.url.replace(/^\/v1/, '');
      const result = await fetch(url, {
        method: req.method,
        headers: { 'content-type': 'application/json' },
        body: raw,
      });
      row.status = result.status;
      if (rule?.kind === 'hold') {
        const bytes = Buffer.from(await result.arrayBuffer());
        row.upstreamCompletedAt = new Date().toISOString();
        await new Promise((resolve) => held.push({ resolve, row }));
        if (!res.destroyed) {
          res.writeHead(result.status, {
            'content-type': result.headers.get('content-type') || 'application/json',
          });
          res.end(bytes);
        }
        row.releasedAt = new Date().toISOString();
        return;
      }
      if (rule?.kind === 'truncate') {
        await result.arrayBuffer();
        row.upstreamCompletedAt = new Date().toISOString();
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"choices":[');
        return;
      }
      res.writeHead(result.status, {
        'content-type': result.headers.get('content-type') || 'application/json',
      });
      for await (const part of result.body) {
        if (res.destroyed) break;
        res.write(part);
      }
      res.end();
      row.endedAt = new Date().toISOString();
    } catch (e) {
      row.error = e.message;
      if (!res.headersSent) res.writeHead(502);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    requests,
    held,
    inject: (kind, role = 'foreground', count = 1) => rules.push({ kind, role, remaining: count }),
    clear: () => rules.splice(0),
    release: () => {
      for (const h of held.splice(0)) h.resolve();
    },
    close: async () => {
      for (const h of held.splice(0)) h.resolve();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
