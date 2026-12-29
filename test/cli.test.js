import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { recipe, serve, tempDir } from './helpers.js';

const BIN = fileURLToPath(new URL('../bin/blocksmith.js', import.meta.url));

function setup(t, env = {}) {
  const cwd = tempDir(t);
  const home = path.join(cwd, 'home');
  const run = (...args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [BIN, ...args], {
        cwd,
        env: { ...process.env, ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_CONFIG_DIR: home, BLOCKSMITH_HOME: home, CONTEXT7_API_URL: 'http://127.0.0.1:1', ...env },
      });
      let output = '';
      child.stdout.on('data', (data) => (output += data));
      child.stderr.on('data', (data) => (output += data));
      child.stdin.end();
      child.on('close', (code) => resolve({ code, output }));
    });
  return { cwd, home, run };
}

test('a stack folder can be added, used, and removed', async (t) => {
  const { cwd, home, run } = setup(t);
  const source = path.join(cwd, 'mine');
  fs.mkdirSync(path.join(source, 'template', 'src'), { recursive: true });
  const stack = recipe({
    id: 'mine',
    steps: [{ type: 'copy', from: 'template' }],
    commands: [{ run: 'node src/main.js', description: 'Start the app' }],
    glossary: [{ term: 'Widget', definition: 'A thing.' }],
  });
  fs.writeFileSync(path.join(source, 'stack.json'), JSON.stringify(stack));
  fs.writeFileSync(path.join(source, 'template', '_gitignore'), 'dist\n');
  fs.writeFileSync(path.join(source, 'template', 'README.md'), 'template readme\n');
  fs.writeFileSync(path.join(source, 'template', 'src', 'main.js'), "console.log('{{name}}');\n");

  assert.equal((await run('stack', 'add', 'mine')).code, 0);
  assert.ok(fs.existsSync(path.join(home, 'stacks', 'mine', 'template', 'src', 'main.js')));
  assert.match((await run('list')).output, /mine .*\(yours\)/);

  const made = await run('new', 'shop', '--stack', 'mine', '--yes', '--no-git');
  assert.equal(made.code, 0, made.output);
  const read = (file) => fs.readFileSync(path.join(cwd, 'shop', file), 'utf8');
  assert.equal(read('src/main.js'), "console.log('shop');\n");
  assert.equal(read('.gitignore'), 'dist\n');
  assert.match(read('README.md'), /^# shop\n[\s\S]*- `node src\/main.js`: Start the app/);
  assert.match(read('GLOSSARY.md'), /- \*\*Widget\*\*: A thing\./);

  const again = await run('new', 'shop', '--stack', 'mine', '--yes');
  assert.equal(again.code, 1);
  assert.match(again.output, /already exists and is not empty/);
  assert.equal((await run('stack', 'remove', 'mine')).code, 0);
  assert.equal((await run('stack', 'show', 'mine')).code, 1);
});

test('--save-as keeps a stack for next time, template files included', async (t) => {
  const { cwd, home, run } = setup(t);
  fs.writeFileSync(path.join(cwd, 'demo.json'), JSON.stringify(recipe()));
  const flags = ['--yes', '--no-git', '--no-install', '--no-docs'];
  assert.equal((await run('new', 'a', '--stack', './demo.json', '--save-as', 'plain', ...flags)).code, 0);
  assert.equal((await run('new', 'b', '--stack', 'plain', ...flags)).code, 0);
  assert.equal((await run('new', 'c', '--stack', 'express', '--save-as', 'my-api', ...flags)).code, 0);
  assert.ok(fs.existsSync(path.join(home, 'stacks', 'my-api', 'template', '_gitignore')));
  assert.equal((await run('new', 'd', '--stack', 'my-api', '--save-as', 'my-api', ...flags)).code, 0);
  assert.ok(fs.existsSync(path.join(cwd, 'd', 'src', 'app.ts')));
  assert.equal((await run('new', 'e', '--stack', 'plain', '--save-as', '../x', ...flags)).code, 1);
  assert.ok(!fs.existsSync(path.join(cwd, 'e')));
});

test('the starter stack file is valid', async (t) => {
  const { run } = setup(t);
  assert.equal((await run('stack', 'init', 'fresh')).code, 0);
  assert.equal((await run('stack', 'add', 'fresh.json')).code, 0);
  assert.equal(JSON.parse((await run('stack', 'show', 'fresh')).output).id, 'fresh');
});

test('nothing runs without approval', async (t) => {
  const { cwd, run } = setup(t);
  fs.writeFileSync(path.join(cwd, 'demo.json'), JSON.stringify(recipe()));
  const result = await run('new', 'app', '--stack', './demo.json');
  assert.equal(result.code, 1);
  assert.match(result.output, /Add --yes/);
  assert.ok(!fs.existsSync(path.join(cwd, 'app')));
  assert.equal((await run('new', 'app', '--stack', './demo.json', '--dry-run')).code, 0);
  assert.ok(!fs.existsSync(path.join(cwd, 'app')));
});

test('an unknown stack comes from the docs and needs --trust, not just --yes', async (t) => {
  const api = await serve(t, (request, response) => {
    const library = { id: '/acme/acme', title: 'Acme', description: 'Acme framework', state: 'finalized' };
    const snippet = { codeTitle: 'Create', codeId: 'https://acme.dev', codeList: [{ language: 'bash', code: 'npm create acme@latest my-app' }] };
    response.end(JSON.stringify(request.url.includes('/libs/search') ? { results: [library] } : { libraryId: library.id, codeSnippets: [snippet] }));
  });
  const { cwd, run } = setup(t, { CONTEXT7_API_URL: api });
  const result = await run('new', 'app', '--stack', 'acme', '--yes');
  assert.equal(result.code, 1);
  assert.match(result.output, /No Claude credentials found/);
  assert.match(result.output, /run {3}npm create acme@latest app/);
  assert.match(result.output, /add --trust/);
  assert.ok(!fs.existsSync(path.join(cwd, 'app')));
});

test('bad input gets a message, not a stack trace', async (t) => {
  const { run } = setup(t);
  const cases = [
    [['new', '../evil', '--stack', 'react', '--yes'], /not a usable project name/],
    [['new', 'app', '--yes'], /Choose a stack/],
    [['new', 'app', '--stack', 'react', '--pm', 'pip'], /--pm must be one of/],
    [['new', 'app', '--nonsense'], /nonsense/],
    [['frobnicate'], /Unknown command/],
    [['stack', 'remove', '../..'], /stack id/],
    [['docs', 'react'], /cannot be reached/],
  ];
  const results = await Promise.all(cases.map(([args]) => run(...args)));
  for (const [index, { code, output }] of results.entries()) {
    assert.equal(code, 1, output);
    assert.match(output, cases[index][1]);
    assert.doesNotMatch(output, /\n\s+at /);
  }
});
