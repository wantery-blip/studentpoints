import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

export function createClassroomServer(readStandings, readPage = () => readFile(new URL('./classroom.html', import.meta.url))) {
  return createServer(async (request, response) => {
    const host = request.headers.host || '';
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'");
    if (!/^127\.0\.0\.1:\d+$/.test(host) || request.headers['sec-fetch-site'] === 'cross-site') {
      return response.writeHead(403).end();
    }
    if (request.method !== 'GET') return response.writeHead(405).end();
    try {
      if (request.url === '/') {
        const html = await readPage();
        return response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
      }
      if (request.url === '/rankings') {
        const rows = (await readStandings()).map(({ rank, performanceTotal }) => ({ rank, points: performanceTotal }));
        return response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(rows));
      }
      response.writeHead(404).end();
    } catch {
      response.writeHead(503).end();
    }
  });
}
