import { createServer } from 'node:http';
import { AccessError } from './student-access.mjs';

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(data));
}

async function readBody(request) {
  let body = '';
  for await (const part of request) {
    body += part;
    if (Buffer.byteLength(body) > 65536) throw new AccessError(413, '請求過大。');
  }
  try {
    const result = JSON.parse(body || '{}');
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
    return result;
  } catch {
    throw new AccessError(400, '請檢查輸入資料。');
  }
}

export function createLookupServer({ api, allowedOrigins }) {
  let loginWindow = 0;
  let loginCount = 0;
  return createServer(async (request, response) => {
    try {
      const origin = request.headers.origin;
      if (origin && !allowedOrigins.has(origin)) throw new AccessError(403, '此網站無法使用個人查詢。');
      if (origin) {
        response.setHeader('Access-Control-Allow-Origin', origin);
        response.setHeader('Vary', 'Origin');
        response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
        response.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      }
      const path = request.url?.match(/^\/student\/([a-z]+)$/);
      if (!path) throw new AccessError(404, '找不到查詢功能。');
      if (request.method === 'OPTIONS') return response.writeHead(204).end();
      if (request.method !== 'POST') throw new AccessError(405, '請求方式不支援。');
      if (path[1] === 'login') {
        const now = Date.now();
        if (now >= loginWindow) {
          loginWindow = now + 60_000;
          loginCount = 0;
        }
        if (++loginCount > 300) throw new AccessError(429, '查詢忙碌，請稍後再試。');
      }
      const token = request.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
      if ((request.headers['content-type'] || '').split(';')[0].trim() !== 'application/json') {
        throw new AccessError(415, '請使用 JSON 送出資料。');
      }
      const body = await readBody(request);
      json(response, 200, await api(path[1], body, token));
    } catch (error) {
      if (error instanceof AccessError) return json(response, error.status, { error: error.message });
      console.error('Student lookup failed:', error.code || error.name);
      json(response, 500, { error: '暫時無法處理查詢，請稍後再試。' });
    }
  });
}
