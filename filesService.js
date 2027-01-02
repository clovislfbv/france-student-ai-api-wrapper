const https = require('https');
const { authenticateSession } = require('./loginService');
const { getIABearerToken } = require('./chatService');

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function proxyFranceStudentApi(apiUrl, bearer, options = {}) {
  const { method = 'GET', headers = {}, body = null } = options;

  return new Promise((resolve, reject) => {
    const requestHeaders = {
      Accept: '*/*',
      Authorization: `Bearer ${bearer}`,
      Origin: 'https://ia.francestudent.org',
      Referer: 'https://ia.francestudent.org/',
      'User-Agent': 'node',
      ...headers,
    };

    if (body !== null && body !== undefined && !requestHeaders['Content-Length']) {
      requestHeaders['Content-Length'] = Buffer.byteLength(body);
    }

    const request = https.request(
      apiUrl,
      {
        method,
        headers: requestHeaders,
      },
      (response) => {
        const chunks = [];

        response.on('data', (chunk) => {
          chunks.push(chunk);
        });

        response.on('end', () => {
          const responseBody = Buffer.concat(chunks);
          const contentType = response.headers['content-type'] || 'application/octet-stream';

          resolve({
            statusCode: response.statusCode || 0,
            headers: response.headers,
            contentType,
            body: responseBody,
          });
        });
      },
    );

    request.on('error', reject);

    if (body !== null && body !== undefined) {
      request.write(body);
    }

    request.end();
  });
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

function forwardApiResponse(res, apiResponse) {
  const statusCode = apiResponse.statusCode >= 400 ? 502 : apiResponse.statusCode;
  res.writeHead(statusCode, {
    'Content-Type': apiResponse.contentType,
    'Content-Length': apiResponse.body.length,
  });
  res.end(apiResponse.body);
}

async function handleFilesRequest(res) {
  try {
    const bearer = await getAuthenticatedBearer();
    const filesUrl = new URL('/files', 'https://api.francestudent.org');
    const apiResponse = await proxyFranceStudentApi(filesUrl, bearer);
    forwardApiResponse(res, apiResponse);
  } catch (error) {
    const statusCode =
      error.message.includes('authentification') || error.message.includes('Bearer') ? 502 : 500;
    sendJson(res, statusCode, { error: error.message });
  }
}

async function handleFileUploadRequest(req, res, rawBody) {
  try {
    const contentType = req.headers['content-type'] || '';
    if (!contentType.toLowerCase().includes('multipart/form-data')) {
      sendJson(res, 400, { error: 'Content-Type multipart/form-data requis avec un champ file' });
      return;
    }

    if (!rawBody || rawBody.length === 0) {
      sendJson(res, 400, { error: 'Body multipart vide' });
      return;
    }

    const bearer = await getAuthenticatedBearer();
    const uploadUrl = new URL('/files/upload', 'https://api.francestudent.org');
    const apiResponse = await proxyFranceStudentApi(uploadUrl, bearer, {
      method: 'POST',
      headers: {
        'Content-Type': contentType,
      },
      body: rawBody,
    });

    forwardApiResponse(res, apiResponse);
  } catch (error) {
    const statusCode =
      error.message.includes('authentification') || error.message.includes('Bearer') ? 502 : 500;
    sendJson(res, statusCode, { error: error.message });
  }
}

module.exports = {
  handleFilesRequest,
  handleFileUploadRequest,
  proxyFranceStudentApi,
};
