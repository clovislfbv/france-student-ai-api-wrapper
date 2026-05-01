const fs = require('fs');
const path = require('path');
const https = require('https');
const { chromium } = require('playwright');

function loadEnv(filePath = path.join(__dirname, '.env')) {
  const values = {};

  if (!fs.existsSync(filePath)) {
    return values;
  }

  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) {
      continue;
    }

    const separatorIndex = line.indexOf('=');
    const key = line.slice(0, separatorIndex).trim();
    let value = line.slice(separatorIndex + 1).trim();

    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }

    values[key] = value;
  }

  return values;
}

function fetchPage(url, cookies = '') {
  return new Promise((resolve, reject) => {
    const request = https.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        ...(cookies ? { Cookie: cookies } : {}),
      },
    }, (response) => {
      let body = '';

      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
      });

      response.on('end', () => {
        resolve({
          statusCode: response.statusCode,
          headers: response.headers,
          body,
        });
      });
    });

    request.on('error', reject);
  });
}

function postForm(url, formData, cookies = '') {
  return new Promise((resolve, reject) => {
    const body = new URLSearchParams(formData).toString();
    const request = https.request(url, {
      method: 'POST',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body),
        ...(cookies ? { Cookie: cookies } : {}),
      },
    }, (response) => {
      let responseBody = '';

      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        responseBody += chunk;
      });

      response.on('end', () => {
        resolve({
          statusCode: response.statusCode,
          headers: response.headers,
          body: responseBody,
        });
      });
    });

    request.on('error', reject);
    request.write(body);
    request.end();
  });
}

function buildCookieHeader(headers) {
  const setCookie = headers['set-cookie'];
  if (!setCookie || !Array.isArray(setCookie)) {
    return '';
  }

  return setCookie
    .map((cookie) => cookie.split(';', 1)[0])
    .join('; ');
}

function mergeCookieHeaders(...cookieHeaders) {
  return cookieHeaders.filter(Boolean).join('; ');
}

function parseCookieHeader(cookieHeader, url) {
  if (!cookieHeader) {
    return [];
  }

  return cookieHeader
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const separatorIndex = part.indexOf('=');
      if (separatorIndex === -1) {
        return null;
      }

      return {
        name: part.slice(0, separatorIndex),
        value: part.slice(separatorIndex + 1),
        url,
      };
    })
    .filter(Boolean);
}

function extractCsrfToken(html) {
  const patterns = [
    /var\s+csrfToken\s*=\s*['"]([^'"]+)['"]/i,
    /<input[^>]+name=["']token["'][^>]+value=["']([^"']+)['"]/i,
  ];

  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match) {
      return match[1];
    }
  }

  return null;
}

function cookiesToPlaywrightCookies(cookieHeader, url) {
  return parseCookieHeader(cookieHeader, url).map((cookie) => ({
    name: cookie.name,
    value: cookie.value,
    url: cookie.url,
  }));
}

async function clickAuthButtons(url, myCookies = '', iaCookies = '') {
  const browser = await chromium.launch({ headless: true });

  try {
    const context = await browser.newContext();
    await context.addCookies([
      ...cookiesToPlaywrightCookies(myCookies, 'https://my.francestudent.org'),
      ...cookiesToPlaywrightCookies(iaCookies, 'https://ia.francestudent.org'),
    ]);

    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded' });

    const continueButton = page.getByRole('button', { name: /Continuer avec France Student/i });
    if (await continueButton.count()) {
      await continueButton.first().click();
      await page.waitForLoadState('networkidle').catch(() => {});
    }

    const authorizeButton = page.getByRole('button', { name: /Autoriser/i });
    if (await authorizeButton.count()) {
      await authorizeButton.first().click();
      await page.waitForLoadState('networkidle').catch(() => {});
    }

    return {
      url: page.url(),
      title: await page.title(),
      cookies: await context.cookies(),
    };
  } finally {
    await browser.close();
  }
}

async function authenticateSession(credentials = {}, env = loadEnv()) {
  const loginUrl = env.LOGIN_URL || 'https://my.francestudent.org/login';
  const iaUrl = env.IA_URL || 'https://ia.francestudent.org/';
  const iaLoginUrl = env.IA_LOGIN_URL || 'https://ia.francestudent.org/login';
  const username = credentials.username || env.LOGIN_USER;
  const password = credentials.password || env.LOGIN_PASS;

  if (!username || !password) {
    throw new Error('LOGIN_USER ou LOGIN_PASS manquant dans .env');
  }

  const loginPage = await fetchPage(loginUrl);
  if (loginPage.statusCode !== 200) {
    throw new Error(`Erreur HTTP sur login: ${loginPage.statusCode}`);
  }

  const csrfToken = extractCsrfToken(loginPage.body);
  if (!csrfToken) {
    throw new Error('csrfToken introuvable dans la réponse HTML');
  }

  const loginCookies = buildCookieHeader(loginPage.headers);
  const loginResponse = await postForm(loginUrl, {
    token: csrfToken,
    username,
    password,
  }, loginCookies);

  const mySessionCookies = buildCookieHeader(loginResponse.headers);

  const iaResponse = await fetchPage(iaUrl);
  const iaCookies = buildCookieHeader(iaResponse.headers);
  const iaLoginGetResponse = await fetchPage(iaLoginUrl, iaCookies);

  const iaLoginResponse = await clickAuthButtons(
    iaLoginUrl,
    mySessionCookies,
    iaCookies
  );

  const finalCookies = mergeCookieHeaders(
    mySessionCookies,
    iaCookies,
    iaLoginResponse.cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ')
  );
  const finalIaResponse = await fetchPage(iaUrl, finalCookies);

  return {
    success: finalIaResponse.statusCode === 200,
    login: {
      statusCode: loginResponse.statusCode,
      location: loginResponse.headers.location || null,
    },
    ia: {
      statusCode: iaResponse.statusCode,
      location: iaResponse.headers.location || null,
    },
    iaLoginGet: {
      statusCode: iaLoginGetResponse.statusCode,
      location: iaLoginGetResponse.headers.location || null,
    },
    iaLogin: {
      url: iaLoginResponse.url,
      title: iaLoginResponse.title,
    },
    finalIa: {
      statusCode: finalIaResponse.statusCode,
      location: finalIaResponse.headers.location || null,
      bodyPreview: finalIaResponse.body.slice(0, 300),
    },
  };
}

module.exports = {
  authenticateSession,
};
