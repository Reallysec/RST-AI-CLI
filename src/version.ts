import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { configDir, readJson } from './config.js';
import { t } from './i18n.js';

interface Pkg {
  name: string;
  version: string;
}

/** Read from the installed package.json so `--version` can never drift from the release. */
export const pkg: Pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/** Numeric semver compare, ignoring any prerelease suffix. */
export function isOutdated(current: string, latest: string): boolean {
  const parse = (v: string) => v.split('-')[0].split('.').map((n) => Number(n) || 0);
  const [a, b] = [parse(current), parse(latest)];
  for (let i = 0; i < 3; i++) {
    if ((b[i] ?? 0) > (a[i] ?? 0)) return true;
    if ((b[i] ?? 0) < (a[i] ?? 0)) return false;
  }
  return false;
}

/**
 * Latest published version, or null when the registry is unreachable.
 *
 * Deliberately shells out to npm rather than using global fetch: node's fetch
 * ignores HTTP_PROXY/HTTPS_PROXY, so on a proxied corporate network the check
 * silently hung until it timed out. npm reads the proxy config itself.
 */
/** 'missing' is a definite 404 from the registry; null is "could not find out". */
export type Probe = { version: string } | 'missing' | null;

function npmView(name: string, timeoutMs: number): Promise<Probe> {
  return new Promise((resolve) => {
    const child = spawn(`npm view ${name} version --json`, {
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.stderr.on('data', (d) => {
      err += d;
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return resolve(/\bE404\b/.test(out + err) ? 'missing' : null);
      try {
        const v = JSON.parse(out.trim());
        // `npm view` returns an array when several versions match the range.
        const version = typeof v === 'string' ? v : Array.isArray(v) ? v.at(-1) : null;
        resolve(typeof version === 'string' ? { version } : null);
      } catch {
        resolve(null);
      }
    });
  });
}

const npmViewVersion = async (name: string, timeoutMs: number): Promise<string | null> => {
  const r = await npmView(name, timeoutMs);
  return r && r !== 'missing' ? r.version : null;
};

/** `npm view <name> <field> --json`, parsed; null when absent or unreachable. Name and field come from constants only. */
function npmViewField(name: string, field: string, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve) => {
    const child = spawn(`npm view ${name} ${field} --json`, { shell: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 || !out.trim()) return resolve(null);
      try {
        resolve(JSON.parse(out));
      } catch {
        resolve(null);
      }
    });
  });
}

/** Replaceable so tests never touch the network. */
export const net = { view: npmViewVersion, probe: npmView, viewField: npmViewField };

/** Does the package exist on the registry? true / false / null when the registry could not be asked. */
export async function packageExists(name: string, timeoutMs = 8_000): Promise<boolean | null> {
  const r = await net.probe(name, timeoutMs);
  return r === 'missing' ? false : r ? true : null;
}

export const fetchLatest = (name: string = pkg.name, timeoutMs = 15_000): Promise<string | null> =>
  net.view(name, timeoutMs);

// ------------------------------------------------------- update notice

const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
interface UpdateCheck {
  checkedAt: string;
  latest: string | null;
}

/**
 * One dim line after a command when a newer release exists. Checks the
 * registry at most once a day and never for longer than a moment; honours
 * NO_UPDATE_NOTIFIER like npm does. Returns the notice, or null.
 */
export async function updateNotice(now = Date.now()): Promise<string | null> {
  if (process.env.NO_UPDATE_NOTIFIER) return null;
  const file = join(configDir(), 'update-check.json');
  let cached = readJson<UpdateCheck>(file);
  if (!cached || now - Date.parse(cached.checkedAt) > CHECK_EVERY_MS) {
    cached = { checkedAt: new Date(now).toISOString(), latest: await net.view(pkg.name, 3_000) };
    try {
      mkdirSync(configDir(), { recursive: true });
      writeFileSync(file, JSON.stringify(cached));
    } catch {
      /* a cache we cannot write only means we check again next time */
    }
  }
  if (!cached.latest || !isOutdated(pkg.version, cached.latest)) return null;
  return t`update available: ${pkg.version} → ${cached.latest}  npm install -g ${pkg.name}@latest`;
}
