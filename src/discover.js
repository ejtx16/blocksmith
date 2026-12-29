import { UserError } from './errors.js';

/*
 * Docs mode: for a stack that has no recipe, and no agent to design one, find
 * the official scaffold command in the Context7 docs.
 */

const JS = (args) => ['create', 'init'].includes(args[0]) && args[1] && !args[1].startsWith('-') ? 2 : 0;
const DLX = (args) => {
  const at = args.findIndex((arg) => !arg.startsWith('-'));
  if (at === -1) return 0;
  if (/(^|\/)create(-|@|$)/.test(args[at])) return at + 1;
  return ['new', 'create', 'init'].includes(args[at + 1]) ? at + 2 : 0;
};
const words = (...prefix) => (args) => (prefix.every((word, i) => args[i] === word) ? prefix.length : 0);

/** For each launcher: how many arguments come before the project name, or 0 if it does not scaffold. */
const LAUNCHERS = {
  npm: JS,
  yarn: (args) => (args[0] === 'dlx' ? DLX(args.slice(1)) && DLX(args.slice(1)) + 1 : JS(args)),
  pnpm: (args) => (args[0] === 'dlx' ? DLX(args.slice(1)) && DLX(args.slice(1)) + 1 : JS(args)),
  bun: JS,
  npx: DLX,
  bunx: DLX,
  cargo: words('new'),
  composer: (args) => (args[0] === 'create-project' && args[1] ? 2 : 0),
  'django-admin': words('startproject'),
  dotnet: (args) => (args[0] === 'new' && /^[a-z]/.test(args[1] ?? '') ? 2 : 0),
  flutter: words('create'),
  dart: words('create'),
  gleam: words('new'),
  hugo: words('new', 'site'),
  laravel: words('new'),
  mix: (args) => (args[0] === 'new' || args[0] === 'phx.new' ? 1 : 0),
  rails: words('new'),
  uv: words('init'),
  uvx: DLX,
  zola: words('init'),
};

const PLACEHOLDER = /^[<[{].*[>\]}]$/;

/** Parse one documented command line. Returns undefined unless it plainly creates a project. */
export function parseScaffoldCommand(line, name) {
  const text = line.trim().replace(/^[$>%#]\s+/, '').replace(/\s+#.*$/, '');
  // The command runs without a shell, so skip anything that needs one.
  if (!text || /[|&;`$\\"'*]|>>|<<|\s>\s/.test(text)) return undefined;
  const [command, ...args] = text.split(/\s+/);
  const before = Object.hasOwn(LAUNCHERS, command) ? LAUNCHERS[command](args) : 0;
  if (!before) return undefined;

  if (args.some((arg) => ['-h', '--help', '--version'].includes(arg))) return undefined;

  const head = args.slice(0, before);
  const rest = args.slice(before);
  if (head.some((arg) => PLACEHOLDER.test(arg))) return undefined;
  if (command === 'dotnet') {
    // .NET takes the folder as an option.
    const at = rest.findIndex((arg) => arg === '-o' || arg === '--output');
    if (at !== -1) rest.splice(at, 2);
    const all = [...head, '-o', '{{name}}', ...rest];
    return { cmd: command, args: all, display: [command, ...all].join(' ').replace('{{name}}', name) };
  }
  // The project name is the first plain word right after the scaffolder, if the docs show one.
  const first = rest[0];
  // Without one, most scaffolders still accept it. For the rest, keep the documented command to fall back on.
  const documented = first === undefined || first.startsWith('-') ? [...args] : undefined;
  if (documented) rest.unshift('{{name}}');
  else rest[0] = '{{name}}';
  if (rest.slice(1).some((arg) => PLACEHOLDER.test(arg))) return undefined;
  const display = [command, ...head, ...rest].join(' ').replace('{{name}}', name);
  return { cmd: command, args: [...head, ...rest], display, documented };
}

/** Scaffold commands found in doc snippets: the most documented first, then the simplest. */
export function findScaffoldCommands(snippets, name, pm = 'npm') {
  const found = new Map();
  for (const [index, snippet] of snippets.entries()) {
    for (const block of snippet.blocks) {
      for (const line of block.code.split('\n')) {
        const parsed = parseScaffoldCommand(line, name);
        if (!parsed) continue;
        const entry = found.get(parsed.display) ?? { ...parsed, source: snippet.source, title: snippet.title, count: 0, index };
        entry.count += 1;
        found.set(parsed.display, entry);
      }
    }
  }
  const js = new Set(['npm', 'npx', 'yarn', 'pnpm', 'bun', 'bunx']);
  const runners = { npm: ['npm', 'npx'], bun: ['bun', 'bunx'] }[pm] ?? [pm];
  const all = [...found.values()];
  const usable = all.filter((entry) => !js.has(entry.cmd) || runners.includes(entry.cmd));
  return (usable.length ? usable : all).sort((a, b) => b.count - a.count || a.args.length - b.args.length || a.index - b.index);
}

/** Search Context7 for a stack and collect its scaffold commands. `pickLibrary` settles unclear matches. */
export async function discover(context7, stack, { name, pm, pickLibrary = ([best]) => best }) {
  const matches = await context7.search(stack, `create a new ${stack} project from the command line`);
  const library = matches[0]?.exact ? matches[0] : matches.length ? await pickLibrary(matches) : undefined;
  if (!library) throw new UserError(`Context7 knows no library called "${stack}".`);
  const query = `command to create a new ${stack} project`;
  const { snippets } = await context7.docs(library.id, query);
  return { library, query, candidates: findScaffoldCommands(snippets, name, pm) };
}

export function recipeFromCommand({ stack, library, query, candidate }) {
  const id = stack.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'custom';
  const isJs = ['npm', 'npx', 'yarn', 'pnpm', 'bun', 'bunx'].includes(candidate.cmd);
  return {
    id,
    name: library.title,
    description: library.description || `A new ${library.title} project.`,
    aliases: [],
    requires: [candidate.cmd],
    interactive: true,
    docs: { library: library.id, query, expect: [] },
    steps: [
      { type: 'run', cmd: candidate.cmd, args: candidate.args, in: 'parent', ...(candidate.documented && { retryArgs: candidate.documented }) },
    ],
    commands: isJs ? [{ run: '{{pm}} install', description: 'Install the dependencies' }] : [],
    glossary: [{ term: library.title, definition: library.description || 'The main technology of this project.' }],
  };
}
