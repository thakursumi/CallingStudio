import http from 'node:http';

const targetHost = process.env.WEBHOOK_PROXY_TARGET_HOST || '127.0.0.1';
const targetPort = Number(process.env.WEBHOOK_PROXY_TARGET_PORT || 4000);
const listenHost = process.env.WEBHOOK_PROXY_LISTEN_HOST || '127.0.0.1';
const listenPort = Number(process.env.WEBHOOK_PROXY_LISTEN_PORT || 4010);
const allowedPaths = new Set([
  '/api/webhooks/samvaad',
  '/api/crm/on-start'
]);
const hopByHopHeaders = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
]);

const server = http.createServer((req, res) => {
  let path;
  try {
    path = new URL(req.url || '/', 'http://localhost').pathname;
  } catch {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end('{"error":"Invalid request path."}');
    return;
  }

  if (!allowedPaths.has(path)) {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{"error":"Not found."}');
    return;
  }
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST', 'content-type': 'application/json' });
    res.end('{"error":"Method not allowed."}');
    return;
  }

  const headers = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (!hopByHopHeaders.has(name.toLowerCase()) && name.toLowerCase() !== 'host') {
      headers[name] = value;
    }
  }
  headers.host = `${targetHost}:${targetPort}`;
  headers.connection = 'close';

  const upstream = http.request({
    hostname: targetHost,
    port: targetPort,
    method: req.method,
    path: req.url,
    headers,
    timeout: 30_000
  }, (upstreamRes) => {
    const responseHeaders = {};
    for (const [name, value] of Object.entries(upstreamRes.headers)) {
      if (!hopByHopHeaders.has(name.toLowerCase())) responseHeaders[name] = value;
    }
    res.writeHead(upstreamRes.statusCode || 502, responseHeaders);
    upstreamRes.pipe(res);
  });

  upstream.on('timeout', () => upstream.destroy(new Error('Webhook upstream timed out.')));
  upstream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'application/json' });
    }
    res.end('{"error":"Webhook backend unavailable."}');
  });
  req.pipe(upstream);
});

server.listen(listenPort, listenHost, () => {
  console.log(`Webhook proxy listening on ${listenHost}:${listenPort}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
