/* eslint-disable */

const BLOCKED_REQUEST_HEADERS = new Set([
  'authorization',
  'cookie',
  'cookie2',
  'proxy-authorization',
]);

const BLOCKED_RESPONSE_HEADERS = new Set([
  'access-control-allow-credentials',
  'authentication-info',
  'clear-site-data',
  'content-security-policy',
  'content-security-policy-report-only',
  'location',
  'nel',
  'proxy-authenticate',
  'proxy-authentication-info',
  'refresh',
  'report-to',
  'reporting-endpoints',
  'service-worker-allowed',
  'set-cookie',
  'set-cookie2',
  'www-authenticate',
  'x-content-security-policy',
  'x-webkit-csp',
]);

const ACTIVE_CONTENT_TYPES = new Set([
  'application/ecmascript',
  'application/javascript',
  'application/pdf',
  'application/xml',
  'application/xhtml+xml',
  'application/x-ecmascript',
  'application/x-javascript',
  'image/svg+xml',
  'multipart/x-mixed-replace',
  'text/ecmascript',
  'text/html',
  'text/javascript',
  'text/javascript1.0',
  'text/javascript1.1',
  'text/javascript1.2',
  'text/javascript1.3',
  'text/javascript1.4',
  'text/javascript1.5',
  'text/jscript',
  'text/livescript',
  'text/xml',
  'text/x-ecmascript',
  'text/x-javascript',
]);

const PROXY_CONTENT_SECURITY_POLICY =
  "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

addEventListener('fetch', (event) => {
  event.respondWith(handleRequest(event.request));
});

async function handleRequest(request) {
  try {
    const url = new URL(request.url);

    // 如果訪問根目錄，返回HTML
    if (url.pathname === '/') {
      return new Response(getRootHtml(), {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
        },
      });
    }

    // 從請求路徑中提取目標 URL
    let actualUrlStr = decodeURIComponent(url.pathname.replace('/', ''));

    // 判斷用戶輸入的 URL 是否帶有協議
    actualUrlStr = ensureProtocol(actualUrlStr, url.protocol);

    // 保留查詢參數
    actualUrlStr += url.search;

    // 不將 Worker 來源的憑證轉發到不受信任的目標站點。
    const newHeaders = filterRequestHeaders(request.headers);

    // 創建一個新的請求以訪問目標 URL
    const modifiedRequest = new Request(actualUrlStr, {
      headers: newHeaders,
      method: request.method,
      body: request.body,
      credentials: 'omit',
      redirect: 'manual',
    });

    // 發起對目標 URL 的請求
    const response = await fetch(modifiedRequest);
    // 處理重定向
    if (
      [301, 302, 303, 307, 308].includes(response.status) &&
      response.headers.has('location')
    ) {
      return handleRedirect(response, actualUrlStr);
    }

    // HTML、JavaScript 與其他可執行文件不能在共用的 Worker 來源上呈現。
    if (isActiveContentType(response.headers.get('Content-Type'))) {
      await response.body?.cancel();
      const blockedResponse = jsonResponse(
        { error: 'Active content is not supported by this proxy' },
        415
      );
      setProxyResponseHeaders(blockedResponse.headers);
      return blockedResponse;
    }

    // 僅保留不會授予目標站點 Worker 來源權限的響應標頭。
    const modifiedResponse = new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: filterResponseHeaders(response.headers),
    });

    setProxyResponseHeaders(modifiedResponse.headers);

    return modifiedResponse;
  } catch (error) {
    // 如果請求目標地址時出現錯誤，返回帶有錯誤消息的響應和狀態碼 500（服務器錯誤）
    return jsonResponse(
      {
        error: error.message,
      },
      500
    );
  }
}

// 確保 URL 帶有協議
function ensureProtocol(url, defaultProtocol) {
  return url.startsWith('http://') || url.startsWith('https://')
    ? url
    : defaultProtocol + '//' + url;
}

// 處理重定向
function handleRedirect(response, actualUrlStr) {
  const headers = filterResponseHeaders(response.headers);
  const location = response.headers.get('location');
  if (location) {
    const resolvedLocation = new URL(location, actualUrlStr);
    headers.set(
      'Location',
      `/${encodeURIComponent(resolvedLocation.toString())}`
    );
  }
  setProxyResponseHeaders(headers);

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

// 辨識會被瀏覽器當作文件或工作程式執行的媒體類型。
function isActiveContentType(contentType) {
  const mediaType = contentType?.split(';', 1)[0].trim().toLowerCase();
  return Boolean(
    mediaType &&
      (ACTIVE_CONTENT_TYPES.has(mediaType) || mediaType.endsWith('+xml'))
  );
}

// 返回 JSON 格式的響應
function jsonResponse(data, status) {
  return new Response(JSON.stringify(data), {
    status: status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

// 過濾請求頭
function filterHeaders(headers, filterFunc) {
  return new Headers([...headers].filter(([name]) => filterFunc(name)));
}

// 過濾可能洩露 Worker 來源帳戶狀態的請求標頭。
function filterRequestHeaders(headers) {
  return filterHeaders(headers, (name) => {
    const normalizedName = name.toLowerCase();
    return (
      !normalizedName.startsWith('cf-') &&
      !BLOCKED_REQUEST_HEADERS.has(normalizedName)
    );
  });
}

// 移除可在 Worker 來源上建立持久狀態或覆寫安全策略的標頭。
function filterResponseHeaders(headers) {
  return filterHeaders(
    headers,
    (name) => !BLOCKED_RESPONSE_HEADERS.has(name.toLowerCase())
  );
}

// 設置禁用緩存的頭部
function setNoCacheHeaders(headers) {
  headers.set('Cache-Control', 'no-store');
}

// 設置 CORS 頭部
function setCorsHeaders(headers) {
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE');
  headers.set('Access-Control-Allow-Headers', '*');
}

// 對所有來自目標站點的響應強制使用代理自有的安全策略。
function setProxyResponseHeaders(headers) {
  setNoCacheHeaders(headers);
  setCorsHeaders(headers);
  headers.set('Content-Security-Policy', PROXY_CONTENT_SECURITY_POLICY);
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Content-Type-Options', 'nosniff');
}

// 返回根目錄的 HTML
function getRootHtml() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <link href="https://cdnjs.cloudflare.com/ajax/libs/materialize/1.0.0/css/materialize.min.css" rel="stylesheet">
  <title>Proxy Everything</title>
  <link rel="icon" type="image/png" href="https://img.icons8.com/color/1000/kawaii-bread-1.png">
  <meta name="Description" content="Proxy Everything with CF Workers.">
  <meta property="og:description" content="Proxy Everything with CF Workers.">
  <meta property="og:image" content="https://img.icons8.com/color/1000/kawaii-bread-1.png">
  <meta name="robots" content="index, follow">
  <meta http-equiv="Content-Language" content="zh-CN">
  <meta name="copyright" content="Copyright © ymyuuu">
  <meta name="author" content="ymyuuu">
  <link rel="apple-touch-icon-precomposed" sizes="120x120" href="https://img.icons8.com/color/1000/kawaii-bread-1.png">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <meta name="viewport" content="width=device-width, user-scalable=no, initial-scale=1.0, maximum-scale=1.0, minimum-scale=1.0, user-scalable=no">
  <style>
      body, html {
          height: 100%;
          margin: 0;
      }
      .background {
          background-image: url('https://imgapi.cn/bing.php');
          background-size: cover;
          background-position: center;
          height: 100%;
          display: flex;
          align-items: center;
          justify-content: center;
      }
      .card {
          background-color: rgba(255, 255, 255, 0.8);
          transition: background-color 0.3s ease, box-shadow 0.3s ease;
      }
      .card:hover {
          background-color: rgba(255, 255, 255, 1);
          box-shadow: 0px 8px 16px rgba(0, 0, 0, 0.3);
      }
      .input-field input[type=text] {
          color: #2c3e50;
      }
      .input-field input[type=text]:focus+label {
          color: #2c3e50 !important;
      }
      .input-field input[type=text]:focus {
          border-bottom: 1px solid #2c3e50 !important;
          box-shadow: 0 1px 0 0 #2c3e50 !important;
      }
  </style>
</head>
<body>
  <div class="background">
      <div class="container">
          <div class="row">
              <div class="col s12 m8 offset-m2 l6 offset-l3">
                  <div class="card">
                      <div class="card-content">
                          <span class="card-title center-align"><i class="material-icons left">link</i>Proxy Everything</span>
                          <form id="urlForm" onsubmit="redirectToProxy(event)">
                              <div class="input-field">
                                  <input type="text" id="targetUrl" placeholder="在此輸入目標地址" required>
                                  <label for="targetUrl">目標地址</label>
                              </div>
                              <button type="submit" class="btn waves-effect waves-light teal darken-2 full-width">跳轉</button>
                          </form>
                      </div>
                  </div>
              </div>
          </div>
      </div>
  </div>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/materialize/1.0.0/js/materialize.min.js"></script>
  <script>
      function redirectToProxy(event) {
          event.preventDefault();
          const targetUrl = document.getElementById('targetUrl').value.trim();
          const currentOrigin = window.location.origin;
          window.open(currentOrigin + '/' + encodeURIComponent(targetUrl), '_blank');
      }
  </script>
</body>
</html>`;
}
