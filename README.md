# pi-config

A developer setup for the [pi](https://github.com/earendil-works/pi-coding-agent) coding agent:
Ollama cloud models with pricing and context windows, a Claude Code-style experience, and a small
set of development skills.

This branch (`main`) is the shareable base. My own extras live on the `eric` branch, on top of this
one.

## What's in here

| path | what |
|---|---|
| `settings.json` | default model and provider, theme, packages |
| `models.json` | custom `ollama` provider: cloud models with `cost` (USD per 1M tokens) and `contextWindow` |
| `mcp.json` | MCP servers: `excalidraw` (diagram canvas), run from a Docker image built from its mirror |
| `services/` | Docker Compose services shared by every pi session: SearXNG and the excalidraw canvas |
| `extensions/wordy-footer.ts` | replaces the symbol footer with words |
| `extensions/ollama-add.ts` | `/ollama-add <model>` adds a local or cloud Ollama model to `models.json` with metadata probed from `/api/show` |
| `caveman.json` | settings for the terse-reply package |
| `tools/handy` | builds and installs Handy (dictation) from its mirror pin; `handy keys` repairs the hotkey backend |
| `.github/` | weekly mirror-pin bump workflow and Dependabot config |

Packages installed from `settings.json`. Third-party packages come from mirrors in my `marcantonio-dev` org, pinned to a
commit (see [Mirrors](#mirrors)):

- [`pi-code`](https://github.com/EricMarcantonio/pi-code): the Claude Code experience. It reads
  your `.claude` config (rules, commands, skills, hooks, output styles, MCP, agents) and adds todo,
  checkpoints, memory, web search and subagents
- [`pi-claude-code`](https://github.com/earendil-works/pi-claude-code), mirrored as
  [`marcantonio-dev/pi-claude-code`](https://github.com/marcantonio-dev/pi-claude-code): a pi
  provider that runs on your Claude Code subscription
- [`ECC`](https://github.com/affaan-m/ECC), forked as
  [`marcantonio-dev/ECC`](https://github.com/marcantonio-dev/ECC) (Everything Claude Code): skills, commands, engineering
  rules and session hooks through its Pi adapter. Run `/ecc-doctor` to check it loaded
- [`pi-caveman`](https://github.com/jonjonrankin/pi-caveman), forked as
  [`marcantonio-dev/pi-caveman`](https://github.com/marcantonio-dev/pi-caveman): terse replies. Turn it off with
  `/caveman off`, or remove it from `packages`
- [`EricMarcantonio/skills`](https://github.com/EricMarcantonio/skills), filtered to the
  `clean-code` skill only
- [`agent-browser`](https://github.com/vercel-labs/agent-browser), mirrored as
  [`marcantonio-dev/agent-browser`](https://github.com/marcantonio-dev/agent-browser), and
  [`playwright-cli`](https://github.com/microsoft/playwright-cli), mirrored as
  [`marcantonio-dev/playwright-cli`](https://github.com/marcantonio-dev/playwright-cli): only their
  skills, which teach agents to drive a browser and look at frontend apps. The CLIs themselves
  come from npm (see [Browser tools](#browser-tools))

Not included, because pi regenerates them: `npm/`, `git/`, `bin/`, `auth.json`,
`models-store.json`, `sessions/`.

## Install

You need [pi](https://github.com/earendil-works/pi-coding-agent) and
[Ollama](https://ollama.com), signed in for `:cloud` models.

### Option A: use this repo as your config folder

```bash
git clone https://github.com/EricMarcantonio/pi-config ~/pi-config
echo 'export PI_CODING_AGENT_DIR=~/pi-config' >> ~/.zshrc   # or ~/.bashrc
```

Start pi. It installs the packages listed in `settings.json` on first start. Then set up the
[services](#services) and the [browser tools](#browser-tools).

### Option B: copy into your existing config

```bash
cp settings.json models.json mcp.json caveman.json ~/.pi/agent/
cp -r extensions services ~/.pi/agent/
```

Merge by hand instead if you already have your own `settings.json` or `mcp.json`.

## Services

`services/compose.yml` runs local services in Docker under one project, `pi-services`. The
container names are fixed, so every pi session shares the same containers. Everything listens on
`127.0.0.1` only. You need a Docker-compatible daemon running. Docker Desktop works; on macOS,
[Colima](https://github.com/abiosoft/colima) is a lighter free option that needs no GUI:

```bash
brew install colima docker docker-compose docker-buildx
brew services start colima   # starts the VM now and at every login
```

The Homebrew `docker-compose` and `docker-buildx` packages are CLI plugins. Add
`"cliPluginsExtraDirs": ["/opt/homebrew/lib/docker/cli-plugins"]` to `~/.docker/config.json` so
`docker compose` and `docker buildx` find them.

```bash
cd ~/pi-config   # or wherever this repo lives
docker compose -f services/compose.yml --profile build-only build   # excalidraw images, from the mirror
docker compose -f services/compose.yml up -d searxng excalidraw-canvas
```

This is the one-time setup. At session start the `excalidraw` MCP entry does not call `docker`
directly: it runs a launcher (`~/.local/bin/excalidraw-mcp`) that starts Docker Desktop when the
daemon is down, creates the network, builds the images if they are missing, brings up the canvas and
only then execs the server — so a cold machine no longer reports the server as failed.

- **SearXNG** (`pi-searxng`, http://127.0.0.1:8888) backs `web_search`. DuckDuckGo blocks scrapers,
  and a local SearXNG searches from this machine's own IP. `settings.json` points pi-code at it with
  `webSearch.searxngUrl`. If it isn't running, pi-code runs `webSearch.startCommand` in the background
  when a session loads or a search fails, so you rarely have to start it by hand. The image is pinned
  by digest; `services/searxng/settings.yml` turns on the JSON API.
- **Excalidraw canvas** (`pi-excalidraw-canvas`, http://127.0.0.1:3000) is the live canvas the
  `excalidraw` MCP server draws on. Both images are built from
  [`marcantonio-dev/mcp_excalidraw`](https://github.com/marcantonio-dev/mcp_excalidraw) at a pinned
  commit with its lockfile (`npm ci`). `mcp.json` runs the MCP server through
  `~/.local/bin/excalidraw-mcp` with `docker run --pull never`, so it only ever uses the local build.
  After a `Bump mirror pins` PR moves the commit, rebuild.

No web tool spends model tokens: `webFetch.prompt` is off, so `web_fetch` returns pages as
markdown, and search goes to SearXNG rather than a paid search API.

## Browser tools

The `agent-browser` and `playwright-cli` skills call CLIs that come from npm, not from the mirrors.
Mirroring the git repos doesn't protect a published npm package, so install exact versions that
match the pinned skills and have been out for at least a week:

```bash
npm install -g --before="$(date -v-7d +%F)" agent-browser@0.41.2 @playwright/cli@0.1.23
agent-browser install            # downloads Chrome for Testing
```

`--before` makes npm choose every dependency as it was a week ago. When a `Bump mirror pins` PR
moves either skill, bump these versions to the matching release. agent-browser's npm package
ships its native binaries, so npm's integrity check covers them. Recent npm skips its postinstall
(which would otherwise download the binary from GitHub) unless you allow it; it isn't needed.

## Notes

- **Models**: `models.json` points at `http://127.0.0.1:11434/v1` with `apiKey: "ollama"`. Change
  `baseUrl` if Ollama isn't local. Every model id uses the `:cloud` suffix.
- **New models**: run `/ollama-add <model>` in pi instead of editing the list. `/ollama-add` with
  no argument lists pulled models and the ollama.com cloud catalog that are not added yet. Metadata
  (context window, vision, thinking) comes from `POST /api/show`, and published cloud prices from
  [ollama.com/pricing](https://ollama.com/pricing); then open `/model` to use it.
- **Costs** are USD per 1M tokens at Ollama's standard rates. Off-peak rows are deliberately
  skipped because pi has no time-of-day pricing; that means the footer can overstate actual cost
  during Ollama's off-peak hours. `cacheRead` is the published cached-input rate; Ollama publishes
  no cache-write rate. Models with no published price get `cost: 0`.
- **Context windows**, vision, and thinking flags come from Ollama's `POST /api/show`.
- **Images**: pi only sends image attachments to models whose `models.json` entry lists
  `"input": ["text", "image"]`. Here that's `deepseek-v4.1-flash:cloud`,
  `deepseek-v4.1-flash:1017-cloud`, `glm-5.3-flash:cloud`, `kimi-k3.1-pro:cloud`, and
  `minimax-m3:cloud`. Regenerating `models.json` can drop the field.
- **ECC** is large (hundreds of skills and commands). Its hooks can be tuned with
  `ECC_HOOK_PROFILE` and `ECC_DISABLED_HOOKS`; see its `.pi/README.md`.
- **Footer**: toggle the wordy footer with `/footer-words`; the choice is saved to
  `settings.json` as `wordyFooter`. Delete the extension to restore the default footer.
- **No secrets** are stored here.

## Mirrors

Third-party packages are a supply-chain risk, so they never load straight from upstream. They come
from forks in the [`marcantonio-dev`](https://github.com/marcantonio-dev) org, pinned to a full
commit SHA on each mirror's `vetted` branch.

[`mirror-control`](https://github.com/marcantonio-dev/mirror-control) syncs every mirror from
upstream each week. It never force-pushes, and it moves `vetted` only after a commit has waited a
week. `.github/workflows/bump-mirror-pins.yml` then calls mirror-control's shared `bump-pins`
workflow, which opens a `Bump mirror pins` PR here. It only fast-forwards pins and runs with this
repo's own token, so no third-party app is involved. Nothing changes until that PR is merged.
Dependabot keeps the pinned workflow reference current.

To add a package: fork it into the org (see the `mirror-control` README), then add it to
`settings.json` as `git:github.com/marcantonio-dev/<repo>@<full sha on vetted>`.

My own repos (`pi-code`, `skills`) aren't mirrored or pinned and load from their default branch.

### Apps built from source

A GUI app can't load from a pin, so Handy is compiled from its mirror instead of installed from a
cask: `tools/handy build` checks out the pinned commit, builds the Tauri bundle and installs
`/Applications/Handy.app`.

- Mirror `marcantonio-dev/Handy` (fork of `cjpais/Handy`), `vetted` at `aca8985` — release v0.10.1.
  The clone lives at `git/github.com/marcantonio-dev/Handy`; `mirror-control` adopts the fork on its
  next weekly run and moves `vetted` under the usual cooldown.
- The pin is the `PIN=` line in `tools/handy`, and it is the only thing a bump changes:
  `tools/handy check` → edit `PIN` → `tools/handy build`. Never build `main`, and never take Handy's
  own updater: `createUpdaterArtifacts` is disabled because signing an updater artifact needs
  upstream's release private key, which a local build must not hold.
- Local builds are ad-hoc signed (`Signature=adhoc`, no Team ID) because this Mac has no Developer ID
  certificate. `spctl` rejects such a bundle for downloads, but a locally built bundle has no
  `com.apple.quarantine` xattr and launches normally. Every rebuild is a new code identity, so
  `build` runs `tccutil reset Accessibility com.pais.handy` and the app re-prompts on next launch;
  microphone permission survives.
- **Hotkey backend trap:** Handy's native hotkey backend (`handy_keys`) needs Accessibility, and when
  it cannot start it *persists* its Tauri fallback to `settings_store.json`. That fallback cannot
  register `fn` (`The 'fn' key is not supported by Tauri global shortcuts`) and cannot unregister it
  either (`change_binding error`), so holding the hotkey does nothing and the settings UI errors out.
  `tools/handy build` clears the fallback before launching, and `tools/handy keys` clears it and
  restarts after Accessibility is granted — that is the fix, not a rebind.
- Apple Intelligence (FoundationModels) is stubbed: this Mac has Command Line Tools, not full Xcode.
  Run `sudo xcode-select -s /Applications/Xcode.app` first if that feature is wanted.
- Build deps: `bun` and Rust stable (both Homebrew/rustup) plus Command Line Tools.
