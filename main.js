const http = require('http');
const { authenticateSession } = require('./loginService');
const { handleChatRequest } = require('./chatService');
const { handleAgentsRequest } = require('./agentsService');
const { handleFilesRequest, handleFileUploadRequest } = require('./filesService');
const { handleChatDetailsRequest } = require('./chatDetailsService');
const { handleOpenAiChatCompletionsRequest, handleOpenAiModelsRequest } = require('./openaiCompatService');
const { issueApiKey, isApiKeyValid, extractApiKey } = require('./apiKeyService');
const { handleAnthropicMessagesRequest } = require('./anthropicCompatService');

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
    const chunks = [];

    req.on('data', (chunk) => {
      chunks.push(chunk);
    });

    req.on('end', () => {
      resolve(Buffer.concat(chunks));
    });

    req.on('error', reject);
  });
}

function parseLoginPayload(rawBody, contentType = '') {
  if (!rawBody) {
    return {};
  }

  const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;

  if (contentType.includes('application/json')) {
    return JSON.parse(body);
  }

  const params = new URLSearchParams(body);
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
        const key = result.success ? issueApiKey() : null;
        sendJson(res, result.success ? 200 : 401, {
          ok: result.success,
          connected: result.success,
          ...(key ? {
            apiKey: key.apiKey,
            expiresAt: new Date(key.expiresAt).toISOString(),
          } : {}),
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

    if (requestUrl.pathname === '/v1/messages' && req.method === 'POST') {
      if (!isApiKeyValid(extractApiKey(req.headers))) {
        sendJson(res, 401, {
          type: 'error',
          error: { type: 'authentication_error', message: 'Clé API absente, invalide ou expirée' },
        });
        return;
      }

      try {
        const rawBody = await readRequestBody(req);
        const payload = rawBody.length ? JSON.parse(rawBody.toString('utf8')) : {};
        await handleAnthropicMessagesRequest(payload, res);
      } catch (error) {
        sendJson(res, 400, {
          type: 'error',
          error: { type: 'invalid_request_error', message: error.message },
        });
      }
      return;
    }

    if (requestUrl.pathname === '/api/chat' && req.method === 'POST') {
      const rawBody = await readRequestBody(req);
      const payload = rawBody.length ? JSON.parse(rawBody.toString('utf8')) : {};
      await handleChatRequest(payload, res);
      return;
    }

    if ((requestUrl.pathname === '/v1/chat/completions' || requestUrl.pathname === '/chat/completions') && req.method === 'POST') {
      const rawBody = await readRequestBody(req);
      const payload = rawBody.length ? JSON.parse(rawBody.toString('utf8')) : {};
      await handleOpenAiChatCompletionsRequest(payload, res);
      return;
    }

    if ((requestUrl.pathname === '/v1/models' || requestUrl.pathname === '/models') && req.method === 'GET') {
      await handleOpenAiModelsRequest(res);
      return;
    }

    if (requestUrl.pathname === '/api/agents' && req.method === 'GET') {
      await handleAgentsRequest(res);
      return;
    }

    if (requestUrl.pathname === '/api/files' && req.method === 'GET') {
      await handleFilesRequest(res);
      return;
    }

    if (requestUrl.pathname === '/api/files/upload' && req.method === 'POST') {
      const rawBody = await readRequestBody(req);
      await handleFileUploadRequest(req, res, rawBody);
      return;
    }

    const chatDetailsMatch = requestUrl.pathname.match(/^\/api\/chats\/([^/]+)$/);
    if (chatDetailsMatch && req.method === 'GET') {
      let chatId;
      try {
        chatId = decodeURIComponent(chatDetailsMatch[1]);
      } catch (error) {
        sendJson(res, 400, { error: 'chatId doit être un UUID valide' });
        return;
      }

      await handleChatDetailsRequest(chatId, res);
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
