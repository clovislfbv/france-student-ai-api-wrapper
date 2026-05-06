const https = require('https');
const { authenticateSession } = require('./loginService');

async function getIABearerToken(finalCookieHeader, iaBase = 'https://ia.francestudent.org') {
  try {
    const sessUrl = new URL('/api/auth/session', iaBase);
    const sessResp = await new Promise((resolve, reject) => {
      const r = https.request(sessUrl, { method: 'GET', headers: { Cookie: finalCookieHeader, 'User-Agent': 'node', Accept: 'application/json' } }, (resp) => {
        let d = '';
        resp.setEncoding('utf8');
        resp.on('data', (c) => d += c);
        resp.on('end', () => resolve({ statusCode: resp.statusCode, body: d }));
      });
      r.on('error', reject);
      r.end();
    });

    if (sessResp && sessResp.statusCode === 200) {
      try {
        const j = JSON.parse(sessResp.body);
        return j.sessionToken || j.token || null;
      } catch (e) {
        return null;
      }
    }
    return null;
  } catch (e) {
    return null;
  }
}

function buildChatRequestBody(payload, message) {
  return JSON.stringify({
    agentId: payload.agentId || 101,
    initialContent: message,
    images: payload.images || [],
    enableCanvas: payload.enableCanvas !== undefined ? payload.enableCanvas : false,
    enableWebSearch: payload.enableWebSearch !== undefined ? payload.enableWebSearch : false,
    isIncognito: payload.isIncognito !== undefined ? payload.isIncognito : false,
    isPrivate: payload.isPrivate !== undefined ? payload.isPrivate : true,
  });
}

function streamChat(streamUrl, streamBody, bearer, res) {
  const r = https.request(streamUrl, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + bearer,
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(streamBody),
      'Accept': 'text/event-stream',
      'User-Agent': 'node',
    },
  }, (resp) => {
    let buffer = '';
    let lastCompletedEvent = null;

    resp.setEncoding('utf8');
    resp.on('data', (chunk) => {
      buffer += chunk;
      // Parse SSE events (format: "event: type\ndata: {...}\n\n")
      const events = buffer.split('\n\n');
      buffer = events.pop(); // Keep incomplete event in buffer

      for (const event of events) {
        if (event.trim()) {
          const lines = event.split('\n');
          let eventType = null;
          let eventData = null;

          for (const line of lines) {
            if (line.startsWith('event:')) {
              eventType = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              eventData = line.slice(5).trim();
            }
          }

          // Keep the final 'completed' event with the message
          if (eventType === 'completed' && eventData) {
            lastCompletedEvent = `event:${eventType}\ndata:${eventData}`;
          }
        }
      }
    });

    resp.on('end', () => {
      // Handle last partial event if exists
      if (buffer.trim()) {
        const lines = buffer.split('\n');
        let eventType = null;
        let eventData = null;

        for (const line of lines) {
          if (line.startsWith('event:')) {
            eventType = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            eventData = line.slice(5).trim();
          }
        }

        if (eventType === 'completed' && eventData) {
          lastCompletedEvent = `event:${eventType}\ndata:${eventData}`;
        }
      }

      // Send only the completed event to client
      if (lastCompletedEvent) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
        });
        res.end(lastCompletedEvent + '\n\n');
      } else {
        res.writeHead(502, { 'Content-Type': 'text/plain' });
        res.end('Error: No completed response received');
      }
    });
  });

  r.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end('Error: ' + err.message);
    }
  });

  r.write(streamBody);
  r.end();
}

async function handleChatRequest(payload, res) {
  try {
    const credentials = {};
    if (payload.username && payload.password) {
      credentials.username = payload.username;
      credentials.password = payload.password;
    }

    const session = await authenticateSession(credentials);
    if (!session || !session.success) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Échec de l\'authentification' }));
      return;
    }

    const finalCookieHeader = session.finalCookieHeader || '';
    const message = payload.message || payload.text || '';
    const newChat = payload.newChat !== undefined ? payload.newChat : true;
    const chatId = payload.chatId || null;

    if (!message) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'message requis' }));
      return;
    }

    if (!newChat && !chatId) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'chatId requis quand newChat=false' }));
      return;
    }

    const iaBase = process.env.IA_URL || 'https://ia.francestudent.org';
    const bearer = await getIABearerToken(finalCookieHeader, iaBase);

    if (!bearer) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: "Impossible d'obtenir le token Bearer depuis IA" }));
      return;
    }

    // Prepare chat stream request
    let streamUrl;
    let streamBody;

    if (newChat) {
      // Create new conversation
      streamUrl = new URL('/chats/stream', 'https://api.francestudent.org');
      streamBody = buildChatRequestBody(payload, message);
    } else {
      // Add message to existing conversation
      streamUrl = new URL(`/chats/${chatId}`, 'https://api.francestudent.org');
      streamBody = buildChatRequestBody(payload, message);
    }

    // Stream the response
    streamChat(streamUrl, streamBody, bearer, res);
  } catch (error) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: error.message }));
  }
}

module.exports = {
  getIABearerToken,
  buildChatRequestBody,
  streamChat,
  handleChatRequest,
};
