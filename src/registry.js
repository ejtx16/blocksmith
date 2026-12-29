import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UserError } from './errors.js';
import { parseRecipe } from './recipe.js';

const BUILTIN_DIR = fileURLToPath(new URL('../stacks/', import.meta.url));

export const homeDir = () => process.env.BLOCKSMITH_HOME || path.join(os.homedir(), '.blocksmith');
export const userStacksDir = () => path.join(homeDir(), 'stacks');

/** A stack is `<id>.json`, or a folder with `stack.json` and any template files. */
export function readStack(file) {
  const target = path.resolve(file);
  if (!fs.existsSync(target)) throw new UserError(`No such stack file: ${file}`);
  const json = fs.statSync(target).isDirectory() ? path.join(target, 'stack.json') : target;
  let data;
  try {
    data = JSON.parse(fs.readFileSync(json, 'utf8'));
  } catch (error) {
    throw new UserError(`Cannot read ${json}: ${error.message}`);
  }
  return { ...parseRecipe(data, json), baseDir: path.dirname(json) };
}

function readFolder(dir, source, warn) {
  if (!fs.existsSync(dir)) return [];
  const stacks = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (!entry.isDirectory() && !entry.name.endsWith('.json')) continue;
    try {
      stacks.push({ ...readStack(file), source });
    } catch (error) {
      // One broken stack must not take the others down with it.
      warn(`Skipped ${file}: ${error.message}`);
    }
  }
  return stacks;
}

/** Every available stack. A user stack replaces a built-in one with the same id. */
export function loadStacks(warn = () => {}) {
  const byId = new Map();
  for (const stack of readFolder(BUILTIN_DIR, 'built-in', warn)) byId.set(stack.id, stack);
  for (const stack of readFolder(userStacksDir(), 'user', warn)) byId.set(stack.id, stack);
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

const normalize = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

export function findStack(stacks, wanted) {
  const key = normalize(wanted);
  return (
    stacks.find((s) => normalize(s.id) === key) ??
    stacks.find((s) => [s.name, ...s.aliases].some((alias) => normalize(alias) === key))
  );
}

/** Copy a stack file or folder into the user's collection. */
export function addStack(file) {
  const stack = readStack(file);
  const isFolder = fs.statSync(path.resolve(file)).isDirectory();
  if (!isFolder && stack.steps.some((step) => step.type === 'copy')) {
    throw new UserError('This stack copies template files, so add its folder instead of the JSON file.');
  }
  const target = path.join(userStacksDir(), isFolder ? stack.id : `${stack.id}.json`);
  if (path.resolve(file) !== target) {
    removeStack(stack.id);
    fs.mkdirSync(userStacksDir(), { recursive: true });
    fs.cpSync(path.resolve(file), target, { recursive: true });
  }
  return { stack, target };
}

export function saveStack(recipe) {
  const { baseDir, source, ...data } = recipe;
  const json = `${JSON.stringify(data, null, 2)}\n`;
  const folder = path.join(userStacksDir(), data.id);
  const hasTemplate = data.steps.some((step) => step.type === 'copy');
  // Saving a stack under the name it already has: there is nothing to copy.
  if (hasTemplate && path.resolve(baseDir) === folder) return folder;
  removeStack(data.id);
  fs.mkdirSync(userStacksDir(), { recursive: true });
  if (!hasTemplate) {
    fs.writeFileSync(`${folder}.json`, json);
    return `${folder}.json`;
  }
  for (const step of data.steps.filter((s) => s.type === 'copy')) {
    fs.cpSync(path.resolve(baseDir, step.from), insideFolder(folder, step.from), { recursive: true });
  }
  fs.writeFileSync(path.join(folder, 'stack.json'), json);
  return folder;
}

function insideFolder(folder, relative) {
  const target = path.resolve(folder, relative);
  if (!target.startsWith(folder + path.sep)) throw new UserError(`Cannot save a stack whose template is outside its folder: ${relative}`);
  return target;
}

export function removeStack(id) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new UserError(`Not a stack id: ${id}`);
  let removed = false;
  for (const target of [path.join(userStacksDir(), id), path.join(userStacksDir(), `${id}.json`)]) {
    if (!fs.existsSync(target)) continue;
    fs.rmSync(target, { recursive: true });
    removed = true;
  }
  return removed;
}
