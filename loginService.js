const fs = require('fs');
const path = require('path');
const https = require('https');

// Simple in-memory session cache to avoid requiring credentials on every /chat call
let cachedSession = null; // { cookieHeader: string, expiresAt: number }
const SESSION_TTL = 15 * 60 * 1000; // 15 minutes
let rememberedCredentials = null; // { username: string, password: string }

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

function createCookieJar(cookieHeader = '') {
  const jar = new Map();

  for (const part of cookieHeader.split(';')) {
    const entry = part.trim();
    if (!entry) {
      continue;
    }

    const separatorIndex = entry.indexOf('=');
    if (separatorIndex === -1) {
      continue;
    }

    jar.set(entry.slice(0, separatorIndex), entry.slice(separatorIndex + 1));
  }

  return jar;
}

function cookieJarToHeader(jar) {
  return Array.from(jar.entries())
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
}

function cookieJarToArray(jar) {
  return Array.from(jar.entries()).map(([name, value]) => ({ name, value }));
}

function applySetCookieHeader(jar, setCookieHeader) {
  if (!setCookieHeader) {
    return;
  }

  const cookies = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const cookie of cookies) {
    const pair = cookie.split(';', 1)[0];
    const separatorIndex = pair.indexOf('=');
    if (separatorIndex === -1) {
      continue;
    }

    jar.set(pair.slice(0, separatorIndex), pair.slice(separatorIndex + 1));
  }
}

function buildMultipartBody(fields) {
  const boundary = `----FranceStudentBoundary${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const parts = [];

  for (const [name, value] of Object.entries(fields)) {
    parts.push(`--${boundary}\r\n`);
    parts.push(`Content-Disposition: form-data; name="${name}"\r\n\r\n`);
    parts.push(`${value}\r\n`);
  }

  parts.push(`--${boundary}--\r\n`);

  return {
    body: parts.join(''),
    boundary,
  };
}

function extractHtmlTitle(html) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!titleMatch) {
    return '';
  }

  return titleMatch[1].replace(/\s+/g, ' ').trim();
}

function extractFormInputs(formHtml) {
  const fields = {};
  const inputRegex = /<input\b([^>]*)>/gi;

  for (const match of formHtml.matchAll(inputRegex)) {
    const attributes = match[1];
    const nameMatch = attributes.match(/\bname=["']([^"']+)["']/i);
    if (!nameMatch) {
      continue;
    }

    const typeMatch = attributes.match(/\btype=["']([^"']+)["']/i);
    const inputType = (typeMatch ? typeMatch[1] : '').toLowerCase();
    if (inputType && !['hidden', 'submit', 'button'].includes(inputType)) {
      continue;
    }

    const valueMatch = attributes.match(/\bvalue=["']([^"']*)["']/i);
    fields[nameMatch[1]] = valueMatch ? valueMatch[1] : '';
  }

  return fields;
}

function findFormByButtonLabel(html, labelPattern) {
  const formRegex = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  const matcher = labelPattern instanceof RegExp
    ? new RegExp(labelPattern.source, labelPattern.flags)
    : new RegExp(String(labelPattern), 'i');

  for (const match of html.matchAll(formRegex)) {
    const formHtml = match[0];
    if (!matcher.test(formHtml)) {
      continue;
    }

    const attributes = match[1];
    const actionMatch = attributes.match(/\baction=["']([^"']*)["']/i);
    const methodMatch = attributes.match(/\bmethod=["']([^"']*)["']/i);
    const encTypeMatch = attributes.match(/\b(?:enctype|encType)=["']([^"']*)["']/i);

    return {
      action: actionMatch ? actionMatch[1] : '',
      method: methodMatch ? methodMatch[1] : 'GET',
      encType: encTypeMatch ? encTypeMatch[1] : 'application/x-www-form-urlencoded',
      fields: extractFormInputs(formHtml),
    };
  }

  return null;
}

function buildFormRequest(form, currentUrl) {
  const targetUrl = new URL(form.action || currentUrl, currentUrl).href;
  const method = (form.method || 'GET').toUpperCase();
  const fields = { ...form.fields };

  if (method === 'GET') {
    const requestUrl = new URL(targetUrl);
    for (const [name, value] of Object.entries(fields)) {
      requestUrl.searchParams.set(name, value);
    }

    return {
      url: requestUrl.href,
      method,
      headers: {},
      body: null,
    };
  }

  if ((form.encType || '').toLowerCase().includes('multipart/form-data')) {
    const multipart = buildMultipartBody(fields);
    return {
      url: targetUrl,
      method,
      headers: {
        'Content-Type': `multipart/form-data; boundary=${multipart.boundary}`,
      },
      body: multipart.body,
    };
  }

  return {
    url: targetUrl,
    method,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(fields).toString(),
  };
}

function requestPage(url, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body = null,
    cookieJar = createCookieJar(),
    followRedirects = false,
    maxRedirects = 5,
  } = options;

  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        ...(cookieJar.size ? { Cookie: cookieJarToHeader(cookieJar) } : {}),
        ...headers,
      },
    }, (response) => {
      let responseBody = '';

      applySetCookieHeader(cookieJar, response.headers['set-cookie']);

      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        responseBody += chunk;
      });

      response.on('end', () => {
        const statusCode = response.statusCode || 0;
        const location = response.headers.location;
        const isRedirect = [301, 302, 303, 307, 308].includes(statusCode);

        if (followRedirects && isRedirect && location && maxRedirects > 0) {
          const nextUrl = new URL(location, url).href;
          const nextMethod = statusCode === 303 || ((statusCode === 301 || statusCode === 302) && method === 'POST')
            ? 'GET'
            : method;

          requestPage(nextUrl, {
            method: nextMethod,
            headers: {
              ...(nextMethod === 'GET' ? {} : headers),
              Referer: url,
            },
            body: nextMethod === 'GET' ? null : body,
            cookieJar,
            followRedirects: true,
            maxRedirects: maxRedirects - 1,
          }).then(resolve, reject);
          return;
        }

        resolve({
          statusCode,
          headers: response.headers,
          body: responseBody,
          url,
          title: extractHtmlTitle(responseBody),
          cookies: cookieJarToArray(cookieJar),
          cookieHeader: cookieJarToHeader(cookieJar),
        });
      });
    });

    request.on('error', reject);

    if (body) {
      request.write(body);
    }

    request.end();
  });
}

function fetchPage(url, cookies = '') {
  return requestPage(url, {
    cookieJar: createCookieJar(cookies),
  });
}

function postForm(url, formData, cookies = '', headers = {}) {
  const body = new URLSearchParams(formData).toString();
  return requestPage(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(body),
      ...headers,
    },
    body,
    cookieJar: createCookieJar(cookies),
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
  const jar = new Map();

  for (const cookieHeader of cookieHeaders.filter(Boolean)) {
    for (const entry of cookieHeader.split(';')) {
      const cookie = entry.trim();
      if (!cookie) {
        continue;
      }

      const separatorIndex = cookie.indexOf('=');
      if (separatorIndex === -1) {
        continue;
      }

      jar.set(cookie.slice(0, separatorIndex), cookie.slice(separatorIndex + 1));
    }
  }

  return cookieJarToHeader(jar);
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

async function clickAuthButtons(url, myCookies = '', iaCookies = '') {
  const cookieJar = createCookieJar(mergeCookieHeaders(myCookies, iaCookies));
  let currentPage = await requestPage(url, {
    cookieJar,
  });

  const continueForm = findFormByButtonLabel(currentPage.body, /Continuer avec France Student/i);
  if (continueForm) {
    const continueRequest = buildFormRequest(continueForm, currentPage.url);
    currentPage = await requestPage(continueRequest.url, {
      method: continueRequest.method,
      headers: continueRequest.headers,
      body: continueRequest.body,
      cookieJar,
      followRedirects: true,
    });
  }

  const authorizeForm = findFormByButtonLabel(currentPage.body, /Autoriser|Authorize/i);
  if (authorizeForm) {
    const authorizeRequest = buildFormRequest(authorizeForm, currentPage.url);
    currentPage = await requestPage(authorizeRequest.url, {
      method: authorizeRequest.method,
      headers: authorizeRequest.headers,
      body: authorizeRequest.body,
      cookieJar,
      followRedirects: true,
    });
  }

  // The current IA login page uses Auth.js and no longer renders an HTML
  // form. Reproduce signIn('whmcs') from the browser: obtain a CSRF token,
  // start the OAuth flow, then follow the authorization/callback redirects.
  if (!continueForm && currentPage.url.includes('/login')) {
    const iaOrigin = new URL(url).origin;
    const csrfResponse = await requestPage(`${iaOrigin}/api/auth/csrf`, {
      headers: { Accept: 'application/json' },
      cookieJar,
    });

    if (csrfResponse.statusCode !== 200) {
      throw new Error(`Auth.js CSRF endpoint returned HTTP ${csrfResponse.statusCode}`);
    }

    let csrfToken;
    try {
      csrfToken = JSON.parse(csrfResponse.body).csrfToken;
    } catch (error) {
      throw new Error('Réponse JSON invalide depuis Auth.js /csrf');
    }

    if (!csrfToken) {
      throw new Error('Token CSRF Auth.js introuvable');
    }

    const callbackUrl = `${iaOrigin}/`;
    const signInBody = new URLSearchParams({ csrfToken, callbackUrl }).toString();
    const signInResponse = await requestPage(`${iaOrigin}/api/auth/signin/whmcs`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(signInBody),
        'X-Auth-Return-Redirect': '1',
      },
      body: signInBody,
      cookieJar,
    });

    let authorizationUrl;
    try {
      authorizationUrl = JSON.parse(signInResponse.body).url;
    } catch (error) {
      throw new Error('Réponse JSON invalide depuis Auth.js /signin/whmcs');
    }

    if (signInResponse.statusCode >= 400 || !authorizationUrl) {
      throw new Error(`Impossible de démarrer OAuth WHMCS (HTTP ${signInResponse.statusCode})`);
    }

    currentPage = await requestPage(authorizationUrl, {
      cookieJar,
      followRedirects: true,
      maxRedirects: 10,
    });
  }

  return {
    url: currentPage.url,
    title: currentPage.title,
    cookies: currentPage.cookies,
    cookieHeader: currentPage.cookieHeader,
  };
}

async function authenticateSession(credentials = {}, env = loadEnv()) {
  const loginUrl = env.LOGIN_URL || 'https://my.francestudent.org/login';
  const iaUrl = env.IA_URL || 'https://ia.francestudent.org/';
  const iaLoginUrl = env.IA_LOGIN_URL || 'https://ia.francestudent.org/login';
  const username = credentials.username
    || env.LOGIN_USER
    || env.FRANCE_STUDENT_USER
    || process.env.LOGIN_USER
    || process.env.FRANCE_STUDENT_USER
    || (rememberedCredentials ? rememberedCredentials.username : undefined);
  const password = credentials.password
    || env.LOGIN_PASS
    || env.FRANCE_STUDENT_PASS
    || process.env.LOGIN_PASS
    || process.env.FRANCE_STUDENT_PASS
    || (rememberedCredentials ? rememberedCredentials.password : undefined);

  // If no explicit credentials provided, try cached session first
  const noExplicitCreds = !credentials.username && !credentials.password;
  if (noExplicitCreds && cachedSession && cachedSession.expiresAt > Date.now()) {
    try {
      const validate = await fetchPage(iaUrl, cachedSession.cookieHeader);
      const validatePath = validate ? new URL(validate.url).pathname : '';
      if (validate && validate.statusCode === 200 && !['/login', '/login/'].includes(validatePath)) {
        return {
          success: true,
          finalCookieHeader: cachedSession.cookieHeader,
          cached: true,
          finalIa: {
            statusCode: validate.statusCode,
            location: validate.headers ? validate.headers.location || null : null,
            bodyPreview: validate.body.slice(0, 300),
          },
        };
      }
    } catch (e) {
      // fallthrough to re-authenticate
      cachedSession = null;
    }
  }

  if (!username || !password) {
    throw new Error('Identifiants manquants: définissez LOGIN_USER/LOGIN_PASS ou FRANCE_STUDENT_USER/FRANCE_STUDENT_PASS');
  }

  // Keep the latest successful credentials in memory so /chat can re-authenticate
  // even when credentials are not provided again and .env is empty.
  rememberedCredentials = {
    username,
    password,
  };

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
  }, loginCookies, {
    Origin: new URL(loginUrl).origin,
    Referer: loginPage.url,
  });

  const mySessionCookies = loginResponse.cookieHeader;

  const iaResponse = await fetchPage(iaUrl);
  const iaCookies = buildCookieHeader(iaResponse.headers);
  const iaLoginGetResponse = await fetchPage(iaLoginUrl, mergeCookieHeaders(mySessionCookies, iaCookies));

  const iaLoginResponse = await clickAuthButtons(
    iaLoginUrl,
    mySessionCookies,
    iaCookies
  );

  const finalCookies = mergeCookieHeaders(
    mySessionCookies,
    iaCookies,
    iaLoginResponse.cookieHeader || iaLoginResponse.cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ')
  );
  const finalIaResponse = await fetchPage(iaUrl, finalCookies);

  const finalPath = finalIaResponse ? new URL(finalIaResponse.url).pathname : '';
  const authenticated = finalIaResponse
    && finalIaResponse.statusCode === 200
    && finalPath !== '/login'
    && finalPath !== '/login/';

  // Cache only a session that reached the authenticated IA application.
  if (authenticated) {
    cachedSession = {
      cookieHeader: finalCookies,
      expiresAt: Date.now() + SESSION_TTL,
    };
  }

  return {
    success: Boolean(authenticated),
    finalCookieHeader: finalCookies,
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
  loadEnv,
};
