import spawn from 'cross-spawn';

export const PACKAGE_MANAGERS = ['npm', 'pnpm', 'yarn', 'bun'];

/** The package manager that launched this process, or npm. */
export function defaultPm(env = process.env) {
  const name = env.npm_config_user_agent?.split('/')[0];
  return PACKAGE_MANAGERS.includes(name) ? name : 'npm';
}

/** Split "@scope/name@1.2" into name and version. */
export function splitSpec(spec) {
  const at = spec.indexOf('@', 1);
  return at === -1 ? { name: spec, version: '' } : { name: spec.slice(0, at), version: spec.slice(at + 1) };
}

/** `npm create foo` runs the package `create-foo`. */
export function createPackageName(spec) {
  const { name } = splitSpec(spec);
  if (!name.startsWith('@')) return `create-${name}`;
  const [scope, rest] = name.split('/');
  return rest ? `${scope}/create-${rest}` : `${scope}/create`;
}

export const commandsFor = {
  create(pm, pkg, args) {
    // npm keeps flags for itself unless they follow "--".
    if (pm === 'npm') return ['npm', 'create', '--yes', pkg, '--', ...args];
    // Yarn 1 reads "vite@latest" as a package literally named that way.
    if (pm === 'yarn') return ['yarn', 'create', splitSpec(pkg).name, ...args];
    return [pm, 'create', pkg, ...args];
  },
  exec(pm, pkg, args) {
    if (pm === 'pnpm') return ['pnpm', 'dlx', pkg, ...args];
    if (pm === 'bun') return ['bunx', pkg, ...args];
    // Yarn 1 has no dlx, and npx ships with Node anyway.
    return ['npx', '--yes', pkg, ...args];
  },
  install: (pm) => [pm, 'install'],
  add(pm, packages, dev) {
    if (pm === 'npm') return ['npm', 'install', ...(dev ? ['--save-dev'] : []), ...packages];
    return [pm, 'add', ...(dev ? [pm === 'bun' ? '--dev' : '-D'] : []), ...packages];
  },
};

export function isInstalled(command) {
  // Go is the one common tool that has no --version flag.
  const probe = spawn.sync(command, [command === 'go' ? 'version' : '--version'], { stdio: 'ignore', timeout: 20_000 });
  return !probe.error && probe.status === 0;
}

/** macOS has only python3. On Windows, python3 is often a stub that opens the Store. */
export function findPython() {
  const names = process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python'];
  return names.find(isInstalled);
}
