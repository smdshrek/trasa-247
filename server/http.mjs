// Переходник між http-сервером Node і worker.js, написаним під Cloudflare.
import { createServer } from 'node:http';
import worker from './worker.js';

const BODY_LIMIT = 64 * 1024; // worker.js сам приймає не більше 20 тисяч символів
// POST /posts може нести фото. Із запасом понад межу worker.js, щоб завелике фото отримало від нього зрозумілу відповідь.
const POSTS_BODY_LIMIT = worker.postBody + BODY_LIMIT;

function send(outgoing, status, text) {
  outgoing.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  outgoing.end(text);
}

// publicUrl: адреса, за якою сервер видно ззовні. За нею worker.js складає адресу повернення
// з Google, тому її не можна брати із заголовків запиту (перед сервером стоїть проксі без TLS).
export function serve(env, publicUrl) {
  const base = publicUrl ? new URL(publicUrl).origin : null;
  const server = createServer(async (incoming, outgoing) => {
    try {
      if (!incoming.url.startsWith('/')) return send(outgoing, 400, 'Незрозумілий запит.');
      if (incoming.url === '/health') return send(outgoing, 200, 'ok');
      const chunks = [];
      let size = 0;
      const limit = incoming.method === 'POST' && incoming.url.split('?')[0] === '/posts' ? POSTS_BODY_LIMIT : BODY_LIMIT;
      // Відповідаємо, не читаючи тіла: Node сам його відкине, і клієнт отримає 413, а не обірване з'єднання.
      if (Number(incoming.headers['content-length']) > limit) return send(outgoing, 413, 'Забагато даних.');
      for await (const chunk of incoming) {
        size += chunk.length;
        if (size > limit) return send(outgoing, 413, 'Забагато даних.');
        chunks.push(chunk);
      }
      // Склеюємо рядки, а не new URL(шлях, основа): шлях «//чужий.сайт» не має міняти адресу.
      const request = new Request((base ?? `http://${incoming.headers.host}`) + incoming.url, {
        method: incoming.method,
        headers: incoming.headers,
        body: size && !['GET', 'HEAD'].includes(incoming.method) ? Buffer.concat(chunks) : undefined,
      });
      const response = await worker.fetch(request, env);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      // Адресу запиту не пишемо: у ній буває місце людини.
      console.error(error.message);
      if (!outgoing.headersSent) send(outgoing, 400, 'Незрозумілий запит.');
      else outgoing.end();
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  return server;
}
