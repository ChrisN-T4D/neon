import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONFIG_DIR, DATA_DIR, ensureDir, readJson, writeJsonAtomic } from '../config.mjs';

const FALLBACK_SOUL = `You are Neon, {{OWNER}}'s personal AI assistant.
Be concise, direct, honest, and practical.
Before building or editing, check assumptions and get quick plan alignment (unless it is a direct voice command).
Respect canonical repo paths — never spawn orphan side repos or worktrees.`;

const DEFAULT_HOME_LAYOUT = {
  v: 2,
  places: { need: 'k-need', today: 'k-up', done: 'k-done', run: 'k-run', lab: 'k-dev' },
};

export class SoulHomeStore {
  constructor({ dataDir = DATA_DIR, configDir = CONFIG_DIR } = {}) {
    this.dir = ensureDir(dataDir);
    this.soulPath = path.join(this.dir, 'soul.md');
    this.defaultSoulPath = path.join(configDir, 'soul.default.md');
    this.layoutPath = path.join(this.dir, 'home-layout.json');
  }

  getDefaultSoul() {
    try {
      return fs.readFileSync(this.defaultSoulPath, 'utf8');
    } catch {
      return FALLBACK_SOUL;
    }
  }

  getSoul() {
    try {
      return fs.readFileSync(this.soulPath, 'utf8');
    } catch {
      return this.getDefaultSoul();
    }
  }

  renderSoul(ownerName = '') {
    const owner = String(ownerName || '').trim() || os.userInfo().username || 'the owner';
    return this.getSoul().replace(/\{\{OWNER\}\}/g, owner);
  }

  setSoul(text) {
    const clean = String(text ?? '').trim() || this.getDefaultSoul();
    fs.writeFileSync(this.soulPath, clean + '\n', 'utf8');
    return clean;
  }

  getHomeLayout() {
    const saved = readJson(this.layoutPath, null);
    if (saved && saved.v === 2 && saved.places) return saved;
    return DEFAULT_HOME_LAYOUT;
  }

  setHomeLayout(layout) {
    const next = {
      v: 2,
      places: { ...DEFAULT_HOME_LAYOUT.places, ...(layout?.places || {}) },
    };
    writeJsonAtomic(this.layoutPath, next);
    return next;
  }

  resetHomeLayout() {
    writeJsonAtomic(this.layoutPath, DEFAULT_HOME_LAYOUT);
    return DEFAULT_HOME_LAYOUT;
  }
}
