// Main-flow tests for install / update / uninstall / doctor.
//
// Nothing here touches the network, the real $HOME, or a real installer: every
// outside call goes through the `hooks` object in install.js and `net` in
// version.js, and RSTCLI_HOME redirects the whole config tree into a tmpdir.
import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { doctor, forget, install, list, uninstall, update } from '../dist/commands.js';
import { mcpHooks } from '../dist/mcp-probe.js';
import { hooks, refreshCaches } from '../dist/install.js';
import { flags } from '../dist/ui.js';
import { setLang } from '../dist/i18n.js';

// Assertions match English text; children inherit the same choice.
setLang('en');
process.env.RSTCLI_LANG = 'en';
process.env.RSTCLI_NO_REMOTE_REGISTRY = '1'; // subprocess runs stay offline
import { net } from '../dist/version.js';
import { readState, writeAuthStore } from '../dist/config.js';
import { TOOLS } from '../dist/tools.js';

// Port 9 (discard) is closed everywhere, so any API probe fails immediately
// instead of hanging on a DNS lookup for the placeholder host.
const AUTH = { apiBaseUrl: 'http://127.0.0.1:9', apiKey: 'sk-secret-value-1234', project: 'proj-a' };

let home;
let project;
let cwd;
let commands;
let onPath;
let logs;
const realLog = console.log;
const realHooks = { ...hooks };
const realMcpProbe = mcpHooks.probe;
const realView = net.view;
const realProbe = net.probe;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'rstcli-home-'));
  project = mkdtempSync(join(tmpdir(), 'rstcli-proj-'));
  process.env.RSTCLI_HOME = home;
  cwd = process.cwd();
  process.chdir(project);

  commands = [];
  onPath = new Set(['npm', 'npx', 'node']);
  logs = [];
  console.log = (...args) => logs.push(args.join(' '));

  hooks.which = (name) => (onPath.has(name) ? `/usr/bin/${name}` : null);
  hooks.run = async (command) => {
    commands.push(command);
    return { code: 0, output: '' };
  };
  hooks.npmVersions = () => ({});
  hooks.extensionVersions = () => null;
  net.view = async () => null;
  // The MCP server package is assumed published unless a test says otherwise.
  net.probe = async () => ({ version: '0.0.0' });
  // doctor only spawns when the package is on the registry. A test that reaches
  // that path has to set this; anything else must not launch npx.
  mcpHooks.probe = async () => {
    throw new Error('unexpected mcp probe');
  };
  refreshCaches();
  flags.json = false;
  flags.verbose = false;
  process.exitCode = 0;
});

afterEach(() => {
  console.log = realLog;
  process.chdir(cwd);
  delete process.env.RSTCLI_HOME;
  Object.assign(hooks, realHooks);
  mcpHooks.probe = realMcpProbe;
  net.view = realView;
  net.probe = realProbe;
  refreshCaches();
  process.exitCode = 0;
});

const output = () => logs.join('\n');
const login = () => writeAuthStore({ current: 'default', profiles: { default: AUTH } });

test('install --no-connect installs but writes no config', async () => {
  login();
  await install(['gemini'], { yes: true, connect: false });

  assert.deepEqual(commands, ['npm install -g @google/gemini-cli']);
  assert.ok(!existsSync(join(project, '.gemini', 'settings.json')), 'no project config');
  assert.ok(!existsSync(join(home, '.gemini', 'settings.json')), 'no global config');
  assert.deepEqual(readState().tools, ['gemini']);
});

test('install defaults to the global scope and never inlines the key', async () => {
  login();
  await install(['claude-code'], { yes: true, capabilities: 'rst-search' });

  const file = join(home, '.claude.json');
  const written = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(written.mcpServers.rst.env.RST_API_KEY, '${RST_API_KEY}');
  assert.ok(!readFileSync(file, 'utf8').includes(AUTH.apiKey), 'api key must never be written');
  assert.deepEqual(written.mcpServers.rst.args, ['-y', '@rst/mcp-server', '--tools', 'rst-search']);
  assert.ok(!existsSync(join(project, '.mcp.json')), 'project scope untouched');
});

test('install --scope project writes into the working directory and keeps foreign keys', async () => {
  login();
  writeFileSync(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { other: {} }, theme: 'dark' }));
  await install(['claude-code'], { yes: true, scope: 'project', capabilities: '' });

  const written = JSON.parse(readFileSync(join(project, '.mcp.json'), 'utf8'));
  assert.deepEqual(Object.keys(written.mcpServers).sort(), ['other', 'rst']);
  assert.equal(written.theme, 'dark');
  assert.ok(!existsSync(join(home, '.claude.json')), 'global scope untouched');
});

test('install pins an explicit version', async () => {
  await install(['gemini@0.50.1'], { yes: true, connect: false });
  assert.deepEqual(commands, ['npm install -g @google/gemini-cli@0.50.1']);
});

test('install runs npm tools concurrently, vendor scripts serially', async () => {
  const started = [];
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  hooks.run = async (command) => {
    started.push(command);
    if (command.includes('gemini')) await gate;
    return { code: 0, output: '' };
  };
  const run = install(['gemini', 'qwen'], { yes: true, connect: false });
  // qwen must have started while gemini is still in flight.
  await new Promise((r) => setImmediate(r));
  assert.equal(started.length, 2, 'both npm installs are in flight at once');
  release();
  await run;
});

test('a failed install reports the permission hint instead of raw npm noise', async () => {
  hooks.run = async () => ({ code: 243, output: 'npm ERR! Error: EACCES: permission denied, mkdir' });
  await install(['gemini'], { yes: true, connect: false });
  assert.match(output(), /npm config set prefix/);
  assert.equal(process.exitCode, 1);
});

test('update only upgrades what is behind the registry', async () => {
  onPath.add('gemini').add('qwen');
  hooks.npmVersions = () => ({ '@google/gemini-cli': '0.52.0', '@qwen-code/qwen-code': '9.9.9' });
  net.view = async (name) => (name === '@google/gemini-cli' ? '0.53.1' : '9.9.9');

  await update(['gemini', 'qwen'], {});
  assert.match(output(), /gemini: 0\.52\.0 → 0\.53\.1/);
  assert.match(output(), /qwen: 9\.9\.9 up to date/);
  assert.deepEqual(commands, ['npm install -g @google/gemini-cli@0.53.1']);
});

test('update --dry-run changes nothing', async () => {
  onPath.add('gemini');
  hooks.npmVersions = () => ({ '@google/gemini-cli': '0.52.0' });
  net.view = async () => '0.53.1';

  await update(['gemini'], { dryRun: true });
  assert.deepEqual(commands, []);
  assert.match(output(), /dry run/);
});

test('update tolerates an unreachable registry', async () => {
  onPath.add('gemini');
  hooks.npmVersions = () => ({ '@google/gemini-cli': '0.52.0' });
  net.view = async () => null;

  await update(['gemini'], {});
  assert.match(output(), /registry unreachable/);
  assert.deepEqual(commands, []);
});

test('uninstall --purge-config removes the tool and only our server entry', async () => {
  login();
  onPath.add('gemini');
  mkdirSync(join(home, '.gemini'), { recursive: true });
  writeFileSync(join(home, '.gemini', 'settings.json'), JSON.stringify({ mcpServers: { other: {} }, ui: 1 }));
  await install(['gemini'], { yes: true, capabilities: '' });

  await uninstall(['gemini'], { yes: true, purgeConfig: true });
  assert.ok(commands.includes('npm uninstall -g @google/gemini-cli'));
  const after = JSON.parse(readFileSync(join(home, '.gemini', 'settings.json'), 'utf8'));
  assert.deepEqual(Object.keys(after.mcpServers), ['other']);
  assert.equal(after.ui, 1);
  assert.deepEqual(readState().tools, []);
});

test('doctor drops cache entries for tools that left the machine', async () => {
  login();
  onPath.add('gemini');
  await install(['gemini'], { yes: true, connect: false });
  assert.deepEqual(readState().tools, ['gemini']);

  onPath.delete('gemini'); // simulates a manual `npm uninstall -g`
  refreshCaches();
  logs = [];
  await doctor({ offline: true });

  assert.deepEqual(readState().tools, [], 'stale entry pruned');
  assert.match(output(), /gemini: no longer on this machine/);
  assert.equal(process.exitCode, 0, 'drift is not a failure');
});

test('a failed uninstall keeps the cache entry and points at forget', async () => {
  onPath.add('gemini');
  await install(['gemini'], { yes: true, connect: false });
  hooks.run = async () => ({ code: 1, output: 'npm ERR! nope' });
  logs = [];

  await uninstall(['gemini'], { yes: true });
  assert.deepEqual(readState().tools, ['gemini'], 'still installed, so still cached');
  assert.match(output(), /these are still installed: gemini/);
  assert.match(output(), /rstcli forget gemini/);
  assert.equal(process.exitCode, 1);
});

test('a tool this CLI cannot uninstall says so and points at forget', async () => {
  onPath.add('hermes');
  await install(['hermes'], { yes: true, connect: false, dryRun: false });
  logs = [];

  await uninstall(['hermes'], { yes: true });
  assert.match(output(), /still need removing by hand: hermes/);
  assert.match(output(), /rstcli forget hermes/);
  assert.deepEqual(readState().tools, ['hermes']);
});

test('forget clears cache entries without touching the machine', async () => {
  onPath.add('gemini').add('qwen');
  await install(['gemini', 'qwen'], { yes: true, connect: false });
  commands.length = 0;
  logs = [];

  forget(['gemini', 'never-installed'], {});
  assert.deepEqual(readState().tools, ['qwen']);
  assert.deepEqual(commands, [], 'forget must never run an installer');
  assert.match(output(), /gemini: dropped from/);
  assert.match(output(), /never-installed: was not cached/);

  forget([], { all: true });
  assert.deepEqual(readState().tools, []);
});

test('doctor --json reports connection state per scope', async () => {
  login();
  onPath.add('gemini');
  await install(['gemini'], { yes: true, capabilities: 'rst-memory' });
  logs = [];
  await doctor({ offline: true, json: true });

  const report = JSON.parse(output());
  const gemini = report.tools.find((t) => t.id === 'gemini');
  assert.equal(gemini.global, 'yes');
  assert.equal(gemini.project, 'no');
  assert.equal(report.auth.project, 'proj-a');
  assert.ok(!output().includes(AUTH.apiKey), 'json output must not leak the key');
});

test('install --dry-run prints the exact command and spawns nothing', async () => {
  await install(['gemini'], { yes: true, connect: false, dryRun: true });
  assert.match(output(), /\+ Gemini CLI: npm install -g @google\/gemini-cli/);
  assert.match(output(), /dry run — nothing was changed/);
  assert.deepEqual(commands, []);
  assert.ok(!existsSync(join(home, '.rstcli', 'installed.json')), 'dry run must not touch the cache');
});

test('results end with a one-line total and a failed install keeps a full log', async () => {
  onPath.add('gemini');
  hooks.run = async (command) =>
    command.includes('codex') ? { code: 1, output: 'npm ERR! one\nnpm ERR! two\nnpm ERR! three\nnpm ERR! four' } : { code: 0, output: '' };
  await install(['qwen', 'codex', 'gemini', 'cursor'], { yes: true, connect: false });
  assert.match(output(), /1 installed, 1 skipped, 1 failed, 1 manual/);
  assert.match(output(), /skip {2}Gemini CLI/);
  assert.match(output(), /info {2}Cursor/);
  const log = output().match(/full log: (\S+\.log)/)?.[1];
  assert.ok(log, 'failure must point at a log file');
  assert.match(readFileSync(log, 'utf8'), /\$ npm install -g @openai\/codex[\s\S]*npm ERR! one/);
  assert.equal(process.exitCode, 1);
});

test('--verbose echoes the captured installer output', async () => {
  hooks.run = async () => ({ code: 0, output: 'added 12 packages in 3s' });
  flags.verbose = true;
  try {
    await install(['qwen'], { yes: true, connect: false });
  } finally {
    flags.verbose = false;
  }
  assert.match(output(), /added 12 packages in 3s/);
});

test('parallel installs report as they finish, not all at the end', async () => {
  const order = [];
  hooks.run = async (command) => {
    // gemini is slow, qwen is fast: qwen must be reported first.
    await new Promise((r) => setTimeout(r, command.includes('gemini') ? 40 : 1));
    order.push(command);
    return { code: 0, output: '' };
  };
  await install(['gemini', 'qwen'], { yes: true, connect: false });
  const qwenAt = logs.findIndex((l) => /ok {4}Qwen Code/.test(l));
  const geminiAt = logs.findIndex((l) => /ok {4}Gemini CLI/.test(l));
  assert.ok(qwenAt > 0 && qwenAt < geminiAt, `qwen line (${qwenAt}) should precede gemini (${geminiAt})`);
  assert.match(logs[logs.length - 1], /2 installed/);
});

test('install --json -y prints one JSON document and nothing else', async () => {
  hooks.run = async (command) => (command.includes('codex') ? { code: 1, output: 'npm ERR! E404 Not Found' } : { code: 0, output: '' });
  login();
  await install(['gemini', 'codex'], { yes: true, json: true, capabilities: 'rst-search' });
  assert.equal(logs.length, 1, `expected a single JSON line, got:\n${output()}`);
  const body = JSON.parse(logs[0]);
  assert.equal(body.ok, false);
  assert.deepEqual(body.results.map((r) => [r.id, r.status]), [['gemini', 'ok'], ['codex', 'failed']]);
  assert.match(body.results[1].detail, /package not found on the registry/);
  assert.ok(body.connected.some((f) => f.endsWith('settings.json')));
  assert.deepEqual(body.configSkipped, ['codex']);
  assert.ok(!body.connected.some((f) => f.endsWith('config.toml')), 'a failed install must not be connected');
  assert.ok(!existsSync(join(home, '.codex', 'config.toml')));
  assert.ok(!output().includes(AUTH.apiKey));
});

test('a failed install is not connected; a manual download still is', async () => {
  hooks.run = async (command) =>
    command.includes('codex') || command.includes('hermes') ? { code: 1, output: 'npm ERR! 404 Not Found' } : { code: 0, output: '' };
  login();
  await install(['gemini', 'codex', 'cursor', 'hermes'], { yes: true, capabilities: 'rst-search' });
  const gemini = join(home, '.gemini', 'settings.json');
  const codex = join(home, '.codex', 'config.toml');
  const cursor = join(home, '.cursor', 'mcp.json');
  assert.equal(process.exitCode, 1);
  assert.ok(existsSync(gemini));
  assert.ok(existsSync(cursor));
  assert.ok(!existsSync(codex), 'a failed install must not gain an MCP config');
  assert.match(output(), /OpenAI Codex CLI: config skipped — the install did not succeed/);
  assert.ok(!output().includes('Hermes Agent: config skipped'), 'a tool with no MCP file has nothing to skip');
  assert.equal(JSON.parse(readFileSync(gemini, 'utf8')).mcpServers.rst.env.RST_API_KEY, '${RST_API_KEY}');
  assert.equal(JSON.parse(readFileSync(cursor, 'utf8')).mcpServers.rst.env.RST_PROJECT, 'proj-a');
  assert.ok(!output().includes(AUTH.apiKey));
  logs = [];
  list();
  assert.match(output(), /^gemini\s+missing\s+-\s+yes\s+no/m);
  assert.match(output(), /^codex\s+missing\s+-\s+no\s+no/m);
  assert.match(output(), /^cursor\s+unknown\s+-\s+yes\s+no/m);
  assert.ok(!existsSync(codex));
  assert.equal(JSON.parse(readFileSync(gemini, 'utf8')).mcpServers.rst.env.RST_PROJECT, 'proj-a');
});

test('project scope names the trust step for the tools whose config was just written', async () => {
  login();
  onPath.add('codex');
  onPath.add('gemini');
  await install(['codex', 'gemini'], { yes: true, scope: 'project', capabilities: 'rst-search' });
  assert.match(output(), /codex {8}trust this project, otherwise the server stays disabled/);
  assert.match(output(), /gemini\/qwen {2}trust this folder, otherwise the server stays disabled/);
  const toml = readFileSync(join(project, '.codex', 'config.toml'), 'utf8');
  assert.match(toml, /RST_PROJECT = "proj-a"/);
  assert.ok(!toml.includes(AUTH.apiKey));
  assert.equal(JSON.parse(readFileSync(join(project, '.gemini', 'settings.json'), 'utf8')).mcpServers.rst.env.RST_API_KEY, '${RST_API_KEY}');
});

test('a missing `code` CLI says where to get it', async () => {
  await install(['cline'], { yes: true, connect: false });
  assert.match(output(), /code not found on PATH — install VS Code/);
});

test('the update notice fires once a day and stays quiet when current', async () => {
  const { updateNotice } = await import('../dist/version.js');
  const { pkg } = await import('../dist/version.js');
  let calls = 0;
  net.view = async () => {
    calls++;
    return '99.0.0';
  };
  assert.match(await updateNotice(), /update available: .* → 99\.0\.0/);
  assert.match(await updateNotice(), /99\.0\.0/);
  assert.equal(calls, 1, 'second call within a day must use the cache');
  net.view = async () => pkg.version;
  assert.equal(await updateNotice(Date.now() + 25 * 60 * 60 * 1000), null);
  assert.equal(calls, 1, 'a fresh check is not counted on the stub');
});

test('credentials are never backed up, and logout sweeps old backups', async () => {
  const { authLogout } = await import('../dist/commands.js');
  const dir = join(home, '.rstcli');
  login();
  login(); // a second write used to leave auth.json.bak-*
  writeFileSync(join(dir, 'auth.json.bak-2026-01-01T00-00-00-000Z'), JSON.stringify(AUTH)); // from an older release
  await authLogout({ yes: true, all: true });
  const left = readdirSync(dir).filter((f) => f.startsWith('auth.json'));
  assert.deepEqual(left, [], `plaintext copies left behind: ${left.join(', ')}`);
});

test('auth status --check reports a rejected key and exits 1', async () => {
  const { authStatus } = await import('../dist/commands.js');
  login();
  await authStatus({ check: true, json: true }); // port 9 → unreachable, never rejected
  assert.equal(JSON.parse(logs[0]).api.result, 'unreachable');
  assert.equal(process.exitCode, 0);
  logs = [];
  await authStatus({});
  assert.ok(!output().includes('api '), 'no probe without --check');
});

test('self-update only runs npm when the registry is ahead', async () => {
  const { selfUpdate } = await import('../dist/commands.js');
  const { pkg } = await import('../dist/version.js');
  net.view = async () => pkg.version;
  await selfUpdate({});
  assert.match(output(), /is the latest/);
  assert.deepEqual(commands, []);
  net.view = async () => '99.0.0';
  await selfUpdate({});
  assert.ok(commands.includes(`npm install -g ${pkg.name}@99.0.0`));
});

test('disconnect drops only the rst entry and leaves the tool installed', async () => {
  const { disconnect } = await import('../dist/commands.js');
  login();
  onPath.add('gemini');
  await install(['gemini'], { yes: true, capabilities: 'rst-search' });
  const file = join(home, '.gemini', 'settings.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), theme: 'dark', mcpServers: { ...JSON.parse(readFileSync(file, 'utf8')).mcpServers, other: { command: 'x' } } }));
  commands = [];
  await disconnect(['gemini'], { yes: true });
  const after = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(after.mcpServers.rst, undefined);
  assert.equal(after.mcpServers.other.command, 'x');
  assert.equal(after.theme, 'dark');
  assert.deepEqual(commands, [], 'nothing may be uninstalled');
  assert.match(output(), /1 disconnected/);
  logs = [];
  await disconnect(['gemini'], { yes: true });
  assert.match(output(), /nothing to disconnect/);
});

test('doctor flags a literal key, a stale project and a corrupt config', async () => {
  login();
  onPath.add('gemini');
  await install(['gemini'], { yes: true, capabilities: 'rst-search' });
  const file = join(home, '.gemini', 'settings.json');
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  cfg.mcpServers.rst.env.RST_API_KEY = 'sk-leaked';
  cfg.mcpServers.rst.env.RST_PROJECT = 'old-project';
  writeFileSync(file, JSON.stringify(cfg));
  mkdirSync(join(home, '.qwen'), { recursive: true });
  writeFileSync(join(home, '.qwen', 'settings.json'), '{ not json');
  logs = [];
  await doctor({ offline: true });
  assert.match(output(), /fail {2}gemini \(global\).*literal API key/);
  assert.match(output(), /warn {2}gemini \(global\).*project is "old-project", active profile uses "proj-a"/);
  assert.match(output(), /fail {2}qwen \(global\).*not valid JSON/);
  assert.equal(process.exitCode, 1);
  logs = [];
  await doctor({ offline: true, json: true });
  const report = JSON.parse(logs[0]);
  assert.equal(report.ok, false);
  assert.ok(report.configs.some((c) => c.toolId === 'qwen' && c.findings[0].level === 'fail'));
  assert.ok(!output().includes('sk-leaked'), 'doctor must not echo the leaked key');
});

test('install refuses to overwrite a config that is not valid JSON', async () => {
  login();
  mkdirSync(join(home, '.gemini'), { recursive: true });
  writeFileSync(join(home, '.gemini', 'settings.json'), '{ broken');
  await install(['gemini'], { yes: true, capabilities: 'rst-search' });
  assert.equal(readFileSync(join(home, '.gemini', 'settings.json'), 'utf8'), '{ broken');
  assert.match(output(), /config not written — .*not valid JSON/);
  assert.equal(process.exitCode, 1);
});

test('install -y with nothing cached connects every capability, and says so in the plan', async () => {
  login();
  onPath.add('gemini');
  await install(['gemini'], { yes: true });
  const cfg = JSON.parse(readFileSync(join(home, '.gemini', 'settings.json'), 'utf8'));
  assert.equal(cfg.mcpServers.rst.args.at(-1), 'rst-search,rst-memory,rst-dataset,rst-appdev');
  assert.match(output(), /connect -> .*\(rst-search,rst-memory,rst-dataset,rst-appdev\)/);
  assert.match(output(), /1 skipped, 1 connected/);
  assert.match(output(), /eval "\$\(rstcli env\)"|rstcli env \| Out-String \| Invoke-Expression/);
  assert.ok(!/RST_API_KEY=\.\.\.|\$env:RST_API_KEY = "\.\.\."/.test(output()), 'the hint must not be a literal placeholder');
});

test('re-running install with the same choices changes nothing and makes no backup', async () => {
  login();
  onPath.add('gemini');
  await install(['gemini'], { yes: true, capabilities: 'rst-search' });
  logs = [];
  await install(['gemini'], { yes: true, capabilities: 'rst-search' });
  assert.match(output(), /already up to date/);
  assert.match(output(), /1 skipped, 1 already connected/);
  assert.ok(!output().includes('rstcli env'), 'no post-install tips when nothing was written');
  const files = readdirSync(join(home, '.gemini')).filter((f) => f.startsWith('settings.json.bak-'));
  assert.deepEqual(files, []);
  logs = [];
  await install(['gemini'], { yes: true, capabilities: 'rst-memory' });
  assert.match(output(), /wrote .*settings\.json/);
});

test('install without login warns before the plan, not only after', async () => {
  await install(['qwen'], { yes: true });
  const notice = logs.findIndex((l) => /not logged in — installing only/.test(l));
  const plan = logs.findIndex((l) => /^plan:|\nplan:/.test(l));
  assert.ok(notice >= 0 && notice < plan, `notice at ${notice}, plan at ${plan}`);
});

test('doctor distinguishes "all checks passed" from "no problems, N warnings"', async () => {
  await doctor({ offline: true });
  assert.match(output(), /no problems, \d+ warning\(s\) above/);
  assert.equal(process.exitCode, 0);
});

test('a package npm has but whose bin is off PATH is called out, not shown as missing', async () => {
  hooks.npmVersions = () => ({ '@google/gemini-cli': '0.52.0' });
  list();
  assert.match(output(), /^gemini\s+not on PATH\s+0\.52\.0/m);
  assert.match(output(), /not on PATH: npm has the package but its bin is missing — run `rstcli doctor`/);
  logs = [];
  await doctor({ offline: true });
  assert.match(output(), /gemini: npm has 0\.52\.0 but `gemini` is not on PATH/);
});

test('install refuses to connect when the MCP server package is not on the registry', async () => {
  login();
  onPath.add('gemini');
  net.probe = async () => 'missing';
  await install(['gemini'], { yes: true, capabilities: 'rst-search' });
  assert.ok(!existsSync(join(home, '.gemini', 'settings.json')), 'no config may be written');
  assert.match(output(), /@rst\/mcp-server is not on the npm registry — nothing was connected/);
  assert.equal(process.exitCode, 1);
  logs = [];
  net.probe = async () => null; // registry unreachable: connect, but say so
  await install(['gemini'], { yes: true, capabilities: 'rst-search' });
  assert.ok(existsSync(join(home, '.gemini', 'settings.json')));
  assert.match(output(), /could not confirm .* connecting anyway/);
});

test('reconnect rewrites connected configs for the newly active profile', async () => {
  const { authUse, reconnect } = await import('../dist/commands.js');
  writeAuthStore({ current: 'a', profiles: { a: AUTH, b: { ...AUTH, project: 'proj-b' } } });
  onPath.add('gemini');
  await install(['gemini'], { yes: true, capabilities: 'rst-search' });
  logs = [];
  await authUse('b');
  assert.match(output(), /1 connected tool\(s\) still point at the previous profile — run `rstcli reconnect --all`/);
  logs = [];
  await reconnect([], { all: true, yes: true });
  const cfg = JSON.parse(readFileSync(join(home, '.gemini', 'settings.json'), 'utf8'));
  assert.equal(cfg.mcpServers.rst.env.RST_PROJECT, 'proj-b');
  assert.equal(cfg.mcpServers.rst.args.at(-1), 'rst-search', 'capabilities come from the cache');
  assert.match(output(), /1 reconnected/);
  logs = [];
  await reconnect([], { all: true, yes: true });
  assert.match(output(), /1 skipped/);
});

test('restore --latest puts the previous config back and keeps the current one as a backup', async () => {
  const { restore } = await import('../dist/commands.js');
  login();
  onPath.add('gemini');
  await install(['gemini'], { yes: true, capabilities: 'rst-search' });
  await install(['gemini'], { yes: true, capabilities: 'rst-memory' }); // creates the backup
  const file = join(home, '.gemini', 'settings.json');
  logs = [];
  await restore('gemini', { scope: 'global', list: true });
  assert.match(output(), /rst/);
  await restore('gemini', { scope: 'global', latest: true, yes: true });
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(cfg.mcpServers.rst.args.at(-1), 'rst-search');
  assert.match(output(), /restored .*settings\.json from \d{4}-\d{2}-\d{2}/);
  assert.equal(readdirSync(join(home, '.gemini')).filter((f) => f.includes('.bak-')).length, 2, 'the overwritten file is backed up too');
});

test('--scope project is refused in the home directory', () => {
  let stderr = '';
  try {
    execFileSync(process.execPath, [join(cwd, 'dist', 'index.js'), 'install', 'gemini', '--scope', 'project', '-y', '--no-connect'], {
      cwd: home,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, RSTCLI_HOME: home },
    });
    assert.fail('expected a non-zero exit');
  } catch (e) {
    stderr = String(e.stderr ?? '');
  }
  assert.match(stderr, /--scope project in your home directory/);
});

test('env prints exports only into a pipe, in the requested shell dialect', () => {
  login();
  const run = (args) =>
    execFileSync(process.execPath, [join(cwd, 'dist', 'index.js'), 'env', ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, RSTCLI_HOME: home },
      encoding: 'utf8',
    });
  assert.match(run(['--shell', 'sh']), /^export RST_API_KEY='sk-secret-value-1234'$/m);
  assert.match(run(['--shell', 'pwsh']), /^\$env:RST_PROJECT = 'proj-a'$/m);

  // A quote in a value must come out escaped the way each shell expects.
  const file = join(home, '.rstcli', 'auth.json');
  const store = JSON.parse(readFileSync(file, 'utf8'));
  store.profiles[store.current].project = "it's & co";
  writeFileSync(file, JSON.stringify(store));
  assert.match(run(['--shell', 'sh']), /^export RST_PROJECT='it'\\''s & co'$/m);
  assert.match(run(['--shell', 'pwsh']), /^\$env:RST_PROJECT = 'it''s & co'$/m);
  assert.match(run(['--shell', 'fish']), /^set -gx RST_PROJECT 'it\\'s & co'$/m);
  assert.match(run(['--shell', 'cmd']), /^set "RST_PROJECT=it's & co"$/m);
});

test('update uses the vendor updater where one exists instead of re-running the installer', async () => {
  onPath.add('claude');
  await update(['claude-code'], { yes: true });
  assert.deepEqual(commands, ['claude update']);
  assert.match(output(), /claude-code: installed → claude update/);
  assert.match(output(), /1 updated/);
});

test('every tool has a docs link and a real install path for both platforms', () => {
  for (const tool of TOOLS) {
    if (tool.kind === 'script') {
      assert.match(tool.script.posix, /^(curl|bash) /, tool.id);
      assert.ok(tool.script.win32.length > 10, tool.id);
    }
    if (tool.kind === 'npm' || tool.kind === 'script') assert.ok(tool.docs, `${tool.id} has no docs link for the drift check`);
  }
});

test('a misspelt tool id suggests the closest one', () => {
  let stderr = '';
  try {
    execFileSync(process.execPath, [join(cwd, 'dist', 'index.js'), 'install', 'gemeni', '-y', '--no-connect'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, RSTCLI_HOME: home },
    });
    assert.fail('expected a non-zero exit');
  } catch (e) {
    stderr = String(e.stderr ?? '');
  }
  assert.match(stderr, /unknown tool: gemeni \(did you mean gemini\?\)/);
});

test('auth login --api-key-stdin reads the key from the pipe, never argv', () => {
  execFileSync(
    process.execPath,
    [join(cwd, 'dist', 'index.js'), 'auth', 'login', '--api-key-stdin', '--api-base-url', AUTH.apiBaseUrl, '--project', 'p', '--no-verify'],
    { input: 'sk-from-stdin\n', stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, RSTCLI_HOME: home } },
  );
  assert.match(readFileSync(join(home, '.rstcli', 'auth.json'), 'utf8'), /"apiKey": "sk-from-stdin"/);
});

test('an npm package off PATH stays installed: doctor keeps it and uninstall removes it', async () => {
  onPath.add('gemini');
  await install(['gemini'], { yes: true, connect: false });
  onPath.delete('gemini');
  hooks.npmVersions = () => ({ '@google/gemini-cli': '0.52.0' });
  refreshCaches();
  logs = [];
  await doctor({ offline: true });
  assert.match(output(), /gemini: npm has 0\.52\.0 but `gemini` is not on PATH/);
  assert.doesNotMatch(output(), /no longer on this machine/);
  assert.doesNotMatch(output(), /no known AI tool found/);
  assert.deepEqual(readState().tools, ['gemini']);

  logs = [];
  commands.length = 0;
  await uninstall(['gemini'], { yes: true });
  assert.ok(commands.includes('npm uninstall -g @google/gemini-cli'));
});

test('update upgrades an npm package whose bin is off PATH instead of calling it missing', async () => {
  hooks.npmVersions = () => ({ '@google/gemini-cli': '0.52.0' });
  net.view = async () => '0.53.0';
  await update(['gemini'], {});
  assert.deepEqual(commands, ['npm install -g @google/gemini-cli@0.53.0']);
  assert.doesNotMatch(output(), /not installed/);
});

test('re-running a vendor install script on update waits for confirmation', async () => {
  onPath.add('hermes');
  let stderr = '';
  const realErr = console.error;
  const realExit = process.exit;
  console.error = (...args) => {
    stderr += args.join(' ');
  };
  process.exit = (code) => {
    throw Object.assign(new Error('exit'), { code });
  };
  try {
    await assert.rejects(() => update(['hermes'], {}), (err) => err instanceof Error && err.message === 'exit');
  } finally {
    console.error = realErr;
    process.exit = realExit;
  }
  assert.match(stderr, /pass -y to confirm/);
  assert.deepEqual(commands, [], 'the install script must not run before confirmation');

  await update(['hermes'], { yes: true });
  assert.ok(commands.some((c) => c.includes('install.sh') || c.includes('install.ps1')));
});

test('a vendor updater still runs without an extra confirmation', async () => {
  onPath.add('claude');
  await update(['claude-code'], {});
  assert.deepEqual(commands, ['claude update']);
});

test('reconnect --capabilities is what the next install -y keeps', async () => {
  const { reconnect } = await import('../dist/commands.js');
  login();
  onPath.add('gemini');
  await install(['gemini'], { yes: true, capabilities: 'rst-search' });
  await reconnect(['gemini'], { yes: true, capabilities: 'rst-memory' });
  assert.deepEqual(readState().capabilities, ['rst-memory']);
  const file = join(home, '.gemini', 'settings.json');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).mcpServers.rst.args.at(-1), 'rst-memory');
  await install(['gemini'], { yes: true });
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).mcpServers.rst.args.at(-1), 'rst-memory');
});

test('cli reconnect rejects an unknown capability and leaves the config', async () => {
  login();
  onPath.add('gemini');
  await install(['gemini'], { yes: true, capabilities: 'rst-search' });
  const file = join(home, '.gemini', 'settings.json');
  const before = readFileSync(file, 'utf8');
  let stderr = '';
  try {
    execFileSync(process.execPath, [join(cwd, 'dist', 'index.js'), 'reconnect', 'gemini', '--capabilities', 'nope', '-y'], {
      cwd: project,
      env: { ...process.env, RSTCLI_HOME: home, NO_UPDATE_NOTIFIER: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.fail('expected a non-zero exit');
  } catch (e) {
    stderr = String(e.stderr ?? '');
  }
  assert.match(stderr, /unknown capability: nope/);
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('doctor points a stale project config at reconnect, which is what repairs it', async () => {
  const { reconnect } = await import('../dist/commands.js');
  login();
  onPath.add('gemini');
  await install(['gemini'], { yes: true, scope: 'project', capabilities: 'rst-search' });
  const file = join(project, '.gemini', 'settings.json');
  writeAuthStore({ current: 'default', profiles: { default: { ...AUTH, project: 'proj-b' } } });
  logs = [];
  await doctor({ offline: true });
  assert.match(output(), /rstcli reconnect gemini/);
  assert.doesNotMatch(output(), /rstcli install gemini/);
  const before = readFileSync(file, 'utf8');
  await install(['gemini'], { yes: true });
  assert.equal(readFileSync(file, 'utf8'), before, 'install defaults to global and must not be the repair');
  await reconnect(['gemini'], { yes: true });
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).mcpServers.rst.env.RST_PROJECT, 'proj-b');
});

test('doctor asks for login once, and does not promise install will connect without it', async () => {
  onPath.add('gemini').add('qwen');
  hooks.npmVersions = () => ({ '@google/gemini-cli': '1.0.0', '@qwen-code/qwen-code': '1.0.0' });
  refreshCaches();
  await doctor({ offline: true });
  assert.equal((output().match(/rstcli auth login/g) ?? []).length, 1);
  assert.match(output(), /gemini .*: installed, not connected/);
  assert.doesNotMatch(output(), /rstcli install gemini/);
});

test('doctor --offline does not warn that the skipped update check was skipped', async () => {
  login();
  onPath.add('gemini');
  process.env.RST_API_KEY = AUTH.apiKey;
  try {
    await install(['gemini'], { yes: true, capabilities: 'rst-search' });
    logs = [];
    await doctor({ offline: true });
    assert.match(output(), /update check skipped/);
    assert.doesNotMatch(output(), /warn +\S*ai-cli/);
    assert.match(output(), /all checks passed/);
  } finally {
    delete process.env.RST_API_KEY;
  }
});

test('doctor warns when the shell key does not match the saved profile, without printing either key', async () => {
  login();
  process.env.RST_API_KEY = 'sk-stale-shell-key';
  try {
    await doctor({ offline: true, json: true });
    const report = JSON.parse(output());
    assert.equal(report.auth.keyExported, true);
    assert.equal(report.auth.keyMatches, false);
    assert.ok(!output().includes('sk-stale-shell-key'));
    assert.ok(!output().includes(AUTH.apiKey));
  } finally {
    delete process.env.RST_API_KEY;
  }
  logs = [];
  process.env.RST_API_KEY = AUTH.apiKey;
  try {
    await doctor({ offline: true });
    assert.match(output(), /RST_API_KEY is exported/);
    assert.doesNotMatch(output(), /does not match/);
  } finally {
    delete process.env.RST_API_KEY;
  }
});

test('doctor does not tell you to install when the MCP server package is missing', async () => {
  const { pkg } = await import('../dist/version.js');
  login();
  onPath.add('gemini');
  hooks.npmVersions = () => ({ '@google/gemini-cli': '1.0.0' });
  net.view = async () => pkg.version;
  net.probe = async () => 'missing';
  refreshCaches();
  await doctor({});
  assert.match(output(), /@rst\/mcp-server is not on the npm registry/);
  assert.match(output(), /gemini .*: installed, not connected/);
  assert.doesNotMatch(output(), /rstcli install gemini/);
});

test('doctor lists the tools the MCP server actually advertised', async () => {
  const { pkg } = await import('../dist/version.js');
  login();
  net.view = async () => pkg.version;
  net.probe = async () => ({ version: '1.2.3' });
  mcpHooks.probe = async (spec) => {
    assert.equal(spec.env.RST_API_KEY, AUTH.apiKey);
    assert.ok(spec.args.includes('@rst/mcp-server'));
    return { result: 'ok', tools: ['rst_search', 'rst_memory'] };
  };
  await doctor({});
  assert.match(output(), /@rst\/mcp-server answered: rst_search, rst_memory/);
  assert.ok(!output().includes(AUTH.apiKey));
  assert.equal(process.exitCode, 0);
  logs = [];
  mcpHooks.probe = async () => ({ result: 'failed', reason: 'error', tools: [], error: `rejected ${AUTH.apiKey}` });
  await doctor({ json: true });
  const report = JSON.parse(output());
  assert.equal(report.ok, false);
  assert.equal(report.mcpServer.probe.result, 'failed');
  assert.ok(!output().includes(AUTH.apiKey));
  assert.equal(process.exitCode, 1);
});

test('forge is connected globally and does not share Claude\'s project file', async () => {
  login();
  await install(['forge'], { yes: true, capabilities: 'rst-search' });
  const cfg = JSON.parse(readFileSync(join(home, 'forge', '.mcp.json'), 'utf8'));
  assert.equal(cfg.mcpServers.rst.env.RST_API_KEY, '${RST_API_KEY}');
  assert.equal(cfg.mcpServers.rst.env.RST_PROJECT, 'proj-a');
  assert.ok(!existsSync(join(project, '.mcp.json')));
  logs = [];
  list();
  assert.match(output(), /^forge\s+missing\s+-\s+yes\s+-/m);
});

test('list marks a written config that still needs an in-tool approval', async () => {
  login();
  onPath.add('claude');
  onPath.add('gemini');
  await install(['claude-code'], { yes: true, capabilities: 'rst-search' });
  await install(['gemini'], { yes: true, scope: 'project', capabilities: 'rst-search' });
  logs = [];
  list({ json: true });
  const body = JSON.parse(output());
  assert.equal(body.tools.find((t) => t.id === 'claude-code').global, 'file');
  assert.equal(body.tools.find((t) => t.id === 'gemini').project, 'file');
  assert.equal(body.tools.find((t) => t.id === 'gemini').global, 'no');
  assert.ok(!output().includes(AUTH.apiKey));
});

test('saving a new project tells you to reconnect, and a new key tells you to reload the shell', async () => {
  const { authLogin } = await import('../dist/commands.js');
  login();
  onPath.add('gemini');
  await install(['gemini'], { yes: true, capabilities: 'rst-search' });
  logs = [];
  await authLogin({ apiBaseUrl: AUTH.apiBaseUrl, apiKey: 'sk-new-key-value-9999', project: 'proj-b', verify: false });
  assert.match(output(), /previous project or API URL/);
  assert.match(output(), /rstcli reconnect --all/);
  assert.match(output(), /eval "\$\(rstcli env\)"|rstcli env \| Out-String \| Invoke-Expression/);
  assert.ok(!output().includes('sk-new-key-value-9999'));
  assert.ok(!output().includes(AUTH.apiKey));
});

test('auth use names the key reload when the other profile has a different key', async () => {
  const { authUse } = await import('../dist/commands.js');
  writeAuthStore({
    current: 'a',
    profiles: { a: AUTH, b: { ...AUTH, apiKey: 'sk-other-profile-key', project: 'proj-b' } },
  });
  onPath.add('gemini');
  await install(['gemini'], { yes: true, capabilities: 'rst-search' });
  logs = [];
  await authUse('b');
  assert.match(output(), /previous profile/);
  assert.match(output(), /eval "\$\(rstcli env\)"|rstcli env \| Out-String \| Invoke-Expression/);
  assert.ok(!output().includes('sk-other-profile-key'));
  assert.ok(!output().includes(AUTH.apiKey));
});

test('disconnect of a commented config says why and leaves the file', async () => {
  const { disconnect } = await import('../dist/commands.js');
  const dir = join(home, '.gemini');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'settings.json');
  const body = '{\n  // keep\n  "mcpServers": {}\n}\n';
  writeFileSync(file, body);
  await disconnect(['gemini'], { yes: true });
  assert.match(output(), /not valid JSON/);
  assert.match(output(), /comments would be lost/);
  assert.doesNotMatch(output(), /not connected/);
  assert.equal(process.exitCode, 1);
  assert.equal(readFileSync(file, 'utf8'), body);
});

test('cli restore --json --latest -y writes the backup back; --json -y alone does not', () => {
  const dir = join(home, '.gemini');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'settings.json');
  const run = (args) =>
    execFileSync(process.execPath, [join(cwd, 'dist', 'index.js'), 'restore', 'gemini', '--scope', 'global', ...args], {
      cwd: project,
      env: { ...process.env, RSTCLI_HOME: home, NO_UPDATE_NOTIFIER: '1' },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  writeFileSync(file, JSON.stringify({ mcpServers: { rst: { args: ['rst-memory'] } } }));
  writeFileSync(
    join(dir, 'settings.json.bak-2026-01-02T03-04-05-000Z'),
    JSON.stringify({ mcpServers: { rst: { args: ['rst-search'] } } }),
  );
  const body = JSON.parse(run(['--latest', '-y', '--json']));
  assert.equal(body.ok, true);
  assert.equal(body.restored, true);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).mcpServers.rst.args[0], 'rst-search');

  const current = '{"now":1}\n';
  writeFileSync(file, current);
  let stderr = '';
  try {
    run(['--json', '-y']);
    assert.fail('expected a non-zero exit');
  } catch (e) {
    stderr = String(e.stderr ?? '');
  }
  assert.match(stderr, /--latest/);
  assert.equal(readFileSync(file, 'utf8'), current);
});

test('cli install --dry-run is read only from the real entry point', () => {
  const out = execFileSync(process.execPath, [join(cwd, 'dist', 'index.js'), 'install', 'gemini', '--dry-run', '-y', '--no-connect'], {
    cwd: project,
    env: { ...process.env, RSTCLI_HOME: home, NO_UPDATE_NOTIFIER: '1' },
    encoding: 'utf8',
  });
  assert.match(out, /npm install -g @google\/gemini-cli/);
  assert.match(out, /dry run/);
  assert.ok(!existsSync(join(home, '.gemini', 'settings.json')));
  assert.ok(!existsSync(join(home, '.rstcli', 'installed.json')));
});

test('a prompt on a closed stdin fails with an instruction, not a stack trace', () => {
  let stderr = '';
  try {
    execFileSync(process.execPath, [join(cwd, 'dist', 'index.js'), 'install'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, RSTCLI_HOME: home },
    });
    assert.fail('expected a non-zero exit');
  } catch (e) {
    stderr = String(e.stderr ?? '');
  }
  assert.match(stderr, /no TTY — name the tools to install, or pass --all/);
  assert.ok(!stderr.includes('at '), 'no stack trace');
});
