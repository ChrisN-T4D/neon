// Install-wide settings. `./neon setup` writes neon.json into the config folder; environment variables override single values.
// Every module that needs the owner's name, the time zone, an add-on switch or a service address reads it from here.
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import Ajv2020 from 'ajv/dist/2020.js';

// neon.json must match neon.schema.json. A file that does not is refused at start with every problem named:
// running on silently-wrong settings (the wrong owner, a switched-off wall) is worse than not starting.
const validate = new Ajv2020({ allErrors: true, strict: true }).compile(JSON.parse(readFileSync(new URL('./neon.schema.json', import.meta.url), 'utf8')));
export function checkConfig(saved, file = 'neon.json') {
  if (validate(saved)) {
    // Add-on names come from this file and the module manifests, so they are checked here rather than in the schema.
    const unknown = Object.keys(saved.addons ?? {}).filter((k) => !ADDONS[k]);
    if (!unknown.length) return saved;
    throw new Error(`${file} has settings Neon does not understand:\n${unknown.map((k) => `  /addons must NOT have additional properties: ${k}`).join('\n')}\nFix them (or run ./neon setup again).`);
  }
  const why = validate.errors.map((e) => `  ${e.instancePath || '(top level)'} ${e.message}${e.params?.additionalProperty ? `: ${e.params.additionalProperty}` : ''}`);
  throw new Error(`${file} has settings Neon does not understand:\n${why.join('\n')}\nFix them (or run ./neon setup again).`);
}

export const CFG_DIR = process.env.NEON_CONFIG || `${homedir()}/.config/neon`;
export const DATA_DIR = process.env.NEON_DATA || `${homedir()}/.local/share/neon`;
export const WORKSPACE = process.env.NEON_WORKSPACE || `${homedir()}/workspace`;

export const ADDONS = {
  terminal: { label: 'Terminal', note: 'A real shell in the Coding tab (ttyd + tmux inside the container).', default: true },
  browser: { label: 'Browser', note: 'A headless browser Neon can drive, also shown in the Stage Website tab.', default: true },
  websearch: { label: 'Web search', note: 'web_search and web_fetch through the SearXNG container.', default: true, container: 'searxng' },
  codebaseMemory: { label: 'Codebase memory', note: 'Local code graph and search tools for repository work. Available to assistants in Private mode.', default: true },
  rea: { label: 'REA reverse engineering', note: 'On-demand investigation tools for software behavior and binaries. Available to assistants in Private mode.', default: true },
  localModel: { label: 'Local model', note: 'A private model for Private mode, chat briefs, Auto Review and screenshot descriptions (Ollama container or any OpenAI-compatible URL).', default: false, container: 'ollama' },
  autoReview: { label: 'Auto Review', requires: ['localModel'], note: 'The local model rates each risky command card (shadow mode first). Needs the local model.', default: false },
  homeAssistant: { label: 'Home Assistant', note: 'Lights, media, climate, to-dos and calendar through your Home Assistant. Paste its token in Settings > Tokens as "homeassistant".', default: false },
  gmail: { label: 'Email (Gmail)', note: 'Your Gmail accounts, so Neon can find receipts, confirmations and bills and match them to your money. Reading is on from the start; organizing and sending are switches per account, off until you turn them on.', default: false },
  nextcloud: { label: 'Nextcloud', note: 'List and read files; nc_put writes UTF-8 text only after your approval. Paste an app password in Settings > Tokens as "nextcloud".', default: false },
};

// Modules (workbenches) describe themselves in modules/<dir>/module.json. A module that is not core is an add-on with its own switch.
const MODULES_DIR = process.env.NEON_MODULES_DIR || fileURLToPath(new URL('../../../modules/', import.meta.url));
export const MODULES = existsSync(MODULES_DIR)
  ? readdirSync(MODULES_DIR).sort().map((d) => join(MODULES_DIR, d, 'module.json')).filter((f) => existsSync(f)).map((f) => JSON.parse(readFileSync(f, 'utf8')))
  : [];
for (const m of MODULES) if (!m.core) ADDONS[m.id] = { label: `${m.label} (module)`, note: m.summary, default: !!m.default, ...(m.requires ? { requires: m.requires } : {}), ...(m.compose?.profile ? { container: m.compose.profile } : {}) };

const DEFAULTS = {
  owner: { name: 'Owner', user: 'owner' },
  timezone: process.env.TZ || 'UTC',
  publicUrl: '',
  addons: Object.fromEntries(Object.entries(ADDONS).map(([k, v]) => [k, v.default])),
  localModel: { baseUrl: 'http://ollama:11434/v1', model: 'qwen3:8b', visionModel: '', apiKey: '' },
  websearch: { url: 'http://searxng:8080' },
  homeAssistant: { url: '', todoLists: [], calendars: [] },
  nextcloud: { url: '', user: '' },
  remotes: {},
  slots: { labels: {} },
  modules: {},
};

export function loadConfig(file = `${CFG_DIR}/neon.json`) {
  let saved = {};
  if (existsSync(file)) {
    try { saved = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new Error(`${file} is not valid JSON (${e.message}). Fix it (or run ./neon setup again).`); }
    checkConfig(saved, file);
  }
  // Module settings you write by hand live in modules.json next to neon.json: ./neon setup rewrites neon.json but never that file.
  // { "cad": { "device": "my-pc", "dir": "C:\\Users\\me\\cad" } }. Where both name a module, modules.json wins.
  const modFile = join(dirname(file), 'modules.json');
  if (existsSync(modFile)) {
    let extra; try { extra = JSON.parse(readFileSync(modFile, 'utf8')); } catch (e) { throw new Error(`${modFile} is not valid JSON (${e.message}).`); }
    if (!extra || typeof extra !== 'object' || Array.isArray(extra) || Object.values(extra).some((v) => !v || typeof v !== 'object' || Array.isArray(v))) throw new Error(`${modFile} must be { "<module>": { ...settings } }.`);
    saved = { ...saved, modules: { ...(saved.modules ?? {}), ...extra } };
  }
  // User changes to the local model survive host config refreshes.
  const localFile = join(dirname(file), "local-model.json");
  if (existsSync(localFile)) {
    let local; try { local = JSON.parse(readFileSync(localFile, "utf8")); } catch (e) { throw new Error(`${localFile} is not valid JSON (${e.message}).`); }
    checkConfig(local, localFile);
    if (local.localModel) saved.localModel = { ...(saved.localModel ?? {}), ...local.localModel };
  }
  // What you switch on by clicking in Settings > Add-ons is written to addons.json (never by ./neon setup, never copied in from the host), so it survives
  // a host config refresh the same way. It wins for the switches and values it names. ./neon addons clears it: the host's pick is then the whole story.
  const clickFile = join(dirname(file), 'addons.json');
  if (existsSync(clickFile)) {
    let over; try { over = JSON.parse(readFileSync(clickFile, 'utf8')); } catch (e) { throw new Error(`${clickFile} is not valid JSON (${e.message}). Delete it to go back to the host's add-on choices.`); }
    checkConfig(over, clickFile);
    for (const k of ['addons', 'homeAssistant', 'nextcloud']) if (over[k]) saved[k] = { ...(saved[k] ?? {}), ...over[k] };
    if (over.modules) saved.modules = { ...(saved.modules ?? {}), ...Object.fromEntries(Object.entries(over.modules).map(([m, v]) => [m, { ...(saved.modules?.[m] ?? {}), ...v }])) };
  }
  const merged = { ...DEFAULTS, ...saved };
  for (const k of ['owner', 'addons', 'localModel', 'websearch', 'homeAssistant', 'nextcloud', 'remotes', 'slots', 'modules']) merged[k] = { ...DEFAULTS[k], ...(saved[k] ?? {}) };
  if (process.env.NEON_OWNER) merged.owner.name = process.env.NEON_OWNER;
  if (process.env.NEON_OWNER_USER) merged.owner.user = process.env.NEON_OWNER_USER;
  if (process.env.NEON_TZ) merged.timezone = process.env.NEON_TZ;
  if (process.env.NEON_PUBLIC_URL) merged.publicUrl = process.env.NEON_PUBLIC_URL;
  if (process.env.NEON_LOCAL_MODEL_URL) merged.localModel.baseUrl = process.env.NEON_LOCAL_MODEL_URL;
  if (process.env.NEON_LOCAL_MODEL) merged.localModel.model = process.env.NEON_LOCAL_MODEL;
  if (process.env.NEON_SEARXNG_URL) merged.websearch.url = process.env.NEON_SEARXNG_URL;
  // An add-on whose requirements are off is off (Auto Review needs the local model; Grading needs Writing and the local model).
  for (let changed = true; changed;) { changed = false; for (const [k, v] of Object.entries(ADDONS)) if (merged.addons[k] && (v.requires ?? []).some((r) => !merged.addons[r])) { merged.addons[k] = false; changed = true; } }
  return merged;
}

export const config = loadConfig();
export const OWNER = config.owner.name;
export const OWNER_ID = config.owner.user;
export const TZ = config.timezone;
export const addon = (name) => !!config.addons?.[name];
// The local model, called the OpenAI way (/v1/chat/completions). Returns null when the add-on is off, so callers fall back.
export const localModel = () => (addon('localModel') ? config.localModel : null);
