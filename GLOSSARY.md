# Glossary

Terms used in blocksmith.

## blocksmith

- **Stack**: A set of technologies that work together, such as React with Vite and TypeScript.
- **Recipe**: The JSON that tells blocksmith how to build a stack. Built-in, saved and agent-made stacks all use the same format.
- **Step**: One action in a recipe, such as running a command or writing a file.
- **Plan**: The exact commands and files for one project, shown before anything runs.
- **Placeholder**: A name in double braces, such as `{{name}}`, that is replaced for each project.
- **Built-in stack**: A stack that comes with blocksmith.
- **Saved stack**: A stack of yours, kept in `~/.blocksmith/stacks`.
- **Template folder**: Files that a stack copies into the new project.
- **Dry run**: Showing the plan without running it.

## Agent and docs

- **Agent**: Claude working in a loop. It picks a tool, reads the result, and repeats until the recipe is done.
- **Tool**: An action the agent can ask for. It has four: search Context7, read docs, check an npm package and submit a recipe.
- **Context7**: A service with current documentation for software libraries.
- **Library ID**: The Context7 name of a library, such as `/vitejs/vite`.
- **Snippet**: A short piece of documentation or example code.
- **Docs mode**: Taking the scaffold command straight from the docs, without the agent.
- **API key**: A secret that identifies your account to a service.
- **Rate limit**: The number of requests a service accepts in a period of time.

## General

- **CLI**: Command-line interface, a program you use by typing commands in a terminal.
- **Scaffold**: The first set of files and settings of a project.
- **Scaffolder**: The official tool that creates a scaffold, such as `create-vite` or `ng new`.
- **Boilerplate**: Standard code that nearly every project of one kind needs.
- **Package manager**: The tool that installs libraries: npm, pnpm, Yarn or Bun.
- **npx**: A command that runs an npm package without installing it for good.
- **Virtual environment**: A folder that keeps one Python project's packages apart from others.
- **CI**: Continuous integration, running the tests automatically on every change.
