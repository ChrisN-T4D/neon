# Maintenance channel

A second way in, for repairs and emergencies, that does not depend on Neon working. It is
[Omnigent](https://pypi.org/project/omnigent/) (Apache-2.0) with its own Claude Code, Codex and OpenCode, in its own container,
at its own address.

## How it is wired

```
browser ──► Traefik ──► Authelia (password + authenticator code, owner only) ──► maintenance:6767  (Omnigent server + host)
                                                                                      │
                                                                                      └─► maint-docker:2375 (Docker guard) ──► Docker
```

- **Sign-in:** Authelia, always two-factor (even when the rest of Neon is one-factor), and only the owner's account. Omnigent
  runs in header mode and trusts the `Remote-Email` header Authelia sets. Traefik replaces that header on every request, and it
  is the only other container on the `maint` network, so nothing else can reach Omnigent or forge the header.
  `/health` is the one path open without a sign-in, so Neon can show whether the channel answers.
- **The host** is the same container. It connects to its server over loopback and sends the owner's email itself, so it never
  needs a sign-in of its own and its sessions belong to the owner.
- **Engines** have their own sign-ins, kept in the `maint-home` volume: `./neon login maint-claude`, `maint-codex`, `maint-opencode`.
- **Reach:**
  - The install folder at `/neon` (read-write), with `secrets/`, `authelia/config/` and the TLS key covered by empty folders.
  - The workspace.
  - Docker only through the guard (`dockerguard/guard.py`): list, inspect (with environment values hidden), logs and restart
    of this install's containers. There is no exec, no creating containers, nothing outside the install.
- **Instructions:** every CLI here reads `AGENTS.md` (how to look, how to repair, what needs `./neon up` on the machine).
- **Never through Neon:** Neon links to it (Settings > Maintenance) and checks `/health`, but never proxies it. A broken Neon
  image cannot break it either: this image does not build on `neon:local`.

## Using it

1. Switch it on: `./neon addons` (it is on by default), give it an address such as `maint.example.com`, then `./neon up`.
2. Open the address. The first time, Authelia asks you to register an authenticator app (`./neon codes` shows the code it sends).
3. Sign at least one engine in: `./neon login maint-claude`.
4. Start a session and describe the problem. `neon-maint status` and `neon-maint logs neon` are the usual first steps.

## An Omnigent you already run

Answer "n" to "Run the maintenance channel here?" in setup and give its address. Neon then only links to it and checks it.
