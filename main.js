const http = require('http');
const { authenticateSession } = require('./loginService');
const { handleChatRequest } = require('./chatService');
const { handleAgentsRequest } = require('./agentsService');

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';

    req.on('data', (chunk) => {
      raw += chunk;
    });

    req.on('end', () => {
      resolve(raw);
    });

    req.on('error', reject);
  });
}

function parseLoginPayload(rawBody, contentType = '') {
  if (!rawBody) {
    return {};
  }

  if (contentType.includes('application/json')) {
    return JSON.parse(rawBody);
  }

  const params = new URLSearchParams(rawBody);
  return {
    username: params.get('username') || undefined,
    password: params.get('password') || undefined,
  };
}

function createServer() {
  return http.createServer(async (req, res) => {
    const requestUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

    if (requestUrl.pathname === '/health') {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (requestUrl.pathname === '/api/login' && req.method === 'POST') {
      try {
        const rawBody = await readRequestBody(req);
        const payload = parseLoginPayload(rawBody, req.headers['content-type'] || '');

        if (!payload.username || !payload.password) {
          sendJson(res, 400, {
            ok: false,
            connected: false,
            error: 'username et password sont requis',
          });
          return;
        }

        const result = await authenticateSession({
          username: payload.username,
          password: payload.password,
        });
        sendJson(res, 200, {
          ok: result.success,
          connected: result.success,
        });
      } catch (error) {
        sendJson(res, 500, {
          ok: false,
          connected: false,
          error: error.message,
        });
      }
      return;
    }

    if (requestUrl.pathname === '/api/chat' && req.method === 'POST') {
      const rawBody = await readRequestBody(req);
      const payload = rawBody ? JSON.parse(rawBody) : {};
      await handleChatRequest(payload, res);
      return;
    }

    if (requestUrl.pathname === '/api/agents' && req.method === 'GET') {
      await handleAgentsRequest(res);
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  });
}

async function startServer() {
  const port = Number(process.env.PORT || 3000);
  const server = createServer();

  return new Promise((resolve) => {
    server.listen(port, () => {
      console.log(`API listening on http://127.0.0.1:${port}`);
      resolve(server);
    });
  });
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error(`Erreur: ${error.message}`);
    process.exit(1);
  });
}

module.exports = {
  authenticateSession,
  createServer,
  startServer,
};
