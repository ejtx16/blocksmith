import { z } from 'zod';
import { UserError } from './errors.js';

/*
 * A recipe is plain data that describes how to build one stack. Built-in
 * stacks, stacks the user adds, and stacks the agent designs all use it.
 */

const where = z
  .enum(['parent', 'project'])
  .optional()
  .describe('Working directory: "parent" (the folder that will contain the project) or "project" (inside it)');
const args = z.array(z.string()).default([]);

const createStep = z
  .strictObject({
    type: z.literal('create'),
    pkg: z.string().min(1).describe('What follows "npm create", e.g. "vite@latest"'),
    args,
  })
  .describe('Run an npm "create-*" initializer from the parent folder, with the chosen package manager');

const execStep = z
  .strictObject({
    type: z.literal('exec'),
    pkg: z.string().min(1).describe('npm package whose binary to run, e.g. "@angular/cli@latest"'),
    args,
    in: where,
  })
  .describe('Run a one-off npm package binary, like npx. Default folder: parent');

const runStep = z
  .strictObject({
    type: z.literal('run'),
    cmd: z.string().min(1).describe('Executable name only, no arguments'),
    args,
    in: where,
    retryArgs: z
      .array(z.string())
      .optional()
      .describe('Only with "interactive". Arguments to try if the command fails before it creates the project'),
    phase: z
      .enum(['scaffold', 'install', 'setup'])
      .optional()
      .describe(
        'Default: scaffold. "install" is skipped by --no-install. "setup" always runs. ' +
          'The README lists install and setup steps as what to do after cloning',
      ),
  })
  .describe('Run any other command. No shell is involved, so pipes and && do not work. Default folder: project');

const writeStep = z
  .strictObject({
    type: z.literal('write'),
    path: z.string().min(1).describe('Path relative to the project root, with forward slashes'),
    content: z.string(),
  })
  .describe('Write one text file inside the project');

const copyStep = z.strictObject({
  type: z.literal('copy'),
  from: z.string().min(1).describe('Template folder, relative to the stack file'),
});

const installStep = z
  .strictObject({ type: z.literal('install') })
  .describe('Install the dependencies listed in package.json');

const addStep = z
  .strictObject({
    type: z.literal('add'),
    packages: z.array(z.string().min(1)).min(1),
    dev: z.boolean().default(false),
  })
  .describe('Add npm packages to the project');

const recipeOf = (steps) =>
  z.strictObject({
    id: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]*$/, 'use lowercase letters, digits and dashes')
      .describe('Short identifier, e.g. "react-tailwind"'),
    name: z.string().min(1).describe('Display name'),
    description: z.string().min(1).describe('One sentence on what gets built'),
    aliases: z.array(z.string()).default([]),
    requires: z
      .array(z.string())
      .default([])
      .describe('Executables that must be installed, e.g. ["go"]. Use "python" for Python'),
    interactive: z
      .boolean()
      .default(false)
      .describe('Let scaffolders ask the user questions. Leave false and pass flags that answer them'),
    docs: z
      .strictObject({
        library: z.string().describe('Context7 library ID, e.g. "/vitejs/vite"'),
        query: z.string().describe('Question that finds the setup instructions'),
        expect: z
          .array(z.string())
          .default([])
          .describe('Text that the docs should contain if this recipe is still current'),
      })
      .optional(),
    steps: z.array(z.discriminatedUnion('type', steps)).min(1),
    commands: z
      .array(z.strictObject({ run: z.string(), description: z.string() }))
      .default([])
      .describe('Everyday commands. package.json scripts are found automatically: list only the others'),
    glossary: z
      .array(z.strictObject({ term: z.string(), definition: z.string() }))
      .default([])
      .describe('Terms a newcomer to this stack needs'),
  });

const shared = [createStep, execStep, runStep, writeStep, installStep, addStep];

/** Recipes read from disk. */
export const recipeSchema = recipeOf([...shared, copyStep]);
/** Recipes designed by the agent: there is no template folder to copy from. */
export const agentRecipeSchema = recipeOf(shared);

export function parseRecipe(data, origin, schema = recipeSchema) {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  throw new UserError(`${origin} is not a valid stack:\n${z.prettifyError(result.error)}`);
}

/** Replace {{name}}-style placeholders. Unknown ones stay, since many templates use {{ }} themselves. */
export function fill(text, vars) {
  return text.replace(/\{\{(\w+)\}\}/g, (match, key) => (Object.hasOwn(vars, key) ? vars[key] : match));
}

export function validateName(name) {
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(name) || name.length > 100 || /[.]$/.test(name)) {
    return 'Use lowercase letters, digits, dashes, dots and underscores, starting with a letter or digit';
  }
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/.test(name)) return 'Windows reserves that name';
  if (name === 'node_modules') return 'That name is reserved';
  return undefined;
}
