import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blocksmith test '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

export async function serve(t, handler) {
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    handler(request, response, body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

export const recipe = (extra = {}) => ({
  id: 'demo',
  name: 'Demo',
  description: 'A demo project',
  steps: [{ type: 'write', path: 'hello.txt', content: 'Hello {{name}}, {{ untouched }}\n' }],
  ...extra,
});
