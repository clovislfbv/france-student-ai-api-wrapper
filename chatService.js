const https = require('https');
const crypto = require('crypto');
const { authenticateSession } = require('./loginService');

const CLIENT_PLATFORM = 'web_fs_ai';
const CLIENT_VERSION = process.env.FRANCE_STUDENT_CLIENT_VERSION || '287172e';
const CLIENT_DEVICE_ID = crypto.randomUUID();

async function getIABearerToken(finalCookieHeader, iaBase = 'https://ia.francestudent.org') {
  try {
    if (!finalCookieHeader) {
      return null;
    }

    const tokenUrl = new URL('/api/auth/api-token', iaBase);
    const tokenResp = await new Promise((resolve, reject) => {
      const r = https.request(
        tokenUrl,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Cookie: finalCookieHeader,
            Origin: tokenUrl.origin,
            Referer: `${tokenUrl.origin}/`,
            'francestudent-client-platform': CLIENT_PLATFORM,
            'francestudent-client-version': CLIENT_VERSION,
            'francestudent-device-id': CLIENT_DEVICE_ID,
            'User-Agent': 'Mozilla/5.0',
          },
        },
        (resp) => {
          let d = '';
          resp.setEncoding('utf8');
          resp.on('data', (c) => (d += c));
          resp.on('end', () => resolve({ statusCode: resp.statusCode, body: d }));
        },
      );
      r.on('error', reject);
      r.end();
    });

    if (!tokenResp || tokenResp.statusCode !== 200) {
      return null;
    }

    const response = JSON.parse(tokenResp.body);
    return typeof response.accessToken === 'string' && response.accessToken ? response.accessToken : null;
  } catch (e) {
    return null;
  }
}

function getLlmId(payload) {
  return payload.llmId ?? payload.agentId ?? 64;
}

function buildChatRequestBody(payload, message, isNewChat = true) {
  if (isNewChat) {
    return JSON.stringify({
      agentId: getLlmId(payload),
      initialContent: message,
      images: payload.images || [],
      enableCanvas: payload.enableCanvas !== undefined ? payload.enableCanvas : false,
      enableWebSearch: payload.enableWebSearch !== undefined ? payload.enableWebSearch : true,
      isIncognito: payload.isIncognito !== undefined ? payload.isIncognito : false,
      isPrivate: payload.isPrivate !== undefined ? payload.isPrivate : true,
    });
  }

  return JSON.stringify({
    content: message,
    agentId: getLlmId(payload),
    enableCanvas: payload.enableCanvas !== undefined ? payload.enableCanvas : false,
    enableWebSearch: payload.enableWebSearch !== undefined ? payload.enableWebSearch : true,
    images: payload.images || [],
  });
}

function extractTextFromCompletedData(data) {
  if (!data) {
    return '';
  }

  if (typeof data === 'string') {
    return data;
  }

  const candidates = [
    data.message && data.message.content,
    data.content,
    data.text,
    data.output_text,
    data.response,
    data.answer,
  ];

  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.length) {
      return candidate;
    }
  }

  if (Array.isArray(data.content)) {
    return data.content.map((item) => item && (item.text || item.content || '')).join('');
  }

  return '';
}

function collectChatCompletion(streamUrl, streamBody, bearer) {
  return new Promise((resolve, reject) => {
    const r = https.request(
      streamUrl,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + bearer,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(streamBody),
          Accept: 'text/event-stream',
          'User-Agent': 'node',
        },
      },
      (resp) => {
        let buffer = '';
        let lastCompletedData = null;
        let rawStream = '';

        function considerEvent(eventType, eventData) {
          if (!eventType || !eventData) {
            return;
          }

          let parsedData = null;
          try {
            parsedData = JSON.parse(eventData);
          } catch (e) {
            parsedData = eventData;
          }

          const isCompletedEvent =
            eventType === 'completed' ||
            eventType === 'response.completed' ||
            (parsedData && parsedData.type === 'response.completed');

          if (isCompletedEvent) {
            lastCompletedData = parsedData;
          }
        }

        function parseSseChunk(chunk) {
          buffer += chunk;
          const events = buffer.split('\n\n');
          buffer = events.pop();

          for (const event of events) {
            if (!event.trim()) {
              continue;
            }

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

            considerEvent(eventType, eventData);
          }
        }

        resp.setEncoding('utf8');
        resp.on('data', (chunk) => {
          rawStream += chunk;
          parseSseChunk(chunk);
        });
        resp.on('end', () => {
          if (buffer.trim()) {
            parseSseChunk('\n\n');
          }

          if (resp.statusCode && resp.statusCode >= 400) {
            reject(new Error(`France Student chat error ${resp.statusCode}: ${rawStream.slice(0, 500)}`));
            return;
          }

          if (!lastCompletedData) {
            reject(new Error('No completed response received'));
            return;
          }

          resolve({
            text: extractTextFromCompletedData(lastCompletedData),
            data: lastCompletedData,
            rawStream,
          });
        });
      },
    );

    r.on('error', reject);
    r.write(streamBody);
    r.end();
  });
}

async function createFranceStudentChatCompletion(payload) {
  const credentials = {};
  if (payload.username && payload.password) {
    credentials.username = payload.username;
    credentials.password = payload.password;
  }

  const session = await authenticateSession(credentials);
  if (!session || !session.success) {
    throw new Error("Échec de l'authentification");
  }

  const message = payload.message || payload.text || payload.content || '';
  const newChat = payload.newChat !== undefined ? payload.newChat : true;
  const chatId = payload.chatId || null;

  if (!message) {
    const error = new Error('message requis');
    error.statusCode = 400;
    throw error;
  }

  if (!newChat && !chatId) {
    const error = new Error('chatId requis quand newChat=false');
    error.statusCode = 400;
    throw error;
  }

  const iaBase = process.env.IA_URL || 'https://ia.francestudent.org';
  const bearer = await getIABearerToken(session.finalCookieHeader || '', iaBase);
  if (!bearer) {
    throw new Error("Impossible d'obtenir le token Bearer depuis IA");
  }

  const streamUrl = newChat
    ? new URL('/chats/stream', 'https://api.francestudent.org')
    : new URL(`/chats/${chatId}`, 'https://api.francestudent.org');
  const streamBody = buildChatRequestBody(payload, message, newChat);

  return collectChatCompletion(streamUrl, streamBody, bearer);
}

function streamChat(streamUrl, streamBody, bearer, res, options = {}) {
  const debugStream = options.debugStream === true;
  if (!debugStream) {
    const r = https.request(
      streamUrl,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + bearer,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(streamBody),
          Accept: 'text/event-stream',
          'User-Agent': 'node',
        },
      },
      (resp) => {
        console.info(`France Student chat stream: ${resp.statusCode} ${streamUrl.pathname}`);
        res.writeHead(resp.statusCode || 200, {
          'Content-Type':
            resp.statusCode >= 400 ? 'text/plain; charset=utf-8' : 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        // Client gone (e.g. Safari in background): keep reading so the answer gets completed.
 const drain = () => {
          resp.unpipe(res);
          resp.resume();
        };
 if (res.destroyed) {
          drain();
   return;
        }
        res.on('close', drain);
 // Preserve all native France Student events and their timing.
        resp.pipe(res);
      },
    );

    r.on('error', (error) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: error.message }));
      } else {
        res.end();
      }
    });
    r.end(streamBody);
    return;
  }

  const r = https.request(
    streamUrl,
    {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + bearer,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(streamBody),
        Accept: 'text/event-stream',
        'User-Agent': 'node',
      },
    },
    (resp) => {
      let buffer = '';
      let lastCompletedEvent = null;
      const rawChunks = [];
      const parsedEvents = [];

      function considerEvent(eventType, eventData) {
        if (!eventType || !eventData) {
          return;
        }

        let parsedData = null;
        try {
          parsedData = JSON.parse(eventData);
        } catch (e) {
          parsedData = null;
        }

        const isCompletedEvent =
          eventType === 'completed' ||
          eventType === 'response.completed' ||
          (parsedData && parsedData.type === 'response.completed');

        parsedEvents.push({
          eventType,
          eventData,
          parsedData,
          isCompletedEvent,
        });

        if (isCompletedEvent) {
          lastCompletedEvent = parsedData
            ? `event:${eventType}\ndata:${JSON.stringify(parsedData)}`
            : `event:${eventType}\ndata:${eventData}`;
        }
      }

      resp.setEncoding('utf8');
      resp.on('data', (chunk) => {
        rawChunks.push(chunk);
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

            considerEvent(eventType, eventData);
          }
        }
      });

      resp.on('end', () => {
        const rawStream = rawChunks.join('');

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

          considerEvent(eventType, eventData);
        }

        if (debugStream) {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify(
              {
                ok: true,
                rawStream,
                parsedEvents,
                lastCompletedEvent,
                statusCode: resp.statusCode || null,
                headers: resp.headers || {},
              },
              null,
              2,
            ),
          );
          return;
        }

        // Send only the completed event to client
        if (lastCompletedEvent) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });
          res.end(lastCompletedEvent + '\n\n');
        } else {
          res.writeHead(502, { 'Content-Type': 'text/plain' });
          res.end('Error: No completed response received');
        }
      });
    },
  );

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
      res.end(JSON.stringify({ error: "Échec de l'authentification" }));
      return;
    }

    const finalCookieHeader = session.finalCookieHeader || '';
    const message = payload.message || payload.text || payload.content || '';
    const newChat = payload.newChat !== undefined ? payload.newChat : true;
    const chatId = payload.chatId || null;
    const debugStream = payload.debugStream === true || payload.debug === true;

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
      streamBody = buildChatRequestBody(payload, message, true);
    } else {
      // Add message to existing conversation
      streamUrl = new URL(`/chats/${chatId}`, 'https://api.francestudent.org');
      streamBody = buildChatRequestBody(payload, message, false);
    }

    // Stream the response
    streamChat(streamUrl, streamBody, bearer, res, { debugStream });
  } catch (error) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: error.message }));
  }
}

module.exports = {
  getIABearerToken,
  getLlmId,
  buildChatRequestBody,
  extractTextFromCompletedData,
  collectChatCompletion,
  createFranceStudentChatCompletion,
  streamChat,
  handleChatRequest,
};
