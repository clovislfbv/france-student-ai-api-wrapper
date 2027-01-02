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
  return String(model || process.env.OPENAI_DEFAULT_MODEL || process.env.DEFAULT_LLM_ID || -2005);
}

function openAiMessagesToPrompt(messages = []) {
  const systemMessages = messages
    .filter((message) => message && message.role === 'system')
    .map((message) => normalizePromptText(extractMessageText(message.content)))
    .filter(Boolean);

  const nonSystemMessages = messages.filter((message) => message && message.role !== 'system');
  const lastUserMessage = [...nonSystemMessages].reverse().find((message) => message.role === 'user');
  const lastUserText = lastUserMessage
    ? normalizePromptText(extractMessageText(lastUserMessage.content))
    : '';
  const recentContext = nonSystemMessages
    .slice(-6, -1)
    .map((message) => {
      const text = normalizePromptText(extractMessageText(message.content));
      return text ? `${message.role}: ${truncateText(text, 1200)}` : '';
    })
    .filter(Boolean)
    .join('\n');

  return [
    'Instruction wrapper importante pour Cline: tu es exécuté dans Cline, qui fournit des outils XML pour lire, créer et modifier les fichiers du workspace. Tu dois donc utiliser ces outils quand l’utilisateur demande une modification de fichier. Ne dis jamais que tu ne peux pas modifier les fichiers si les instructions système contiennent des outils comme read_file, replace_in_file, write_to_file ou execute_command. Dans ce cas, commence directement par l’appel outil approprié, sans préface de refus.',
    'Garde-fou anti-boucle pour les modifications de fichiers: avant de modifier un fichier, lis son contenu actuel si tu ne l’as pas déjà fait dans ce tour. N’applique jamais deux fois exactement la même modification au même fichier. Si une modification demandée est déjà présente, considère cette partie comme terminée et passe à la vérification ou à attempt_completion. Après un appel replace_in_file ou write_to_file réussi pour un fichier, ne réédite ce même fichier que si une vérification montre explicitement qu’il reste un changement différent à faire.',
    'Quand tu ajoutes une feature à un projet: établis mentalement une liste finie d’étapes, modifie chaque zone une seule fois, vérifie le résultat, puis termine. Si tu détectes que tu t’apprêtes à répéter le même appel outil, le même diff, ou la même explication, arrête la boucle et réponds avec attempt_completion en expliquant ce qui a été fait ou ce qui bloque.',
    'Commandes shell dans Cline: dans les paramètres <command>, écris toujours les opérateurs shell en texte brut, jamais en entités HTML. Utilise donc &&, ||, >, <, 2>/dev/null, guillemets simples/doubles normaux. Si tu vois une commande contenant la séquence HTML esperluette-amp-point-virgule, remplace-la par une esperluette simple avant de répondre.',
    systemMessages.length
      ? `Instructions système à respecter intégralement, y compris les formats d'outils si présents:\n${systemMessages.join('\n\n')}`
      : '',
    recentContext ? `Contexte récent, ne pas le recopier:\n${recentContext}` : '',
    `Dernière demande utilisateur à traiter maintenant:\n${lastUserText}`,
    'Consignes de réponse: réponds une seule fois, sans répéter la réponse, sans recopier le contexte, sans émettre plusieurs appels outils identiques. Si les instructions système définissent des outils Cline/XML nécessaires pour lire ou modifier des fichiers, utilise exactement ces formats au lieu de répondre en texte libre.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function truncateText(text, maxLength) {
  if (!text || text.length <= maxLength) {
    return text || '';
  }

  return `${text.slice(0, maxLength)}…`;
}

function normalizePromptText(text) {
  return normalizeShellHtmlEntities(text).replace(/\r\n/g, '\n');
}

function normalizeAssistantText(text) {
  const normalized = normalizePromptText(text).trim();
  if (!normalized) {
    return '';
  }

  const withoutRepeatedToolCalls = dedupeConsecutiveIdenticalToolCalls(normalized);

  const paragraphs = withoutRepeatedToolCalls
    .split(/\n{2,}/)
    .map(trimBlankLines)
    .filter((part) => part.length > 0);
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
    return stripRefusalPrefaceBeforeToolUse(uniqueParagraphs.join('\n\n'));
  }

  const lines = withoutRepeatedToolCalls
    .split('\n')
    .map(trimTrailingWhitespace)
    .filter((line) => line.length > 0);
  if (lines.length > 1) {
    const uniqueLines = [];
    const seen = new Set();
    for (const line of lines) {
      const key = line.trim().toLowerCase().replace(/\s+/g, ' ');
      if (!seen.has(key)) {
        uniqueLines.push(line);
        seen.add(key);
      }
    }
    return stripRefusalPrefaceBeforeToolUse(uniqueLines.join('\n'));
  }

  return stripRefusalPrefaceBeforeToolUse(withoutRepeatedToolCalls);
}

function trimBlankLines(text) {
  return String(text || '')
    .replace(/^(?:[ \t]*\n)+/, '')
    .replace(/(?:\n[ \t]*)+$/, '')
    .replace(/[ \t]+$/gm, '');
}

function trimTrailingWhitespace(text) {
  return String(text || '').replace(/[ \t]+$/, '');
}

function dedupeConsecutiveIdenticalToolCalls(text) {
  const source = String(text || '');
  const toolCallPattern =
    /<\s*(attempt_completion|ask_followup_question|read_file|execute_command|write_to_file|replace_in_file|search_files)\b[\s\S]*?<\/\s*\1\s*>/gi;
  let result = '';
  let lastIndex = 0;
  let previousToolCallKey = null;
  let match;

  while ((match = toolCallPattern.exec(source)) !== null) {
    const separator = source.slice(lastIndex, match.index);
    const toolCall = match[0];
    const toolCallKey = toolCall.toLowerCase().replace(/\s+/g, ' ').trim();

    if (toolCallKey !== previousToolCallKey) {
      result += separator + toolCall;
      previousToolCallKey = toolCallKey;
    }

    lastIndex = match.index + toolCall.length;
  }

  return result + source.slice(lastIndex);
}

function stripRefusalPrefaceBeforeToolUse(text) {
  const toolMatch = String(text || '').match(
    /<\s*(read_file|replace_in_file|write_to_file|execute_command|search_files|attempt_completion|ask_followup_question)\b/i,
  );
  if (!toolMatch || toolMatch.index === 0) {
    return text;
  }

  const preface = text.slice(0, toolMatch.index).trim();
  const looksLikeFileRefusal =
    /(?:je ne peux pas|je ne suis pas capable|impossible pour moi|i can(?:not|'t)|i am unable).{0,160}(?:modifier|éditer|changer|créer|écrire|fichier|files?|edit|modify|write|create)/i.test(
      preface,
    );

  if (looksLikeFileRefusal) {
    return text.slice(toolMatch.index).trim();
  }

  return text;
}

function looksLikeClineToolUse(text) {
  return /<\s*(attempt_completion|ask_followup_question|read_file|execute_command|write_to_file|replace_in_file|search_files)\b/i.test(
    text || '',
  );
}

function shouldWrapForCline(payload = {}) {
  if (payload.clineToolMode === true || payload.forceClineCompletion === true) {
    return true;
  }

  if (payload.clineToolMode === false || payload.disableClineToolMode === true) {
    return false;
  }

  return String(process.env.CLINE_TOOL_MODE || 'false').toLowerCase() === 'true';
}

function escapeXmlText(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeXmlTextPreservingEntities(text) {
  return String(text || '')
    .replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function normalizeShellHtmlEntities(text) {
  const namedEntities = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    sol: '/',
    vert: '|',
    nvgt: '>',
    nvlt: '<',
    dollar: '$',
    grave: '`',
    lpar: '(',
    rpar: ')',
    lbrack: '[',
    rbrack: ']',
    lcub: '{',
    rcub: '}',
    num: '#',
    percnt: '%',
    ast: '*',
    plus: '+',
    comma: ',',
    period: '.',
    colon: ':',
    semi: ';',
    equals: '=',
    quest: '?',
    commat: '@',
    bsol: '\\',
    Hat: '^',
    lowbar: '_',
    tilde: '~',
    excl: '!',
  };

  return String(text || '').replace(/&(#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g, (entity, code) => {
    if (code.startsWith('#x') || code.startsWith('#X')) {
      const codePoint = Number.parseInt(code.slice(2), 16);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : entity;
    }

    if (code.startsWith('#')) {
      const codePoint = Number.parseInt(code.slice(1), 10);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : entity;
    }

    return Object.prototype.hasOwnProperty.call(namedEntities, code) ? namedEntities[code] : entity;
  });
}

function escapeClineToolParameterText(text) {
  const toolNames =
    'attempt_completion|ask_followup_question|read_file|execute_command|write_to_file|replace_in_file|search_files';
  const toolCallPattern = new RegExp(
    `(<\\s*(${toolNames})\\b[^>]*>)([\\s\\S]*?)(<\\s*\\/\\s*\\2\\s*>)`,
    'gi',
  );
  const parameterPattern = /(<\s*([a-zA-Z_][\w-]*)\s*>)([\s\S]*?)(<\s*\/\s*\2\s*>)/g;

  return String(text || '').replace(
    toolCallPattern,
    (toolCall, openingTag, _toolName, innerContent, closingTag) => {
      const escapedInnerContent = innerContent.replace(
        parameterPattern,
        (parameter, parameterOpeningTag, parameterName, parameterText, parameterClosingTag) => {
          const normalizedParameterText = normalizeShellHtmlEntities(parameterText);
          const escapedParameterText =
            parameterName === 'command' ? normalizedParameterText : escapeXmlText(normalizedParameterText);

          return `${parameterOpeningTag}${escapedParameterText}${parameterClosingTag}`;
        },
      );

      return `${openingTag}${escapedInnerContent}${closingTag}`;
    },
  );
}

function formatForClineIfNeeded(text, payload = {}) {
  const normalizedText = normalizeAssistantText(text);
  if (looksLikeClineToolUse(normalizedText)) {
    return escapeClineToolParameterText(normalizedText);
  }

  if (!shouldWrapForCline(payload)) {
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
  res.write(
    `data: ${JSON.stringify({
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, ...initialChunk }],
    })}\n\n`,
  );

  const content = formatForClineIfNeeded(text, payload);
  const chunkSize = 256;
  for (let index = 0; index < content.length; index += chunkSize) {
    const chunk = {
      delta: { content: content.slice(index, index + chunkSize) },
      finish_reason: null,
    };
    res.write(
      `data: ${JSON.stringify({
        id,
        object: 'chat.completion.chunk',
        created,
        model,
        choices: [{ index: 0, ...chunk }],
      })}\n\n`,
    );
  }

  res.write(
    `data: ${JSON.stringify({
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    })}\n\n`,
  );

  res.end('data: [DONE]\n\n');
}

async function handleOpenAiChatCompletionsRequest(payload, res) {
  try {
    const model = normalizeModelId(payload.model);
    const prompt = payload.prompt
      ? normalizePromptText(payload.prompt)
      : openAiMessagesToPrompt(payload.messages || []);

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
      sendOpenAiError(res, 502, "Échec de l'authentification");
      return;
    }

    const bearer = await getIABearerToken(
      session.finalCookieHeader || '',
      process.env.IA_URL || 'https://ia.francestudent.org',
    );
    if (!bearer) {
      sendOpenAiError(res, 502, "Impossible d'obtenir le token Bearer depuis IA");
      return;
    }

    const agentsResponse = await fetchAgents(
      new URL('/chats/agents', 'https://api.francestudent.org'),
      bearer,
    );
    const source = Array.isArray(agentsResponse.data)
      ? agentsResponse.data
      : (agentsResponse.data &&
          (agentsResponse.data.data || agentsResponse.data.agents || agentsResponse.data.models)) ||
        [];
    const data = source.length ? source.map(mapAgentToOpenAiModel) : [mapAgentToOpenAiModel({ id: 64 })];

    sendJson(res, 200, { object: 'list', data });
  } catch (error) {
    sendOpenAiError(res, 502, error.message);
  }
}

module.exports = {
  openAiMessagesToPrompt,
  normalizePromptText,
  normalizeAssistantText,
  dedupeConsecutiveIdenticalToolCalls,
  stripRefusalPrefaceBeforeToolUse,
  normalizeShellHtmlEntities,
  escapeXmlTextPreservingEntities,
  escapeClineToolParameterText,
  formatForClineIfNeeded,
  formatChatCompletion,
  writeOpenAiStream,
  handleOpenAiChatCompletionsRequest,
  handleOpenAiModelsRequest,
};
