import fs from 'node:fs';
import path from 'node:path';
import spawn from 'cross-spawn';
import { UserError } from './errors.js';
import { resolveScaffolder } from './npm-registry.js';
import { commandsFor, createPackageName, findPython, isInstalled, splitSpec } from './pm.js';
import { fill } from './recipe.js';

/** Turn a recipe into the exact commands and files for one project. Touches nothing. */
export async function buildPlan(recipe, { name, parentDir, pm, install = true }) {
  const projectDir = path.join(parentDir, name);
  const problems = [];
  const warnings = [];
  const python = recipe.requires.includes('python') ? findPython() : undefined;
  const vars = {
    name,
    pm,
    module: name.replace(/[^a-z0-9]+/g, '_').replace(/^(\d)/, '_$1').replace(/_+$/, ''),
    python: python ?? 'python',
    venvPython: path.join(projectDir, '.venv', ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python'])),
  };

  for (const tool of recipe.requires) {
    if (tool === 'python' ? !python : !isInstalled(tool)) problems.push(`${tool} is not installed, and ${recipe.name} needs it.`);
  }
  if (recipe.steps.some((step) => ['create', 'exec', 'install', 'add'].includes(step.type)) && !isInstalled(pm)) {
    problems.push(`${pm} is not installed or does not start.`);
  }

  const actions = [];
  const command = (argv, cwd, extra = {}) => actions.push({ kind: 'command', argv, cwd, ...extra });
  const folder = (step, fallback) => ((step.in ?? fallback) === 'parent' ? parentDir : projectDir);

  for (const step of recipe.steps) {
    const args = step.args?.map((arg) => fill(arg, vars));
    switch (step.type) {
      case 'create':
      case 'exec': {
        const packageName = step.type === 'create' ? createPackageName(step.pkg) : splitSpec(step.pkg).name;
        const { spec, warning, error } = await resolveScaffolder(step.pkg, packageName);
        if (warning) warnings.push(warning);
        if (error) problems.push(error);
        command(commandsFor[step.type](pm, spec, args), step.type === 'create' ? parentDir : folder(step, 'parent'), {
          interactive: recipe.interactive,
        });
        break;
      }
      case 'run':
        command([fill(step.cmd, vars), ...args], folder(step, 'project'), {
          skipped: step.phase === 'install' && !install,
          setup: step.phase === 'install' || step.phase === 'setup',
          interactive: recipe.interactive,
          retry: recipe.interactive && step.retryArgs ? [fill(step.cmd, vars), ...step.retryArgs.map((arg) => fill(arg, vars))] : undefined,
        });
        break;
      case 'install':
        command(commandsFor.install(pm), projectDir, { skipped: !install, installs: true });
        break;
      case 'add':
        // Until these have run, package.json does not list the packages.
        command(commandsFor.add(pm, step.packages, step.dev), projectDir, { skipped: !install, installs: true, adds: true });
        break;
      case 'write':
        actions.push(fileAction(projectDir, fill(step.path, vars), fill(step.content, vars)));
        break;
      case 'copy':
        actions.push(...templateActions(recipe.baseDir, step.from, projectDir, vars));
        break;
    }
  }
  return { recipe, name, pm, parentDir, projectDir, actions, warnings, problems };
}

/** Resolve a recipe path and refuse to leave the project folder. */
export function insideProject(projectDir, relative) {
  const target = path.resolve(projectDir, relative);
  const back = path.relative(projectDir, target);
  if (!back || back === '..' || back.startsWith(`..${path.sep}`) || path.isAbsolute(back)) {
    throw new UserError(`The stack tries to write outside the project: ${relative}`);
  }
  return target;
}

function fileAction(projectDir, relative, content) {
  insideProject(projectDir, relative);
  return { kind: 'file', path: relative.replaceAll('\\', '/'), content };
}

function templateActions(baseDir, from, projectDir, vars) {
  const root = path.resolve(baseDir, from);
  if (!fs.existsSync(root)) throw new UserError(`Template folder not found: ${root}`);
  return fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const source = path.join(entry.parentPath, entry.name);
      // npm leaves .gitignore out of published packages, so templates store dotfiles as "_name".
      const relative = path.relative(root, source).replace(/(^|[\\/])_(?=[a-z])/g, '$1.');
      const bytes = fs.readFileSync(source);
      const content = bytes.includes(0) ? bytes : fill(bytes.toString('utf8'), vars);
      return fileAction(projectDir, fill(relative, vars), content);
    });
}

export function assertTargetFree(projectDir) {
  if (!fs.existsSync(projectDir)) return;
  if (!fs.statSync(projectDir).isDirectory() || fs.readdirSync(projectDir).length > 0) {
    throw new UserError(`${projectDir} already exists and is not empty. Pick another name or folder.`);
  }
}

/** A failed install is marked on its action. Any other failure throws. */
export async function executePlan(plan, log) {
  assertTargetFree(plan.projectDir);
  fs.mkdirSync(plan.parentDir, { recursive: true });
  for (const action of plan.actions) {
    if (action.kind === 'file') {
      const target = insideProject(plan.projectDir, action.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, action.content);
      log.file(action.path);
    } else if (action.skipped) {
      log.skip(formatCommand(action.argv));
    } else {
      if (action.cwd === plan.projectDir) fs.mkdirSync(plan.projectDir, { recursive: true });
      log.command(formatCommand(action.argv));
      if (action.installs) {
        // The project files are already there, so a failed download is no reason to give up.
        action.failed = !(await install(action, log));
      } else if (action.retry) {
        await runWithRetry(action, plan, log);
      } else {
        await runCommand(action);
      }
    }
  }
  if (!fs.existsSync(plan.projectDir) || fs.readdirSync(plan.projectDir).length === 0) {
    throw new UserError(`The scaffolder finished but did not create ${plan.projectDir}.`);
  }
}

const foldersIn = (dir) =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

/** Some scaffolders reject a project name on the command line. Run those as documented, and let them ask. */
async function runWithRetry(action, plan, log) {
  const before = new Set(foldersIn(plan.parentDir));
  try {
    return await runCommand(action);
  } catch (error) {
    if (!process.stdin.isTTY || foldersIn(plan.parentDir).some((folder) => !before.has(folder))) throw error;
    log.warn(`${error.message} Trying the command as documented. If it asks for a folder, enter ${plan.name}`);
  }
  log.command(formatCommand(action.retry));
  await runCommand({ ...action, argv: action.retry });
  action.argv = action.retry;
  if (fs.existsSync(plan.projectDir)) return;
  // The user may have typed another name, so continue in the folder that is new.
  const created = foldersIn(plan.parentDir).filter((folder) => !before.has(folder));
  if (created.length !== 1) return;
  plan.name = created[0];
  plan.projectDir = path.join(plan.parentDir, created[0]);
}

/** What to run, inside the project, before it starts. `fresh` means on another machine, after cloning. */
export function setupCommands(plan, { isNode, fresh = false }) {
  const undone = (action) => action.skipped || action.failed;
  const setup = plan.actions.filter((action) => action.setup && (fresh || undone(action)));
  const adds = plan.actions.filter((action) => action.adds && undone(action));
  const needsInstall = isNode && (fresh || plan.actions.some((action) => action.installs && !action.adds && undone(action)));
  const install = needsInstall ? [commandsFor.install(plan.pm)] : [];
  const relative = (arg) => arg.replace(plan.projectDir + path.sep, '');
  return [...install, ...[...adds, ...setup].map((action) => action.argv.map(relative))].map(formatCommand);
}

async function install(action, log) {
  try {
    await runCommand(action);
    return true;
  } catch (error) {
    log.warn(error.message);
  }
  if (action.argv[0] !== 'npm') return false;
  // npm 10 crashes on some dependency trees that npm 11 resolves, such as Angular 21's.
  const argv = ['npx', '--yes', 'npm@11', ...action.argv.slice(1)];
  log.command(formatCommand(argv));
  try {
    await runCommand({ ...action, argv });
    return true;
  } catch (error) {
    log.warn(error.message);
    return false;
  }
}

export function runCommand({ argv, cwd, interactive = false }) {
  const [command, ...args] = argv;
  return new Promise((resolve, reject) => {
    // Without a keyboard, an unexpected prompt ends the step instead of hanging it.
    // cross-spawn runs npm.cmd and friends on Windows with arguments safely escaped.
    const child = spawn(command, args, {
      cwd,
      stdio: [interactive ? 'inherit' : 'ignore', 'inherit', 'inherit'],
      env: { ...process.env, npm_config_yes: 'true' },
    });
    child.on('error', (error) =>
      reject(new UserError(error.code === 'ENOENT' ? `Command not found: ${command}` : `${command}: ${error.message}`)),
    );
    child.on('close', (code, signal) =>
      code === 0 ? resolve() : reject(new UserError(`"${formatCommand(argv)}" failed (${signal ?? `exit code ${code}`}).`)),
    );
  });
}

export const formatCommand = (argv) => argv.map((arg) => (/^[\w@%+=:,./\\-]+$/.test(arg) ? arg : JSON.stringify(arg))).join(' ');
