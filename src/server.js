'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const WebSocket = require('ws');

const PORT = Number.parseInt(process.env.PORT || '8080', 10);
const PROXY_TOKEN = process.env.PROXY_TOKEN || '';
const MAX_PAYLOAD = 10 * 1024 * 1024;

function loadRoutes() {
  let parsed;
  try {
    parsed = JSON.parse(process.env.ROUTES_JSON || '{}');
  } catch {
    throw new Error('ROUTES_JSON must be valid JSON');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('ROUTES_JSON must be a JSON object');
  }

  const routes = new Map();
  for (const [path, target] of Object.entries(parsed)) {
    if (!path.startsWith('/') || path.includes('?') || path.includes('#')) {
      throw new Error(`Invalid route path: ${path}`);
    }

    let url;
    try {
      url = new URL(target);
    } catch {
      throw new Error(`Invalid upstream URL for ${path}`);
    }

    if (!['ws:', 'wss:'].includes(url.protocol)) {
      throw new Error(`Upstream for ${path} must use ws:// or wss://`);
    }
    if (url.username || url.password) {
      throw new Error(`Credentials must not be embedded in upstream URL for ${path}`);
    }
    routes.set(path, url.toString());
  }
  return routes;
}

const routes = loadRoutes();

function safeEqual(a, b) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function authorized(req) {
  if (!PROXY_TOKEN) return true;
  const supplied = req.headers['x-vortex-token'] ||
    (req.headers.authorization || '').replace(/^Bearer\\s+/i, '');
  return typeof supplied === 'string' && safeEqual(supplied, PROXY_TOKEN);
}

const server = http.createServer((req, res) => {
  if (req.url === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ status: 'ok', service: 'vortex-ws-proxy' }));
    return;
  }

  if (req.url === '/') {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Vortex WS Proxy');
    return;
  }

  res.writeHead(404, { 'content-type': 'text/plain' });
  res.end('Not found');
});

server.on('upgrade', (req, socket, head) => {
  if (!authorized(req)) {
    socket.write('HTTP/1.1 401 Unauthorized\\r\\nConnection: close\\r\\n\\r\\n');
    socket.destroy();
    return;
  }

  let pathname;
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch {
    socket.write('HTTP/1.1 400 Bad Request\\r\\nConnection: close\\r\\n\\r\\n');
    socket.destroy();
    return;
  }

  const upstreamAddress = routes.get(pathname);
  if (!upstreamAddress) {
    socket.write('HTTP/1.1 404 Not Found\\r\\nConnection: close\\r\\n\\r\\n');
    socket.destroy();
    return;
  }

  const client = new WebSocket.Server({ noServer: true, maxPayload: MAX_PAYLOAD });
  const upstream = new WebSocket(upstreamAddress, {
    handshakeTimeout: 15000,
    maxPayload: MAX_PAYLOAD,
    rejectUnauthorized: true
  });

  let clientWs;
  let finished = false;

  const closeBoth = (code = 1000, reason = 'Connection closed') => {
    if (finished) return;
    finished = true;
    try { if (clientWs && clientWs.readyState < WebSocket.CLOSING) clientWs.close(code, reason); } catch {}
    try { if (upstream.readyState < WebSocket.CLOSING) upstream.close(code, reason); } catch {}
    setTimeout(() => {
      try { if (clientWs && clientWs.readyState !== WebSocket.CLOSED) clientWs.terminate(); } catch {}
      try { if (upstream.readyState !== WebSocket.CLOSED) upstream.terminate(); } catch {}
    }, 3000).unref();
  };

  upstream.once('open', () => {
    if (finished) return upstream.close();
    client.handleUpgrade(req, socket, head, (ws) => {
      clientWs = ws;
      ws.on('message', (data, isBinary) => {
        if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
      });
      upstream.on('message', (data, isBinary) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(data, { binary: isBinary });
      });
      ws.on('close', () => closeBoth());
      upstream.on('close', () => closeBoth());
      ws.on('error', () => closeBoth(1011, 'Client socket error'));
      upstream.on('error', () => closeBoth(1011, 'Upstream socket error'));
      ws.on('ping', (data) => { if (upstream.readyState === WebSocket.OPEN) upstream.ping(data); });
      upstream.on('ping', (data) => { if (ws.readyState === WebSocket.OPEN) ws.ping(data); });
      ws.on('pong', (data) => { if (upstream.readyState === WebSocket.OPEN) upstream.pong(data); });
      upstream.on('pong', (data) => { if (ws.readyState === WebSocket.OPEN) ws.pong(data); });
    });
  });

  upstream.once('unexpected-response', (_request, response) => {
    socket.write(`HTTP/1.1 ${response.statusCode || 502} Bad Gateway\\r\\nConnection: close\\r\\n\\r\\n`);
    socket.destroy();
    closeBoth(1011, 'Upstream rejected handshake');
  });

  upstream.once('error', () => {
    if (!socket.destroyed) {
      socket.write('HTTP/1.1 502 Bad Gateway\\r\\nConnection: close\\r\\n\\r\\n');
      socket.destroy();
    }
    closeBoth(1011, 'Upstream connection failed');
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Vortex WS Proxy listening on ${PORT}; routes=${routes.size}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
