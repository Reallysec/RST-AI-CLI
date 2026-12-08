import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { writeLog } from './config.js';
import { type AiTool, TOOLS, npmName } from './tools.js';
import { t } from './i18n.js';
import { dim, flags, indent, status } from './ui.js';

/**
 * Locates an executable on PATH without spawning it — node refuses to
 * execFile a .cmd shim on Windows, and `shell: true` is worse.
 */
function resolveBin(name: string): string | null {
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : [''];
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const candidate = join(dir, name + ext);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export interface RunResult {
  code: number;
  output: string;
  error?: string;
}

/**
 * Runs an installer. `shell: true` is required for npm/code on Windows, where
 * both are .cmd shims — the arguments are constants from the tool registry,
 * never user text, so there is nothing to inject.
 *
 * `capture` buffers output instead of inheriting the terminal; concurrent
 * installs need it, or two npm progress bars fight over the same lines.
 */
function runCommand(command: string, capture: boolean): Promise<RunResult> {
  return new Promise((resolve) => {
    // One command string, not (bin, args) — node deprecates the latter with shell: true.
    const child = spawn(command, {
      shell: true,
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      env: { ...process.env, DONT_PROMPT_WSL_INSTALL: '1' },
    });
    let output = '';
    child.stdout?.on('data', (d) => {
      output += d;
    });
    child.stderr?.on('data', (d) => {
      output += d;
    });
    child.on('error', (e) => resolve({ code: 1, output, error: e.message }));
    child.on('close', (code) => resolve({ code: code ?? 1, output }));
  });
}

/** Every trip outside this process goes through here so tests can replace it. */
export const hooks = {
  which: resolveBin,
  run: runCommand,
  npmVersions: readNpmGlobalVersions,
  extensionVersions: readExtensionVersions,
};

export const whichBin = (name: string): string | null => hooks.which(name);

// ------------------------------------------------------- installed versions

/** name -> version for every globally installed npm package. */
function readNpmGlobalVersions(): Record<string, string> {
  if (!hooks.which('npm')) return {};
  // npm exits non-zero on extraneous/missing peers but still emits usable JSON.
  const r = spawnSync('npm ls -g --depth=0 --json', { shell: true, encoding: 'utf8', timeout: 60_000 });
  try {
    const deps = (JSON.parse(r.stdout || '{}') as { dependencies?: Record<string, { version?: string }> })
      .dependencies;
    return Object.fromEntries(
      Object.entries(deps ?? {})
        .filter(([, v]) => typeof v?.version === 'string')
        .map(([k, v]) => [k, v.version as string]),
    );
  } catch {
    return {};
  }
}

/** Extension id (lowercased — the CLI does not preserve case) -> version. */
function readExtensionVersions(): Record<string, string> | null {
  if (!hooks.which('code')) return null;
  const r = spawnSync('code --list-extensions --show-versions', {
    shell: true,
    encoding: 'utf8',
    timeout: 30_000,
    // The launcher prompts on stdin when it thinks it is inside WSL; never block on that.
    env: { ...process.env, DONT_PROMPT_WSL_INSTALL: '1' },
  });
  if (r.status !== 0) return null;
  const map: Record<string, string> = {};
  for (const line of (r.stdout ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const at = trimmed.lastIndexOf('@');
    if (at > 0) map[trimmed.slice(0, at).toLowerCase()] = trimmed.slice(at + 1);
    else map[trimmed.toLowerCase()] = '';
  }
  return map;
}

let npmCache: Record<string, string> | null = null;
let extCache: Record<string, string> | null | undefined;

// Both probes shell out and can take seconds on a machine with many globals.
const npmVersions = () => (npmCache ??= status(t('probing global npm packages…'), hooks.npmVersions));
const extensionVersions = () =>
  extCache === undefined ? (extCache = status(t('probing VS Code extensions…'), hooks.extensionVersions)) : extCache;

/** Both probes are process-lifetime caches; call this after an install changes them. */
export function refreshCaches() {
  npmCache = null;
  extCache = undefined;
}

/** Installed version of a tool, or null when it is absent or not version-probeable. */
export function installedVersion(tool: AiTool): string | null {
  if (tool.kind === 'npm') return npmVersions()[npmName(tool)] ?? null;
  if (tool.kind === 'vscode') return extensionVersions()?.[tool.target.toLowerCase()] ?? null;
  return null;
}

// -------------------------------------------------------------- detection

export type ToolStatus = 'installed' | 'missing' | 'unknown';

/** 'unknown' means there is nothing to probe — a desktop app, or no `code` CLI installed. */
export function detect(tool: AiTool): ToolStatus {
  if (tool.kind === 'vscode') {
    const installed = extensionVersions();
    if (!installed) return 'unknown';
    return tool.target.toLowerCase() in installed ? 'installed' : 'missing';
  }
  if (!tool.bin) return 'unknown';
  return whichBin(tool.bin) ? 'installed' : 'missing';
}

/**
 * True when the tool is actually gone. An npm package whose bin directory is
 * off PATH is still installed — `npm ls -g` can see it, and so can uninstall.
 * 'unknown' is not gone: there is nothing to probe, so the cache must stay.
 */
export function goneFromMachine(tool: AiTool): boolean {
  if (detect(tool) !== 'missing') return false;
  return !(tool.kind === 'npm' && installedVersion(tool));
}

export const installedIds = () => TOOLS.filter((t) => detect(t) === 'installed').map((t) => t.id);

// ---------------------------------------------------------------- install

export interface InstallResult {
  tool: AiTool;
  status: 'ok' | 'skipped' | 'failed' | 'manual';
  detail?: string;
}

/** Known failure signatures → what to do about them. First match wins. */
// Hint text is translated at use, not here: --lang is parsed after this module loads.
const HINTS: [RegExp, () => string][] = [
  [
    /\bEACCES\b|\bEPERM\b|permission denied/i,
    () =>
      t(
        'no write access to the global npm prefix. Either re-run with sudo, or give npm a writable prefix: ' +
          '`npm config set prefix ~/.npm-global` and add ~/.npm-global/bin to PATH',
      ),
  ],
  [
    /\bE404\b|404 Not Found/i,
    () => t('package not found on the registry — check `npm config get registry` and any proxy rewriting it'),
  ],
  [
    /\bEBADENGINE\b|Unsupported engine|requires? Node/i,
    () => t`needs a newer Node than ${process.versions.node} — switch with nvm/volta/fnm, then retry`,
  ],
  [
    /\bETIMEDOUT\b|\bENOTFOUND\b|\bECONNRESET\b|\bECONNREFUSED\b|\bEAI_AGAIN\b|network/i,
    () => t('could not reach the registry — check `npm config get proxy` / HTTPS_PROXY and retry'),
  ],
];

/** Where to get a missing prerequisite. */
const MISSING_BIN_HINT: Record<string, () => string> = {
  npm: () => t('install Node.js (it ships npm) — https://nodejs.org'),
  code: () => t('install VS Code, then run "Shell Command: Install \'code\' command in PATH" — https://code.visualstudio.com'),
};

function failureDetail(r: RunResult, logFile: string | null): string {
  const log = logFile ? t` (full log: ${logFile})` : '';
  const hint = HINTS.find(([re]) => re.test(r.output))?.[1];
  if (hint) return hint() + log;
  const lastLines = r.output.trim().split(/\r?\n/).slice(-3).join(' | ');
  return (r.error ?? (lastLines ? t`exit code ${r.code}: ${lastLines}` : t`exit code ${r.code}`)) + log;
}

/** Shared tail of install and uninstall: echo output under --verbose, keep a log when it failed. */
function finish(tool: AiTool, command: string, r: RunResult): InstallResult {
  refreshCaches();
  if (flags.verbose && !flags.json && r.output.trim()) console.log(dim(indent(r.output)));
  if (r.code === 0) return { tool, status: 'ok' };
  const log = r.output.trim() ? writeLog(tool.id, command, r.output) : null;
  return { tool, status: 'failed', detail: failureDetail(r, log) };
}

export function installCommand(tool: AiTool, version?: string): string {
  if (tool.kind === 'script') return process.platform === 'win32' ? tool.script!.win32 : tool.script!.posix;
  if (tool.kind === 'vscode') return `code --install-extension ${tool.target} --force`;
  return `npm install -g ${version ? `${npmName(tool)}@${version}` : tool.target}`;
}

export interface InstallOptions {
  force?: boolean;
  dryRun?: boolean;
  /** Explicit version for npm tools, from `rstcli install gemini@0.50`. */
  version?: string;
}

export async function installTool(tool: AiTool, opts: InstallOptions): Promise<InstallResult> {
  if (tool.kind === 'manual') {
    return { tool, status: 'manual', detail: tool.target };
  }
  if (!opts.force && !opts.version && detect(tool) === 'installed') {
    const where = tool.kind === 'vscode' ? t`extension ${tool.target}` : t`on PATH (${whichBin(tool.bin!)})`;
    return { tool, status: 'skipped', detail: t`already installed — ${where}` };
  }

  const command = installCommand(tool, opts.version);
  const required = tool.kind === 'npm' ? 'npm' : tool.kind === 'vscode' ? 'code' : null;
  if (required && !whichBin(required)) {
    return { tool, status: 'failed', detail: t`${required} not found on PATH — ${MISSING_BIN_HINT[required]()}` };
  }
  if (opts.dryRun) {
    return { tool, status: 'skipped', detail: t`dry run: ${command}` };
  }

  // Vendor scripts print progress and may prompt, so they keep the terminal.
  const capture = tool.kind !== 'script';
  if (!flags.json) console.log(`$ ${command}`);
  return finish(tool, command, await hooks.run(command, capture));
}

/** `claude update` and friends: the tool updates itself, we only relay the result. */
async function runVendorUpdate(tool: AiTool): Promise<InstallResult> {
  const command = tool.updateCommand!;
  if (!flags.json) console.log(`$ ${command}`);
  return finish(tool, command, await hooks.run(command, true));
}

/**
 * Runs installs concurrently where that is safe. npm and VS Code installs are
 * independent processes with buffered output; vendor scripts stay serial so
 * their prompts and progress output remain readable.
 */
export async function installAll(
  jobs: { tool: AiTool; version?: string }[],
  opts: { force?: boolean; dryRun?: boolean; update?: boolean },
  /** Called as each job lands, so slow installs show progress instead of silence. */
  onDone: (r: InstallResult) => void = () => {},
): Promise<InstallResult[]> {
  const results = new Map<string, InstallResult>();
  const parallel = jobs.filter((j) => j.tool.kind === 'npm' || j.tool.kind === 'vscode');
  const serial = jobs.filter((j) => !parallel.includes(j));
  const run = async (j: (typeof jobs)[number]) => {
    const r =
      opts.update && j.tool.updateCommand ? await runVendorUpdate(j.tool) : await installTool(j.tool, { ...opts, version: j.version });
    results.set(j.tool.id, r);
    onDone(r);
  };

  await Promise.all(parallel.map(run));
  for (const j of serial) await run(j);
  return jobs.map((j) => results.get(j.tool.id)!);
}

// -------------------------------------------------------------- uninstall

export const uninstallCommand = (tool: AiTool) =>
  tool.kind === 'npm' ? `npm uninstall -g ${npmName(tool)}` : `code --uninstall-extension ${tool.target}`;

export async function uninstallTool(tool: AiTool, opts: { dryRun?: boolean }): Promise<InstallResult> {
  if (tool.kind === 'script' || tool.kind === 'manual') {
    return { tool, status: 'manual', detail: t`remove manually — ${tool.target}` };
  }
  if (goneFromMachine(tool)) {
    return { tool, status: 'skipped', detail: t('not installed') };
  }
  const command = uninstallCommand(tool);
  if (opts.dryRun) return { tool, status: 'skipped', detail: t`dry run: ${command}` };

  if (!flags.json) console.log(`$ ${command}`);
  return finish(tool, command, await hooks.run(command, true));
}
