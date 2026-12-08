import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { homedir } from 'node:os';

/**
 * Every path this CLI owns hangs off here. RSTCLI_HOME exists so the test
 * suite (and anyone sandboxing a run) can redirect the whole tree, including
 * the global MCP config locations, without touching the real $HOME.
 */
export const home = () => process.env.RSTCLI_HOME || homedir();

/** How to load `rstcli env` into the current shell. On Windows it prints PowerShell. */
export const envReloadCommand = () =>
  process.platform === 'win32' ? 'rstcli env | Out-String | Invoke-Expression' : 'eval "$(rstcli env)"';
export const configDir = () => join(home(), '.rstcli');
export const authFile = () => join(configDir(), 'auth.json');
export const stateFile = () => join(configDir(), 'installed.json');
export const logsDir = () => join(configDir(), 'logs');

/**
 * Keeps an installer's full output when it fails, so the console can stay
 * short. Returns the log path, or null when the log itself cannot be written.
 */
export function writeLog(name: string, command: string, output: string): string | null {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = join(logsDir(), `${stamp}-${name}.log`);
  try {
    mkdirSync(logsDir(), { recursive: true });
    writeFileSync(file, `$ ${command}\n\n${output}`);
    return file;
  } catch {
    return null;
  }
}

export interface Auth {
  apiBaseUrl: string;
  apiKey: string;
  project: string;
}

/** Named credential sets; `current` selects the one every other command uses. */
export interface AuthStore {
  current: string;
  profiles: Record<string, Auth>;
}

export const DEFAULT_PROFILE = 'default';

/**
 * Cache of what this CLI installed. Treated as a hint only — every command
 * re-probes the machine, so a manual `npm uninstall -g` cannot wedge it.
 */
export interface InstallState {
  tools: string[];
  capabilities: string[];
  updatedAt: string;
}

export function readJson<T>(file: string): T | null {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** Keep the few most recent backups of a file; older ones are noise. */
const BACKUP_KEEP = 3;

function pruneBackups(file: string) {
  const dir = dirname(file);
  const prefix = `${basename(file)}.bak-`;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  // ISO timestamps sort lexically, so plain sort() is chronological.
  const backups = entries.filter((f) => f.startsWith(prefix)).sort();
  for (const stale of backups.slice(0, Math.max(0, backups.length - BACKUP_KEEP))) {
    try {
      rmSync(join(dir, stale));
    } catch {
      /* a backup we cannot delete is not worth failing a write over */
    }
  }
}

/** Backups of `file`, newest first, with the timestamp the name encodes. */
export function listBackups(file: string): { path: string; takenAt: string }[] {
  const dir = dirname(file);
  const prefix = `${basename(file)}.bak-`;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  return entries
    .filter((f) => f.startsWith(prefix))
    .sort()
    .reverse()
    .map((f) => {
      // 2026-09-12T14-00-04-611Z → 2026-09-12 14:00:04
      const stamp = f.slice(prefix.length).replace(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2}).*$/, '$1 $2:$3:$4');
      return { path: join(dir, f), takenAt: stamp };
    });
}

/** Copies file to <file>.bak-<timestamp>. Returns backup path, or null if nothing to back up. */
export function backup(file: string): string | null {
  if (!existsSync(file)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  // Two writes inside the same millisecond must not clobber each other's backup.
  let target = `${file}.bak-${stamp}`;
  for (let n = 1; existsSync(target); n++) target = `${file}.bak-${stamp}-${n}`;
  copyFileSync(file, target);
  pruneBackups(file);
  return target;
}

/**
 * Writes JSON, backing up any existing file first — except secrets: a backup
 * of a credential file is a plaintext copy that outlives `logout`, so those
 * are written in place with 0600 and never copied.
 */
export function writeJson(file: string, data: unknown, secret = false): string | null {
  return writeText(file, `${JSON.stringify(data, null, 2)}\n`, secret);
}

export function writeText(file: string, text: string, secret = false): string | null {
  mkdirSync(dirname(file), { recursive: true });
  const bak = secret ? null : backup(file);
  writeFileSync(file, text, secret ? { mode: 0o600 } : {});
  // `mode` only applies when the file is created; tighten one an older release left at 0644.
  if (secret && process.platform !== 'win32') chmodSync(file, 0o600);
  return bak;
}

/** Removes every `<file>.bak-*` — used to clean up what older releases left next to secrets. */
export function removeBackups(file: string): string[] {
  const dir = dirname(file);
  const prefix = `${basename(file)}.bak-`;
  let removed: string[] = [];
  try {
    removed = readdirSync(dir).filter((f) => f.startsWith(prefix));
  } catch {
    return [];
  }
  for (const f of removed) rmSync(join(dir, f), { force: true });
  return removed;
}

export function maskKey(key: string): string {
  if (key.length <= 8) return '*'.repeat(key.length);
  return `${key.slice(0, 4)}${'*'.repeat(Math.max(4, key.length - 8))}${key.slice(-4)}`;
}

// ------------------------------------------------------------------ auth

const isLegacyAuth = (v: unknown): v is Auth =>
  typeof v === 'object' && v !== null && typeof (v as Auth).apiKey === 'string';

/** Reads the profile store, transparently upgrading the single-credential file. */
export function readAuthStore(): AuthStore | null {
  const raw = readJson<AuthStore | Auth>(authFile());
  if (!raw) return null;
  if (isLegacyAuth(raw)) return { current: DEFAULT_PROFILE, profiles: { [DEFAULT_PROFILE]: raw } };
  const store = raw as AuthStore;
  if (!store.profiles || typeof store.profiles !== 'object') return null;
  return { current: store.current ?? Object.keys(store.profiles)[0], profiles: store.profiles };
}

export function writeAuthStore(store: AuthStore): string | null {
  return writeJson(authFile(), store, true);
}

/** The active credentials, or a named profile. null when absent. */
export function readAuth(name?: string): Auth | null {
  const store = readAuthStore();
  if (!store) return null;
  return store.profiles[name ?? store.current] ?? null;
}

export const readState = () => readJson<InstallState>(stateFile());

export function writeState(state: Omit<InstallState, 'updatedAt'>) {
  writeJson(stateFile(), { ...state, updatedAt: new Date().toISOString() });
}
