const { authenticateSession } = require('./loginService');
const { getIABearerToken, createFranceStudentChatCompletion } = require('./chatService');
const { fetchAgents } = require('./agentsService');

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendOpenAiError(res, statusCode, message, type = 'server_error') {
  sendJson(res, statusCode, {
    error: {
      message,
      type,
      param: null,
      code: null,
    },
  });
}

function normalizeModelId(model) {
  return String(model || process.env.OPENAI_DEFAULT_MODEL || process.env.DEFAULT_LLM_ID || 101);
}

function openAiMessagesToPrompt(messages = []) {
  const systemMessages = messages
    .filter((message) => message && message.role === 'system')
    .map((message) => extractMessageText(message.content))
    .filter(Boolean);

  const nonSystemMessages = messages.filter((message) => message && message.role !== 'system');
  const lastUserMessage = [...nonSystemMessages].reverse().find((message) => message.role === 'user');
  const lastUserText = lastUserMessage ? extractMessageText(lastUserMessage.content) : '';
  const recentContext = nonSystemMessages
    .slice(-6, -1)
    .map((message) => {
      const text = extractMessageText(message.content);
      return text ? `${message.role}: ${truncateText(text, 1200)}` : '';
    })
    .filter(Boolean)
    .join('\n');

  return [
    systemMessages.length ? `Instructions système, contexte seulement:\n${systemMessages.map((text) => truncateText(text, 2000)).join('\n\n')}` : '',
    recentContext ? `Contexte récent, ne pas le recopier:\n${recentContext}` : '',
    `Dernière demande utilisateur à traiter maintenant:\n${lastUserText}`,
    'Consignes de réponse: réponds une seule fois, sans répéter la réponse, sans recopier le contexte, sans proposer plusieurs variantes identiques.',
  ].filter(Boolean).join('\n\n');
}

function truncateText(text, maxLength) {
  if (!text || text.length <= maxLength) {
    return text || '';
  }

  return `${text.slice(0, maxLength)}…`;
}

function normalizeAssistantText(text) {
  const normalized = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    return '';
  }

  const paragraphs = normalized.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
  if (paragraphs.length > 1) {
    const uniqueParagraphs = [];
    const seen = new Set();
    for (const paragraph of paragraphs) {
      const key = paragraph.toLowerCase().replace(/\s+/g, ' ');
      if (!seen.has(key)) {
        uniqueParagraphs.push(paragraph);
        seen.add(key);
      }
    }
    return uniqueParagraphs.join('\n\n');
  }

  const lines = normalized.split('\n').map((part) => part.trim()).filter(Boolean);
  if (lines.length > 1) {
    const uniqueLines = [];
    const seen = new Set();
    for (const line of lines) {
      const key = line.toLowerCase().replace(/\s+/g, ' ');
      if (!seen.has(key)) {
        uniqueLines.push(line);
        seen.add(key);
      }
    }
    return uniqueLines.join('\n');
  }

  return normalized;
}

function looksLikeClineToolUse(text) {
  return /<\s*(attempt_completion|ask_followup_question|read_file|execute_command|write_to_file|replace_in_file|search_files)\b/i.test(text || '');
}

function shouldWrapForCline(payload = {}) {
  if (payload.clineToolMode === false || payload.disableClineToolMode === true) {
    return false;
  }

  if (String(process.env.CLINE_TOOL_MODE || 'true').toLowerCase() === 'false') {
    return false;
  }

  return true;
}

function escapeXmlText(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatForClineIfNeeded(text, payload = {}) {
  const normalizedText = normalizeAssistantText(text);
  if (!shouldWrapForCline(payload) || looksLikeClineToolUse(normalizedText)) {
    return normalizedText;
  }

  return `<attempt_completion>\n<result>\n${escapeXmlText(normalizedText)}\n</result>\n</attempt_completion>`;
}

function extractMessageText(content) {
  if (typeof content === 'string') {
    return content;
  }

  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (!part) {
          return '';
        }
        if (typeof part === 'string') {
          return part;
        }
        if (part.type === 'text' && part.text) {
          return part.text;
        }
        return part.text || part.content || '';
      })
      .join('');
  }

  return '';
}

function formatChatCompletion({ id, model, text, payload = {} }) {
  const normalizedText = formatForClineIfNeeded(text, payload);
  return {
    id,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: normalizedText,
        },
        finish_reason: 'stop',
      },
    ],
    usage: {
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
    },
  };
}

function writeOpenAiStream(res, { id, model, text, payload = {} }) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  });

  const created = Math.floor(Date.now() / 1000);
  const initialChunk = { delta: { role: 'assistant' }, finish_reason: null };
  res.write(`data: ${JSON.stringify({
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{ index: 0, ...initialChunk }],
  })}\n\n`);

  const content = formatForClineIfNeeded(text, payload);
  const chunkSize = 256;
  for (let index = 0; index < content.length; index += chunkSize) {
    const chunk = {
      delta: { content: content.slice(index, index + chunkSize) },
      finish_reason: null,
    };
    res.write(`data: ${JSON.stringify({
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, ...chunk }],
    })}\n\n`);
  }

  res.write(`data: ${JSON.stringify({
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
  })}\n\n`);

  res.end('data: [DONE]\n\n');
}

async function handleOpenAiChatCompletionsRequest(payload, res) {
  try {
    const model = normalizeModelId(payload.model);
    const prompt = payload.prompt || openAiMessagesToPrompt(payload.messages || []);

    if (!prompt) {
      sendOpenAiError(res, 400, 'messages is required', 'invalid_request_error');
      return;
    }

    const completion = await createFranceStudentChatCompletion({
      ...payload,
      message: prompt,
      llmId: model,
      agentId: model,
      newChat: payload.newChat !== undefined ? payload.newChat : true,
    });

    const id = `chatcmpl-${Date.now()}`;
    if (payload.stream) {
      writeOpenAiStream(res, { id, model, text: completion.text, payload });
      return;
    }

    sendJson(res, 200, formatChatCompletion({ id, model, text: completion.text, payload }));
  } catch (error) {
    sendOpenAiError(res, error.statusCode || 502, error.message);
  }
}

function mapAgentToOpenAiModel(agent) {
  const id = agent && (agent.id || agent.agentId || agent.llmId || agent.model || agent.name);
  return {
    id: normalizeModelId(id),
    object: 'model',
    created: 0,
    owned_by: 'france-student',
    permission: [],
    root: normalizeModelId(id),
    parent: null,
  };
}

async function handleOpenAiModelsRequest(res) {
  try {
    const session = await authenticateSession();
    if (!session || !session.success) {
      sendOpenAiError(res, 502, 'Échec de l\'authentification');
      return;
    }

    const bearer = await getIABearerToken(session.finalCookieHeader || '', process.env.IA_URL || 'https://ia.francestudent.org');
    if (!bearer) {
      sendOpenAiError(res, 502, "Impossible d'obtenir le token Bearer depuis IA");
      return;
    }

    const agentsResponse = await fetchAgents(new URL('/chats/agents', 'https://api.francestudent.org'), bearer);
    const source = Array.isArray(agentsResponse.data)
      ? agentsResponse.data
      : (agentsResponse.data && (agentsResponse.data.data || agentsResponse.data.agents || agentsResponse.data.models)) || [];
    const data = source.length ? source.map(mapAgentToOpenAiModel) : [mapAgentToOpenAiModel({ id: 101 })];

    sendJson(res, 200, { object: 'list', data });
  } catch (error) {
    sendOpenAiError(res, 502, error.message);
  }
}

module.exports = {
  openAiMessagesToPrompt,
  normalizeAssistantText,
  formatForClineIfNeeded,
  formatChatCompletion,
  writeOpenAiStream,
  handleOpenAiChatCompletionsRequest,
  handleOpenAiModelsRequest,
};