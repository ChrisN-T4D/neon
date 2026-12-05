# Neon

Neon is a personal AI assistant that runs on your own machine. It puts one chat in front of Claude Code, Codex and OpenCode, and every one of them works through the same gateway. The gateway keeps secrets away from all engines and private data away from cloud engines. It also turns anything risky (deleting files, pushing code, changing system config) into an approval card you click before it runs. The Job Board is part of Neon: cards that run coding agents on your projects. Memory, a phone app, scheduled jobs and a separate maintenance channel come with it, and Writing, Grading, Money Matters and more are modules you can switch on.

## What you need

- A Linux machine with Docker, Docker Compose 2.20 or newer, OpenSSL, Node.js at `/usr/bin/node`, and a working systemd user session. Your user must be able to run Docker.
- At least one engine: a Claude subscription or Anthropic API key, a ChatGPT plan with Codex, an API key for OpenCode, or a local model (the bundled Ollama container, or any OpenAI-compatible server you already run).
- Host names that point at the machine: Neon, the sign-in page and the Job Board (plus the maintenance channel, the phone gateway and Money Matters if you use them), for example `neon.home.arpa`, `auth.home.arpa`, `board.home.arpa`, `maint.home.arpa`. Use DNS, your router, or `/etc/hosts` on each computer you browse from.
- About 20 GB of free disk for the images and search models, more for local models.

## Quick start

1. `git clone` this repository (or copy the folder) to the machine and `cd` into it. `./install.sh` checks Docker and Compose and then runs setup for you.
2. Answer the setup questions when `./install.sh` starts them: your name, a sign-in user name and password, the host names, certificates, two-factor sign-in, time zone, the folder Neon works in, and the add-ons and modules (see below). Setup generates every secret and writes `.env`, `config/`, `secrets/`, `authelia/config/` and `traefik/dynamic/`.
3. Accept the installer’s offer to build and start Neon, or run `./neon up` later. The first build takes a while.
4. Open Neon and use Settings → Engines to connect the engines you will use. The image includes Claude Code, Codex and OpenCode; each still needs its own account or provider sign-in. Alternatively, sign in from the host:
   - `./neon login claude`: Claude Code starts. Type `/login`, follow the link, then `/exit`.
   - `./neon login codex`: prints a device code to enter at the address it shows.
   - `./neon login opencode`: pick a provider and paste its API key.
   - The Job Board's agents have their own sign-ins: `./neon login board-claude`, `board-codex`, `board-opencode` (only the ones you want cards to use).
5. Open `https://<Neon's address>` and sign in with the account from step 2, if you have not already.

With self-signed certificates (the default) the browser warns once per host name. Accept it for each name.

## Install Neon on a PC or phone

These are companion installs for a running Neon server. Pair each device in **Settings > Devices**; the Linux server setup above does not install them automatically.

**One version for everything.** Neon (the web app and server), the phone app and its gateway, and the PC tray and node all share one version: this is **0.9.15**, and its [GitHub Release](https://github.com/ChrisN-T4D/neon/releases/tag/v0.9.15) carries the phone APK and the PC installer built from the same commit. **Settings > Devices** shows Neon's version next to every PC's, the phone gateway's and each connected phone's, and marks any that differ; the PC tray says so too and offers the download. Install the apps from the release with the same number as your Neon. See [Updating](#updating).

### Windows PC: tray app and node

The PC's visible app is an **Electron tray app** (quick chat and the full window); it runs the Neon node as its child process so Neon can work on that PC. Download the Windows installer, [`neon-pc-setup.exe`](https://github.com/ChrisN-T4D/neon/releases/download/v0.9.15/neon-pc-setup.exe) (0.9.15), from the GitHub Release. The PC does not need Git or Node.js.

1. Download and run [`neon-pc-setup.exe`](https://github.com/ChrisN-T4D/neon/releases/download/v0.9.15/neon-pc-setup.exe) on the PC, or download it from **Settings > Devices** in your running Neon. It installs the tray app and bundled node for this Windows user.
2. In the same Neon screen, choose **Pair a device**, choose Windows and make a code. When the PC app opens, enter Neon's address and the eight-digit code within 10 minutes. The app then asks that Neon where it signs you in and fills in the **Sign-in server (Authelia)** box; check it is yours (correct it if not) and connect. Only Neon and that sign-in server open inside the app's windows. A PC paired with an older installer asks the first time Neon sends it to sign in.
3. Check that the PC shows as online in **Settings > Devices**, with the same version as Neon. When Neon is newer, the tray menu says **Update available** and downloads the installer; run it, and the saved pairing is reused.

The installer is offered only after the Neon owner builds it and places `neon-pc-setup.exe` in this install's `downloads/` folder. If the download is absent, the [PC node guide](app/devices/agents/node/README.md) has the source-based installer. The [tray app guide](app/devices/agents/tray/README.md) explains how to build the `.exe`. A Linux PC uses `app/devices/agents/node/install-linux.sh` as described in the node guide.

The Windows installer is currently unsigned, so Windows may show an unknown-publisher warning. The **Settings > Devices** download shows its SHA-256 checksum for verification.

### Android phone: app and gateway

The latest Android app is **Neon phone 0.9.15** (`app.neon.phone`): download [`neon-phone-0.9.15.apk`](https://github.com/ChrisN-T4D/neon/releases/download/v0.9.15/neon-phone-0.9.15.apk) from the [GitHub Release](https://github.com/ChrisN-T4D/neon/releases/tag/v0.9.15) (SHA-256 `995b5c9e274019df5f35f89d9fbfb8751b4181fb0174298fbdb751a0df7aa406`). It carries no install's addresses: on first start it asks for your Neon address, asks that Neon where it signs you in (your Authelia), and shows that for you to keep or correct; only those two open inside the app. **Settings > Change Neon server** asks again. It updates 0.9.10 to 0.9.14 in place, keeping the pairing; its settings screen shows its version. If the phone has the older Neon 0.9.0, uninstall it first: that APK was signed with a different key, so Android cannot update it in place.

Switch on the **Phone** module in setup or `./neon addons`, give its gateway a host name the phone can reach, and run `./neon up`. In **Settings > Add-ons > Phone**, download the Android app and install the APK on the phone. If the card says the APK is missing, put the release APK in this install's `downloads/` folder:

```sh
mkdir -p downloads
gh release download v0.9.15 -R ChrisN-T4D/neon -p neon-phone-0.9.15.apk -O downloads/neon-phone.apk
```

(Or download it in a browser signed in to GitHub and save it there as `neon-phone.apk`.) The card picks the file up at once; press **Check again**. To build the app yourself instead, run `./modules/phone/android/build.sh` and copy the APK it makes to `downloads/neon-phone.apk`.

Then pair the phone with the gateway (text chat works without it; pairing adds voice, phone actions and approval notifications):

- **Easiest, on the phone:** in the Neon app tap **⚙ > Neon settings > Devices** and **Pair this phone**. Neon makes the code and hands it, with every gateway address, to the app, which tries each one (Tailscale, then the home Wi-Fi address) and shows on that page whether it worked. Then allow notifications, battery, display over other apps and the microphone in **⚙ > Phone app & pairing**.
- **By hand, from a computer:** **Settings > Devices > Pair your phone > Make a phone code** shows the gateway address, the code and a 5-minute countdown. In the app tap **⚙ > Phone app & pairing**, enter both under **Phone gateway** and tap **Pair**. A Tailscale address (100.x) needs Tailscale on the phone; the address starts with `http://` (if `https://` is typed by mistake for a home or Tailscale address, the app tries `http://` itself). Any name is made to fit (lowercase letters, digits, hyphens).

Errors say what to do: a code that is wrong, expired or used says to make a new one; an unreachable gateway says to turn on Tailscale or join the home Wi-Fi. See the [phone guide](modules/phone/README.md).

## Add-ons and modules

Pick them in setup. Change them later with `./neon addons`, then `./neon up` (which restarts what needs it).

You can also install one by clicking: **Settings > Add-ons > Install**. Neon shows what it will do, then asks the host helper to start the add-on's containers (only the fixed `install-addon-<module>` actions the helper builds from `modules/*/module.json`), saves the switch and the few values it needs to `addons.json` in Neon's config folder, and restarts itself. An add-on whose containers your Compose files do not define says so instead of failing. Each add-on that is on says one true thing: **connected** (nothing left to do but use it; for the ones that talk to a service, Neon has just tested it, and the test is repeated at most once a minute or when you press Check again), **needs setup** (a **Finish setup** button leads to what is missing) or **needs fixing** (a red explanation and a **Fix** button: containers not defined or stopped, a service that refuses or does not answer, a needed add-on that is off). Anything that needs you is listed first. Add-ons that connect Neon to something outside it (Home Assistant, Nextcloud, Railway, CAD, Money Matters, the phone) open a guided card instead: what it is, how to get one or use the one you have, the values and write-only token boxes to connect it, and a **Test connection** button that says in plain words what is wrong. Money Matters and the phone can also be pointed at a service you already run ("I already run it": an address, and for a phone gateway its three tokens). Neon's own sign-in to Money Matters is a button too: it opens Money Matters' approval page in a new tab, finishes by itself when you come back, and restarts Neon so its tools appear (`./neon login moneymatters` still works from a terminal). The phone card offers the Android app from `downloads/neon-phone.apk` (build it with `modules/phone/android/build.sh`) with a link to copy and the side-loading steps. **Memory** is built the same way: "Run Memory with Neon" makes the two tokens its containers and Neon share (`secrets/memory`, never replaced), starts memq and qmd, restarts Neon and connects it; or "I already run it" takes your vault's two addresses and tokens. Once connected, **Settings > Memory > Add to memory** sets up the structure for you: a short interview about yourself (a few notes, the first ones always loaded), folders of notes or uploaded files, Markdown, text, HTML, **PDF and Word (.docx)** (a folder becomes a project; your local model picks out what is worth keeping, or each file is kept as a note; a PDF is read in a locked-down child process that can only read its own PDF library, and scanned PDFs and pictures of text (PNG, JPG, TIFF) are read with OCR by a separate `ocr` container, which comes with the bundled Memory: it holds nothing of Neon's, has no route out, a read-only filesystem and hard limits, and takes English by default (build the image with `--build-arg OCR_LANGS="eng deu"` and set `modules.memory.ocrLanguages` to `eng+deu` for more); OCR can make mistakes, so Neon marks what it read that way. Without that container a scan is reported, not guessed at), and pasted notes. Everything goes through memq's proposals (secrets and student data are refused), waits for your review unless you choose to file at once, and only your local model ever reads the text. Files already read are remembered, so importing again does only what is new, and the Index documents job leaves out any file whose text looks like it holds a secret. Tokens and device pairing stay separate steps; the add-on lists them once it is on. `./neon addons` clears `addons.json`, so the host's pick is then the whole story. After updating Neon, restart the helper (`systemctl --user restart neon-compose-helper`) so it learns new actions.

| Add-on / module | What it does | Needs |
|---|---|---|
| Terminal | A real shell in the Coding tab, in the workspace container (tmux, so it survives closing the tab) | nothing |
| Browser | A headless browser Neon can drive, shown live in the Stage's Website tab | nothing |
| Web search | `web_search` and `web_fetch` | the SearXNG container (started for you) |
| Local model | Private mode, chat summaries, screenshot descriptions, `ask-local` for card agents | the Ollama container, or the URL of your own OpenAI-compatible server |
| Auto Review | The local model rates each risky-command card (it records its verdict until you switch it to live) | Local model |
| Home Assistant | Lights, media, climate, to-dos and calendar | your HA URL; a long-lived token in Settings > Tokens as `homeassistant` |
| Nextcloud | List/read over WebDAV; nc_put writes UTF-8 text files up to 200 KB after showing the path and exact content on an approval card. Existing files are replaced only if unchanged since the card was created. Cloud models cannot write in student-data folders; use Private mode there. | your WebDAV URL and user; an app password in Settings > Tokens as `nextcloud` |
| Email (Gmail) | Search and read your Gmail (receipts, confirmations, bills); organizing and sending are per-account switches, off until you turn them on, and each use asks first ([docs/EMAIL.md](docs/EMAIL.md)) | a Google OAuth client (the card walks you through it) and each Gmail account connected by a click |
| **Writing** (module) | The document workbench tab: Word documents in `~/workspace/Documents`, with Neon as a collaborator (margin notes, suggestions, drafts). Each document has its own chat. Already run a workbench? Settings > Add-ons > Writing > "I already run it" uses it as it is (nothing is copied); one that only accepts the assistants' document bridge from its own machine is reached through the private relay (`docs/SIDE-RELAY.md`). | nothing |
| **Grading** (module) | Rubric grading of papers on the private local model: per-criterion scores and comments, batches, feedback documents, Canvas import. Papers stay on this machine. | Writing and Local model |
| **Money Matters** (module) | A personal finance app (MoneyMatter, AGPL-3.0) in its own tab, and Neon's `mm_find` / `mm_describe` / `mm_call` tools | its host name; see below |
| **Memory** (module, on by default) | A vault of notes every engine can search; assistants propose notes and you keep or drop them in Settings > Memory. Chats can be archived into it. Bundled, or pointed at a vault you already run. | nothing |
| **Phone** (module) | Your Android phone as a device: its tools, approval cards on the phone, voice. Build the app from `modules/phone/android`, pair it in Settings > Devices. | its host name |
| **CAD** (module) | CadQuery parts built on a paired Windows PC, with a 3D viewer in the Stage | a paired PC; see `modules/cad/pc/README.md` |
| **Maintenance channel** (module, on by default) | A separate way in for repairs when Neon is broken: Omnigent with its own engines, always two-factor, owner only | its host name |
| **Railway** (module) | Your Railway projects through `railway_api`; any change asks first | a Railway token in Settings > Tokens |
| **Connections** (module) | Other MCP servers you attach, each with a list of the tools Neon may use and how | `config/modules.json` |
| **Site map** (module) | A guide you write to where things live (machines, projects, services), offered to every engine as `lab_map` | `config/site-map.md` |
| **Rental** (module) | Your rental management app as a Stage tab | its address in `config/modules.json` |
| **Dev previews** (module) | Dev servers you are working on, shown in Neon behind its sign-in | `config/modules.json` |
| **Room organizer** (module) | Tidy a room with Neon: an interview, photos read only by the local model, a plan, small guided steps | Local model |

The **Job Board** is always on: its own tab and host name, cards that run a coding agent in a project folder under `~/workspace`, and Neon's `board_*` tools. Neon picks each card's engine from Settings > Engine roles. A card that finishes or fails reports back into Neon's chat.

Ollama starts empty. Download a model with `./neon model pull qwen3:8b` (or the model you named in setup). With an NVIDIA GPU and the NVIDIA Container Toolkit, say so in setup and Ollama will use it.

**Money Matters, first time:** in its tab, click **Sign in with Authelia**. Because you are already signed in to Neon, it goes straight through (no password) and makes your Money Matters account from your sign-in (the email you gave setup); an account you made there earlier with that same email is linked instead. Money Matters then keeps you signed in on its own. Then run `./neon login moneymatters` so Neon can use it. Open the link it prints and approve. Your browser lands on a Neon page that asks you to copy the address back into the terminal. Then run `./neon restart`.

After pasting a token in Settings > Tokens, run `./neon restart`.

### Module settings you write yourself: `config/modules.json`

Setup only switches modules on. Settings that are particular to you go in `config/modules.json`, which setup never touches (then `./neon restart`). For example:

```json
{
  "cad": { "device": "my-pc", "dir": "C:\\Users\\me\\cad" },
  "homeAssistant": {
    "reminders": { "script": "remind_me", "profiles": ["Home", "Work"] },
    "extraTools": { "intent_script__FamilyWhatsDue": { "as": "ha_family_whats_due" }, "script__phone_timer": { "as": "ha_phone_timer", "tier": "safe" } }
  },
  "connections": { "servers": { "registry": { "url": "http://192.168.1.10:8953/mcp", "token": "registry", "tools": { "list_devices": {}, "how_do_i_reach": {} } } } },
  "rental": { "url": "https://rental.home.arpa/landlord" },
  "devPreviews": { "apps": [ { "id": "shop", "label": "Shop", "target": "http://192.168.1.20:5173" } ] },
  "sitemap": { "file": "site-map.md" }
}
```

Tokens are never written there: save them in Settings > Tokens and refer to them by name. Each module's `module.json` lists its settings.

## Settings

- **Engine roles, Gateway rules, Soul, Tokens, Auto Review:** which engine does what, the walls, Neon's persona, saved tokens.
- **Devices:** pair a PC (Linux or Windows) or the phone with a one-time code.
- **Memory** and **Instructions:** review what the assistants proposed to remember; edit the one set of instructions every CLI reads (Claude Code, Codex and OpenCode, in every container).
- **Schedules:** everything on Neon's clock: chat archive, memory distilling, search re-indexing, document indexing, due dates and a weekly board review, a health check, daily repo snapshots, plus your own watches and scheduled questions. A failing job shows on Home and on the phone.
- **Maintenance:** the maintenance channel's address and whether it answers.

Every engine also gets a built-in coding skill (`coding-practices`): how to structure, change, test and review code, with a checklist before it says work is done.

## One sign-in

One Authelia sign-in covers Neon and every workbench: the Job Board, Writing, Grading and the terminal, and Money Matters once its account is linked. With two-factor on, you enter the code once per sign-in. The sign-in lasts 12 hours (2 hours of inactivity ends it sooner); tick **Remember me** on the sign-in page to stay signed in for a month. Money Matters keeps its own session, made from the same sign-in: its **Sign in with Authelia** button goes straight through while you are signed in to Neon. If the Job Board's sign-in has ended, its tab says so and offers **Sign in** in a new tab instead of showing a blank frame.

The engines are separate: Claude, Codex and OpenCode (and the Job Board's own agents) each need their own sign-in once, with `./neon login`. Those are your AI accounts, not Neon logins.

### Engines and browser sign-in

Open Settings → Engines to see live state for Claude, Codex and OpenCode: not installed, installing, signed out, or ready. Codex uses device authentication and shows its link and code in the panel. Claude uses the installed `claude setup-token` flow (Claude 2.1.330 and later) and shows only its browser link and paste-back code; the token is never echoed. OpenCode asks for a provider and API key; the key is sent once to the engine container and is never returned or logged. Board and Maintenance show their own-container sign-in commands only when those services are installed: `./neon login board-claude`, `board-codex`, `board-opencode`, or `./neon login maint-claude`, `maint-codex`, `maint-opencode`. These commands keep each add-on's credentials in its own volume.

When the Local model add-on is enabled, Settings → Engines has a separate local-model row for its base URL, model name and optional API key. Choose **Direct local** under Private chat runner to connect to the configured OpenAI-compatible server without OpenCode. Choose **OpenCode** to keep using the existing path. Save and restart Neon for the choice to apply. Direct local sends tool requests through the Neon gateway and stores its conversation threads in Neon's private data directory. Save updates `neon.json`; the current runner loads provider config at startup, so the panel says a restart is required for new chat turns. Test sends one short prompt; a successful test is shown as `ready (local model)` even though OpenCode has no provider login. A failed test returns only a generic error. If the config file is not writable, the panel says that `./neon setup` and a restart are required.

Installing or restarting an engine asks for confirmation and uses the host-side `neon-compose-helper` user service. The service listens only on its private Unix socket and has a fixed action allow-list; Neon never receives the Docker socket. Run `./neon setup` once to install and enable it. If it is unavailable, Settings shows the fallback host command. The side-by-side stack is supported by `./neon login` as well: it reads `COMPOSE_FILE` (or an explicitly supplied compose-file environment) instead of assuming the default stack.

## Engines and models

- Neon picks an engine for each message, or you pick one in the chat. Settings > Engine roles decides which engine and model does which kind of job, for chat and for Job Board cards.
- OpenCode uses the local model when that add-on is on and OpenCode is selected for Private chat. To run it on a cloud model instead, give it a model such as `anthropic/claude-sonnet-5-5` in Engine roles. It then counts as a cloud engine.
- **Private data** (folders on the private-data list in Settings > Gateway rules; `~/workspace/private` is on it by default) is only ever given to the local model. Switch the chat to Private mode for that work.

## How it is put together

Every part runs in its own container under Docker's default protections (seccomp, AppArmor, masked `/proc`, no added capabilities, never privileged). Each holds only what it needs:

| Container | Holds | Does |
|---|---|---|
| `neon` | settings, tokens, chat history, Claude's sign-in | the server, the gateway, Claude Code (which has no tools of its own). Commands never run here. |
| `engines` | Codex and OpenCode sign-ins | runs Codex and OpenCode for each chat turn; they reach only the gateway |
| `workspace` | your files (`./workspace`) | the device: `run_command`, files, the terminal |
| `sandbox`, `sandbox-net` | a scratch folder | `sandbox_run`: no network at all, or (after you approve) internet but no other container |
| `browser` | nothing | a headless Chromium Neon drives; Neon checks every request it makes |
| `board` | the board's database and its agents' sign-ins | the Job Board and its card agents, on folders in your workspace |
| `writing`, `grader` | workbench state | the Writing and Grading modules |
| `memq`, `qmd` | the memory vault (git), its search index | the Memory module: proposals and review, search |
| `phone-gateway` | the phone's pairing | the Phone module |
| `maintenance` | its own engine sign-ins | the maintenance channel (Omnigent). Only Traefik shares its network. |
| `maint-docker` | the Docker socket | a small guard that lets the maintenance channel list, read logs of and restart this install's containers, and nothing else |
| `mm-*` | your finance data | Money Matters |
| `traefik`, `authelia` | certificates, accounts | HTTPS and sign-in |

Only `maint-docker` has the Docker socket, and it answers four kinds of request for this install's containers (list, inspect with environment values hidden, logs, restart). Switch the maintenance channel off and nothing has it. Traefik reads its routes from a file.

## Where things live

| Place | What |
|---|---|
| `workspace/` (or the folder you chose) | Your files. Neon and the Job Board see it as `~/workspace`. Documents for Writing are in `Documents/`. |
| Docker volumes (`neon-home`, `engines-home`, `board-home`, ...) | Sign-ins, settings, chat history, databases. They survive a rebuild. |
| `config/neon.json` | Your setup answers (no secrets) |
| `config/modules.json`, `config/site-map.md` | Module settings and files you write yourself (no secrets) |
| `secrets/`, `.env` | Generated secrets. Never commit or share them. |
| `authelia/config/users_database.yml` | Sign-in accounts (password hashes) |

Add an account with `./neon user add NAME`, and change a password with `./neon user passwd NAME`. A new account can only use Neon once its name is added to `NEON_ALLOWED_USERS` in `.env`, followed by `./neon up`.

**Settings and machine-specific values.** [`.env.example`](.env.example) lists every setting the compose files and `./neon` read from `.env`, which is untracked. A normal install gets its `.env` from `./neon setup`. The `compose.side-*.yaml` files hold no addresses, host names or personal folders: copy the last section of `.env.example` into `.env` and fill it in (a missing required value stops `docker compose` with a message). Two more optional files stay in the untracked `side-config/` folder: `compose.local.yaml` for your own mounts ([example](examples/compose.local.example.yaml)) and `ship-profiles.json` for how your own repos ship ([example](examples/ship-profiles.example.json)). The Nextcloud fetch helper (`tools/nextcloud-fetch.py`) has only generic walls built in; put folder names of your own to refuse in `~/.config/neon-fetch/deny.txt`, one per line.

## Security notes

- Sign-in is Authelia behind Traefik, with HTTPS on every host name. Neon and Money Matters use OpenID Connect; the Job Board page is behind Authelia's forward-auth (its page carries the board's own API key). Two-factor sign-in is on unless you turned it off in setup. To register an authenticator app, Authelia sends a one-time code by "email". There is no mail server, so read the code with `./neon codes`.
- Let's Encrypt needs all host names in public DNS and ports 80 and 443 reachable from the internet. Otherwise use self-signed certificates and keep Neon on your own network or behind a VPN.
- The assistants cannot read Neon's own config folder, tokens or sign-in files, even with admin elevation. Settings > Gateway rules shows and edits every other wall. The workspace container has its own second wall (`/run/secrets`, ssh keys, `.env` files and the like are refused there too).
- The Terminal is a real shell in the workspace container. It sees your files, not Neon's secrets.
- Job Board agents edit the project folders they are started on. That is the point of a card; start the ones you mean to.

## Updating

`git pull` (or replace the folder, keeping `.env`, `config/`, `secrets/`, `authelia/config/`, `traefik/dynamic/` and `workspace/`), then run `./neon up`. Then bring the devices to the same version: put that release's `neon-phone-<version>.apk` (as `neon-phone.apk`) and `neon-pc-setup.exe` in `downloads/`, and open **Settings > Devices**. It marks anything on another version and updates it:

- **Update** on a PC or Linux machine (or **Update all**): a Linux or macOS node fetches Neon's node files over its own link, checks each against its SHA-256 and the set against the hash Neon sent, keeps the old files in `.previous/` in its folder, swaps the new ones in and restarts under its service (systemd). A Windows PC fetches the installer from `downloads/`, checks it and runs it silently: the tray closes and comes back on the new version. Pairings and settings are kept. Nodes from before 0.9.15 cannot update themselves: update them by hand once (the row says how), and from then on the button does it.
- **Phones:** Android never installs an app silently. On the phone, **⚙ > Neon settings > Devices > Update this app** downloads the update and opens Android's installer (tap Install; Android asks once whether Neon may install apps). From a computer, **Ask the phone to update** sends it a notification.
- Neon's own containers and a bundled phone gateway update with Neon (`./neon up`).

**A side-by-side install** (the `compose.side-*.yaml` files, next to another stack) is put live with `node tools/side-deploy.mjs` from the commit to deploy, never with `docker build` and `docker compose up` by hand, and never with `compose.yaml` added. It refuses a build that would lose anything the running Neon has (an out-of-date checkout, or uncommitted work that is live) or compose files that differ from the commit, restarts only the `neon` service, tags a rollback, and goes back by itself if the new one does not come up. `--check` only looks.

**Making a release** (one number for every part): `node tools/version.mjs set X.Y.Z` writes the version into `VERSION`, both `package.json` files and their locks, the node, the phone gateway and the Android build (`node tools/version.mjs check` lists anything that differs, and the test suite runs it). Then build the APK with `modules/phone/android/release.sh` (it takes no version and refuses to build when the parts differ) and the PC installer with `npm ci && npm run dist:win` in `app/devices/agents/tray` (on Windows, or on Linux in the `electronuserland/builder:wine` container), commit, and publish one GitHub Release `vX.Y.Z` with both files.

## Troubleshooting

- **Certificate warning**: expected with self-signed certificates. Accept it for each host name.
- **Sign-in loops or says "invalid"**: check that every name points at this machine from the computer you browse on, and that the machine's clock is right.
- **The Job Board says 403**: the sign-in page's settings changed but Authelia was not restarted. Run `./neon up` (it restarts Authelia when its config changed).
- **An engine shows "not logged in"**: run `./neon login <engine>`.
- **"could not find an available, non-overlapping IPv4 address pool"**: Docker has run out of network ranges (many stacks on one machine). Remove unused networks (`docker network ls`; only ones you know are unused), or add `default-address-pools` to `/etc/docker/daemon.json`.
- **Anything else**: `./neon logs` (Neon), or `./neon logs <service>` for any container above.

## For developers

`npm install && npm test` runs Neon's test suite: about 600 tests, no network or accounts needed. The server starts from `app/bin/serve.mjs`, and every install-specific value comes from `app/core/config/index.mjs` (`neon.json`, validated against `neon.schema.json`, plus `modules.json`). The code is in `app/core` (server, gateway, policy, engines, chat), `app/devices`, `app/memory` and `app/jobs`. Each module under `modules/` describes itself in `module.json`, which drives the add-on list; `board` is ai-agent-board (MIT) with Neon's patches.
