// Every string handed to t() in src/ must have a Chinese entry, so a new
// message cannot silently ship English-only. Keys are recovered from source:
//   t('literal')  and  t`template ${x}`  → "template {0}"
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

import { ZH, t, setLang } from '../dist/i18n.js';

const SRC = new URL('../src/', import.meta.url);

function keysIn(source) {
  const keys = [];
  for (const m of source.matchAll(/\bt\('((?:[^'\\]|\\.)*)'\)/g)) keys.push(JSON.parse(`"${m[1].replace(/\\'/g, "'").replace(/"/g, '\\"')}"`));
  for (const m of source.matchAll(/\bt\("((?:[^"\\]|\\.)*)"\)/g)) keys.push(JSON.parse(`"${m[1]}"`));
  for (const m of source.matchAll(/\bt`((?:[^`\\]|\\.)*)`/g)) {
    // Replace each ${…} (with balanced braces inside) by {n}.
    let i = 0;
    let key = '';
    let depth = 0;
    const raw = m[1];
    for (let p = 0; p < raw.length; p++) {
      // `\${` is a literal dollar-brace in the cooked string, not a substitution.
      if (depth === 0 && raw[p] === '\\' && raw[p + 1] === '$') {
        key += '$';
        p++;
        continue;
      }
      if (depth === 0 && raw.startsWith('${', p)) {
        depth = 1;
        p++;
        key += `{${i++}}`;
        continue;
      }
      if (depth > 0) {
        if (raw[p] === '{') depth++;
        else if (raw[p] === '}') depth--;
        continue;
      }
      key += raw[p];
    }
    keys.push(key.replace(/\\`/g, '`').replace(/\\n/g, '\n').replace(/\\'/g, "'"));
  }
  return keys;
}

test('every t() string in src/ has a zh translation', () => {
  const missing = new Set();
  for (const f of readdirSync(SRC).filter((f) => f.endsWith('.ts') && f !== 'i18n.ts')) {
    for (const k of keysIn(readFileSync(new URL(f, SRC), 'utf8'))) {
      if (k && !(k in ZH)) missing.add(`${f}: ${JSON.stringify(k)}`);
    }
  }
  assert.deepEqual([...missing], []);
});

test('placeholders survive translation and unknown keys fall through', () => {
  setLang('zh');
  try {
    assert.equal(t`saved ${'/x'}`.includes('/x'), true);
    assert.equal(t`no TTY — ${'hint'}`, '没有终端（TTY）— hint');
    assert.equal(t('never translated'), 'never translated');
  } finally {
    setLang('en');
  }
});

test('--lang zh switches help and errors; RSTCLI_LANG=en keeps them English', () => {
  const bin = new URL('../dist/index.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const run = (args, env) => {
    try {
      return execFileSync(process.execPath, [bin, ...args], { encoding: 'utf8', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return `${e.stdout ?? ''}${e.stderr ?? ''}`;
    }
  };
  assert.match(run(['--lang', 'zh', '--help']), /用法：[\s\S]*命令：[\s\S]*示例：/);
  assert.match(run(['install', 'nope', '-y', '--no-connect'], { RSTCLI_LANG: 'zh' }), /错误：未知工具：nope/);
  assert.match(run(['--help'], { RSTCLI_LANG: 'en', LANG: 'zh_CN.UTF-8' }), /^Usage:/m);
  assert.match(run(['--lang', 'fr']), /unknown language: fr/);
});

test('every built-in tool note has a Chinese translation', async () => {
  const { TOOLS } = await import('../dist/tools.js');
  for (const tool of TOOLS.filter((x) => x.note)) assert.ok(ZH[tool.note], `${tool.id}: add its note to the ZH table`);
});
