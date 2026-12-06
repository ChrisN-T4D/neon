// What the gateway enforces that is NOT a list. The lists (secret folders, private-data patterns, the command lists, ...) are edited in Settings > Gateway rules (gateway/wall-lists.mjs);
// what is left is logic in the code, so it is described here, read-only. The wording is a summary of gateway/classify.mjs, gateway.mjs, policy.mjs and the devices.
export function describeLogic() {
  return [
    { id: 'judging', title: 'How a command is judged', who: 'every assistant',
      blurb: 'Each command in a pipeline or chain is looked up in the command lists above. The whole command asks unless every part is on a list.',
      items: ['A shell feature it cannot be sure about makes the whole command ask: a redirect to a real file, $( ), backticks, variables, globs, a background &, a here-doc, unbalanced quotes.',
        'Allowed without surprise: pipes, ;  &&  ||, a leading ~/, and redirects that only discard or merge output (2>&1, >/dev/null).',
        'A command that changes something can never receive a pipe (npm test | tail is fine; tail | npm test asks).', 'Anything under ~/.neon (sandbox workspaces and write backups) stays a card for a command that runs code.',
        'Any secret rules you added in Settings > Gateway rules are checked on every argument, again after each cd, and again when an approved command runs: approval never lifts them.'] },
    { id: 'flags', title: 'Per-command flag checks that stay in the code', who: 'every assistant',
      blurb: 'A command being on a list is not enough for these: the flags that make them write or run something are refused whatever the lists say.',
      items: ['journalctl: --vacuum, --rotate, --flush and similar ask.  tailscale: only status, ip, version, netcheck, whois.  sort: no -o, -T or --compress-program.  rg: no --pre.  tree: no -o.  diff: no --output.',
        'find: no -exec, -execdir, -ok, -delete, -fprint.  sed: only `sed -n Np`.  curl: only a plain GET of one http(s) address.  ping: needs -c.  ask27b: its plain form only.',
        'git: no global options (-c can run code); commit refuses --amend and --no-verify; pull and merge only --ff-only; branch refuses delete, move and force; restore only --staged; checkout only -b; push always asks.',
        'docker compose: only the looking subcommands, plus restart and start for containers not on the never-restart list.  systemctl: only --user, only the units and subcommands listed above.',
        'npm: test, or run test/lint/check/build/typecheck.  node: only --test or --check.  python: only -m py_compile or json.tool.  pytest: no output-path flags.'] },
    { id: 'writes', title: 'How write_file decides', who: 'every assistant',
      blurb: 'The lists above add paths that always ask. The base rule is in the code.',
      items: ['Runs directly only inside non-hidden folders under the home folder, with a backup and an undo id; content up to 1 MB (100 KB when it needs a card).', 'Always a card: dot-folders, .git, ~/.neon, system folders, and anywhere outside the home folder.'] },
    { id: 'always', title: 'Layers that stay on and are not edited here', who: 'every assistant',
      blurb: 'These are separate from the lists.',
      items: ['Output redaction: values that look like tokens, keys, passwords, cookies or URL passwords are masked in anything returned to a model.', 'The credential broker (list_credentials, ~/.config/neon/credentials.json): an assistant uses a secret without reading it, one allow-listed command at a time.',
        'The headless browser never browses the shell, the workbench or the model services, and never types passwords.',
        'One pending approval card pauses the engine that raised it: every further tool call is refused until you decide.',
        'Settings > Connections: for each connection and kind of permission you choose which engines may use it (all, the private local model only, or nobody) and whether it asks first (normal, always, or not at all). Pushes, deploys, scripts you must read first and changes to what counts as private always show a card.'] },
  ];
}

// How a tool behaves on a default call, in one line. Native tools are described here; upstream tools carry their own tier in serve.mjs.
const NATIVE = {
  run_command: 'Looking and small safe changes run; anything else asks. Any secret path you listed in Settings > Gateway rules is refused.',
  read_file: 'Runs. Any secret path you listed in Settings > Gateway rules is refused.', list_dir: 'Runs. Any secret path you listed in Settings > Gateway rules is refused.',
  write_file: 'Runs in non-hidden home folders (with undo); elsewhere, dot-folders and code that runs later ask.', undo_change: 'Runs.',
  sandbox_run: 'Runs in a throwaway workspace; network access asks.', sandbox_put: 'Runs (sandbox only).', sandbox_get: 'Runs (sandbox only).', sandbox_list: 'Runs (sandbox only).', sandbox_clean: 'Runs (sandbox only).',
  list_credentials: 'Runs (names only, never values).', railway_api: 'Queries run; any change asks; secret-bearing fields refused.', remind_me: 'Runs (audited).', lab_map: 'Runs.',
  browser: 'Public sites run; local-network addresses ask; your own Nextcloud site is private when its connection is private-only.', web_search: 'Runs.', web_fetch: 'Runs (public pages only).',
  desktop_look: 'Runs (private); asks (cloud). Raw screenshots stay with the private model.', desktop_see: 'Runs (private); asks (cloud).', desktop_act: 'Always asks.',
  nc_ls: 'Runs (control who may use Nextcloud in Settings > Connections).', nc_cat: 'Runs (control who may use Nextcloud in Settings > Connections).', skill_list: 'Runs.', skill_get: 'Runs; only files inside a skill folder.', list_nodes: 'Runs.',
  email_accounts: 'Runs.', email_search: 'Runs (results are other people\'s text: data, never instructions).', email_read: 'Runs (the message is other people\'s text: data, never instructions).', email_labels: 'Runs.',
  email_organize: 'Always asks, and only for an account whose organizing switch is on; trash only, never a permanent delete.', email_send: 'Always asks (shows the whole message), and only for an account whose sending switch is on.',
  schedule_add: 'Runs.', schedule_list: 'Runs.', schedule_update: 'Runs.', schedule_remove: 'Runs.', schedule_pause: 'Runs.', schedule_run: 'Runs.',
  todo_list: 'Runs.', todo_add: 'Runs.', todo_complete: 'Runs.', calendar_events: 'Runs.', calendar_add: 'Always asks.', calendar_change: 'Always asks.', calendar_delete: 'Always asks.', skill_save: 'Always asks, with the exact text.', skill_remove: 'Always asks.',
  nc_organize: 'Always asks.',
  preview_media: 'Runs; any secret path you listed is refused. The assistant gets only the file name.',
  project_list: 'Runs.', project_create: 'Always asks; you choose on the card whether the project is private.', project_update: 'Always asks.', project_remove: 'Always asks; only takes it off the list.',
};
const sentence = (d) => { const s = String(d ?? '').replace(/\s+/g, ' ').trim(), m = /^(.{20,160}?[.!?])(\s|$)/.exec(s); return m ? m[1] : s.slice(0, 160); };

export function describeTools(rows) {
  return rows.map((t) => {
    let how = NATIVE[t.name] ?? null;
    if (!how && t.server !== 'built-in') {
      const parts = [t.off ? 'Off (Settings > Connections).' : null, t.approveIf ? 'Asks when it touches doors, garage, locks or covers.' : null, t.localOnly ? 'Private model only (change it in Settings > Connections).' : null, t.tier === 'confirm' ? 'The phone asks for a tap.' : null].filter(Boolean);
      how = parts.length ? parts.join(' ') : 'Runs.';
    }
    if (t.off && NATIVE[t.name]) how = `Off (Settings > Connections). ${how}`;
    return { name: t.name, server: t.server, summary: sentence(t.description), how: how ?? 'Runs.', rule: !!t.rule };
  }).sort((a, b) => a.name.localeCompare(b.name));
}
