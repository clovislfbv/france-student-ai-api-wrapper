const { authenticateSession } = require('./loginService');
const { getIABearerToken } = require('./chatService');
const { proxyFranceStudentApi } = require('./filesService');

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function isValidChatId(chatId) {
  return (
    typeof chatId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(chatId)
  );
}

async function getAuthenticatedBearer() {
  const session = await authenticateSession();
  if (!session || !session.success) {
    throw new Error("Échec de l'authentification");
  }

  const iaBase = process.env.IA_URL || 'https://ia.francestudent.org';
  const bearer = await getIABearerToken(session.finalCookieHeader || '', iaBase);
  if (!bearer) {
    throw new Error("Impossible d'obtenir le token Bearer depuis IA");
  }

  return bearer;
}

async function handleChatDetailsRequest(chatId, res) {
  if (!isValidChatId(chatId)) {
    sendJson(res, 400, { error: 'chatId doit être un UUID valide' });
    return;
  }

  try {
    const bearer = await getAuthenticatedBearer();
    const chatUrl = new URL(`/chats/${encodeURIComponent(chatId)}`, 'https://api.francestudent.org');
    const apiResponse = await proxyFranceStudentApi(chatUrl, bearer, {
      headers: {
        'Accept-Language': 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7',
        'francestudent-client-platform': 'web_fs_ai',
      },
    });

    // Preserve the upstream response byte-for-byte, including its HTTP status.
    res.writeHead(apiResponse.statusCode, {
      'Content-Type': apiResponse.contentType,
      'Content-Length': apiResponse.body.length,
    });
    res.end(apiResponse.body);
  } catch (error) {
    const statusCode =
      error.message.includes('authentification') || error.message.includes('Bearer') ? 502 : 500;
    sendJson(res, statusCode, { error: error.message });
  }
}

module.exports = {
  handleChatDetailsRequest,
  isValidChatId,
};
