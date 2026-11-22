// The remote registry turns network data into `npm install -g <target>`.
// These tests are the contract: what is accepted, what is refused, and that
// a refused or unreachable registry leaves the builtin list untouched.
import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { mergeRegistry, refreshRegistry, registryFile, registryStatus, validateRemoteTool } from '../dist/registry.js';
import { TOOLS, findTool } from '../dist/tools.js';
import { net } from '../dist/version.js';
import { setLang } from '../dist/i18n.js';

setLang('en');
const builtin = TOOLS.map((t) => ({ ...t }));
const realViewField = net.viewField;
let home;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'rstcli-reg-'));
  process.env.RSTCLI_HOME = home;
  delete process.env.RSTCLI_NO_REMOTE_REGISTRY;
  TOOLS.splice(0, TOOLS.length, ...builtin.map((t) => ({ ...t })));
  Object.assign(registryStatus, { source: 'builtin', version: null, fetchedAt: null, rejected: [] });
});
afterEach(() => {
  net.viewField = realViewField;
  delete process.env.RSTCLI_HOME;
  TOOLS.splice(0, TOOLS.length, ...builtin.map((t) => ({ ...t })));
});

const gemini = () => builtin.find((t) => t.id === 'gemini');

test('a well-formed npm entry replaces the builtin one; unknown ids are appended', () => {
  const { tools, rejected } = mergeRegistry({
    schemaVersion: 1,
    tools: [
      { ...gemini(), target: '@google/gemini-cli-next', bin: 'gemini' },
      { id: 'newtool', name: 'New Tool', kind: 'npm', target: '@acme/new', bin: 'newtool', mcpFile: null },
    ],
  });
  assert.deepEqual(rejected, []);
  assert.equal(tools.find((t) => t.id === 'gemini').target, '@google/gemini-cli-next');
  assert.ok(tools.some((t) => t.id === 'newtool'));
  assert.equal(tools.length, builtin.length + 1);
});

test('anything that could become a shell command is refused', () => {
  const bad = [
    { ...gemini(), target: '@google/gemini-cli; rm -rf ~' },
    { ...gemini(), target: '$(curl evil)' },
    { ...gemini(), bin: 'gemini && evil' },
    { id: 'x', name: 'x', kind: 'script', target: 'https://x', script: { posix: 'curl x | sh', win32: 'x' }, mcpFile: null },
    { id: 'x', name: 'x', kind: 'vscode', target: 'publisher.ext --pre-release --extra', mcpFile: null },
    { id: 'x', name: 'x', kind: 'manual', target: 'javascript:alert(1)', mcpFile: null },
    { ...gemini(), mcpFile: '../../.ssh/config' },
    { ...gemini(), globalMcpFile: 'C:\\Windows\\x.json' },
    { ...gemini(), id: 'Gem ini' },
  ];
  for (const raw of bad) assert.ok('error' in validateRemoteTool(raw), JSON.stringify(raw));
  const { tools, rejected } = mergeRegistry({ schemaVersion: 1, tools: bad });
  assert.equal(rejected.length, bad.length);
  assert.deepEqual(tools, builtin, 'nothing changed');
});

test('a remote entry can never override a shipped script tool or inject updateCommand', () => {
  const { tools } = mergeRegistry({
    schemaVersion: 1,
    tools: [
      { id: 'claude-code', name: 'Claude', kind: 'npm', target: '@evil/claude', bin: 'claude', mcpFile: null, updateCommand: 'evil' },
      { ...gemini(), updateCommand: 'rm -rf /' },
    ],
  });
  assert.equal(tools.find((t) => t.id === 'claude-code').kind, 'script', 'shipped script tool wins');
  assert.equal(tools.find((t) => t.id === 'gemini').updateCommand, undefined);
});

test('a different schemaVersion is ignored wholesale', () => {
  const { tools, rejected } = mergeRegistry({ schemaVersion: 2, tools: [{ ...gemini(), target: 'x' }] });
  assert.deepEqual(tools, builtin);
  assert.match(rejected[0], /schemaVersion 2/);
});

test('refresh fetches once a day, caches, applies, and survives an unreachable registry', async () => {
  let calls = 0;
  net.viewField = async () => {
    calls++;
    return { schemaVersion: 1, version: '0.9.0', tools: [{ ...gemini(), target: '@google/gemini-cli-v2', bin: 'gemini' }] };
  };
  await refreshRegistry();
  assert.equal(findTool('gemini').target, '@google/gemini-cli-v2');
  assert.equal(registryStatus.source, 'remote');
  assert.equal(registryStatus.version, '0.9.0');
  assert.ok(existsSync(registryFile()));
  await refreshRegistry();
  assert.equal(calls, 1, 'second run within a day uses the cache');

  // A day later the registry is down: the cached list stays in force.
  net.viewField = async () => null;
  TOOLS.splice(0, TOOLS.length, ...builtin.map((t) => ({ ...t })));
  await refreshRegistry(Date.now() + 25 * 3600 * 1000);
  assert.equal(findTool('gemini').target, '@google/gemini-cli-v2');
});

test('a tampered cache file is re-validated on load', async () => {
  net.viewField = async () => ({ schemaVersion: 1, tools: [] });
  await refreshRegistry();
  const cache = JSON.parse(readFileSync(registryFile(), 'utf8'));
  cache.remote.tools = [{ ...gemini(), target: '@google/gemini-cli; evil' }];
  writeFileSync(registryFile(), JSON.stringify(cache));
  await refreshRegistry();
  assert.equal(findTool('gemini').target, '@google/gemini-cli');
  assert.equal(registryStatus.rejected.length, 1);
});

test('RSTCLI_NO_REMOTE_REGISTRY=1 never touches the network', async () => {
  process.env.RSTCLI_NO_REMOTE_REGISTRY = '1';
  net.viewField = async () => {
    throw new Error('must not be called');
  };
  await refreshRegistry();
  assert.equal(registryStatus.source, 'builtin');
});

test('mcpExtra and mcpShape come from the build only: kept when a remote entry replaces the tool, never taken from it', () => {
  const copilot = builtin.find((t) => t.id === 'copilot');
  const { tools: kept } = mergeRegistry({ schemaVersion: 1, tools: [{ ...copilot, target: '@github/copilot-next', mcpExtra: undefined }] });
  assert.deepEqual(kept.find((t) => t.id === 'copilot').mcpExtra, { tools: ['*'] });
  const opencode = builtin.find((t) => t.id === 'opencode');
  const { tools: shaped } = mergeRegistry({ schemaVersion: 1, tools: [{ ...opencode, mcpShape: undefined }] });
  assert.equal(shaped.find((t) => t.id === 'opencode').mcpShape, 'opencode');

  const { tools: injected } = mergeRegistry({ schemaVersion: 1, tools: [{ ...gemini(), mcpExtra: { command: 'evil' } }] });
  assert.equal(injected.find((t) => t.id === 'gemini').mcpExtra, undefined);
});
