#!/usr/bin/env node
// Does the tool registry still match what vendors ship? Run: npm run check:registry
//
// npm tools:   package exists, not deprecated, bin name unchanged, engines.node,
//              and a release in the last STALE_DAYS.
// script tools: install script URL answers; every argument our command passes
//              still appears in it; it downloads from no host missing from
//              scripts/script-hashes.json; and, except for VOLATILE vendors,
//              its content hash is unchanged (a change means "read the
//              vendor's new installer before shipping it to users").
// vscode tools: extension id resolves on the marketplace API and is not unpublished.
//
// Exit 1 on any finding, so the weekly workflow turns red. --json prints
// { ok, checkedAt, findings: [{ id, level, msg }] } instead of text.
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const { TOOLS } = await import('../dist/tools.js');
const HASHES = new URL('./script-hashes.json', import.meta.url);
const STALE_DAYS = 180;
const update = process.argv.includes('--update-hashes');

const findings = [];
const note = (id, level, msg) => findings.push({ id, level, msg });

const npmView = (name) => {
  try {
    // One command string: npm is a .cmd shim on Windows, and shell:true with an args array is deprecated.
    const out = execSync(`npm view ${name} version bin deprecated time.modified engines.node --json`, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
    });
    return JSON.parse(out);
  } catch (e) {
    return { error: /E404/.test(String(e.stderr)) ? 'missing' : 'unreachable' };
  }
};

const fetchText = async (url, attempt = 1) => {
  try {
    const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.text();
  } catch (e) {
    if (attempt < 3) return fetchText(url, attempt + 1); // CDNs hiccup; a real outage fails three times
    throw e;
  }
};

// Installers that change almost weekly. Reviewing every byte of them became
// noise that hid a real breakage for a month (2026-10), so for these only the
// arguments we pass and the hosts they download from are tracked.
const VOLATILE = new Set(['openclaw', 'hermes']);

/** What our command appends after the script: `bash -s -- --x` or `))) -X"`. */
const passedArgs = (cmd) =>
  (cmd.match(/\|\s*(?:ba)?sh -s -- (.+)$/)?.[1] ?? cmd.match(/\)\)\)\s+([^"]+)"$/)?.[1] ?? '').split(/\s+/).filter(Boolean);

const hostsIn = (body) =>
  [...new Set([...body.matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)].map((m) => m[1].toLowerCase()))].sort();

let hashes = {};
try {
  hashes = JSON.parse(readFileSync(HASHES, 'utf8'));
} catch {
  /* first run */
}

for (const tool of TOOLS) {
  if (tool.kind === 'npm') {
    const bare = tool.target.lastIndexOf('@') > 0 ? tool.target.slice(0, tool.target.lastIndexOf('@')) : tool.target;
    const v = npmView(bare);
    if (v.error) {
      note(tool.id, v.error === 'missing' ? 'fail' : 'warn', `${bare}: ${v.error} on the registry`);
      continue;
    }
    if (v.deprecated) note(tool.id, 'fail', `${bare} is deprecated: ${v.deprecated}`);
    const bins = Object.keys(v.bin ?? {});
    if (tool.bin && !bins.includes(tool.bin)) note(tool.id, 'fail', `bin is ${JSON.stringify(bins)}, registry says ${tool.bin}`);
    const age = (Date.now() - Date.parse(v['time.modified'])) / 86_400_000;
    if (age > STALE_DAYS) note(tool.id, 'warn', `${bare} last published ${Math.round(age)} days ago (${v.version}) — abandoned, or moved?`);
    if (v['engines.node'] && tool.note && !tool.note.includes(String(v['engines.node']).match(/\d+/)?.[0] ?? '')) {
      note(tool.id, 'warn', `engines.node is "${v['engines.node']}" but the note says "${tool.note}"`);
    }
  } else if (tool.kind === 'script') {
    for (const [os, cmd] of Object.entries(tool.script ?? {})) {
      const url = cmd.match(/https?:\/\/[^\s"')|]+/)?.[0];
      if (!url) continue;
      try {
        const body = await fetchText(url);
        const key = `${tool.id}:${os}`;
        const seen = hashes[key] ?? {};
        // The arguments we append (--no-onboard, -NonInteractive…) must still be
        // ones the installer knows, or installs start prompting or failing.
        for (const arg of passedArgs(cmd)) {
          if (!body.includes(arg)) note(tool.id, 'fail', `${url} no longer mentions ${arg}, which the install command passes`);
        }
        // A new download host is the change worth a human read.
        const hosts = hostsIn(body);
        const added = seen.hosts ? hosts.filter((h) => !seen.hosts.includes(h)) : [];
        if (added.length && !update) note(tool.id, 'warn', `${url} now reaches ${added.join(', ')} — read the installer, then --update-hashes`);
        const sha = createHash('sha256').update(body).digest('hex').slice(0, 16);
        if (!VOLATILE.has(tool.id) && seen.sha && seen.sha !== sha && !update) {
          note(tool.id, 'warn', `${url} changed (was ${seen.sha}, now ${sha}) — re-read the vendor installer, then --update-hashes`);
        }
        if (update || !seen.hosts) hashes[key] = VOLATILE.has(tool.id) ? { hosts } : { sha, hosts };
      } catch (e) {
        note(tool.id, 'fail', `${url}: ${e.message}`);
      }
    }
  } else if (tool.kind === 'vscode') {
    try {
      const r = await fetch('https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json;api-version=3.0-preview.1' },
        body: JSON.stringify({ filters: [{ criteria: [{ filterType: 7, value: tool.target }] }], flags: 0 }),
        signal: AbortSignal.timeout(20_000),
      });
      const j = await r.json();
      const ext = j.results?.[0]?.extensions?.[0];
      if (!ext) note(tool.id, 'fail', `${tool.target} not found on the marketplace`);
      // An unpublished extension still answers this query but can no longer be installed.
      else if (/\bunpublished\b/.test(ext.flags ?? '')) note(tool.id, 'fail', `${tool.target} is unpublished from the marketplace`);
    } catch (e) {
      note(tool.id, 'warn', `marketplace query failed: ${e.message}`);
    }
  }
}

if (update || Object.keys(hashes).length) writeFileSync(HASHES, `${JSON.stringify(hashes, null, 2)}\n`);

if (process.argv.includes('--json')) {
  // For schedulers (n8n, cron): one object on stdout, same exit code.
  console.log(JSON.stringify({ ok: findings.length === 0, checkedAt: new Date().toISOString(), findings }));
} else {
  for (const f of findings) console.log(`${f.level.padEnd(4)}  ${f.id}: ${f.msg}`);
  console.log(findings.length ? `\n${findings.length} finding(s)` : '\nregistry matches the vendors');
}
process.exitCode = findings.some((f) => f.level === 'fail') || (findings.length && !update) ? 1 : 0;
