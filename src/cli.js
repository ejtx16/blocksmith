import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, styleText } from 'node:util';
import * as p from '@clack/prompts';
import { DEFAULT_MODEL, NoCredentials, designRecipe } from './agent.js';
import { banner } from './banner.js';
import { Context7, DocsError, formatDocs } from './context7.js';
import { discover, recipeFromCommand } from './discover.js';
import { assertTargetFree, buildPlan, executePlan, formatCommand, runCommand, setupCommands } from './engine.js';
import { UserError } from './errors.js';
import { PACKAGE_MANAGERS, defaultPm, isInstalled } from './pm.js';
import { writeProjectDocs } from './project-docs.js';
import { validateName } from './recipe.js';
import { addStack, findStack, loadStacks, readStack, removeStack, saveStack, userStacksDir } from './registry.js';
import { nodeProblems } from './npm-registry.js';

const TAGLINE = 'Scaffold a project for any tech stack';
const HELP = `Usage
  blocksmith                          Ask what to build, step by step
  blocksmith new <name> [options]     Create a project
  blocksmith list                     Show the available stacks
  blocksmith docs <library> [topic]   Search the Context7 docs
  blocksmith stack init <id>          Write a starter stack file to edit
  blocksmith stack add <path>         Add a stack file or folder to your collection
  blocksmith stack show <id>          Print a stack as JSON
  blocksmith stack remove <id>        Remove one of your stacks

Options for "new"
  -s, --stack <id|path|any name>     Stack to use. An unknown name is looked up in Context7
  -p, --prompt <text>                Describe the app and let the Claude agent design it
      --pm <npm|pnpm|yarn|bun>       Package manager
      --dir <folder>                 Folder to create the project in (default: here)
      --save-as <id>                 Keep the stack that was used, for next time
      --model <id>                   Claude model for the agent (default: ${DEFAULT_MODEL})
      --no-agent                     Never call Claude. Use Context7 docs only
      --no-docs                      Skip Context7 for built-in and saved stacks
      --no-install                   Do not install dependencies
      --no-git                       Do not run git init
      --dry-run                      Show the plan and stop
  -y, --yes                          Do not ask before running a built-in or saved stack
      --trust                        Do not ask before running a plan made by the agent or from docs

Environment
  ANTHROPIC_API_KEY                  Turns on the agent (an "ant auth login" sign-in works too)
  CONTEXT7_API_KEY                   Optional. Raises the Context7 rate limit
  BLOCKSMITH_HOME                    Where your stacks and the docs cache live (default: ~/.blocksmith)
`;

const OPTIONS = {
  stack: { type: 'string', short: 's' },
  prompt: { type: 'string', short: 'p' },
  pm: { type: 'string' },
  dir: { type: 'string' },
  'save-as': { type: 'string' },
  model: { type: 'string' },
  agent: { type: 'boolean', default: true },
  docs: { type: 'boolean', default: true },
  install: { type: 'boolean', default: true },
  git: { type: 'boolean', default: true },
  'dry-run': { type: 'boolean', default: false },
  yes: { type: 'boolean', short: 'y', default: false },
  trust: { type: 'boolean', default: false },
  help: { type: 'boolean', short: 'h', default: false },
  version: { type: 'boolean', short: 'v', default: false },
};

const interactive = () => Boolean(process.stdin.isTTY && process.stdout.isTTY);
const print = (text = '') => process.stdout.write(`${text}\n`);
const dim = (text) => styleText('dim', text);
const bold = (text) => styleText('bold', text);

const help = () => print(`${interactive() && p.unicode ? `\n${banner(TAGLINE)}` : `blocksmith: ${TAGLINE}`}\n\n${HELP}`);

class Cancelled extends Error {}
const answer = (value) => {
  if (p.isCancel(value)) throw new Cancelled();
  return value;
};

export async function main(argv) {
  try {
    const { values, positionals } = parse(argv);
    if (values.version) {
      print(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
      return 0;
    }
    if (values.help || positionals[0] === 'help') return help(), 0;
    const [command, ...rest] = positionals;
    switch (command) {
      case undefined:
        if (!interactive()) return help(), 1;
        return await create(undefined, values);
      case 'new':
      case 'create':
        if (rest.length > 1) throw new UserError('Give one project name. Put quotes around a --prompt with spaces.');
        return await create(rest[0], values);
      case 'list':
        return list();
      case 'docs':
        return await docs(rest);
      case 'stack':
        return stackCommand(rest);
      default:
        throw new UserError(`Unknown command: ${command}. Run "blocksmith --help".`);
    }
  } catch (error) {
    if (error instanceof Cancelled) {
      p.cancel('Cancelled. Nothing was created.');
      return 130;
    }
    if (error instanceof UserError || error instanceof DocsError || error instanceof NoCredentials) {
      p.log.error(error.message);
      return 1;
    }
    throw error;
  }
}

function parse(argv) {
  try {
    return parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, allowNegative: true });
  } catch (error) {
    throw new UserError(`${error.message}\nRun "blocksmith --help".`);
  }
}

async function create(nameArg, flags) {
  const canAsk = interactive() && !flags.yes;
  const pm = flags.pm ?? defaultPm();
  if (!PACKAGE_MANAGERS.includes(pm)) throw new UserError(`--pm must be one of: ${PACKAGE_MANAGERS.join(', ')}`);
  if (flags['save-as'] !== undefined) checkId(flags['save-as']);
  if (flags.stack && flags.prompt) throw new UserError('Use --stack or --prompt, not both.');
  if (flags.prompt && !flags.agent) throw new UserError('--prompt needs the agent, so it cannot go with --no-agent.');
  const stacks = loadStacks((message) => p.log.warn(message));

  if (canAsk && p.unicode) print(`\n${banner(TAGLINE)}\n`);
  p.intro(bold(' blocksmith '));
  const name = nameArg ?? (await askName(canAsk));
  const invalid = validateName(name);
  if (invalid) throw new UserError(`"${name}" is not a usable project name. ${invalid}.`);
  const parentDir = path.resolve(flags.dir ?? '.');
  assertTargetFree(path.join(parentDir, name));

  const choice = await chooseStack(flags, stacks, canAsk);
  const context7 = new Context7();
  const { recipe, generated } = choice.recipe
    ? { recipe: choice.recipe, generated: false }
    : await designNew(choice, { name, pm, flags, context7, canAsk });

  const docsResult = generated || flags.docs ? await consultDocs(recipe, context7, { check: !generated }) : undefined;
  const plan = await buildPlan(recipe, { name, parentDir, pm, install: flags.install });
  showPlan(plan, { full: flags['dry-run'] });
  if (flags['dry-run']) {
    p.outro(plan.problems.length ? 'Dry run: this plan cannot run yet.' : 'Dry run: nothing was created.');
    return plan.problems.length ? 1 : 0;
  }
  if (plan.problems.length) throw new UserError('Fix the problems above, then try again.');
  await approve(generated, flags);

  await executePlan(plan, {
    file: (file) => p.log.step(`Write ${file}`),
    command: (text) => p.log.step(`Run ${bold(text)}`),
    warn: (text) => p.log.warn(text),
    skip: (text) => p.log.step(dim(`Skip ${text}`)),
  });
  const facts = await writeProjectDocs(plan, docsResult);
  p.log.step('Write README.md and GLOSSARY.md');
  if (flags.git) await initGit(plan.projectDir);
  if (flags['save-as']) {
    const target = saveStack({ ...recipe, id: flags['save-as'], aliases: [] });
    p.log.success(`Saved the stack to ${target}. Reuse it with --stack ${flags['save-as']}`);
  }

  for (const problem of nodeProblems(facts.dependencies)) p.log.warn(problem);
  const next = [`cd ${path.relative(process.cwd(), plan.projectDir) || '.'}`];
  next.push(...setupCommands(plan, { isNode: facts.isNode }));
  if (generated && facts.isNode && !fs.existsSync(path.join(plan.projectDir, 'node_modules')) && next.length === 1) next.push(`${pm} install`);
  const start = facts.commands.find((c) => /\b(dev|start|start:dev|runserver|run)$/.test(c.run)) ?? facts.commands.find((c) => !/install/.test(c.run));
  if (start) next.push(start.run);
  p.note(next.join('\n'), 'Next steps');
  if (plan.actions.some((action) => action.failed)) {
    p.log.error('The project was created, but its packages did not install. See the messages above, then run the steps in the box.');
    return 1;
  }
  p.outro(`${plan.name} is ready in ${plan.projectDir}`);
  return 0;
}

async function askName(canAsk) {
  if (!canAsk) throw new UserError('Give a project name: blocksmith new <name> --stack <stack>');
  return answer(await p.text({ message: 'Project name', placeholder: 'my-app', validate: (value) => validateName(value ?? '') }));
}

async function chooseStack(flags, stacks, canAsk) {
  if (flags.prompt) return { request: flags.prompt };
  let wanted = flags.stack;
  if (!wanted) {
    if (!canAsk) throw new UserError('Choose a stack with --stack, or describe the app with --prompt. "blocksmith list" shows the stacks.');
    const picked = answer(
      await p.select({
        message: 'Stack',
        maxItems: 12,
        options: [
          ...stacks.map((stack) => ({ value: stack, label: stack.name, hint: stack.description })),
          { value: 'other', label: 'Something else', hint: 'any other stack, found through Context7' },
        ],
      }),
    );
    if (picked !== 'other') return { recipe: picked };
    wanted = answer(
      await p.text({
        message: 'Which stack, or what do you want to build?',
        placeholder: 'e.g. qwik, or "Vue app with Pinia and Tailwind"',
        validate: (value) => (value?.trim() ? undefined : 'Type a stack or a description'),
      }),
    ).trim();
  }
  const known = findStack(stacks, wanted);
  if (known) return { recipe: known };
  if (/[\\/]|\.json$/.test(wanted) && fs.existsSync(wanted)) return { recipe: readStack(wanted) };
  return { unknown: wanted, request: `Create a starter project with: ${wanted}` };
}

/** No recipe exists, so make one: with the Claude agent if it is available, else from the docs alone. */
async function designNew(choice, { name, pm, flags, context7, canAsk }) {
  if (flags.agent) {
    const spin = progress('Asking the agent to design the project');
    try {
      const { recipe, consulted } = await designRecipe({
        request: choice.request,
        name,
        pm,
        context7,
        model: flags.model,
        onStatus: spin.message,
      });
      spin.stop(`Agent designed: ${recipe.name}`);
      if (consulted.length) p.log.info(`Docs read: ${consulted.join(', ')}`);
      return { recipe, generated: true };
    } catch (error) {
      spin.error(error instanceof NoCredentials ? 'The agent is not available' : 'The agent did not finish');
      if (!(error instanceof NoCredentials)) throw error;
      const hint = 'Set ANTHROPIC_API_KEY to use the agent.';
      if (!choice.unknown) throw new UserError(`--prompt needs Claude. ${error.message} ${hint}`);
      p.log.warn(`${error.message} ${hint} Looking for an official scaffold command in the docs instead.`);
    }
  }
  const { library, query, candidates } = await discover(context7, choice.unknown, {
    name,
    pm,
    pickLibrary: async (matches) => {
      if (canAsk) {
        const options = matches.slice(0, 8).map((lib) => ({ value: lib, label: lib.title, hint: lib.id }));
        return answer(await p.select({ message: `Context7 has no exact match for "${choice.unknown}". Which one?`, options }));
      }
      p.log.warn(`Context7 has no exact match for "${choice.unknown}". Closest: ${matches[0].title}. Check that this is what you want.`);
      return matches[0];
    },
  });
  p.log.info(`Context7 library: ${library.title} (${library.id})`);
  if (!candidates.length) {
    throw new UserError(
      `The docs for ${library.title} show no scaffold command that can run directly. ` +
        `See "blocksmith docs ${library.id} setup"${flags.agent ? ', or set ANTHROPIC_API_KEY so the agent can design the project' : ''}.`,
    );
  }
  const candidate =
    canAsk && candidates.length > 1
      ? answer(
          await p.select({
            message: 'Scaffold command from the docs',
            options: candidates.slice(0, 8).map((c) => ({ value: c, label: c.display, hint: c.title })),
          }),
        )
      : candidates[0];
  p.log.info(`Command found in ${candidate.source}`);
  return { recipe: recipeFromCommand({ stack: choice.unknown, library, query, candidate }), generated: true };
}

/** Fetch the docs for a stack. Never blocks a project: without docs, the recipe still works. */
async function consultDocs(recipe, context7, { check }) {
  if (!recipe.docs) return undefined;
  const { library, query, expect } = recipe.docs;
  const spin = progress(`Reading ${library} in Context7`);
  try {
    const result = await context7.docs(library, query);
    spin.stop(`Context7: ${result.snippets.length} snippets from ${result.libraryId}`);
    if (check && expect.length) {
      const text = result.snippets.flatMap((s) => [s.description, ...s.blocks.map((b) => b.code)]).join('\n');
      if (expect.some((phrase) => text.includes(phrase))) p.log.info(`The current docs confirm "${expect.find((phrase) => text.includes(phrase))}".`);
      else p.log.warn(`The docs found do not mention "${expect[0]}". This stack may be out of date.`);
    }
    return result;
  } catch (error) {
    if (!(error instanceof DocsError)) throw error;
    spin.error(`${error.message} Continuing without docs.`);
    return undefined;
  }
}

function showPlan(plan, { full }) {
  const lines = plan.actions.map((action) => {
    if (action.kind === 'command') {
      const text = `${action.skipped ? dim('skip ') : 'run  '} ${formatCommand(action.argv)}`;
      return action.retry ? `${text}\n      ${dim('or, if that fails:')} ${formatCommand(action.retry)}` : text;
    }
    const size = `${Buffer.byteLength(action.content)} bytes`;
    if (!full || Buffer.isBuffer(action.content)) return `write ${action.path} ${dim(`(${size})`)}`;
    return `write ${action.path}\n${dim(action.content.trimEnd().replace(/^/gm, '  | '))}`;
  });
  lines.push('write README.md, GLOSSARY.md');
  p.log.message([bold(`Plan for ${plan.projectDir}`), ...lines].join('\n'));
  for (const warning of plan.warnings) p.log.warn(warning);
  for (const problem of plan.problems) p.log.error(problem);
}

async function approve(generated, flags) {
  if (generated ? flags.trust : flags.yes || flags.trust) return;
  if (!interactive()) {
    throw new UserError(
      generated
        ? 'This plan came from the agent or from online docs, so it needs your approval. Review it above, then add --trust to run it.'
        : 'Add --yes to run without a confirmation prompt.',
    );
  }
  const message = generated ? 'These commands came from the agent or online docs. Run them?' : 'Create the project?';
  const ok = answer(await p.confirm({ message, initialValue: !generated }));
  if (!ok) throw new Cancelled();
}

async function initGit(projectDir) {
  if (fs.existsSync(path.join(projectDir, '.git'))) return;
  if (!isInstalled('git')) return p.log.warn('Git is not installed, so no repository was created.');
  await runCommand({ argv: ['git', 'init', '--quiet'], cwd: projectDir });
  p.log.step('Create Git repository');
}

/** A spinner in a terminal, plain lines everywhere else. */
function progress(message) {
  if (interactive()) {
    const spin = p.spinner();
    spin.start(message);
    return spin;
  }
  p.log.step(message);
  return { message: (text) => p.log.step(text), stop: (text) => p.log.success(text), error: (text) => p.log.warn(text) };
}

function list() {
  const stacks = loadStacks((message) => p.log.warn(message));
  const width = Math.max(...stacks.map((stack) => stack.id.length));
  for (const stack of stacks) print(`${bold(stack.id.padEnd(width))}  ${stack.description}${stack.source === 'user' ? dim(' (yours)') : ''}`);
  print(`\nAny other stack works too: blocksmith new my-app --stack <name>`);
  return 0;
}

async function docs([library, ...topic]) {
  if (!library) throw new UserError('Name a library: blocksmith docs react "server components"');
  const context7 = new Context7();
  const query = topic.join(' ') || 'getting started: create a new project';
  let id = library;
  if (!/^\/[^/]+\/[^/]+/.test(library)) {
    const [best, ...others] = await context7.search(library, query);
    if (!best) throw new UserError(`Context7 knows no library called "${library}".`);
    id = best.id;
    if (others.length) print(dim(`Other matches: ${others.slice(0, 4).map((lib) => lib.id).join(', ')}\n`));
  }
  print(formatDocs(await context7.docs(id, query), 8));
  return 0;
}

function checkId(id) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id ?? '')) throw new UserError('Give a stack id of lowercase letters, digits and dashes.');
  return id;
}

function stackCommand([action, target]) {
  switch (action) {
    case 'init': {
      const file = path.resolve(`${checkId(target)}.json`);
      if (fs.existsSync(file)) throw new UserError(`${file} already exists.`);
      fs.writeFileSync(file, `${JSON.stringify(starterStack(target), null, 2)}\n`);
      print(`Created ${file}\nEdit it, then run: blocksmith stack add ${target}.json`);
      return 0;
    }
    case 'add': {
      if (!target) throw new UserError('Give the path of a stack file or folder.');
      const added = addStack(target);
      print(`Added ${added.stack.id} to ${added.target}\nUse it with: blocksmith new my-app --stack ${added.stack.id}`);
      return 0;
    }
    case 'show': {
      const stack = findStack(loadStacks(), checkId(target));
      if (!stack) throw new UserError(`No stack called ${target}.`);
      const { baseDir, source, ...data } = stack;
      print(JSON.stringify(data, null, 2));
      return 0;
    }
    case 'remove':
      if (!removeStack(checkId(target))) throw new UserError(`${target} is not in ${userStacksDir()}.`);
      print(`Removed ${target}`);
      return 0;
    default:
      throw new UserError('Use: blocksmith stack init|add|show|remove');
  }
}

const starterStack = (id) => ({
  id,
  name: id,
  description: 'React app with my usual packages',
  aliases: [],
  requires: ['node'],
  docs: { library: '/vitejs/vite', query: 'scaffold a new project from the command line', expect: ['create vite'] },
  steps: [
    { type: 'create', pkg: 'vite@latest', args: ['{{name}}', '--template', 'react-ts', '--no-interactive'] },
    { type: 'install' },
    { type: 'add', packages: ['zustand'], dev: false },
    { type: 'write', path: 'src/config.ts', content: "export const appName = '{{name}}';\n" },
  ],
  commands: [],
  glossary: [{ term: 'Zustand', definition: 'A small library for sharing state between components.' }],
});
