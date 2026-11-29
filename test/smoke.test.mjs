import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  buildServer,
  inspectMcpConfig,
  isConnected,
  mergeMcp,
  mcpConfigPath,
  removeMcpConfig,
  writeMcpConfig,
} from '../dist/agents.js';
import { maskKey, writeJson } from '../dist/config.js';
import { findTool, npmName, unknownIds, unknownCapabilities } from '../dist/tools.js';
import { detect, installTool } from '../dist/install.js';
import { isOutdated, pkg } from '../dist/version.js';
import { setLang } from '../dist/i18n.js';

// Assertions match English text; children inherit the same choice.
setLang('en');
process.env.RSTCLI_LANG = 'en';

const auth = {
  apiBaseUrl: 'https://api.rst.example.com',
  apiKey: 'sk-secret-value-1234',
  project: 'account-all-resources',
};

test('api key is never inlined into a tool config', () => {
  const server = buildServer(auth, ['rst-search']);
  assert.equal(server.env.RST_API_KEY, '${RST_API_KEY}');
  assert.ok(!JSON.stringify(server).includes(auth.apiKey));
});

test('no capabilities selected drops the --tools flag', () => {
  assert.deepEqual(buildServer(auth, []).args, ['-y', '@rst/mcp-server']);
});

test('merge preserves foreign servers and top-level keys', () => {
  const existing = { mcpServers: { other: { command: 'x', args: [], env: {} } }, theme: 'dark' };
  const merged = mergeMcp(existing, buildServer(auth, []));
  assert.deepEqual(Object.keys(merged.mcpServers).sort(), ['other', 'rst']);
  assert.equal(merged.theme, 'dark');
});

test('tools without a writable mcp config are skipped, not guessed at', () => {
  assert.equal(mcpConfigPath('hermes', '/root'), null);
  assert.equal(writeMcpConfig('hermes', '/root', auth, []), null);
});

test('writeMcpConfig backs up an existing file', () => {
  const root = mkdtempSync(join(tmpdir(), 'rstcli-'));
  writeFileSync(join(root, '.mcp.json'), JSON.stringify({ mcpServers: { other: {} } }));
  const r = writeMcpConfig('claude-code', root, auth, ['rst-memory']);
  assert.ok(r.backup, 'expected a backup path');
  assert.match(readFileSync(r.backup, 'utf8'), /other/);
  assert.equal(JSON.parse(readFileSync(r.file, 'utf8')).mcpServers.rst.args.at(-1), 'rst-memory');
});

test('writeJson backs up and returns null for a fresh file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rstcli-'));
  assert.equal(writeJson(join(dir, 'a.json'), { a: 1 }), null);
  assert.ok(writeJson(join(dir, 'a.json'), { a: 2 }));
});

test('unknown ids are reported, known ones are not', () => {
  assert.deepEqual(unknownIds(['claude-code', 'nope']), ['nope']);
  assert.deepEqual(unknownCapabilities(['rst-search']), []);
});

test('node itself is detected as installed; a bogus binary is not', () => {
  assert.equal(detect({ id: 'x', name: 'x', kind: 'npm', target: 'x', bin: 'node', mcpFile: null }), 'installed');
  assert.equal(detect({ id: 'x', name: 'x', kind: 'npm', target: 'x', bin: 'zzz-nope', mcpFile: null }), 'missing');
  assert.equal(detect(findTool('cursor')), 'unknown');
  // vscode tools resolve to installed/missing when a `code` CLI exists, unknown otherwise
  assert.ok(['installed', 'missing', 'unknown'].includes(detect(findTool('cline'))));
});

test('dry run never spawns an installer', async () => {
  const r = await installTool(findTool('gemini'), { dryRun: true, force: true });
  assert.equal(r.status, 'skipped');
  assert.match(r.detail, /dry run: npm install -g @google\/gemini-cli/);
});

test('script tools print the vendor command for this platform, never a package name', async () => {
  const r = await installTool(findTool('hermes'), { dryRun: true, force: true });
  assert.equal(r.status, 'skipped');
  assert.match(r.detail, /install\.(sh|ps1)/);
  assert.ok(!r.detail.includes('npm install'), 'must not fall back to the unofficial npm package');
});

test('manual tools report a download URL instead of installing', async () => {
  assert.deepEqual(await installTool(findTool('cursor'), {}), {
    tool: findTool('cursor'),
    status: 'manual',
    detail: 'https://cursor.com/download',
  });
});

test('version compare only flags a genuinely newer release', () => {
  assert.equal(isOutdated('0.1.2', '0.1.3'), true);
  assert.equal(isOutdated('0.1.2', '0.2.0'), true);
  assert.equal(isOutdated('0.1.2', '1.0.0'), true);
  assert.equal(isOutdated('0.1.2', '0.1.2'), false);
  assert.equal(isOutdated('0.1.10', '0.1.9'), false, 'numeric, not lexical');
  assert.equal(isOutdated('1.0.0', '0.9.9'), false);
});

test('package version is read from package.json, not hardcoded', () => {
  const onDisk = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.version, onDisk.version);
});

test('maskKey keeps only the edges', () => {
  assert.equal(maskKey('sk-secret-value-1234'), 'sk-s************1234');
  assert.equal(maskKey('short'), '*****');
});

test('global scope resolves under home, and is null where we do not know the path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rstcli-home-'));
  const previous = process.env.RSTCLI_HOME;
  process.env.RSTCLI_HOME = dir;
  try {
    assert.equal(mcpConfigPath('claude-code', '/proj', 'global'), join(dir, '.claude.json'));
    assert.equal(mcpConfigPath('claude-code', '/proj', 'project'), join('/proj', '.mcp.json'));
    assert.equal(mcpConfigPath('hermes', '/proj', 'global'), null);
    // cursor is a manual install but still has both config locations
    assert.equal(mcpConfigPath('cursor', '/proj', 'global'), join(dir, '.cursor', 'mcp.json'));
  } finally {
    if (previous === undefined) delete process.env.RSTCLI_HOME;
    else process.env.RSTCLI_HOME = previous;
  }
});

test('removeMcpConfig drops only the rst server', () => {
  const root = mkdtempSync(join(tmpdir(), 'rstcli-'));
  writeFileSync(
    join(root, '.mcp.json'),
    JSON.stringify({ mcpServers: { other: { command: 'x' } }, theme: 'dark' }),
  );
  writeMcpConfig('claude-code', root, auth, [], 'project');
  const r = removeMcpConfig('claude-code', root, 'project');
  const after = JSON.parse(readFileSync(r.file, 'utf8'));
  assert.deepEqual(Object.keys(after.mcpServers), ['other']);
  assert.equal(after.theme, 'dark');
  assert.equal(removeMcpConfig('claude-code', root, 'project'), null, 'second call is a no-op');
});

test('backups are capped at the three most recent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rstcli-'));
  const file = join(dir, 'a.json');
  for (let i = 0; i < 6; i++) writeJson(file, { i });
  const kept = readdirSync(dir).filter((f) => f.includes('.bak-'));
  assert.equal(kept.length, 3);
});

test('npmName strips a dist-tag from the install target', () => {
  assert.equal(npmName({ ...findTool('gemini'), target: '@google/gemini-cli@latest' }), '@google/gemini-cli');
  assert.equal(npmName(findTool('gemini')), '@google/gemini-cli');
});

test('codex: rst tables are spliced into config.toml, leaving the rest alone', () => {
  const root = mkdtempSync(join(tmpdir(), 'rstcli-'));
  mkdirSync(join(root, '.codex'));
  const file = join(root, '.codex', 'config.toml');
  const original = 'model = "o3"\n\n# docs server\n[mcp_servers.docs]\ncommand = "docs"\n';
  writeFileSync(file, original);

  const r = writeMcpConfig('codex', root, auth, ['rst-search'], 'project');
  const text = readFileSync(r.file, 'utf8');
  assert.ok(text.startsWith(original.trimEnd()), 'user content and comments kept in place');
  assert.match(text, /\[mcp_servers\.rst\]\ncommand = "npx"\nargs = \["-y","@rst\/mcp-server","--tools","rst-search"\]\nenv_vars = \["RST_API_KEY"\]/);
  assert.match(text, /\[mcp_servers\.rst\.env\]\nRST_API_BASE_URL = "https:\/\/api\.rst\.example\.com"\nRST_PROJECT = "account-all-resources"\n$/);
  assert.ok(!text.includes('RST_API_KEY =') && !text.includes(auth.apiKey), 'key is forwarded, never written');
  assert.ok(isConnected('codex', root, 'project'));
  assert.equal(writeMcpConfig('codex', root, auth, ['rst-search'], 'project').changed, false, 'idempotent');
  assert.deepEqual(
    inspectMcpConfig('codex', root, 'project', { auth, capabilities: ['rst-search'] }).findings.map((f) => f.level),
    ['ok'],
  );

  // A block in the middle of the file is replaced; the comment above the next table stays with it.
  writeFileSync(file, `${text}\n# after\n[profiles.x]\nmodel = "y"\n`);
  writeMcpConfig('codex', root, auth, [], 'project');
  const moved = readFileSync(file, 'utf8');
  assert.equal(moved.match(/\[mcp_servers\.rst\]/g).length, 1);
  assert.match(moved, /# after\n\[profiles\.x\]/);
  assert.doesNotMatch(moved, /--tools/);

  removeMcpConfig('codex', root, 'project');
  assert.equal(readFileSync(file, 'utf8'), `${original}\n# after\n[profiles.x]\nmodel = "y"\n`);
  assert.equal(removeMcpConfig('codex', root, 'project'), null, 'second call is a no-op');
});

test('codex: an rst entry written some other way is refused, not duplicated', () => {
  for (const body of ['mcp_servers.rst.command = "x"\n', '[mcp_servers]\nrst = { command = "x" }\n']) {
    const root = mkdtempSync(join(tmpdir(), 'rstcli-'));
    mkdirSync(join(root, '.codex'));
    writeFileSync(join(root, '.codex', 'config.toml'), body);
    assert.throws(() => writeMcpConfig('codex', root, auth, [], 'project'), /cannot edit/);
    assert.equal(readFileSync(join(root, '.codex', 'config.toml'), 'utf8'), body);
    assert.equal(removeMcpConfig('codex', root, 'project'), null);
  }
});

test('secret writes tighten an existing world-readable file', { skip: process.platform === 'win32' }, () => {
  const file = join(mkdtempSync(join(tmpdir(), 'rstcli-')), 'auth.json');
  writeFileSync(file, '{}', { mode: 0o644 });
  writeJson(file, { a: 1 }, true);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('vendor scripts that prompt are run non-interactively, on both platforms', () => {
  const flags = { openclaw: ['--no-onboard', '-NoOnboard'], hermes: ['--non-interactive', '-NonInteractive'] };
  for (const [id, [posix, win32]] of Object.entries(flags)) {
    const { script } = findTool(id);
    assert.ok(script.posix.endsWith(`| bash -s -- ${posix}`), id);
    // `irm | iex` cannot pass parameters; the scriptblock form can.
    assert.ok(script.win32.includes('& ([scriptblock]::Create((irm https://'), id);
    assert.ok(script.win32.endsWith(`))) ${win32}"`), id);
  }
});

test('copilot gets its required tools field and still only the key placeholder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rstcli-home-'));
  const previous = process.env.RSTCLI_HOME;
  process.env.RSTCLI_HOME = dir;
  try {
    const r = writeMcpConfig('copilot', '/proj', auth, ['rst-search'], 'global');
    assert.equal(r.file, join(dir, '.copilot', 'mcp-config.json'));
    const rst = JSON.parse(readFileSync(r.file, 'utf8')).mcpServers.rst;
    assert.deepEqual(rst.tools, ['*']);
    assert.equal(rst.env.RST_API_KEY, '${RST_API_KEY}');
    assert.ok(!readFileSync(r.file, 'utf8').includes(auth.apiKey));
    assert.equal(writeMcpConfig('copilot', '/proj', auth, ['rst-search'], 'global').changed, false, 'idempotent');
    assert.equal(mcpConfigPath('copilot', '/proj', 'project'), null);
  } finally {
    if (previous === undefined) delete process.env.RSTCLI_HOME;
    else process.env.RSTCLI_HOME = previous;
  }
});

test('opencode: rst goes under `mcp` in its own shape, other keys untouched', () => {
  const root = mkdtempSync(join(tmpdir(), 'rstcli-'));
  const file = join(root, 'opencode.json');
  writeFileSync(file, JSON.stringify({ model: 'x/y', mcp: { other: { type: 'local', command: ['other'] } } }));

  const r = writeMcpConfig('opencode', root, auth, ['rst-search'], 'project');
  const json = JSON.parse(readFileSync(r.file, 'utf8'));
  assert.equal(json.model, 'x/y');
  assert.deepEqual(Object.keys(json.mcp).sort(), ['other', 'rst']);
  assert.deepEqual(json.mcp.rst, {
    type: 'local',
    command: ['npx', '-y', '@rst/mcp-server', '--tools', 'rst-search'],
    environment: { RST_API_BASE_URL: auth.apiBaseUrl, RST_API_KEY: '{env:RST_API_KEY}', RST_PROJECT: auth.project },
    enabled: true,
  });
  assert.ok(!readFileSync(r.file, 'utf8').includes(auth.apiKey));
  assert.ok(isConnected('opencode', root, 'project'));
  assert.equal(writeMcpConfig('opencode', root, auth, ['rst-search'], 'project').changed, false, 'idempotent');
  assert.deepEqual(
    inspectMcpConfig('opencode', root, 'project', { auth, capabilities: ['rst-search'] }).findings.map((f) => f.level),
    ['ok'],
  );

  removeMcpConfig('opencode', root, 'project');
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8')).mcp), ['other']);

  // Comments (JSONC) do not parse as JSON: refuse rather than rewrite and lose them.
  writeFileSync(file, '{\n  // mine\n  "model": "x/y"\n}\n');
  assert.throws(() => writeMcpConfig('opencode', root, auth, [], 'project'), /not valid JSON/);
  assert.throws(() => writeMcpConfig('opencode', root, auth, [], 'project'), /comments would be lost/);
});
