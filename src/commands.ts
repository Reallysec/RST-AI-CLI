import { existsSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { Separator, checkbox, confirm, input, password, select } from '@inquirer/prompts';
import {
  type Auth,
  type AuthStore,
  DEFAULT_PROFILE,
  authFile,
  home,
  listBackups,
  maskKey,
  readAuth,
  readAuthStore,
  readState,
  removeBackups,
  stateFile,
  writeAuthStore,
  writeState,
  writeText,
} from './config.js';
import {
  type ConfigReport,
  type Scope,
  MCP_PACKAGE,
  SCOPES,
  SERVER_KEY,
  inspectMcpConfig,
  isConnected,
  formatOf,
  mcpConfigPath,
  mcpReadError,
  readMcp,
  removeMcpConfig,
  writeMcpConfig,
} from './agents.js';
import {
  type InstallResult,
  detect,
  goneFromMachine,
  hooks,
  installAll,
  installCommand,
  installedVersion,
  refreshCaches,
  uninstallCommand,
  uninstallTool,
  whichBin,
} from './install.js';
import { type Capability, fetchCapabilities, verifyAuth } from './api.js';
import { t } from './i18n.js';
import { type AiTool, TOOLS, findTool, npmName, unknownIds } from './tools.js';
import { type Cell, bold, dim, elapsed, fail, flags, green, info, mark, ok, red, shortPath, skip, table, tally, warn, yellow } from './ui.js';
import { describeRegistry, registryStatus } from './registry.js';
import { fetchLatest, isOutdated, packageExists, pkg } from './version.js';
import { type McpProbeReport, mcpHooks, scrub } from './mcp-probe.js';

const MIN_NODE_MAJOR = 18;

/** inquirer's key hints ("↑↓ navigate • space select") in the active language. */
const KEYS_THEME = {
  style: {
    keysHelpTip: (keys: [string, string][]) => {
      const word: Record<string, string> = {
        space: t('space'),
        navigate: t('navigate'),
        select: t('select'),
        all: t('all'),
        invert: t('invert'),
        submit: t('submit'),
      };
      return keys.map(([key, action]) => `${bold(word[key] ?? key)} ${dim(word[action] ?? action)}`).join(dim(' • '));
    },
  },
};

/** Printed the moment a job lands — slow installs show progress, not silence. */
function printResult(r: InstallResult) {
  if (flags.json) return;
  // "manual" is not an outcome, it is an instruction — show only the instruction.
  const line =
    r.status === 'manual' && r.detail ? `${r.tool.name}: ${r.detail}` : `${r.tool.name}: ${t(r.status)}${r.detail ? ` — ${r.detail}` : ''}`;
  ({ ok, failed: fail, manual: info, skipped: skip })[r.status](line);
}

/** One-line total, or the whole run as JSON when asked. */
function finishRun(
  results: InstallResult[],
  verb: string,
  started: number,
  extra: Record<string, unknown> = {},
  more: string[] = [],
) {
  const failed = results.some((r) => r.status === 'failed');
  if (flags.json) {
    const rows = results.map((r) => ({ id: r.tool.id, status: r.status, detail: r.detail ?? null }));
    console.log(JSON.stringify({ ok: !failed, results: rows, ...extra }, null, 2));
  } else {
    const counts = (['ok', 'skipped', 'failed', 'manual'] as const)
      .map((s) => [results.filter((r) => r.status === s).length, t(s === 'ok' ? verb : s)] as const)
      .filter(([n]) => n)
      .map(([n, word]) => `${n} ${word}`)
      .concat(more);
    console.log(`\n${counts.join(', ') || t('nothing to do')} ${elapsed(started)}`);
  }
  process.exitCode = failed ? 1 : 0;
}

/** Human output goes through here so --json can silence it in one place. */
const say = (...lines: string[]) => {
  if (!flags.json) for (const l of lines) console.log(l);
};

/** --json is for scripts: it never prompts. */
function jsonMode(opts: { json?: boolean; yes?: boolean; dryRun?: boolean }) {
  if (!opts.json) return;
  if (!opts.yes && !opts.dryRun) die(t('--json needs -y or --dry-run (it never prompts)'));
  flags.json = true;
}

/** Plain edit distance — enough to turn `gemeni` into "did you mean gemini?". */
function closest(word: string, candidates: string[]): string | null {
  const distance = (a: string, b: string) => {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      let prev = row[0]++;
      for (let j = 1; j <= b.length; j++) {
        const cur = row[j];
        row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = cur;
      }
    }
    return row[b.length];
  };
  const best = candidates.map((c) => [distance(word, c), c] as const).sort((x, y) => x[0] - y[0])[0];
  return best && best[0] <= Math.max(2, Math.floor(word.length / 3)) ? best[1] : null;
}

function requireKnownTools(ids: string[]) {
  const bad = unknownIds(ids);
  if (!bad.length) return;
  const hint = closest(bad[0], TOOLS.map((tool) => tool.id));
  const suggestion = hint ? t` (did you mean ${hint}?)` : '';
  die(t`unknown tool: ${bad.join(', ')}${suggestion}\nvalid: ${TOOLS.map((tool) => tool.id).join(', ')}`);
}

const splitList = (v: string) =>
  v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export function die(message: string): never {
  console.error(t`error: ${message}`);
  process.exit(1);
}

/**
 * Prompting on a pipe throws an unreadable inquirer stack trace. CI hits this
 * constantly by forgetting -y, so say what to do instead.
 */
function requireTty(hint: string): void {
  if (!process.stdin.isTTY) die(t`no TTY — ${hint}`);
}

/** Connected configs still embed the previous project or API URL. The key never does. */
function warnStaleConfigs(kind: 'profile' | 'endpoint') {
  const stale = TOOLS.filter((tool) => SCOPES.some((s) => isConnected(tool.id, process.cwd(), s)));
  if (!stale.length) return;
  const line =
    kind === 'profile'
      ? t`${stale.length} connected tool(s) still point at the previous profile — run \`rstcli reconnect --all\``
      : t`${stale.length} connected tool(s) still have the previous project or API URL — run \`rstcli reconnect --all\``;
  console.log(dim(line));
}

function warnKeyReload() {
  console.log(dim(t('saved key changed — reload this shell: eval "$(rstcli env)"')));
}

/** Names the user typed have to be capabilities the server (or the builtin list) actually offers. */
function rejectUnknownCapabilities(chosen: string[], known: Set<string>) {
  const bad = chosen.filter((c) => !known.has(c));
  if (bad.length) die(t`unknown capability: ${bad.join(', ')} (valid: ${[...known].join(', ')})`);
}

function parseScope(value: string | undefined): Scope {
  if (!value || value === 'global') return 'global';
  if (value === 'project') return 'project';
  return die(t`unknown scope: ${value} (valid: global, project)`);
}

/** `gemini@0.50` -> { id, version }; a bare id keeps version undefined. */
function parseSpec(spec: string): { id: string; version?: string } {
  const at = spec.lastIndexOf('@');
  return at > 0 ? { id: spec.slice(0, at), version: spec.slice(at + 1) } : { id: spec };
}

// ---------------------------------------------------------------- auth

export interface AuthLoginOptions {
  apiBaseUrl?: string;
  apiKey?: string;
  project?: string;
  name?: string;
  /** Read the key from stdin — keeps it out of shell history and `ps`. */
  apiKeyStdin?: boolean;
  /** commander maps `--no-verify` to verify:false. */
  verify?: boolean;
}

export async function authLogin(opts: AuthLoginOptions) {
  const store = readAuthStore();
  const name = opts.name ?? store?.current ?? DEFAULT_PROFILE;
  const existing = store?.profiles[name];
  if (opts.apiKeyStdin) {
    if (process.stdin.isTTY) die(t('--api-key-stdin needs a pipe: rstcli auth login --api-key-stdin < key.txt'));
    opts.apiKey = readFileSync(0, 'utf8').trim();
  }
  const interactive = !opts.apiBaseUrl || !opts.project || !(opts.apiKey ?? process.env.RST_API_KEY);
  if (interactive) requireTty(t('pass --api-base-url, --api-key-stdin (or $RST_API_KEY) and --project'));

  const apiBaseUrl =
    opts.apiBaseUrl ??
    (await input({
      message: t('RST API Base URL'),
      default: existing?.apiBaseUrl ?? 'https://api.rst.example.com',
      validate: (v) => (/^https?:\/\//.test(v.trim()) ? true : t('must start with http:// or https://')),
    }));
  const apiKey =
    opts.apiKey ?? process.env.RST_API_KEY ?? (await password({ message: t('RST API Key'), mask: true }));
  const project =
    opts.project ??
    (await input({ message: t('Project'), default: existing?.project ?? 'account-all-resources' }));

  if (!apiKey.trim()) die(t('API key is required'));
  if (!/^https?:\/\//.test(apiBaseUrl.trim())) die(t('API base URL must start with http:// or https://'));

  const auth: Auth = { apiBaseUrl: apiBaseUrl.trim(), apiKey: apiKey.trim(), project: project.trim() };
  const switched = Boolean(store && store.current !== name);
  const endpointChanged = Boolean(existing && (existing.apiBaseUrl !== auth.apiBaseUrl || existing.project !== auth.project));
  const keyChanged = Boolean(existing && existing.apiKey !== auth.apiKey);

  if (opts.verify !== false) {
    const probe = await verifyAuth(auth);
    // Only an outright rejection is fatal; the API host may simply be unreachable from here.
    if (probe.result === 'rejected') die(t`the API rejected these credentials (HTTP ${probe.status})`);
    if (probe.result === 'unreachable') {
      warn(t`could not reach ${auth.apiBaseUrl} (${probe.error}) — saving anyway; check the URL or VPN, or pass --no-verify`);
    }
  }

  const next: AuthStore = {
    current: name,
    profiles: { ...(store?.profiles ?? {}), [name]: auth },
  };
  writeAuthStore(next);
  console.log(t`\nsaved ${shortPath(authFile())}`);
  console.log(t`  profile ${name}  project ${auth.project}  key ${maskKey(auth.apiKey)}`);
  if (switched) console.log(t`  active profile is now ${name} (was ${store!.current})`);
  // The key lives in the shell, not in the MCP file. URL and project live in the file.
  if (keyChanged) warnKeyReload();
  if (switched || endpointChanged) warnStaleConfigs(switched ? 'profile' : 'endpoint');
}

export async function authStatus(opts: { json?: boolean; check?: boolean } = {}) {
  const store = readAuthStore();
  const auth = store && store.profiles[store.current];
  // --check asks the API whether the key still works; the default stays offline and instant.
  const probe = auth && opts.check ? await verifyAuth(auth) : null;
  const rejected = probe?.result === 'rejected';
  if (opts.json) {
    // Never the key itself — this output ends up in CI logs.
    const body = auth
      ? { loggedIn: true, file: authFile(), profile: store.current, apiBaseUrl: auth.apiBaseUrl, project: auth.project, key: maskKey(auth.apiKey), api: probe }
      : { loggedIn: false, file: authFile() };
    console.log(JSON.stringify(body, null, 2));
    process.exitCode = auth && !rejected ? 0 : 1;
    return;
  }
  if (!store || !auth) {
    console.log(t('not logged in — run `rstcli auth login`'));
    process.exitCode = 1;
    return;
  }
  console.log(t`file     ${shortPath(authFile())}`);
  console.log(t`profile  ${store.current}`);
  console.log(t`url      ${auth.apiBaseUrl}`);
  console.log(t`project  ${auth.project}`);
  console.log(t`key      ${maskKey(auth.apiKey)}`);
  if (probe) {
    if (probe.result === 'ok') console.log(t`api      ${green('ok')} — the key is accepted`);
    else if (probe.result === 'rejected') {
      const status = red(t`rejected (HTTP ${probe.status})`);
      console.log(t`api      ${status} — run \`rstcli auth login\` with a fresh key`);
    }
    else console.log(t`api      ${yellow(t('unreachable'))} — ${probe.error}`);
  }
  process.exitCode = rejected ? 1 : 0;
}

export function authList() {
  const store = readAuthStore();
  if (!store || !Object.keys(store.profiles).length) {
    console.log(t('no profiles — run `rstcli auth login --name <profile>`'));
    process.exitCode = 1;
    return;
  }
  table(
    ['', 'profile', t('Project').toLowerCase(), 'url', 'key'],
    Object.entries(store.profiles).map(([name, auth]) => [
      name === store.current ? '*' : ' ',
      name === store.current ? [name, green] : name,
      auth.project,
      auth.apiBaseUrl,
      maskKey(auth.apiKey),
    ]),
  );
}

export async function authUse(name?: string) {
  const store = readAuthStore();
  if (!store) die(t('no credentials stored — run `rstcli auth login`'));
  const names = Object.keys(store.profiles);
  if (!name) {
    requireTty(t('pass a profile name: rstcli auth use <name>'));
    name = await select({ message: t('Active profile'), theme: KEYS_THEME, choices: names.map((n) => ({ value: n })) });
  }
  if (!store.profiles[name]) die(t`unknown profile: ${name} (have: ${names.join(', ')})`);
  const previousName = store.current;
  const previousAuth = store.profiles[previousName];
  writeAuthStore({ ...store, current: name });
  console.log(t`active profile is now ${name}`);
  if (name === previousName) return;
  if (previousAuth && store.profiles[name].apiKey !== previousAuth.apiKey) warnKeyReload();
  warnStaleConfigs('profile');
}

export async function authLogout(opts: { yes?: boolean; name?: string; all?: boolean }) {
  const store = readAuthStore();
  if (!store) {
    console.log(t('already logged out'));
    return;
  }
  const target = opts.all ? null : (opts.name ?? store.current);
  if (target && !store.profiles[target]) die(t`unknown profile: ${target}`);

  const what = target ? t`profile "${target}"` : t`every profile in ${shortPath(authFile())}`;
  if (!opts.yes) {
    requireTty(t('pass -y to confirm'));
    if (!(await confirm({ message: t`Delete ${what}?`, default: false }))) {
      console.log(t('aborted'));
      return;
    }
  }

  const remaining = target ? Object.entries(store.profiles).filter(([n]) => n !== target) : [];
  if (!remaining.length) {
    rmSync(authFile());
    console.log(t`removed ${shortPath(authFile())}`);
  } else {
    writeAuthStore({
      current: remaining.some(([n]) => n === store.current) ? store.current : remaining[0][0],
      profiles: Object.fromEntries(remaining),
    });
    console.log(t`removed ${what}`);
  }
  // Releases before 0.3 backed the credential file up on every write.
  const stale = removeBackups(authFile());
  if (stale.length) console.log(dim(t`removed ${stale.length} old backup(s) of the credential file`));
}

// ---------------------------------------------------------------- list

/**
 * `yes` means the file has our entry and this scope needs nothing else.
 * `file` means the entry is there, but the tool still has to approve or trust
 * it — Claude always, and Gemini / Qwen / Codex only for a project file.
 * rstcli cannot see that in-tool step, so it does not call the entry live.
 */
function needsToolApproval(id: string, scope: Scope): boolean {
  if (id === 'claude-code') return true;
  return scope === 'project' && (id === 'gemini' || id === 'qwen' || id === 'codex');
}

const connectionOf = (id: string, root: string, scope: Scope) => {
  if (mcpConfigPath(id, root, scope) === null) return 'n/a';
  if (!isConnected(id, root, scope)) return 'no';
  return needsToolApproval(id, scope) ? 'file' : 'yes';
};

export function list(opts: { json?: boolean } = {}) {
  const root = process.cwd();
  const rows = TOOLS.map((tool) => ({
    id: tool.id,
    name: tool.name,
    kind: tool.kind,
    target: tool.target,
    status: detect(tool),
    version: installedVersion(tool),
    global: connectionOf(tool.id, root, 'global'),
    project: connectionOf(tool.id, root, 'project'),
  }));

  if (opts.json) {
    console.log(JSON.stringify({ cwd: root, tools: rows }, null, 2));
    return;
  }
  // "n/a" stays in the JSON above; on screen a dash reads as "not applicable" without a footnote.
  // ASCII dash on purpose: "—" is double-width in CJK terminals and breaks the columns.
  // Column values stay English: they are the same words the JSON and the docs use.
  const conn = (v: string): Cell =>
    v === 'yes' ? [v, green] : v === 'file' ? [v, yellow] : v === 'n/a' ? ['-', dim] : v;
  table(
    ['id', 'status', 'version', 'global', 'project', 'install'],
    rows.map((r) => [
      r.id,
      r.status === 'installed' ? [r.status, green]
      : r.status === 'unknown' ? [r.status, dim]
      : r.version ? [t('not on PATH'), yellow] // npm has it, but its bin dir is not on PATH
      : r.status,
      r.version ?? ['-', dim],
      conn(r.global),
      conn(r.project),
      r.kind === 'manual' ? r.target : `${r.kind}:${r.target}`,
    ]),
  );
  console.log(dim(t('\nunknown = nothing to probe (desktop app, or no `code` CLI)   - = not applicable')));
  console.log(dim(t('yes = in the file, no further approval   file = in the file, still needs approval in the tool')));
  // The status cell is the fact; the next step only appears when a row is in that state.
  if (rows.some((r) => r.version && r.status !== 'installed' && r.status !== 'unknown')) {
    console.log(dim(t('not on PATH: npm has the package but its bin is missing — run `rstcli doctor` for the fix')));
  }
}

// ------------------------------------------------------------- install

export interface InstallOptions {
  capabilities?: string;
  all?: boolean;
  force?: boolean;
  dryRun?: boolean;
  /** commander maps `--no-connect` to connect:false, not noConnect:true. */
  connect?: boolean;
  yes?: boolean;
  scope?: string;
  json?: boolean;
}

/** Shared by install and update: resolve ids, --all, or an interactive pick. */
async function chooseTools(
  ids: string[],
  all: boolean | undefined,
  message: string,
  nonTtyHint: string,
  candidates = TOOLS,
): Promise<string[]> {
  if (ids.length) return ids;
  if (all) return candidates.map((tool) => tool.id);
  requireTty(nonTtyHint);
  return checkbox({
    message,
    theme: KEYS_THEME,
    required: true,
    pageSize: 20,
    choices: groupedChoices(candidates),
  });
}

const GROUPS: [AiTool['kind'], string][] = [
  ['npm', 'CLI tools (npm)'],
  ['vscode', 'VS Code extensions'],
  ['script', 'Vendor install script'],
  ['manual', 'Desktop apps (manual download)'],
];

/** Grouped by how they install; the highlighted row explains what it would do. */
function groupedChoices(candidates: AiTool[]) {
  const describe = (tool: AiTool) => {
    const how =
      tool.kind === 'npm' ? `npm ${tool.target}`
      : tool.kind === 'vscode' ? t`VS Code extension ${tool.target}`
      : tool.kind === 'script' ? t`vendor script — ${tool.target}`
      : t`download from ${tool.target}`;
    const rst = tool.mcpFile || tool.globalMcpFile ? t('connects to RST via its MCP config') : t('install only — own config format');
    return `${how} · ${rst}`;
  };
  return GROUPS.flatMap(([kind, title]) => {
    const tools = candidates.filter((tool) => tool.kind === kind);
    if (!tools.length) return [];
    return [
      new Separator(dim(`── ${t(title)}`)),
      ...tools.map((tool) => {
        const version = installedVersion(tool);
        const suffix = version ? ` ${version}` : '';
        return {
          value: tool.id,
          name: `${tool.name}${detect(tool) === 'installed' ? dim(t` (installed${suffix})`) : ''}`,
          description: describe(tool),
          checked: false,
        };
      }),
    ];
  });
}

async function chooseCapabilities(
  auth: Auth,
  opts: { capabilities?: string; yes?: boolean },
): Promise<string[]> {
  const available: Capability[] = await fetchCapabilities(auth);
  let chosen: string[];
  if (opts.capabilities) chosen = splitList(opts.capabilities);
  else if (opts.yes) {
    // Non-interactive: what was chosen last time, else everything on offer (the README's default).
    const cached = readState()?.capabilities;
    chosen = cached?.length ? cached : available.map((c) => c.value);
  }
  else {
    requireTty(t('pass --capabilities <list>'));
    // Whatever was connected last time starts ticked — re-running install should not reset choices.
    const last = new Set(readState()?.capabilities ?? []);
    chosen = await checkbox({
      message: t('RST capabilities to connect'),
      theme: KEYS_THEME,
      choices: available.map((c) => ({ ...c, checked: last.has(c.value) })),
    });
  }
  rejectUnknownCapabilities(chosen, new Set(available.map((c) => c.value)));
  return chosen;
}

export async function install(specs: string[], opts: InstallOptions) {
  const started = Date.now();
  jsonMode(opts);
  const scope = parseScope(opts.scope);
  // In $HOME the project paths of gemini/qwen are the global ones — the user would
  // get global behaviour under a project label. Refuse rather than guess.
  if (scope === 'project' && resolve(process.cwd()) === resolve(home())) {
    die(t('--scope project in your home directory would write the global files — cd into a project, or use --scope global'));
  }
  const parsed = specs.map(parseSpec);
  const versionOf = new Map(parsed.filter((p) => p.version).map((p) => [p.id, p.version!]));

  const selected = await chooseTools(
    parsed.map((p) => p.id),
    opts.all,
    t('AI tools to install'),
    t('name the tools to install, or pass --all'),
  );
  requireKnownTools(selected);
  for (const id of versionOf.keys()) {
    const tool = findTool(id);
    if (tool && tool.kind !== 'npm') die(t`${id} is not an npm tool — a version cannot be pinned`);
  }

  const auth = readAuth();
  const connect = opts.connect !== false && Boolean(auth);
  // Say it before the plan, not after the work: the user may want to log in first.
  if (!auth && opts.connect !== false) {
    say(`${yellow('!')} ${t('not logged in — installing only. Run `rstcli auth login` first to also connect the tools to RST.')}`);
  }
  const capabilities = connect ? await chooseCapabilities(auth!, opts) : [];

  // Plan shows the exact command that will run — that is what --dry-run exists to preview.
  const plan = selected.map((id) => {
    const tool = findTool(id)!;
    const state = detect(tool);
    const version = versionOf.get(id);
    const [m, action, command] =
      tool.kind === 'manual'
        ? [mark.manual, t`manual download — ${tool.target}`, null]
        : state === 'installed' && !opts.force && !version
          ? [mark.same, t('already installed'), null]
          : [mark.add, installCommand(tool, version), installCommand(tool, version)];
    const config = connect ? mcpConfigPath(id, process.cwd(), scope) : null;
    return { id, name: tool.name, note: state !== 'installed' ? tool.note : undefined, m, action, command, config };
  });
  say(t('\nplan:'));
  for (const p of plan) {
    say(`  ${p.m} ${p.name}: ${p.action}`);
    // Built-in notes have Chinese in the table; a note from the remote registry falls back to English.
    if (p.note) say(t`      note: ${t(p.note)}`);
    if (connect) {
      const caps = capabilities.join(',') || t('no capabilities');
      say(dim(p.config ? t`      connect -> ${shortPath(p.config)}  (${caps})` : t`      no ${scope} config this CLI can write — skipped`));
    }
  }
  if (opts.dryRun) {
    if (flags.json) {
      const rows = plan.map(({ id, command, config }) => ({ id, command, config }));
      console.log(JSON.stringify({ ok: true, dryRun: true, plan: rows }, null, 2));
    } else say(t('\ndry run — nothing was changed'));
    return;
  }
  if (!opts.yes) {
    requireTty(t('pass -y to confirm'));
    if (!(await confirm({ message: t('Proceed?'), default: true }))) {
      console.log(t('aborted'));
      return;
    }
  }

  say('');
  const results = await installAll(
    selected.map((id) => ({ tool: findTool(id)!, version: versionOf.get(id) })),
    { force: opts.force },
    printResult,
  );

  const connected: string[] = [];
  const changed: string[] = [];
  const configSkipped: string[] = [];
  const configErrors: { id: string; error: string }[] = [];
  // A config that points at a package the registry does not have can never start.
  // Better to refuse here than to let every tool report a dead server later.
  let serverMissing = false;
  if (connect && connected.length === 0) {
    const exists = await packageExists(MCP_PACKAGE);
    if (exists === false) {
      serverMissing = true;
      if (!flags.json) fail(t`${MCP_PACKAGE} is not on the npm registry — nothing was connected. The RST MCP server has to be published (or the registry mirrored) first`);
    } else if (exists === null && !flags.json) {
      warn(t`could not confirm that ${MCP_PACKAGE} exists on the registry — connecting anyway`);
    }
  }
  if (connect && !serverMissing) {
    const byId = new Map(results.map((r) => [r.tool.id, r]));
    for (const id of selected) {
      // A failed install has nothing to attach a server to. Manual downloads
      // (Cursor) still get a config: the app is installed by the user, not by us.
      if (byId.get(id)?.status === 'failed') {
        if (mcpConfigPath(id, process.cwd(), scope)) {
          configSkipped.push(id);
          say(dim(t`${findTool(id)!.name}: config skipped — the install did not succeed`));
        }
        continue;
      }
      try {
        const r = writeMcpConfig(id, process.cwd(), auth!, capabilities, scope);
        if (!r) continue;
        connected.push(r.file);
        if (!r.changed) {
          say(dim(t`${shortPath(r.file)} already up to date`));
          continue;
        }
        changed.push(r.file);
        say(t`wrote ${shortPath(r.file)}${r.backup ? dim(t` (backup: ${shortPath(r.backup)})`) : ''}`);
      } catch (e) {
        // A corrupt existing config: report it, keep going with the other tools.
        configErrors.push({ id, error: (e as Error).message });
        if (!flags.json) fail(t`${findTool(id)!.name}: config not written — ${(e as Error).message}`);
      }
    }
  }
  const previous = readState();
  // `manual` and `failed` are excluded: nothing landed on this machine.
  const landed = results.filter((r) => r.status === 'ok' || r.status === 'skipped').map((r) => r.tool.id);
  writeState({
    tools: [...new Set([...(previous?.tools ?? []), ...landed])],
    capabilities: connect ? capabilities : (previous?.capabilities ?? []),
  });

  finishRun(
    results,
    'installed',
    started,
    {
      connected,
      changed,
      configErrors,
      serverMissing,
      ...(configSkipped.length ? { configSkipped } : {}),
      ...(configErrors.length || serverMissing ? { ok: false } : {}),
    },
    changed.length ? [t`${changed.length} connected`] : connected.length ? [t`${connected.length} already connected`] : [],
  );
  if (configErrors.length || serverMissing) process.exitCode = 1;
  if (connect && changed.length) {
    // `export RST_API_KEY=...` used to be copied literally. `rstcli env` prints the saved key.
    const reload =
      process.platform === 'win32'
        ? 'rstcli env | Out-String | Invoke-Expression'
        : 'eval "$(rstcli env)"';
    say(t('\nthe generated config reads the key from the environment. Load it in this shell with:'), `  ${reload}`);
    // Approval only for tools whose config was just written. A failed install has no file to approve.
    const wrote = new Set(selected.filter((id) => changed.includes(mcpConfigPath(id, process.cwd(), scope) ?? '')));
    const steps: string[] = [];
    if (wrote.has('claude-code')) {
      steps.push(t('  claude-code  run `claude`, approve the "rst" server (shows as pending until then)'));
    }
    if (scope === 'project' && (wrote.has('gemini') || wrote.has('qwen'))) {
      // Project-scoped MCP servers stay inert until the tool is told to trust them.
      steps.push(t('  gemini/qwen  trust this folder, otherwise the server stays disabled'));
    }
    if (scope === 'project' && wrote.has('codex')) {
      steps.push(t('  codex        trust this project, otherwise the server stays disabled'));
    }
    if (steps.length) say(t('\nthen approve the server inside each tool once:'), ...steps);
    if (scope === 'project') say(t('\ntip: config backups land next to the file — add "*.bak-*" to .gitignore'));
  }
}

// -------------------------------------------------------------- update

export async function update(ids: string[], opts: { all?: boolean; dryRun?: boolean; json?: boolean; yes?: boolean }) {
  const started = Date.now();
  jsonMode(opts);
  const installed = TOOLS.filter((tool) => !goneFromMachine(tool));
  const selected = await chooseTools(ids, opts.all, t('tools to update'), t('name the tools to update, or pass --all'), installed);
  requireKnownTools(selected);

  const tools = selected.map((id) => findTool(id)!);
  // npm is the only kind with a queryable registry; ask for all of them at once.
  const latest = new Map<string, string | null>(
    await Promise.all(
      tools
        .filter((tool) => tool.kind === 'npm')
        .map(async (tool) => [tool.id, await fetchLatest(npmName(tool))] as [string, string | null]),
    ),
  );

  const jobs: { tool: (typeof tools)[number]; version?: string }[] = [];
  const plan: { id: string; current: string | null; next: string | null; command: string | null; line: string }[] = [];
  const note = (tool: AiTool, m: string, text: string, next: string | null = null, command: string | null = null) =>
    plan.push({ id: tool.id, current: installedVersion(tool), next, command, line: `  ${m} ${tool.id}: ${text}` });
  for (const tool of tools) {
    const current = installedVersion(tool);
    if (tool.kind === 'manual') {
      note(tool, mark.manual, t`manual — download the current build from ${tool.target}`);
      continue;
    }
    if (goneFromMachine(tool)) {
      note(tool, mark.same, t`not installed — use \`rstcli install ${tool.id}\``);
      continue;
    }
    if (tool.kind === 'npm') {
      const next = latest.get(tool.id);
      if (!current) {
        note(tool, mark.same, t('installed outside npm -g — cannot compare versions, skipped'));
        continue;
      }
      if (!next) {
        note(tool, mark.same, t`${current} — registry unreachable, skipped`);
        continue;
      }
      if (!isOutdated(current, next)) {
        note(tool, mark.same, t`${current} up to date`, next);
        continue;
      }
      note(tool, mark.change, `${current} → ${next}  ${dim(installCommand(tool, next))}`, next, installCommand(tool, next));
      jobs.push({ tool, version: next });
      continue;
    }
    if (tool.updateCommand) {
      // The vendor ships its own updater — never replace a native install with ours.
      note(tool, mark.change, t`${current ?? t('installed')} → ${tool.updateCommand}  ${dim(t('vendor updater'))}`, null, tool.updateCommand);
      jobs.push({ tool });
      continue;
    }
    // VS Code has no version query; --force reinstalls whatever the marketplace has.
    // Vendor scripts are re-run for the same reason.
    const from = t(tool.kind === 'vscode' ? 'marketplace' : 'vendor script');
    note(tool, mark.change, t`${current ?? t('installed')} → reinstall from ${from}  ${dim(installCommand(tool))}`, null, installCommand(tool));
    jobs.push({ tool });
  }

  say(t('\nplan:'), ...plan.map((p) => p.line));
  if (!jobs.length || opts.dryRun) {
    if (flags.json) {
      const rows = plan.map(({ id, current, next, command }) => ({ id, current, next, command }));
      console.log(JSON.stringify({ ok: true, dryRun: Boolean(opts.dryRun), plan: rows }, null, 2));
    } else say(jobs.length ? t('\ndry run — nothing was changed') : t('\nnothing to update'));
    return;
  }
  // npm upgrades run as soon as the plan is shown. Re-running a vendor install
  // script (`curl | bash`) is the case install already makes you confirm.
  if (jobs.some((j) => j.tool.kind === 'script' && !j.tool.updateCommand) && !opts.yes) {
    requireTty(t('pass -y to confirm'));
    if (!(await confirm({ message: t('Proceed?'), default: false }))) {
      console.log(t('aborted'));
      return;
    }
  }

  say('');
  // force: an upgrade must run even though the tool is already on PATH.
  const results = await installAll(jobs, { force: true, update: true }, (r) => {
    const now = installedVersion(r.tool);
    printResult(now ? { ...r, detail: [t`now ${now}`, r.detail].filter(Boolean).join(' — ') } : r);
  });
  finishRun(results, 'updated', started);
}

// ----------------------------------------------------------- uninstall

export async function uninstall(
  ids: string[],
  opts: { purgeConfig?: boolean; yes?: boolean; dryRun?: boolean; json?: boolean },
) {
  const started = Date.now();
  jsonMode(opts);
  if (!ids.length) die(t('name at least one tool: rstcli uninstall <tools...>'));
  requireKnownTools(ids);
  const tools = ids.map((id) => findTool(id)!);
  const root = process.cwd();

  const plan = tools.map((tool) => {
    const removable = tool.kind === 'npm' || tool.kind === 'vscode';
    const configs = opts.purgeConfig
      ? SCOPES.filter((s) => isConnected(tool.id, root, s)).map((s) => mcpConfigPath(tool.id, root, s)!)
      : [];
    const blocked = opts.purgeConfig
      ? SCOPES.map((s) => mcpReadError(tool.id, root, s)).filter((m): m is string => Boolean(m))
      : [];
    return { id: tool.id, name: tool.name, command: removable ? uninstallCommand(tool) : null, target: tool.target, configs, blocked };
  });
  say(t('\nplan:'));
  for (const p of plan) {
    say(p.command ? `  ${mark.remove} ${p.name}: ${p.command}` : `  ${mark.manual} ${p.name}: ${t`remove by hand — ${p.target}`}`);
    for (const f of p.configs) say(dim(t`      drop "${SERVER_KEY}" from ${shortPath(f)}`));
    for (const err of p.blocked) say(`  ${mark.remove} ${p.name}: ${err}`);
  }
  if (!opts.yes && !opts.dryRun) {
    requireTty(t('pass -y to confirm'));
    if (!(await confirm({ message: t('Proceed?'), default: false }))) {
      console.log(t('aborted'));
      return;
    }
  }
  if (opts.dryRun) {
    if (flags.json) {
      const rows = plan.map(({ id, command, configs }) => ({ id, command, configs }));
      console.log(JSON.stringify({ ok: true, dryRun: true, plan: rows }, null, 2));
    } else say(t('\ndry run — nothing was changed'));
    return;
  }

  say('');
  // Serial: two `npm uninstall -g` runs contend for the same global prefix lock.
  const results: InstallResult[] = [];
  for (const tool of tools) {
    const r = await uninstallTool(tool, {});
    results.push(r);
    printResult(r);
  }

  const purged: string[] = [];
  const blockedErrors: string[] = [];
  if (opts.purgeConfig) {
    for (const tool of tools) {
      for (const scope of SCOPES) {
        const err = mcpReadError(tool.id, root, scope);
        if (err) {
          blockedErrors.push(err);
          if (!flags.json) fail(t`${tool.name}: config not changed — ${err}`);
          continue;
        }
        const r = removeMcpConfig(tool.id, root, scope);
        if (!r) continue;
        purged.push(r.file);
        say(t`updated ${shortPath(r.file)}${r.backup ? dim(t` (backup: ${shortPath(r.backup)})`) : ''}`);
      }
    }
  }

  // Only drop what actually left the machine — a failed uninstall that still
  // cleared the cache would hide a tool that is very much still installed.
  const gone = results.filter((r) => r.status === 'ok' || r.status === 'skipped').map((r) => r.tool.id);
  const stayed = results.filter((r) => !gone.includes(r.tool.id));
  const previous = readState();
  if (previous) {
    writeState({
      tools: previous.tools.filter((id) => !gone.includes(id)),
      capabilities: previous.capabilities ?? [],
    });
  }

  finishRun(
    results,
    'uninstalled',
    started,
    { purged, stillInstalled: stayed.map((r) => r.tool.id), ...(blockedErrors.length ? { ok: false, configErrors: blockedErrors } : {}) },
  );
  if (blockedErrors.length) process.exitCode = 1;
  if (stayed.length) {
    const cached = stayed.filter((r) => previous?.tools.includes(r.tool.id)).map((r) => r.tool.id);
    const manual = stayed.some((r) => r.status === 'manual');
    say(`\n${t(manual ? 'these still need removing by hand' : 'these are still installed')}: ${stayed.map((r) => r.tool.id).join(', ')}`);
    if (cached.length) say(t`once they are gone, drop them from the cache: rstcli forget ${cached.join(' ')}`);
  }
}

// ---------------------------------------------------------- disconnect

/** Drops the "rst" server from MCP configs and nothing else — the tools stay installed. */
export async function disconnect(
  ids: string[],
  opts: { all?: boolean; scope?: string; yes?: boolean; dryRun?: boolean; json?: boolean },
) {
  const started = Date.now();
  jsonMode(opts);
  const root = process.cwd();
  const scopes: Scope[] = !opts.scope || opts.scope === 'all' ? SCOPES : [parseScope(opts.scope)];
  if (!ids.length && !opts.all) die(t('name at least one tool, or pass --all: rstcli disconnect <tools...>'));
  requireKnownTools(ids);
  const tools = opts.all ? TOOLS : ids.map((id) => findTool(id)!);

  const plan = tools
    .map((tool) => {
      const files: string[] = [];
      const blocked: string[] = [];
      for (const s of scopes) {
        const err = mcpReadError(tool.id, root, s);
        if (err) blocked.push(err);
        else if (isConnected(tool.id, root, s)) files.push(mcpConfigPath(tool.id, root, s)!);
      }
      return { id: tool.id, name: tool.name, files, blocked };
    })
    .filter((p) => p.files.length || p.blocked.length || !opts.all);
  say(t('\nplan:'));
  for (const p of plan) {
    if (!p.files.length && !p.blocked.length) {
      say(`  ${mark.same} ${p.name}: ${t('not connected')}`);
      continue;
    }
    if (p.files.length) {
      say(`  ${mark.remove} ${p.name}: ${t`drop "${SERVER_KEY}" from ${p.files.length} file(s)`}`);
      for (const f of p.files) say(dim(`      ${shortPath(f)}`));
    }
    for (const err of p.blocked) say(`  ${mark.remove} ${p.name}: ${err}`);
  }
  const files = plan.flatMap((p) => p.files);
  const blocked = plan.flatMap((p) => p.blocked);
  if (!files.length || opts.dryRun) {
    // A corrupt file is not "not connected": exit 0 here used to look like success.
    const blockedOnly = !opts.dryRun && blocked.length > 0 && !files.length;
    if (flags.json) {
      console.log(JSON.stringify({ ok: !blockedOnly, dryRun: Boolean(opts.dryRun), plan: plan.map(({ id, files, blocked }) => ({ id, files, blocked })) }, null, 2));
    } else if (opts.dryRun && files.length) say(t('\ndry run — nothing was changed'));
    else if (blockedOnly) say(t('\nnothing was changed'));
    else say(t('\nnothing to disconnect'));
    if (blockedOnly) process.exitCode = 1;
    return;
  }
  if (!opts.yes) {
    requireTty(t('pass -y to confirm'));
    if (!(await confirm({ message: t('Proceed?'), default: false }))) {
      console.log(t('aborted'));
      return;
    }
  }

  say('');
  const results: InstallResult[] = [];
  const updated: string[] = [];
  for (const p of plan) {
    const tool = findTool(p.id)!;
    if (p.blocked.length && !flags.json) {
      for (const err of p.blocked) fail(t`${tool.name}: config not changed — ${err}`);
    }
    if (!p.files.length) {
      results.push({ tool, status: p.blocked.length ? 'failed' : 'skipped', detail: p.blocked[0] ?? t('not connected') });
    } else {
      for (const scope of scopes) {
        if (mcpReadError(p.id, root, scope)) continue;
        const r = removeMcpConfig(p.id, root, scope);
        if (!r) continue;
        updated.push(r.file);
        say(t`updated ${shortPath(r.file)}${r.backup ? dim(t` (backup: ${shortPath(r.backup)})`) : ''}`);
      }
      results.push({ tool, status: p.blocked.length ? 'failed' : 'ok', detail: p.blocked[0] });
    }
    printResult(results[results.length - 1]);
  }
  finishRun(results, 'disconnected', started, { updated });
}

// ----------------------------------------------------------- reconnect

/** Rewrites every connected config for the active profile — the fix for "switched profile, configs are stale". */
export async function reconnect(
  ids: string[],
  opts: { all?: boolean; scope?: string; capabilities?: string; yes?: boolean; dryRun?: boolean; json?: boolean },
) {
  const started = Date.now();
  jsonMode(opts);
  const auth = readAuth();
  if (!auth) die(t('not logged in — run `rstcli auth login`'));
  const root = process.cwd();
  const scopes: Scope[] = !opts.scope || opts.scope === 'all' ? SCOPES : [parseScope(opts.scope)];
  if (!ids.length && !opts.all) die(t('name at least one tool, or pass --all: rstcli reconnect <tools...>'));
  requireKnownTools(ids);
  const capabilities = opts.capabilities ? splitList(opts.capabilities) : (readState()?.capabilities ?? []);
  if (opts.capabilities) {
    const available = await fetchCapabilities(auth);
    rejectUnknownCapabilities(capabilities, new Set(available.map((c) => c.value)));
  }
  const targets = (opts.all ? TOOLS : ids.map((id) => findTool(id)!)).flatMap((tool) =>
    scopes.filter((s) => isConnected(tool.id, root, s)).map((s) => ({ tool, scope: s, file: mcpConfigPath(tool.id, root, s)! })),
  );

  say(t('\nplan:'));
  if (!targets.length) {
    if (flags.json) console.log(JSON.stringify({ ok: true, dryRun: Boolean(opts.dryRun), plan: [] }, null, 2));
    else say(t('\nnothing is connected — use `rstcli install` first'));
    return;
  }
  for (const x of targets) {
    say(`  ${mark.change} ${x.tool.name} (${x.scope}): ${t`rewrite for profile ${readAuthStore()!.current} — project ${auth.project}, ${capabilities.join(',') || t('no capabilities')}`}`);
    say(dim(`      ${shortPath(x.file)}`));
  }
  if (opts.dryRun) {
    if (flags.json) {
      console.log(JSON.stringify({ ok: true, dryRun: true, plan: targets.map((x) => ({ id: x.tool.id, scope: x.scope, file: x.file })) }, null, 2));
    } else say(t('\ndry run — nothing was changed'));
    return;
  }
  if (!opts.yes) {
    requireTty(t('pass -y to confirm'));
    if (!(await confirm({ message: t('Proceed?'), default: true }))) {
      console.log(t('aborted'));
      return;
    }
  }

  say('');
  const results: InstallResult[] = [];
  const updated: string[] = [];
  for (const x of targets) {
    try {
      const r = writeMcpConfig(x.tool.id, root, auth, capabilities, x.scope)!;
      if (r.changed) {
        updated.push(r.file);
        say(t`updated ${shortPath(r.file)}${r.backup ? dim(t` (backup: ${shortPath(r.backup)})`) : ''}`);
        results.push({ tool: x.tool, status: 'ok' });
      } else results.push({ tool: x.tool, status: 'skipped', detail: t('already up to date') });
    } catch (e) {
      results.push({ tool: x.tool, status: 'failed', detail: (e as Error).message });
    }
    printResult(results[results.length - 1]);
  }
  // Otherwise the next `install -y` reloads the previous capability list and overwrites this one.
  if (opts.capabilities && results.some((r) => r.status === 'ok' || r.status === 'skipped')) {
    const previous = readState();
    writeState({ tools: previous?.tools ?? [], capabilities });
  }
  finishRun(results, 'reconnected', started, { updated });
}

// ------------------------------------------------------------- restore

/** Puts a config file back from one of the `.bak-*` copies every write leaves behind. */
export async function restore(
  id: string,
  opts: { scope?: string; list?: boolean; latest?: boolean; yes?: boolean; json?: boolean },
) {
  jsonMode({ ...opts, yes: opts.yes || opts.list });
  requireKnownTools([id]);
  const scope = parseScope(opts.scope);
  const file = mcpConfigPath(id, process.cwd(), scope);
  if (!file) die(t`${id} has no ${scope} config this CLI writes`);
  const backups = listBackups(file);
  if (!backups.length) die(t`no backups of ${shortPath(file)} — nothing to restore`);

  const rows = backups.map((b) => {
    const parsed = readMcp(b.path, formatOf(id, file));
    return { ...b, parses: parsed !== null, hasRst: Boolean(parsed?.mcpServers?.[SERVER_KEY]) };
  });
  // --json used to return here even with --latest, so the command exited 0 without writing.
  if (flags.json && !opts.list && !opts.latest) die(t('pass --latest to restore, or --list to see the backups'));
  if (opts.list) {
    if (flags.json) console.log(JSON.stringify({ ok: true, restored: false, file, backups: rows }, null, 2));
    else {
      table(
        ['#', t('taken'), 'rst', t('valid'), t('backup')],
        rows.map((b, i) => [String(i + 1), b.takenAt, b.hasRst ? 'yes' : '-', b.parses ? 'yes' : ['no', red], shortPath(b.path)]),
      );
    }
    return;
  }

  let chosen = rows[0];
  if (!opts.latest) {
    requireTty(t('pass --latest, or --list to see the choices'));
    chosen = await select({
      message: t`restore ${shortPath(file)} from`,
      theme: KEYS_THEME,
      choices: rows.map((b) => ({ value: b, name: `${b.takenAt}  ${b.hasRst ? 'rst ✓' : 'no rst'}${b.parses ? '' : `  ${red(t('not valid JSON'))}`}` })),
    });
  }
  if (!chosen.parses) die(t`${shortPath(chosen.path)} is not valid JSON — pick another backup`);
  if (!opts.yes) {
    requireTty(t('pass -y to confirm'));
    if (!(await confirm({ message: t`overwrite ${shortPath(file)} with the ${chosen.takenAt} backup?`, default: false }))) {
      console.log(t('aborted'));
      return;
    }
  }
  // The current file is backed up first, so a restore is itself undoable.
  const bak = writeText(file, readFileSync(chosen.path, 'utf8'));
  if (flags.json) {
    console.log(JSON.stringify({ ok: true, restored: true, file, restoredFrom: chosen.path, takenAt: chosen.takenAt, backup: bak }, null, 2));
    return;
  }
  ok(t`restored ${shortPath(file)} from ${chosen.takenAt}${bak ? dim(t` (previous content: ${shortPath(bak)})`) : ''}`);
}

// ----------------------------------------------------------------- env

/**
 * Prints shell lines that export the active profile for the MCP server —
 * the step every install ends by asking for. Meant for `eval "$(rstcli env)"`.
 */
export function env(opts: { shell?: string; show?: boolean }) {
  const auth = readAuth();
  if (!auth) die(t('not logged in — run `rstcli auth login`'));
  if (process.stdout.isTTY && !opts.show) {
    die(t('this prints your API key — pipe it (eval "$(rstcli env)") or pass --show'));
  }
  const shell = opts.shell ?? (process.platform === 'win32' ? 'pwsh' : 'sh');
  const vars: [string, string][] = [
    ['RST_API_KEY', auth.apiKey],
    ['RST_API_BASE_URL', auth.apiBaseUrl],
    ['RST_PROJECT', auth.project],
  ];
  // Each dialect escapes a quote inside single quotes its own way.
  const sh = (v: string) => `'${v.replace(/'/g, "'\\''")}'`;
  const pwsh = (v: string) => `'${v.replace(/'/g, "''")}'`;
  const fish = (v: string) => `'${v.replace(/[\\']/g, '\\$&')}'`;
  for (const [k, v] of vars) {
    console.log(
      shell === 'pwsh' || shell === 'powershell' ? `$env:${k} = ${pwsh(v)}`
      : shell === 'fish' ? `set -gx ${k} ${fish(v)}`
      // ponytail: the quoted form keeps & | < > literal; a " or % in the value still breaks cmd, which has no escape for them here.
      : shell === 'cmd' ? `set "${k}=${v}"`
      : `export ${k}=${sh(v)}`,
    );
  }
}

// -------------------------------------------------------------- forget

/**
 * Drops entries from the install cache without touching the machine.
 * Unknown ids are accepted on purpose: the whole point is clearing junk a
 * newer registry no longer recognises.
 */
export function forget(ids: string[], opts: { all?: boolean } = {}) {
  const state = readState();
  if (!state?.tools?.length) {
    console.log(t`nothing cached in ${shortPath(stateFile())}`);
    return;
  }
  if (!ids.length && !opts.all) die(t('name at least one tool, or pass --all'));

  const dropped = opts.all ? state.tools : state.tools.filter((id) => ids.includes(id));
  const missing = ids.filter((id) => !state.tools.includes(id));
  writeState({
    tools: state.tools.filter((id) => !dropped.includes(id)),
    capabilities: state.capabilities ?? [],
  });

  for (const id of dropped) ok(t`${id}: dropped from ${shortPath(stateFile())}`);
  for (const id of missing) warn(t`${id}: was not cached, nothing to drop`);
  if (dropped.length) console.log(t('\nnothing was uninstalled — run `rstcli uninstall` for that'));
}

// -------------------------------------------------------------- doctor

/**
 * The install cache is advisory: anything it lists that is no longer on the
 * machine is dropped here, so a manual `npm uninstall -g` cannot leave doctor
 * failing forever.
 */
function pruneState(): string[] {
  const state = readState();
  if (!state?.tools?.length) return [];
  const gone = state.tools.filter((id) => {
    const tool = findTool(id);
    return !tool || goneFromMachine(tool);
  });
  if (gone.length) {
    writeState({
      tools: state.tools.filter((id) => !gone.includes(id)),
      capabilities: state.capabilities ?? [],
    });
  }
  return gone;
}

/**
 * Asks the published MCP package which tools it actually exposes. Skipped when
 * offline, when the package is missing, or when there is nothing to authenticate
 * with — a spawn in those cases would only hang on npm.
 */
async function probeServer(
  opts: { offline?: boolean },
  serverExists: boolean | null,
  auth: Auth | null,
): Promise<McpProbeReport> {
  if (opts.offline) return { result: 'skipped', reason: 'offline', tools: [] };
  if (serverExists === false) return { result: 'skipped', reason: 'missing', tools: [] };
  if (serverExists !== true) return { result: 'skipped', reason: 'unknown', tools: [] };
  if (!auth) return { result: 'skipped', reason: 'no-auth', tools: [] };
  const npx = whichBin('npx');
  if (!npx) return { result: 'skipped', reason: 'no-npx', tools: [] };
  const caps = (readState()?.capabilities ?? []).filter((c) => /^[A-Za-z0-9_-]+$/.test(c));
  const args = ['-y', MCP_PACKAGE, ...(caps.length ? ['--tools', caps.join(',')] : [])];
  const report = await mcpHooks.probe({
    command: npx,
    args,
    env: {
      ...process.env,
      RST_API_BASE_URL: auth.apiBaseUrl,
      RST_API_KEY: auth.apiKey,
      RST_PROJECT: auth.project,
    },
    timeoutMs: 8_000,
    secrets: [auth.apiKey],
  });
  // The hook is supposed to scrub. Do it again here so a stub or a future
  // caller cannot put the saved key on the screen.
  return {
    ...report,
    tools: report.tools.map((name) => scrub(name, [auth.apiKey])),
    ...(report.error ? { error: scrub(report.error, [auth.apiKey]) } : {}),
  };
}

export async function doctor(opts: { offline?: boolean; json?: boolean } = {}) {
  let problems = 0;
  // The closing line counts warnings from this run. warn() is process-global.
  tally.warn = 0;
  tally.fail = 0;
  const root = process.cwd();
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  // Capped: a proxied or offline machine must not sit on this for 15 s before the useful checks.
  const latest = opts.offline ? null : await fetchLatest(pkg.name, 5_000);
  const serverExists = opts.offline ? null : await packageExists(MCP_PACKAGE, 5_000);
  const auth = readAuth();
  const store = readAuthStore();
  const dropped = pruneState();
  const present = TOOLS.filter((tool) => detect(tool) === 'installed');
  // Every rst entry on disk, whether or not the tool is currently installed — a stale
  // or key-leaking config is a problem either way.
  const active = { auth, capabilities: readState()?.capabilities ?? [] };
  const configs = TOOLS.flatMap((tool) =>
    SCOPES.map((s) => inspectMcpConfig(tool.id, root, s, active)).filter((c): c is ConfigReport => c !== null),
  );
  const configProblems = configs.filter((c) => c.findings.some((f) => f.level === 'fail')).length;
  const probe = await probeServer(opts, serverExists, auth);

  if (opts.json) {
    const npmBin = whichBin('npm');
    const npxBin = whichBin('npx');
    const report = {
      cli: { name: pkg.name, version: pkg.version, latest, outdated: latest ? isOutdated(pkg.version, latest) : null },
      node: { version: process.versions.node, ok: nodeMajor >= MIN_NODE_MAJOR },
      npm: npmBin,
      npx: npxBin,
      mcpServer: {
        package: MCP_PACKAGE,
        onRegistry: serverExists,
        probe: { result: probe.result, reason: probe.reason ?? null, tools: probe.tools, error: probe.error ?? null },
      },
      registry: { ...registryStatus, tools: TOOLS.length },
      auth: auth
        ? {
            profile: store?.current,
            apiBaseUrl: auth.apiBaseUrl,
            project: auth.project,
            keyExported: Boolean(process.env.RST_API_KEY),
            // null when the shell has no key. Never include either key value.
            keyMatches: process.env.RST_API_KEY ? process.env.RST_API_KEY === auth.apiKey : null,
          }
        : null,
      droppedFromCache: dropped,
      tools: present.map((tool) => ({
        id: tool.id,
        version: installedVersion(tool),
        global: connectionOf(tool.id, root, 'global'),
        project: connectionOf(tool.id, root, 'project'),
      })),
      configs,
    };
    const bad = !report.node.ok || !npmBin || !npxBin || configProblems > 0 || serverExists === false || probe.result === 'failed';
    console.log(JSON.stringify({ ok: !bad, ...report }, null, 2));
    process.exitCode = bad ? 1 : 0;
    return;
  }

  console.log(t('environment'));
  // A stale CLI is a warning, never a failure — and never a reason to hang offline.
  // --offline asked to skip the check; that is not itself a problem.
  if (opts.offline) ok(t`${pkg.name} ${pkg.version} (update check skipped)`);
  else if (!latest) warn(t`${pkg.name} ${pkg.version} (update check skipped)`);
  else if (isOutdated(pkg.version, latest)) {
    warn(t`${pkg.name} ${pkg.version} — ${latest} available: npm install -g ${pkg.name}@latest`);
  } else ok(t`${pkg.name} ${pkg.version} (latest)`);
  if (nodeMajor >= MIN_NODE_MAJOR) ok(`node ${process.versions.node}`);
  else {
    fail(t`node ${process.versions.node} (need >= ${MIN_NODE_MAJOR})`);
    problems++;
  }
  // npm installs the tools; npx runs the MCP server declared in the config.
  for (const bin of ['npm', 'npx']) {
    const found = whichBin(bin);
    if (found) ok(`${bin} ${found}`);
    else {
      fail(t`${bin} not found on PATH`);
      problems++;
    }
  }
  ok(describeRegistry());
  for (const r of registryStatus.rejected) warn(t`remote registry entry ignored — ${r}`);
  if (serverExists === true) ok(t`${MCP_PACKAGE} is on the registry`);
  if (probe.result === 'ok') {
    const listed = probe.tools.slice(0, 12).join(', ') + (probe.tools.length > 12 ? ', …' : '');
    ok(probe.tools.length ? t`${MCP_PACKAGE} answered: ${listed}` : t`${MCP_PACKAGE} answered, and advertised no tools`);
  } else if (probe.result === 'failed') {
    fail(t`${MCP_PACKAGE} did not answer — ${probe.error ?? t('no response')}`);
    problems++;
  }
  else if (serverExists === false) {
    fail(t`${MCP_PACKAGE} is not on the npm registry — every generated config would start a server that does not exist`);
    problems++;
  } else if (!opts.offline) warn(t`${MCP_PACKAGE}: registry not reachable, existence not checked`);

  console.log(t('login'));
  if (!auth) {
    warn(t`no credentials at ${shortPath(authFile())} — run \`rstcli auth login\` to connect tools`);
  } else {
    ok(`${auth.apiBaseUrl}  profile=${store?.current}  project=${auth.project}  key=${maskKey(auth.apiKey)}`);
    if (!process.env.RST_API_KEY) warn(t('RST_API_KEY not exported — configs reference ${RST_API_KEY} at runtime'));
    else if (process.env.RST_API_KEY !== auth.apiKey) {
      warn(t('RST_API_KEY in this shell does not match the saved key — reload it: eval "$(rstcli env)"'));
    } else ok(t('RST_API_KEY is exported'));
  }

  console.log(t('tools'));
  for (const id of dropped) warn(t`${id}: no longer on this machine — dropped from ${shortPath(stateFile())}`);
  // Unprobeable tools (a desktop app, or extensions with no `code` CLI here) can
  // never be pruned automatically — that is what `forget` is for.
  for (const id of readState()?.tools ?? []) {
    const tool = findTool(id);
    if (tool && detect(tool) === 'unknown') {
      warn(t`${id}: cannot be probed on this machine — \`rstcli forget ${id}\` if it is gone`);
    }
  }
  for (const tool of TOOLS) {
    const version = installedVersion(tool);
    if (tool.kind === 'npm' && version && detect(tool) === 'missing') {
      warn(t`${tool.id}: npm has ${version} but \`${tool.bin}\` is not on PATH — add npm's global bin dir (\`npm prefix -g\`/bin) to PATH`);
    }
  }
  const npmOffPath = TOOLS.some((tool) => tool.kind === 'npm' && detect(tool) === 'missing' && installedVersion(tool));
  if (!present.length && !npmOffPath) {
    warn(t('no known AI tool found on this machine — run `rstcli install`'));
  }
  for (const tool of present) {
    const version = installedVersion(tool);
    const scopes = SCOPES.filter((s) => isConnected(tool.id, root, s));
    const pending = scopes.filter((s) => needsToolApproval(tool.id, s));
    const ready = scopes.filter((s) => !needsToolApproval(tool.id, s));
    const writable = SCOPES.some((s) => mcpConfigPath(tool.id, root, s) !== null);
    const label = `${tool.id}${version ? ` ${version}` : ''}`;
    if (pending.length && ready.length) {
      ok(t`${label}: connected (${ready.join(', ')}); config written (${pending.join(', ')}) — approve it in the tool before it will run`);
    } else if (pending.length) info(t`${label}: config written (${pending.join(', ')}) — approve it in the tool before it will run`);
    else if (ready.length) ok(t`${label}: connected (${ready.join(', ')})`);
    else if (!writable) ok(t`${label}: installed — MCP config format not written by this CLI`);
    // Login (once, above) and a missing MCP package already say why connect cannot happen.
    else if (!auth || serverExists === false) info(t`${label}: installed, not connected`);
    else warn(t`${label}: installed, not connected — run \`rstcli install ${tool.id}\``);
  }

  if (configs.length) {
    console.log(t('configs'));
    for (const c of configs) {
      const label = `${c.toolId} (${c.scope}) ${dim(shortPath(c.file))}`;
      for (const f of c.findings) ({ ok, warn, fail })[f.level](`${label}: ${f.message}`);
    }
    problems += configProblems;
  }

  const warnings = tally.warn;
  console.log(
    problems ? t`\n${problems} problem(s) found` : warnings ? t`\nno problems, ${warnings} warning(s) above` : t('\nall checks passed'),
  );
  process.exitCode = problems ? 1 : 0;
}

// ---------------------------------------------------------- self-update

/** `npm install -g <self>@latest`, but only when the registry actually has something newer. */
export async function selfUpdate(opts: { dryRun?: boolean } = {}) {
  const latest = await fetchLatest(pkg.name, 10_000);
  if (!latest) die(t('could not reach the registry — check `npm config get proxy` and retry'));
  if (!isOutdated(pkg.version, latest)) {
    ok(t`${pkg.name} ${pkg.version} is the latest`);
    return;
  }
  const command = `npm install -g ${pkg.name}@${latest}`;
  console.log(`  ${mark.change} ${pkg.name}: ${pkg.version} → ${latest}  ${dim(command)}`);
  if (opts.dryRun) {
    console.log(t('\ndry run — nothing was changed'));
    return;
  }
  if (!whichBin('npm')) die(t`${'npm'} not found on PATH`);
  console.log(`\n$ ${command}`);
  const r = await hooks.run(command, true);
  if (r.code === 0) ok(t`updated to ${latest} — restart rstcli to use it`);
  else {
    fail(t`update failed — ${r.output.trim().split(/\r?\n/).slice(-2).join(' | ') || t`exit code ${r.code}`}`);
    process.exitCode = 1;
  }
}
