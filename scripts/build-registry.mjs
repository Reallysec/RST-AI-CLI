#!/usr/bin/env node
// Writes registry/package.json — the publishable @reallysec/ai-cli-registry —
// from the builtin list. Only npm / vscode / manual tools go in: script-kind
// tools carry shell commands and are never accepted from the network.
//
//   npm run registry:build && cd registry && npm version patch && npm publish
import { readFileSync, writeFileSync } from 'node:fs';

const { TOOLS } = await import('../dist/tools.js');
const file = new URL('../registry/package.json', import.meta.url);
const current = JSON.parse(readFileSync(file, 'utf8'));

const tools = TOOLS.filter((t) => t.kind !== 'script').map(({ id, name, kind, target, bin, mcpFile, globalMcpFile, note, docs, expandsEnv }) => ({
  id,
  name,
  kind,
  target,
  ...(bin ? { bin } : {}),
  mcpFile: mcpFile ?? null,
  ...(globalMcpFile !== undefined ? { globalMcpFile } : {}),
  ...(note ? { note } : {}),
  ...(docs ? { docs } : {}),
  ...(expandsEnv ? { expandsEnv } : {}),
}));

current.rstcli = { schemaVersion: 1, version: current.version, tools };
writeFileSync(file, `${JSON.stringify(current, null, 2)}\n`);
console.log(`registry/package.json: ${tools.length} tools, version ${current.version}`);
