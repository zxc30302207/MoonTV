/* eslint-disable */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { MessageChannel, MessagePort } = require('node:worker_threads');
Object.assign(globalThis, { MessageChannel, MessagePort });
const { Headers, Request, Response } = require('undici');

const workerSource = fs.readFileSync(
  path.join(__dirname, 'proxy.worker.js'),
  'utf8'
);

function loadWorker(fetchImplementation) {
  let fetchListener;
  const fetchMock = jest.fn(fetchImplementation);
  const context = vm.createContext({
    addEventListener: (type, listener) => {
      if (type === 'fetch') fetchListener = listener;
    },
    fetch: fetchMock,
    Headers,
    Request,
    Response,
    URL,
  });
  vm.runInContext(workerSource, context, { filename: 'proxy.worker.js' });

  return {
    fetchMock,
    async dispatch(request) {
      let responsePromise;
      fetchListener({
        request,
        respondWith(response) {
          responsePromise = Promise.resolve(response);
        },
      });
      return responsePromise;
    },
  };
}

function proxyRequest(target, headers) {
  return new Request(
    `https://proxy.example/${encodeURIComponent(target)}`,
    { headers }
  );
}

describe('standalone proxy worker origin isolation', () => {
  it.each([
    'TEXT/HTML; charset=utf-8',
    'application/xhtml+xml',
    'image/svg+xml',
    'application/javascript',
    'text/javascript; charset=utf-8',
    'text/xml',
    'application/example+xml',
  ])('rejects browser-executable content type %s', async (contentType) => {
    const worker = loadWorker(async () =>
      new Response('active document bytes', {
        headers: { 'Content-Type': contentType },
      })
    );

    const response = await worker.dispatch(
      proxyRequest('https://target.example/document')
    );

    expect(response.status).toBe(415);
    expect(response.headers.get('Content-Type')).toContain('application/json');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(await response.text()).not.toContain('active document bytes');
  });

  it('rejects an active redirect body when no location is supplied', async () => {
    const worker = loadWorker(async () =>
      new Response('active redirect bytes', {
        status: 302,
        headers: { 'Content-Type': 'text/html' },
      })
    );

    const response = await worker.dispatch(
      proxyRequest('https://target.example/redirect')
    );

    expect(response.status).toBe(415);
    expect(await response.text()).not.toContain('active redirect bytes');
  });

  it('strips credentials and origin-persistent headers while streaming inert content', async () => {
    let outboundRequest;
    const worker = loadWorker(async (request) => {
      outboundRequest = request;
      return new Response('media bytes', {
        status: 206,
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Range': 'bytes 0-10/100',
          'Service-Worker-Allowed': '/',
          'Set-Cookie': 'session=target',
          'Clear-Site-Data': '"cookies"',
          'Content-Security-Policy': "default-src * 'unsafe-inline'",
          'X-Upstream-Metadata': 'preserved',
        },
      });
    });

    const response = await worker.dispatch(
      proxyRequest('https://target.example/media', {
        Authorization: 'Bearer worker-origin-token',
        Cookie: 'worker-origin-session=value',
        'Proxy-Authorization': 'Basic worker-origin-token',
        'X-Client-Metadata': 'preserved',
      })
    );

    expect(outboundRequest.headers.get('Authorization')).toBeNull();
    expect(outboundRequest.headers.get('Cookie')).toBeNull();
    expect(outboundRequest.headers.get('Proxy-Authorization')).toBeNull();
    expect(outboundRequest.credentials).toBe('omit');
    expect(outboundRequest.headers.get('X-Client-Metadata')).toBe('preserved');
    expect(response.status).toBe(206);
    expect(response.headers.get('Content-Type')).toBe('video/mp4');
    expect(response.headers.get('Content-Range')).toBe('bytes 0-10/100');
    expect(response.headers.get('X-Upstream-Metadata')).toBe('preserved');
    expect(response.headers.get('Service-Worker-Allowed')).toBeNull();
    expect(response.headers.get('Set-Cookie')).toBeNull();
    expect(response.headers.get('Clear-Site-Data')).toBeNull();
    expect(response.headers.get('Content-Security-Policy')).toBe(
      "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    );
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.text()).toBe('media bytes');
  });

  it('keeps redirects inside the proxy without retaining upstream state', async () => {
    const worker = loadWorker(async () =>
      new Response('redirecting', {
        status: 302,
        headers: {
          Location: '/next',
          'Set-Cookie': 'session=target',
          'Service-Worker-Allowed': '/',
        },
      })
    );

    const response = await worker.dispatch(
      proxyRequest('https://target.example/start')
    );

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(
      `/${encodeURIComponent('https://target.example/next')}`
    );
    expect(response.headers.get('Set-Cookie')).toBeNull();
    expect(response.headers.get('Service-Worker-Allowed')).toBeNull();
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('continues serving the trusted root proxy form', async () => {
    const worker = loadWorker(async () => {
      throw new Error('Root request must not fetch an upstream target');
    });

    const response = await worker.dispatch(
      new Request('https://proxy.example/')
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe(
      'text/html; charset=utf-8'
    );
    expect(await response.text()).toContain('Proxy Everything');
    expect(worker.fetchMock).not.toHaveBeenCalled();
  });
});
