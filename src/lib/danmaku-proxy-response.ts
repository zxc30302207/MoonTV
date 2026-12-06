import { NextResponse } from 'next/server';

import { readBoundedText } from './bounded-response';

export type DanmakuResponseFormat = 'json' | 'xml';

const MAX_DANMAKU_RESPONSE_BYTES = 16 * 1024 * 1024;
const DANMAKU_RESPONSE_TIMEOUT_MS = 10000;
const XML_METADATA_ELEMENTS = new Set([
  'chatserver',
  'chatid',
  'mission',
  'maxlimit',
  'state',
  'real_name',
  'source',
]);

export async function createDanmakuProxyResponse(
  response: Response,
  format: DanmakuResponseFormat
): Promise<NextResponse> {
  const body = await readBoundedText(
    response,
    MAX_DANMAKU_RESPONSE_BYTES,
    DANMAKU_RESPONSE_TIMEOUT_MS
  );
  const serialized =
    format === 'json' ? serializeJson(body) : serializeDanmakuXml(body);

  return new NextResponse(serialized, {
    status: response.status,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Disposition': 'attachment',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Content-Type':
        format === 'json'
          ? 'application/json; charset=utf-8'
          : 'application/xml; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function serializeJson(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body) as unknown);
  } catch {
    throw new Error('上游回應不是合法 JSON');
  }
}

function serializeDanmakuXml(body: string): string {
  let source = body.replace(/^\uFEFF/, '').trim();
  const declaration = source.match(
    /^<\?xml\s+version=(?:"1\.0"|'1\.0')(?:\s+encoding=(?:"UTF-8"|'UTF-8'))?\s*\?>/i
  );
  if (declaration) {
    source = source.slice(declaration[0].length).trim();
  }

  const document = source.match(/^<i\s*>([\s\S]*)<\/i\s*>$/);
  if (!document) {
    throw new Error('上游回應不是合法彈幕 XML');
  }

  let remaining = document[1];
  const elements: string[] = [];
  while (remaining) {
    const whitespace = remaining.match(/^\s+/);
    if (whitespace) {
      remaining = remaining.slice(whitespace[0].length);
      continue;
    }

    const comment = remaining.match(
      /^<d\s+p\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)')\s*>([^<]*)<\/d\s*>/
    );
    if (comment) {
      const parameters = decodeXmlEntities(comment[1] ?? comment[2] ?? '');
      const text = decodeXmlEntities(comment[3]);
      elements.push(
        `<d p="${escapeXml(parameters)}">${escapeXml(text)}</d>`
      );
      remaining = remaining.slice(comment[0].length);
      continue;
    }

    const metadata = remaining.match(
      /^<([a-z_]+)\s*>([^<]*)<\/\1\s*>/
    );
    if (metadata && XML_METADATA_ELEMENTS.has(metadata[1])) {
      elements.push(
        `<${metadata[1]}>${escapeXml(
          decodeXmlEntities(metadata[2])
        )}</${metadata[1]}>`
      );
      remaining = remaining.slice(metadata[0].length);
      continue;
    }

    throw new Error('上游回應不是合法彈幕 XML');
  }

  return `<?xml version="1.0" encoding="UTF-8"?><i>${elements.join(
    ''
  )}</i>`;
}

function decodeXmlEntities(value: string): string {
  if (/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(value)) {
    throw new Error('上游回應包含不合法 XML 實體');
  }

  const decoded = value.replace(
    /&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g,
    (_, entity: string) => {
      switch (entity) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        default: {
          const codePoint = entity.startsWith('#x')
            ? Number.parseInt(entity.slice(2), 16)
            : Number.parseInt(entity.slice(1), 10);
          if (!isXmlCodePoint(codePoint)) {
            throw new Error('上游回應包含不合法 XML 字元');
          }
          return String.fromCodePoint(codePoint);
        }
      }
    }
  );

  for (const character of decoded) {
    if (!isXmlCodePoint(character.codePointAt(0) as number)) {
      throw new Error('上游回應包含不合法 XML 字元');
    }
  }
  return decoded;
}

function isXmlCodePoint(codePoint: number): boolean {
  return (
    codePoint === 0x09 ||
    codePoint === 0x0a ||
    codePoint === 0x0d ||
    (codePoint >= 0x20 && codePoint <= 0xd7ff) ||
    (codePoint >= 0xe000 && codePoint <= 0xfffd) ||
    (codePoint >= 0x10000 && codePoint <= 0x10ffff)
  );
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}
