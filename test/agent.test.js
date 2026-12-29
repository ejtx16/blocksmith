import assert from 'node:assert/strict';
import { test } from 'node:test';
import Anthropic from '@anthropic-ai/sdk';
import { NoCredentials, designRecipe, findProblem } from '../src/agent.js';
import { recipe, serve } from './helpers.js';

const context7 = {
  search: async () => [{ id: '/a/b', title: 'B', description: 'd', versions: [] }],
  docs: async (libraryId) => ({ libraryId, snippets: [{ title: 'Create', description: '', source: 'https://x', blocks: [{ language: 'bash', code: 'npm create b' }] }] }),
};

/** A stand-in for the Claude API that replays one streamed turn per request. */
async function fakeClaude(t, turns) {
  const requests = [];
  const baseURL = await serve(t, (request, response, body) => {
    requests.push({ headers: request.headers, body: JSON.parse(body) });
    const turn = turns[requests.length - 1];
    if (turn.status) return response.writeHead(turn.status, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'x', message: 'nope' } }));
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (data) => response.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
    send({ type: 'message_start', message: { id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    turn.forEach((block, index) => {
      if (block.text) {
        send({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
        send({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: block.text } });
      } else {
        send({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: `tu_${requests.length}_${index}`, name: block.name, input: {} } });
        send({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
      }
      send({ type: 'content_block_stop', index });
    });
    send({ type: 'message_delta', delta: { stop_reason: turn.some((b) => b.name) ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 5 } });
    send({ type: 'message_stop' });
    response.end();
  });
  return { requests, client: new Anthropic({ apiKey: 'test', baseURL, maxRetries: 0 }) };
}

const design = (client) => designRecipe({ request: 'Build b', name: 'app', pm: 'npm', context7, client });

test('the agent reads docs, fixes a rejected recipe and returns the good one', async (t) => {
  const good = recipe({ steps: [{ type: 'create', pkg: 'b@latest', args: ['{{name}}'] }, { type: 'install' }] });
  const { client, requests } = await fakeClaude(t, [
    [{ name: 'search_library', input: { name: 'b', query: 'create' } }],
    [{ name: 'get_docs', input: { libraryId: '/a/b', query: 'create a project' } }],
    [{ name: 'submit_recipe', input: recipe({ steps: [{ type: 'run', cmd: 'curl', args: ['x'] }] }) }],
    [{ name: 'submit_recipe', input: { id: 'half' } }],
    [{ name: 'submit_recipe', input: good }],
    [{ text: 'Done.' }],
  ]);
  const { recipe: result, consulted } = await design(client);
  assert.equal(result.steps[0].pkg, 'b@latest');
  assert.deepEqual(result.docs, { library: '/a/b', query: 'create a project', expect: [] });
  assert.deepEqual(consulted, ['/a/b']);

  assert.equal(requests.length, 6);
  assert.equal(requests[0].body.model, 'claude-opus-5-6');
  assert.equal(requests[0].body.fallbacks, 'default');
  assert.equal(requests[0].body.thread, undefined);
  assert.match(requests[0].headers['anthropic-beta'], /server-side-fallback-2026-07-01/);
  const reply = (index) => JSON.stringify(requests[index].body.messages.at(-1).content);
  assert.match(reply(2), /npm create b/);
  assert.match(reply(3), /curl.*not an allowed command/);
  assert.match(reply(4), /is_error":true/);
});

test('stopping without a recipe is an error', async (t) => {
  const { client } = await fakeClaude(t, [[{ text: 'I would rather not.' }]]);
  await assert.rejects(design(client), /without a finished recipe \(end_turn\)/);
});

test('a rejected key falls back to docs mode', async (t) => {
  const { client } = await fakeClaude(t, [{ status: 401 }]);
  await assert.rejects(design(client), (error) => error instanceof NoCredentials);
});

test('generated recipes cannot write outside the project', () => {
  for (const path of ['../x', 'a/../../x', '/etc/x', 'C:\\x', '\\x']) {
    assert.match(findProblem(recipe({ steps: [{ type: 'write', path, content: '' }] })), /relative path/, path);
  }
  assert.equal(findProblem(recipe()), undefined);
});
