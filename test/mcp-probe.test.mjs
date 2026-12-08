// The doctor probe has to speak MCP without ever printing the API key.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { probeMcpServer, pushFrames } from '../dist/mcp-probe.js';

const fake = fileURLToPath(new URL('../scripts/fake-mcp.mjs', import.meta.url));
const KEY = 'sk-secret-value-1234';

test('a newline MCP session returns the tool names', async () => {
  const report = await probeMcpServer({
    command: process.execPath,
    args: [fake, 'ok'],
    env: { ...process.env, RST_API_KEY: KEY },
    timeoutMs: 5_000,
    secrets: [KEY],
  });
  assert.equal(report.result, 'ok');
  assert.deepEqual(report.tools, ['rst_search', 'rst_memory']);
  assert.equal(report.error, undefined);
});

test('an initialize error is returned with the API key scrubbed', async () => {
  const report = await probeMcpServer({
    command: process.execPath,
    args: [fake, 'leak'],
    env: { ...process.env, RST_API_KEY: KEY },
    timeoutMs: 5_000,
    secrets: [KEY],
  });
  assert.equal(report.result, 'failed');
  assert.match(report.error, /rejected \*\*\*/);
  assert.ok(!report.error.includes(KEY));
  assert.deepEqual(report.tools, []);
});

test('a .cmd shim under a path with a space is launched (npx in C:\\Program Files)', { skip: process.platform !== 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rst probe '));
  try {
    const shim = join(dir, 'npx.cmd');
    writeFileSync(shim, `@"${process.execPath}" %*\r\n`);
    const report = await probeMcpServer({
      command: shim,
      args: [fake, 'ok'],
      env: { ...process.env, RST_API_KEY: KEY },
      timeoutMs: 5_000,
      secrets: [KEY],
    });
    assert.equal(report.error, undefined);
    assert.deepEqual(report.tools, ['rst_search', 'rst_memory']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Content-Length frames are accepted, including a split chunk', () => {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'rst_search' }] } });
  const frame = `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
  const state = { buf: '' };
  assert.deepEqual(pushFrames(state, frame.slice(0, 10)), []);
  const msgs = pushFrames(state, frame.slice(10));
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].result.tools[0].name, 'rst_search');
  assert.equal(state.buf, '');
});
