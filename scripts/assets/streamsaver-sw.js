// Service Worker for streaming download
// Based on https://github.com/jimmywarting/StreamSaver.js

const BRIDGE_PATH = '/mitm.html';
const DOWNLOAD_PATH_PREFIX = '/__stream_saver_download__/';
const CAPABILITY_PATTERN = /^[a-f0-9]{32}$/;
const ENCODED_FILENAME_PATTERN =
  /^(?:[A-Za-z0-9!._~-]|%[0-9A-Fa-f]{2})+$/;
const urlDataMap = new Map();

function isTrustedBridgeClient(client) {
  if (!client || typeof client.url !== 'string') return false;

  try {
    const clientUrl = new URL(client.url);
    return (
      clientUrl.origin === self.location.origin &&
      clientUrl.pathname === BRIDGE_PATH
    );
  } catch {
    return false;
  }
}

function isDownloadRequest(data, port) {
  if (!data || typeof data !== 'object' || !port) return false;

  const keys = Object.keys(data);
  return (
    keys.length === 3 &&
    keys.every((key) =>
      ['capability', 'filename', 'transferringReadable'].includes(key)
    ) &&
    typeof data.capability === 'string' &&
    CAPABILITY_PATTERN.test(data.capability) &&
    typeof data.filename === 'string' &&
    ENCODED_FILENAME_PATTERN.test(data.filename) &&
    typeof data.transferringReadable === 'boolean'
  );
}

function createTransferredStream(port) {
  return new Promise((resolve, reject) => {
    port.onmessage = (event) => {
      port.onmessage = null;
      const stream = event.data?.readableStream;
      if (stream instanceof ReadableStream) {
        resolve(stream);
      } else {
        reject(new TypeError('Invalid transferred stream'));
      }
    };
  });
}

function createResponseHeaders(filename) {
  return new Headers({
    'Cache-Control': 'no-store',
    'Content-Disposition': "attachment; filename*=UTF-8''" + filename,
    'Content-Type': 'application/octet-stream; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'",
    'X-Content-Security-Policy': "default-src 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-WebKit-CSP': "default-src 'none'",
    'X-XSS-Protection': '1; mode=block',
  });
}

function createStream(port) {
  return new ReadableStream({
    start(controller) {
      port.onmessage = ({ data }) => {
        if (data === 'end') {
          return controller.close();
        }
        if (data === 'abort') {
          controller.error('Aborted the download');
          return;
        }
        controller.enqueue(data);
      };
    },
    cancel(reason) {
      console.log('user aborted', reason);
      port.postMessage({ abort: true });
    },
  });
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.onmessage = (event) => {
  const data = event.data;

  if (data === 'ping') {
    return;
  }

  const port = event.ports[0];
  if (!isTrustedBridgeClient(event.source) || !isDownloadRequest(data, port)) {
    return;
  }

  const downloadUrl = new URL(
    DOWNLOAD_PATH_PREFIX + data.capability,
    self.registration.scope
  ).href;
  if (urlDataMap.has(downloadUrl)) return;

  const metadata = {
    filename: data.filename,
    port,
    sourceClientId: event.source.id,
    stream: data.transferringReadable
      ? createTransferredStream(port)
      : Promise.resolve(createStream(port)),
  };

  urlDataMap.set(downloadUrl, metadata);
  port.postMessage({ download: downloadUrl });
};

self.onfetch = (event) => {
  const url = event.request.url;
  const metadata = urlDataMap.get(url);

  if (!metadata) return;

  urlDataMap.delete(url);

  event.respondWith(
    (async () => {
      const sourceClient = await self.clients.get(metadata.sourceClientId);
      if (
        !isTrustedBridgeClient(sourceClient) ||
        event.request.method !== 'GET' ||
        event.request.mode !== 'navigate'
      ) {
        metadata.port.postMessage({ abort: true });
        return new Response(null, { status: 403 });
      }

      try {
        const stream = await metadata.stream;
        const responseHeaders = createResponseHeaders(metadata.filename);
        metadata.port.postMessage({ debug: 'Download started' });
        return new Response(stream, { headers: responseHeaders });
      } catch {
        metadata.port.postMessage({ abort: true });
        return new Response(null, { status: 400 });
      }
    })()
  );
};
