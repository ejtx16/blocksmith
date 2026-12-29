<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg">
  <img src="assets/banner.svg" alt="blocksmith" width="560">
</picture>

A CLI agent that scaffolds a project for any tech stack. It reads the current docs through Context7, runs the official scaffolder, then writes a `README.md` and a `GLOSSARY.md` for the new project.

- **Any stack:** 14 are built in, and any other is looked up in Context7
- **Current docs:** setup commands are checked against Context7, not against memory
- **Agent:** describe an app in plain words and Claude designs the project
- **Cross-platform:** macOS and Windows, with Node.js 20.17 or newer
- **Extendable:** a stack is one JSON file, or a folder with template files

Terms are explained in [GLOSSARY.md](GLOSSARY.md).

## Install

Run this in any folder, in Terminal on macOS or PowerShell on Windows. You need Node.js and Git:

```sh
npm install -g github:ejtx16/blocksmith
```

- **Keep the `github:` part:** plain `blocksmith` on the npm registry is someone else's package
- **Update it:** run the same command again
- **Check it:** `blocksmith --version`
- **Permission error on macOS:** install Node with nvm or Homebrew instead of using `sudo`
- **Script error in PowerShell:** if Windows blocks `blocksmith.ps1`, type `blocksmith.cmd` instead
- **Remove it:** `npm uninstall -g blocksmith`

To install your own copy after changing the code:

```sh
git clone https://github.com/ejtx16/blocksmith.git
cd blocksmith
npm pack
npm install -g ./blocksmith-1.0.0.tgz
```

- **`Invalid package, must have name and version`:** `npm pack` ran outside the `blocksmith` folder. Run `cd blocksmith` first

## Use

```sh
blocksmith                                   # asks what to build, step by step
blocksmith new shop --stack react             # built-in stack
blocksmith new shop --stack qwik             # any other stack, found through Context7
blocksmith new shop --prompt "Vue app with Pinia, Tailwind and Vitest"
blocksmith new shop --stack next --dry-run   # show the plan and stop
blocksmith list                              # built-in stacks and yours
blocksmith docs nuxt "server routes"         # search the docs
```

- **Package manager:** `--pm npm`, `pnpm`, `yarn` or `bun`
- **Skip steps:** `--no-install`, `--no-git`, `--no-docs`
- **Scripts and CI:** `--yes` runs a built-in or saved stack without asking
- **Everything else:** `blocksmith --help`

## How a stack is chosen

- **Known stack:** its recipe runs. Context7 confirms that the setup command is still the documented one, and warns if not
- **Unknown stack, or `--prompt`, with Claude:** the agent searches Context7, checks npm packages and submits a recipe
- **Unknown stack without Claude:** the official scaffold command is taken straight from the Context7 docs
- **Old Node.js:** if the latest scaffolder does not support your Node.js, the newest one that does is used, and you are told

## Turn on the agent

The agent is optional. It uses the Claude API, which is billed to your Claude Console account.

```sh
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

- **Model:** `claude-opus-5-6`. Change it with `--model`
- **Data retention:** this model needs 30-day retention. With zero data retention, use `--model claude-opus-5-5`
- **Refused requests:** with the default model, a request stopped by a safety filter is retried on another Claude model
- **Turn it off:** `--no-agent`

## Context7

- **Key:** not required. `CONTEXT7_API_KEY` raises the rate limit, and a free one is at [context7.com/dashboard](https://context7.com/dashboard)
- **Cache:** answers are kept for 24 hours in `~/.blocksmith/cache`
- **Offline:** built-in stacks still run without docs, though the scaffolders themselves need the internet

## Safety

- **Approval:** the full plan is shown before anything runs
- **Agent and docs plans:** these always ask, even with `--yes`. Only `--trust` skips the question
- **No shell:** commands start directly, so text from a page cannot chain a second command
- **Files:** a stack can write only inside the new project, and never into a folder that has files in it
- **What is sent:** Context7 gets the stack name and your docs questions. Claude gets your description, the project name, your operating system and your Node.js version

## Add your own stack

```sh
blocksmith stack init my-react    # writes my-react.json, ready to edit
blocksmith stack add my-react.json
blocksmith new shop --stack my-react
```

- **Keep what the agent made:** add `--save-as my-stack` to `blocksmith new`
- **Replace a built-in stack:** give yours the same `id`
- **Share with a team:** commit the file, and others run `blocksmith stack add` or `--stack ./my-react.json`
- **Template files:** use a folder with `stack.json` and a `template` folder, as in [stacks/express](stacks/express)
- **Dotfiles in templates:** name them `_gitignore`, and they become `.gitignore`

A stack has these parts:

- `id`, `name`, `description`, `aliases`: how it is listed and found
- `requires`: programs that must be installed, such as `python`
- `docs`: Context7 `library`, `query`, and the text to `expect` in the answer
- `commands`: everyday commands for the README. Scripts in `package.json` are found automatically
- `glossary`: terms for the glossary
- `interactive`: `true` lets the scaffolder ask its own questions
- `steps`: what to do, in order

Steps:

- `create`: run an npm initializer, such as `vite@latest`
- `exec`: run a package once, like npx
- `run`: run any other command
- `write`: write one file
- `copy`: copy a template folder
- `install`: install the dependencies
- `add`: add packages, with `"dev": true` for dev dependencies

Placeholders, for arguments and files:

- `{{name}}`: project name
- `{{module}}`: project name as an identifier, `my-app` becomes `my_app`
- `{{pm}}`: package manager
- `{{python}}` and `{{venvPython}}`: system Python, and the Python in the project's `.venv`

## Code

- `src/cli.js`: commands and prompts
- `src/banner.js`: the icon in the terminal
- `src/recipe.js`: the stack format
- `src/registry.js`: finds, adds and saves stacks
- `src/context7.js`: Context7 client
- `src/discover.js`: finds scaffold commands in docs
- `src/agent.js`: the Claude agent and its tools
- `src/engine.js`: turns a stack into a plan and runs it
- `src/pm.js`, `src/npm-registry.js`: package managers, and Node.js compatibility
- `src/project-docs.js`: writes the README and glossary of new projects
- `stacks/`: built-in stacks
- `assets/`: the logo, plus the README banner and the icon for light and dark
- `npm test`: runs the tests. [CI](.github/workflows/ci.yml) runs them on macOS and Windows
