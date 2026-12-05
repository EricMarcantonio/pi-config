# Personal extras (eric branch)

This branch adds my machine-specific setup on top of `main`. Rebase it onto `main` after changing
the base:

```bash
git switch main && git pull && git switch eric && git rebase main
```

What this branch adds:

- MCP servers `home-assistant`, `freecad`, `blender`, `wordcraft`, `figcraft` and `rea` in
  `mcp.json`. They point at paths on my Mac. (`homedepot` was removed: its server lives in a
  machine-local clone that is not present, and `mcp_homedepot` is not published as a package; the
  catalogue skill prices from its cache without it.)
- The ECC package comes from the `marcantonio-dev/ECC` mirror, pinned to the full commit on its
  `vetted` branch like every third-party package — see [ECC pin](#ecc-pin) below.
- Package filters that keep exactly one copy of every skill and prompt (see
  [One name, one file](#one-name-one-file)).
- The full `EricMarcantonio/skills` package (woodbuild, freecad, homedepot and the rest), not
  filtered to clean-code.
- `obra/superpowers`, `pi-graft` and my `pi-ecc` package, plus the `tools/pi-ecc` launcher.
- Extra Ollama models (`deepseek-v4.1-flash:1017-cloud` as default, `glm-5.3`) and a local
  llama.cpp provider in `models.json`.
- `extensions/herdr-agent-state.ts`, installed and managed by herdr.

Web search, subagents and the Claude Code provider come from `main` (pi-code, SearXNG in
`services/`, pi-claude-code), so this branch no longer carries `searxng-suite`, `pi-subagents`
or `pi-claude-bridge`.

The notes below are the original setup notes for those extras.

## ECC pin

`settings.json` installs ECC as `git:github.com/marcantonio-dev/ECC@<full sha on vetted>`, which is
the same rule as every other third-party package in [README § Mirrors](README.md#mirrors): upstream
`affaan-m/ECC` → fork `marcantonio-dev/ECC` → `vetted` branch, advanced only by
`marcantonio-dev/mirror-control` after a one-week cooldown, then carried here by the weekly
`Bump mirror pins` PR that rewrites `settings.json`. Do not point ECC at a hand-made mirror or at
`main`: `main` is ahead of what the cooldown has cleared.

The current pin, `c05b2d6` (2026-10-01), is the `vetted` tip; `main` is `8abdf32` (2026-11-16) and
will arrive on its own. To take a pin early, run the workflow by hand
(`gh workflow run bump-mirror-pins.yml`) and merge the PR it opens.

## One name, one file

Pi's startup diagnostics report a collision for every skill, prompt, extension or theme name
declared by two packages, and it does that even when the two files are identical. Three filters in
`settings.json` keep the set unique:

| Name | Loaded from | Filtered out |
|---|---|---|
| `clean-code` | `pi-ecc` (pi-tuned copy; the design in pi-ecc's own README) | `!plugins/clean-code/skills/clean-code` in the `skills` package |
| `continuous-learning`, `eval-harness`, `security-review`, `strategic-compact` | `marcantonio-dev/ECC` (superset of pi-ecc's re-cut) | `!skills/<name>` in `pi-ecc` |
| `/build-fix`, `/checkpoint`, `/learn`, `/refactor-clean`, `/update-docs` | `marcantonio-dev/ECC/commands` | `!prompts/<name>.md` in `pi-ecc` |

`pi-ecc` keeps what nothing else provides: its session-memory + compaction-hint extension, its
`/e2e` `/eval` `/verify` prompts, and its six subagents. Verify with:

```bash
pi --print --tools read "list every skill"      # or the diagnostics at startup
```

A new ECC pin can add a skill or command that collides again: the collision line names the winner
and the loser, and the fix is one more `!path` entry on `pi-ecc` (keep ECC as the winner) or on ECC
(keep pi-ecc's).

## Setup notes

- **Home Assistant MCP**: `~/.local/bin/ha-mcp-proxy` reads the long-lived token from 1Password
  (`op://Private/HA Long Lived Key/password`) and speaks streamable HTTP to the HA MCP integration
  at the tailnet name `home-assistant.tailfda13f.ts.net:8123` (the tailnet IP changes). It exports
  `mcp==1.12.4` and `pydantic<2.12` because mcp-proxy's release fails on newer versions with
  `ImportError: cannot import name 'request_ctx'` / `eval_type_backport`. `op` needs a CLI session:
  with no session the proxy exits immediately with `run 'op signin'` instead of hanging on an
  authorization prompt stdio can never answer.
- **Excalidraw MCP**: `~/.local/bin/excalidraw-mcp` starts Docker Desktop if the daemon is down
  (up to 120 s), creates the `pi-services` network, builds the two excalidraw images when they are
  missing, brings up the canvas container, then `exec`s `docker run -i --rm --pull never`. `mcp.json`
  just calls that wrapper, so a session no longer reports a failed server merely because Docker was
  not running.
- **Home Depot MCP** (removed from `mcp.json`): it pointed at `mcp-servers/mcp_homedepot/dist/index.js`,
  a machine-local clone that is gitignored and absent here. To restore on a new machine:
  ```bash
  git clone https://github.com/sstepanovvl/mcp_homedepot.git ~/.pi/agent/mcp-servers/mcp_homedepot
  cd ~/.pi/agent/mcp-servers/mcp_homedepot && npm install && npm run build
  ```
  Pinned to upstream commit `8ef0178`. Its tools are `hd_search`, `hd_product`, `hd_store_availability`, `hd_stores`; `HD_DEFAULT_STORE=7011` is set in `mcp.json`.
- **Skills**: none are bundled here. The skills this config used to carry now live in a
  plugin marketplace, published as a pi package:
  [github.com/EricMarcantonio/skills](https://github.com/EricMarcantonio/skills). pi
  installs it from `settings.json`'s `packages` entry:

  ```bash
  pi install git:github.com/EricMarcantonio/skills
  ```

  The clone lands in `git/github.com/EricMarcantonio/skills/` (this directory is
  gitignored), and the skills load from `plugins/*/skills/`. Engine tests, run from the
  clone:

  ```bash
  python3 -m unittest discover \
    -s plugins/woodbuild/skills/woodbuild-engine/scripts/tests \
    -t plugins/woodbuild/skills/woodbuild-engine/scripts
  ```

  Because the entry is shared in `settings.json`, a colleague who clones this config
  gets the author's public plugin package cloned and loaded by pi on first start;
  `PI_OFFLINE=1` skips it.

- **Offline archive**: the packages installed from `settings.json` `packages` are
  mirrored to a private repo, `EricMarcantonio/pi-vendor-archive`
  (cloned at `~/pi-vendor-archive`), so a package vanishing upstream cannot make this
  config unrebuildable. A `pi-vendor` skill in
  [EricMarcantonio/skills](https://github.com/EricMarcantonio/skills) reports drift and
  refreshes it; the archive rebuilds itself
  without the skill via `restore.sh`. That repo has independent history and is **never
  merged into this one**. Not covered: the pi CLI
  itself, `~/blender_mcp`, `mcp_homedepot`, and `uvx freecad-mcp`.
- **Build workspaces**: a build's `spec.json`, price cache, `decisions.md` and
  `out/` live outside this repo in `~/Documents/woodbuild/<slug>/` (the convention
  `building-from-reference` owns). Not versioned.
- **Ollama models**: `models.json` points at `http://127.0.0.1:11434/v1` with `apiKey: "ollama"`. Change `baseUrl` if your Ollama isn't local. All model ids use the `:cloud` suffix.
- **Costs** are USD per 1M tokens at Ollama's standard rates from `ollama.com/pricing` (pi has no
  time-of-day pricing). `/ollama-add` fetches published prices; off-peak rows are skipped so the
  footer does not underestimate. Models without a published price get `cost: 0`.
- **Context windows**, vision, and thinking flags come from Ollama's `POST /api/show`.
- **Vision / image input**: pi only forwards image attachments to models whose `models.json` entry lists `"input": ["text", "image"]`. Without it the model silently receives text only. Current image-capable cloud models: `deepseek-v4.1-flash:cloud`, `deepseek-v4.1-flash:1017-cloud`, `glm-5.3-flash:cloud`, `kimi-k3.1-pro:cloud`, `minimax-m3:cloud`. Regenerating `models.json` can drop the `input` field, so re-add it if attachments stop reaching the model.
- **MCP servers**: `mcp.json` configures MCP servers for pi's built-in MCP support (global scope, applies to all projects; no extension package needed). Stdio servers: `home-assistant`, `freecad`, `blender`, `wordcraft`, `figcraft`, `rea`, plus `excalidraw`. Servers connect at session start; a slow server's tools appear once it connects. `freecad` (`uvx freecad-mcp`) bridges to a running FreeCAD instance over its RPC socket (default port 9875); tools register as `mcp__freecad__*` (17: `create_document`, `create_object`, `edit_object`, `delete_object`, `execute_code`, `execute_code_async`, `execute_code_headless`, `get_async_status`, `get_view`, `insert_part_from_library`, `get_objects`, `get_object`, `get_parts_list`, `reload_document`, `list_documents`, `get_rpc_status`, `run_fem_analysis`); inspect with `/mcp` or `pi mcp list`.
  `excalidraw` runs through `~/.local/bin/excalidraw-mcp`, which starts Docker Desktop and the canvas
  before `docker run`. `homedepot` was removed; the engine reaches the catalogue through the
  `plugins/homedepot/skills/homedepot-catalogue/scripts/homedepot_adapter.py` inside
  the installed package clone (`--adapter`); without it the engine prices from the
  cache only and reports tax as zero.
  `blender` runs `uv --directory ~/blender_mcp/mcp run blender-mcp` against a
  machine-local clone (gitignored, not in this repo) and needs the Blender addon
  side running inside Blender:
  ```bash
  git clone https://projects.blender.org/lab/blender_mcp.git ~/blender_mcp
  ```
- **MCP config path**: pi reads the global MCP config from `<config dir>/mcp.json`, i.e. `PI_CODING_AGENT_DIR/mcp.json`, falling back to `~/.pi/agent/mcp.json`. Since this setup symlinks both `~/.cache/pi-ts/mcp.json` and `~/.pi/agent/mcp.json` into this repo, edit `~/pi-config/mcp.json` and it is picked up either way:
  ```bash
  ln -sfn ~/pi-config/mcp.json ~/.pi/agent/mcp.json
  ln -sfn ~/pi-config/mcp.json "$PI_CODING_AGENT_DIR/mcp.json"
  ```
  Restore them on any machine, or MCP servers silently do not load.
- **FreeCAD MCP install** (two halves — MCP server + in-FreeCAD addon):
  ```bash
  brew install uv                       # provides uvx; freecad-mcp is fetched on demand
  git clone --depth 1 https://github.com/neka-nat/freecad-mcp.git /tmp/fc-mcp-src
  mkdir -p ~/Library/Application\ Support/FreeCAD/v1-1/Mod
  cp -r /tmp/fc-mcp-src/addon/FreeCADMCP ~/Library/Application\ Support/FreeCAD/v1-1/Mod/
  ```
  Then restart FreeCAD. The RPC server also needs to be running: either pick the **MCP Addon** workbench and click **Start RPC Server**, or pre-seed auto-start by writing `~/Library/Application Support/FreeCAD/v1-1/freecad_mcp_settings.json`:
  ```json
  { "remote_enabled": false, "allowed_ips": "127.0.0.1", "auto_start_rpc": true }
  ```
  FreeCAD 1.1 user dir is `.../FreeCAD/v1-1/` (1.0 uses `v1-0/`). Launching FreeCAD via `open -a FreeCAD` right after adding the addon did not bring the RPC port up; launching the binary directly did, and later launches were fine. Verify with `nc -z 127.0.0.1 9875`.
- **No secrets** are stored here (`apiKey` is the literal `"ollama"`).
- **Wordy footer**: `extensions/wordy-footer.ts` replaces pi's symbol footer (`↑ ↓ R W CH`) with words (`input`, `output`, `cache-read`, `cache-hit`, `cost`, `context`). When subagents have run it splits cost into `chat` / `subagent` / `total` (child cost comes from the `subagent` tool result's `details.totalCost`, which already includes nested children); `context` is a bare percentage of the model window, with `/1M` window size omitted. Toggle at runtime with `/footer-words`; the choice is saved to `settings.json` as `"wordyFooter"`, so it syncs across machines. Delete the extension file to restore the default footer permanently.
