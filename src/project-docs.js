import fs from 'node:fs';
import path from 'node:path';
import { setupCommands } from './engine.js';
import { fetchPackage } from './npm-registry.js';
import { fill } from './recipe.js';

/* Writes README.md and GLOSSARY.md from what is really in the new project. */

const HIDDEN = new Set(['node_modules', '.git', '.venv', '__pycache__', 'target', 'dist', '.next', '.nuxt', '.svelte-kit', '.angular', '.astro', '.output', '.DS_Store']);

const FILE_NOTES = {
  '.env.example': 'Example environment variables. Copy it to `.env` and fill it in',
  '.gitignore': 'Files that Git leaves out',
  '.vscode': 'Suggested VS Code settings and extensions',
  'AGENTS.md': 'Instructions for AI coding agents',
  'CLAUDE.md': 'Instructions for Claude Code',
  'Cargo.toml': 'Rust package settings and dependencies',
  'GLOSSARY.md': 'Terms used in this project',
  'README.md': 'This overview',
  'angular.json': 'Angular workspace and build settings',
  app: 'Application code: pages, layouts and routes',
  'astro.config.mjs': 'Astro settings',
  components: 'Reusable interface parts',
  docs: 'Documentation',
  'docs/scaffold-readme.md': 'README that the official scaffolder wrote',
  'eslint.config.js': 'Lint rules',
  'eslint.config.mjs': 'Lint rules',
  'go.mod': 'Go module name and dependencies',
  'index.html': 'HTML page that loads the app',
  'manage.py': 'Django command-line entry point',
  'nest-cli.json': 'Nest CLI settings',
  'next.config.ts': 'Next.js settings',
  'nuxt.config.ts': 'Nuxt settings',
  'package-lock.json': 'Exact installed versions (npm). Commit it',
  'package.json': 'Project details, scripts and dependencies',
  'pnpm-lock.yaml': 'Exact installed versions (pnpm). Commit it',
  'postcss.config.mjs': 'CSS processing settings',
  public: 'Static files, served as they are',
  'requirements.txt': 'Python dependencies',
  src: 'Source code',
  static: 'Static files, served as they are',
  'svelte.config.js': 'Svelte settings',
  test: 'Automated tests',
  tests: 'Automated tests',
  'tsconfig.json': 'TypeScript settings',
  'tsconfig.app.json': 'TypeScript settings for the app code',
  'tsconfig.node.json': 'TypeScript settings for the config files',
  'tsconfig.spec.json': 'TypeScript settings for the tests',
  'vite.config.js': 'Vite settings',
  'vite.config.ts': 'Vite settings',
  'yarn.lock': 'Exact installed versions (Yarn). Commit it',
};

const SCRIPT_NOTES = {
  build: 'Make the production build',
  check: 'Check types and code',
  dev: 'Start the development server',
  format: 'Format the code',
  generate: 'Generate a static site',
  lint: 'Check the code for problems',
  preview: 'Serve the production build locally',
  start: 'Start the app',
  test: 'Run the tests',
  'test:unit': 'Run the unit tests',
  'type-check': 'Check the types',
  watch: 'Rebuild when a file changes',
};

const COMMON_TERMS = [
  ['Scaffold', 'the first set of files and settings, generated so that you can start on features right away'],
  ['Boilerplate', 'standard code that nearly every project of this kind needs'],
  ['Context7', 'the documentation service that blocksmith asks for current setup instructions'],
];

const NODE_TERMS = [
  ['Package manager', 'the tool that installs libraries and runs scripts: npm, pnpm, Yarn or Bun'],
  ['Script', 'a named command in `package.json`'],
  ['Dependency', 'a library that the app needs when it runs'],
  ['Dev dependency', 'a library needed only while developing, such as a compiler or test runner'],
  ['Lockfile', 'a record of the exact installed versions, so every machine gets the same ones'],
];

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};
const bullets = (items) => items.map((item) => `- ${item}`).join('\n');
const oneLine = (text) => text.replace(/\s+/g, ' ').trim();
const section = (title, items) => (items.length ? `## ${title}\n\n${bullets(items)}\n` : undefined);

/** Read the facts from disk that both documents need. */
export async function inspectProject(plan) {
  const { projectDir, recipe, pm, name } = plan;
  const manifest = readJson(path.join(projectDir, 'package.json'));
  const vars = { name, pm, venvPython: process.platform === 'win32' ? '.venv\\Scripts\\python' : '.venv/bin/python' };

  const scripts = Object.entries(manifest?.scripts ?? {})
    .filter(([script]) => !/^(pre|post)(install|build|test|start)$/.test(script) && script !== 'prepare')
    .map(([script, body]) => ({ run: `${pm} run ${script}`, description: SCRIPT_NOTES[script] ?? `Runs \`${body}\`` }));
  const commands = [...recipe.commands.map((c) => ({ ...c, run: fill(c.run, vars) })), ...scripts];

  const describe = async ([pkg, range], dev) => {
    const local = readJson(path.join(projectDir, 'node_modules', pkg, 'package.json'));
    const description = local?.description ?? (local ? undefined : (await fetchPackage(pkg, { full: true }))?.description);
    return { name: pkg, version: local?.version ?? range, dev, description, node: local?.engines?.node };
  };
  const dependencies = await Promise.all([
    ...Object.entries(manifest?.dependencies ?? {}).map((entry) => describe(entry, false)),
    ...Object.entries(manifest?.devDependencies ?? {}).map((entry) => describe(entry, true)),
  ]);
  return { commands, dependencies, isNode: Boolean(manifest) };
}

export function listFiles(projectDir) {
  const describe = (relative, isDir) => {
    const base = path.posix.basename(relative);
    return { path: isDir ? `${relative}/` : relative, note: FILE_NOTES[relative] ?? FILE_NOTES[base] };
  };
  const read = (relative) =>
    fs
      .readdirSync(path.join(projectDir, relative), { withFileTypes: true })
      .filter((entry) => !HIDDEN.has(entry.name))
      .sort((a, b) => b.isDirectory() - a.isDirectory() || a.name.localeCompare(b.name));
  return read('.').map((entry) => ({
    ...describe(entry.name, entry.isDirectory()),
    children: entry.isDirectory() ? read(entry.name).map((child) => describe(`${entry.name}/${child.name}`, child.isDirectory())) : [],
  }));
}

export function renderReadme(plan, facts, files, docs) {
  const { recipe, name, pm } = plan;
  const setup = setupCommands(plan, { isNode: facts.isNode, fresh: true }).map((text) => `Install what it needs: \`${text}\``);
  const start = facts.commands.find((c) => /\b(dev|start|start:dev|serve|runserver|run)\b/.test(c.run) && !/install/.test(c.run));
  const structure = files.flatMap((file) => [
    `- \`${file.path}\`${file.note ? `: ${file.note}` : ''}`,
    ...file.children.slice(0, 12).map((child) => `  - \`${child.path}\`${child.note ? `: ${child.note}` : ''}`),
    ...(file.children.length > 12 ? [`  - and ${file.children.length - 12} more`] : []),
  ]);
  const sources = [...new Map((docs?.snippets ?? []).filter((s) => /^https?:/.test(s.source)).map((s) => [s.source, s.title])).entries()].slice(0, 5);

  return [
    `# ${name}\n`,
    `${oneLine(recipe.description)}\n`,
    section('Overview', [
      `**Stack:** ${recipe.name}`,
      ...(recipe.requires.length || facts.isNode ? [`**Requires:** ${[...new Set([...(facts.isNode ? ['Node.js', pm] : []), ...recipe.requires.filter((tool) => tool !== 'node')])].join(', ')}`] : []),
      '**Terms:** see [GLOSSARY.md](GLOSSARY.md)',
    ]),
    section('Get started', [
      `Open the project folder: \`cd ${name}\``,
      ...setup,
      ...(start ? [`${start.description}: \`${start.run}\``] : []),
      // The path differs per system, and a README is read on both.
      ...(facts.commands.some((c) => c.run.includes('.venv')) ? ['Python path: `.venv\\Scripts\\python` on Windows, `.venv/bin/python` on macOS and Linux'] : []),
    ]),
    section('Commands', facts.commands.map((c) => `\`${c.run}\`: ${c.description}`)),
    `## Project structure\n\n${structure.join('\n')}\n`,
    section('Main dependencies', facts.dependencies.filter((d) => !d.dev).map((d) => `\`${d.name}\` ${d.version}`)),
    section('Documentation', [
      ...(docs ? [`Context7 library: [${docs.libraryId}](https://context7.com${docs.libraryId})`] : []),
      ...sources.map(([url, title]) => `[${oneLine(title).replace(/[[\]]/g, '')}](${url})`),
    ]),
    section('How this project was made', [
      'Generated by blocksmith',
      ...plan.actions.filter((a) => a.kind === 'command').map((a) => `${a.skipped ? 'Skipped' : 'Ran'} \`${relativeCommand(a.argv, plan)}\``),
      ...(plan.actions.some((a) => a.kind === 'file') ? [`${plan.actions.filter((a) => a.kind === 'file').length} files written from the stack's own templates`] : []),
    ]),
  ]
    .filter(Boolean)
    .join('\n');
}

export function renderGlossary(plan, facts, files) {
  const { recipe, name } = plan;
  const entry = (term, definition) => `**${term}**: ${oneLine(definition)}`;
  const flat = files.flatMap((file) => [file, ...file.children]).filter((file) => file.note);
  const deps = (dev) => facts.dependencies.filter((d) => d.dev === dev).map((d) => entry(d.name, d.description || `npm package, described at https://www.npmjs.com/package/${d.name}`));
  return [
    `# Glossary\n`,
    `Terms used in ${name}, a ${recipe.name} project.\n`,
    section(recipe.name, recipe.glossary.map((g) => entry(g.term, g.definition))),
    section('Dependencies', deps(false)),
    section('Dev dependencies', deps(true)),
    section('Files and folders', flat.map((file) => `\`${file.path}\`: ${file.note}`)),
    section('General terms', [...(facts.isNode ? NODE_TERMS : []), ...COMMON_TERMS].map(([term, definition]) => entry(term, definition[0].toUpperCase() + definition.slice(1)))),
  ]
    .filter(Boolean)
    .join('\n');
}

/** Show commands as someone inside the project would type them, without this machine's paths. */
function relativeCommand(argv, plan) {
  return argv.map((arg) => arg.replace(plan.projectDir + path.sep, '')).join(' ');
}

export async function writeProjectDocs(plan, docs) {
  const { projectDir } = plan;
  const readme = path.join(projectDir, 'README.md');
  if (fs.existsSync(readme) && !plan.actions.some((a) => a.path === 'README.md')) {
    // Official scaffolders put useful notes in their README, so keep it.
    fs.mkdirSync(path.join(projectDir, 'docs'), { recursive: true });
    fs.renameSync(readme, path.join(projectDir, 'docs', 'scaffold-readme.md'));
  }
  const facts = await inspectProject(plan);
  fs.writeFileSync(readme, '');
  fs.writeFileSync(path.join(projectDir, 'GLOSSARY.md'), '');
  const files = listFiles(projectDir);
  fs.writeFileSync(readme, renderReadme(plan, facts, files, docs));
  fs.writeFileSync(path.join(projectDir, 'GLOSSARY.md'), renderGlossary(plan, facts, files));
  return facts;
}
