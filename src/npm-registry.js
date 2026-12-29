import semver from 'semver';
import { splitSpec } from './pm.js';

const registry = () => (process.env.npm_config_registry || 'https://registry.npmjs.org').replace(/\/+$/, '');

/** Package metadata, null if the package does not exist, undefined if the registry cannot be reached. */
export async function fetchPackage(name, { full = false } = {}) {
  try {
    const response = await fetch(`${registry()}/${name.replace('/', '%2f')}${full ? '/latest' : ''}`, {
      headers: full ? {} : { accept: 'application/vnd.npm.install-v1+json' },
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 404) return null;
    return response.ok ? await response.json() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Scaffolders often drop Node versions that people still run. If the latest
 * release does not support this Node, find the newest one that does.
 */
export function pickCompatible(packument, nodeVersion = process.version) {
  const latest = packument['dist-tags']?.latest;
  const supports = (version) => {
    const range = packument.versions[version]?.engines?.node;
    return !range || semver.satisfies(nodeVersion, range);
  };
  if (!latest || supports(latest)) return { latest, version: latest, compatible: true };
  const version = Object.keys(packument.versions)
    .filter((v) => !semver.prerelease(v) && semver.lt(v, latest) && !packument.versions[v].deprecated)
    .sort(semver.rcompare)
    .find(supports);
  return { latest, version, compatible: false, needs: packument.versions[latest].engines.node };
}

/** Returns the spec to run, plus a warning if it had to change. */
export async function resolveScaffolder(spec, packageName) {
  const { name, version } = splitSpec(spec);
  if (version && version !== 'latest') return { spec };
  const packument = await fetchPackage(packageName);
  if (packument === null) return { spec, error: `npm has no package named ${packageName}.` };
  if (!packument) return { spec };
  const pick = pickCompatible(packument);
  if (pick.compatible) return { spec };
  const reason = `${packageName} ${pick.latest} needs Node ${pick.needs}, and this is ${process.version}.`;
  if (!pick.version) return { spec, error: `${reason} Update Node and try again.` };
  return {
    spec: `${name}@${pick.version}`,
    warning: `${reason} Using ${packageName} ${pick.version} instead. Update Node to get the latest.`,
  };
}

/** Installed packages that do not support the Node version in use. */
export function nodeProblems(dependencies, nodeVersion = process.version) {
  return dependencies
    .filter((dep) => dep.node && semver.validRange(dep.node) && !semver.satisfies(nodeVersion, dep.node))
    .map((dep) => `${dep.name} ${dep.version} needs Node ${dep.node}, and this is ${nodeVersion}. It may not run until you update Node.`);
}
