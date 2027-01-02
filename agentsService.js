const https = require('https');
const { authenticateSession } = require('./loginService');
const { getIABearerToken } = require('./chatService');

function fetchAgents(agentsUrl, bearer) {
  return new Promise((resolve, reject) => {
    const request = https.request(
      agentsUrl,
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer ' + bearer,
          Accept: 'application/json',
          'User-Agent': 'node',
        },
      },
      (response) => {
        let body = '';

        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          body += chunk;
        });
        response.on('end', () => {
          let data = null;
          try {
            data = body ? JSON.parse(body) : null;
          } catch (error) {
            reject(new Error(`Réponse JSON invalide depuis /chats/agents: ${body.slice(0, 200)}`));
            return;
          }

          resolve({
            statusCode: response.statusCode || 0,
            data,
          });
        });
      },
    );

    request.on('error', reject);
    request.end();
  });
}

async function handleAgentsRequest(res) {
  try {
    const session = await authenticateSession();
    if (!session || !session.success) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: "Échec de l'authentification" }));
      return;
    }

    const iaBase = process.env.IA_URL || 'https://ia.francestudent.org';
    const bearer = await getIABearerToken(session.finalCookieHeader || '', iaBase);

    if (!bearer) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: "Impossible d'obtenir le token Bearer depuis IA" }));
      return;
    }

    const agentsUrl = new URL('/chats/agents', 'https://api.francestudent.org');
    const agentsResponse = await fetchAgents(agentsUrl, bearer);
    const statusCode = agentsResponse.statusCode >= 400 ? 502 : agentsResponse.statusCode;

    res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(agentsResponse.data, null, 2));
  } catch (error) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: error.message }));
  }
}

module.exports = {
  fetchAgents,
  handleAgentsRequest,
};
