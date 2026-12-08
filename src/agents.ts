import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Auth } from './config.js';
import { envReloadCommand, home, readJson, writeJson, writeText } from './config.js';
import { t } from './i18n.js';
import { findTool } from './tools.js';

export interface McpServer {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** Tool-specific fields from `AiTool.mcpExtra`. */
  [extra: string]: unknown;
}

export interface McpFile {
  mcpServers?: Record<string, McpServer>;
  [key: string]: unknown;
}

export const SERVER_KEY = 'rst';
export const MCP_PACKAGE = '@rst/mcp-server';
export const KEY_PLACEHOLDER = '${RST_API_KEY}';

/** Where the config lives: one per project, or one for the whole machine. */
export type Scope = 'project' | 'global';
export const SCOPES: Scope[] = ['global', 'project'];

/** Absolute path of the tool's MCP config, or null when it has no writable one. */
export function mcpConfigPath(toolId: string, root: string, scope: Scope = 'project'): string | null {
  const tool = findTool(toolId);
  if (!tool) return null;
  if (scope === 'global') return tool.globalMcpFile ? join(home(), tool.globalMcpFile) : null;
  return tool.mcpFile ? join(root, tool.mcpFile) : null;
}

/** True when the RST server is present in that tool's config for that scope. */
export function isConnected(toolId: string, root: string, scope: Scope): boolean {
  const file = mcpConfigPath(toolId, root, scope);
  return file ? Boolean(readMcp(file, formatOf(toolId, file))?.mcpServers?.[SERVER_KEY]) : false;
}

/** How a tool's file stores servers: `mcpServers` JSON, Codex TOML, or opencode's `mcp`. */
export type Format = 'json' | 'toml' | 'opencode';
export const formatOf = (toolId: string, file: string): Format =>
  file.endsWith('.toml') ? 'toml' : findTool(toolId)?.mcpShape === 'opencode' ? 'opencode' : 'json';

/**
 * The config seen as an McpFile: {} when the file does not exist, null when it
 * exists but rstcli cannot safely edit it (invalid JSON, or a TOML file that
 * defines our server in a form other than our own tables). TOML and opencode
 * files are only read for our own entry, translated to the mcpServers shape.
 */
export function readMcp(file: string, format: Format): McpFile | null {
  if (!existsSync(file)) return {};
  if (format === 'toml') {
    const { block, foreign } = splitToml(readFileSync(file, 'utf8'));
    if (foreign) return null;
    return block.length ? { mcpServers: { [SERVER_KEY]: parseTomlServer(block) } } : {};
  }
  const parsed = readJson<McpFile & { mcp?: Record<string, unknown> }>(file);
  if (parsed === null || typeof parsed !== 'object') return null;
  if (format === 'json') return parsed;
  const entry = parsed.mcp?.[SERVER_KEY];
  return entry ? { mcpServers: { [SERVER_KEY]: fromOpencode(entry) } } : {};
}

/**
 * The API key is referenced as ${RST_API_KEY}, never inlined: these files
 * usually end up committed to the project repo.
 */
export function buildServer(auth: Auth, capabilities: string[]): McpServer {
  return {
    command: 'npx',
    args: ['-y', MCP_PACKAGE, ...(capabilities.length ? ['--tools', capabilities.join(',')] : [])],
    env: {
      RST_API_BASE_URL: auth.apiBaseUrl,
      RST_API_KEY: KEY_PLACEHOLDER,
      RST_PROJECT: auth.project,
    },
  };
}

/** Merges the RST server into existing config, preserving every other key. */
export function mergeMcp(existing: McpFile | null, server: McpServer): McpFile {
  const base: McpFile = existing ?? {};
  return { ...base, mcpServers: { ...(base.mcpServers ?? {}), [SERVER_KEY]: server } };
}

export interface WriteResult {
  toolId: string;
  file: string;
  backup: string | null;
  /** false when the file already had exactly this entry — nothing was written. */
  changed: boolean;
}

/** `//` or block comments: rewriting would drop them, which opencode's JSONC files rely on. */
function looksLikeJsonc(file: string): boolean {
  try {
    const text = readFileSync(file, 'utf8');
    return /^\s*\/\//m.test(text) || /\/\*/.test(text);
  } catch {
    return false;
  }
}

/**
 * Why an existing config cannot be edited, or null when the file is missing
 * or readable. Callers use this both to refuse a write and to explain a no-op.
 */
export function mcpReadError(toolId: string, root: string, scope: Scope): string | null {
  const file = mcpConfigPath(toolId, root, scope);
  if (!file || !existsSync(file)) return null;
  const format = formatOf(toolId, file);
  if (readMcp(file, format) !== null) return null;
  if (format === 'toml') {
    return t`${file} defines "${SERVER_KEY}" in a form rstcli cannot edit — remove that entry, then re-run`;
  }
  const comments = looksLikeJsonc(file) ? t(' (comments would be lost)') : '';
  return t`${file} is not valid JSON${comments} — fix or move it, then re-run`;
}

/** Returns null when the tool has no MCP config this CLI knows how to write. */
export function writeMcpConfig(
  toolId: string,
  root: string,
  auth: Auth,
  capabilities: string[],
  scope: Scope = 'project',
): WriteResult | null {
  const file = mcpConfigPath(toolId, root, scope);
  if (!file) return null;
  // A file we cannot parse is somebody's broken config, not an empty one —
  // merging over it would silently destroy whatever they had.
  const format = formatOf(toolId, file);
  const existing = readMcp(file, format);
  if (existing === null) throw new Error(mcpReadError(toolId, root, scope)!);
  const server: McpServer = { ...buildServer(auth, capabilities), ...findTool(toolId)?.mcpExtra };
  // Re-running install must not churn the file (or pile up backups) when nothing changed.
  if (canon(existing.mcpServers?.[SERVER_KEY]) === canon(server)) {
    return { toolId, file, backup: null, changed: false };
  }
  return { toolId, file, backup: save(file, format, existing, server), changed: true };
}

/** Key order differs between what we build and what we read back from TOML. */
const canon = (s?: McpServer) =>
  s && JSON.stringify({ ...s, env: Object.fromEntries(Object.entries(s.env ?? {}).sort()) });

/** Writes `server` into the file (or drops ours when null), backing up the old content. */
function save(file: string, format: Format, existing: McpFile, server: McpServer | null): string | null {
  if (format === 'toml') return writeText(file, spliceToml(existsSync(file) ? readFileSync(file, 'utf8') : '', server));
  if (format === 'opencode') {
    // The caller already refused a file that does not parse.
    const raw = readJson<Record<string, unknown>>(file) ?? { $schema: 'https://opencode.ai/config.json' };
    const { [SERVER_KEY]: _ours, ...others } = (raw.mcp ?? {}) as Record<string, unknown>;
    return writeJson(file, { ...raw, mcp: server ? { ...others, [SERVER_KEY]: toOpencode(server) } : others });
  }
  if (server) return writeJson(file, mergeMcp(existing, server));
  const { [SERVER_KEY]: _removed, ...rest } = existing.mcpServers ?? {};
  return writeJson(file, { ...existing, mcpServers: rest });
}

// -------------------------------------------------------------- opencode
// opencode.json keeps servers under `mcp`, with the command and its args in
// one array and `environment` for `env`. References are `{env:VAR}`: its
// config loader substitutes them across the whole file before parsing, and a
// local server also inherits the host environment (packages/core/src/config/
// variable.ts and mcp/stdio.ts in anomalyco/opencode, checked 2026-11-06).

const OPENCODE_KEY_REF = '{env:RST_API_KEY}';

function toOpencode(s: McpServer) {
  const environment = Object.fromEntries(
    Object.entries(s.env).map(([k, v]) => [k, v === KEY_PLACEHOLDER ? OPENCODE_KEY_REF : v]),
  );
  return { type: 'local', command: [s.command, ...s.args], environment, enabled: true };
}

function fromOpencode(entry: unknown): McpServer {
  const e = (entry ?? {}) as { command?: unknown; environment?: Record<string, unknown> };
  const cmd = Array.isArray(e.command) ? e.command.map(String) : [];
  const env = Object.fromEntries(
    Object.entries(e.environment ?? {}).map(([k, v]) => [k, v === OPENCODE_KEY_REF ? KEY_PLACEHOLDER : String(v)]),
  );
  return { command: cmd[0] ?? '', args: cmd.slice(1), env };
}

// ------------------------------------------------------------------ toml
// ponytail: Codex's config.toml is edited line by line — only our own
// [mcp_servers.rst] / [mcp_servers.rst.*] tables are touched, so the user's
// comments and formatting survive. No TOML parser: the rest of the file is
// never validated. Ceiling: a multi-line string with a line starting with `[`
// ends our block early; switch to a real parser (smol-toml) if that bites.

const ANY_HEADER = /^\s*\[/;
const RST_HEADER = /^\s*\[\s*mcp_servers\s*\.\s*"?rst"?\s*(\.[^\]]*)?\]\s*(#.*)?$/;
const NOTE_OR_BLANK = /^\s*(#.*)?$/;

/** Separates our tables from the rest; `foreign` = rst is also defined some other way. */
function splitToml(text: string): { rest: string[]; block: string[]; foreign: boolean } {
  const rest: string[] = [];
  const block: string[] = [];
  let inside = false;
  let header = '';
  let foreign = false;
  for (const line of text ? text.split(/\r?\n/) : []) {
    if (ANY_HEADER.test(line)) {
      const ours = RST_HEADER.test(line);
      // Comments right above the next table belong to it, not to us.
      if (inside && !ours) {
        const tail: string[] = [];
        while (block.length && NOTE_OR_BLANK.test(block.at(-1)!)) tail.unshift(block.pop()!);
        // Our block sat between blank lines; keep one, not both.
        while (tail[0]?.trim() === '' && rest.at(-1)?.trim() === '') tail.shift();
        rest.push(...tail);
      }
      inside = ours;
      header = line.trim();
    } else if (!inside) {
      const dotted = header === '' && /^\s*mcp_servers\s*\.\s*"?rst"?\s*[.=]/.test(line);
      const keyed = /^\[\s*mcp_servers\s*\]/.test(header) && /^\s*"?rst"?\s*[.=]/.test(line);
      if (dotted || keyed) foreign = true;
    }
    (inside ? block : rest).push(line);
  }
  return { rest, block, foreign };
}

/** Reads back what renderToml wrote; its values are JSON-compatible TOML. */
function parseTomlServer(block: string[]): McpServer {
  const top: Record<string, unknown> = {};
  const env: Record<string, string> = {};
  let table = '';
  for (const line of block) {
    const h = line.match(RST_HEADER);
    if (h) {
      table = (h[1] ?? '').slice(1).trim();
      continue;
    }
    const kv = line.match(/^\s*([A-Za-z0-9_-]+)\s*=\s*(.+?)\s*$/);
    if (!kv) continue;
    let value: unknown;
    try {
      value = JSON.parse(kv[2]);
    } catch {
      continue; // not something we wrote — inspect reports the entry as foreign
    }
    if (table === 'env') env[kv[1]] = String(value);
    else if (table === '') top[kv[1]] = value;
  }
  const forwarded = Array.isArray(top.env_vars) && top.env_vars.includes('RST_API_KEY');
  if (forwarded && env.RST_API_KEY === undefined) env.RST_API_KEY = KEY_PLACEHOLDER;
  return { command: String(top.command ?? ''), args: Array.isArray(top.args) ? top.args.map(String) : [], env };
}

function renderToml(server: McpServer): string[] {
  const { RST_API_KEY: _key, ...env } = server.env;
  const q = JSON.stringify; // JSON strings and string arrays are valid TOML
  return [
    `[mcp_servers.${SERVER_KEY}]`,
    `command = ${q(server.command)}`,
    `args = ${q(server.args)}`,
    // Codex does not expand ${VAR} in `env`; env_vars forwards the key from the caller's environment.
    `env_vars = ${q(['RST_API_KEY'])}`,
    '',
    `[mcp_servers.${SERVER_KEY}.env]`,
    ...Object.entries(env).map(([k, v]) => `${k} = ${q(v)}`),
  ];
}

function spliceToml(text: string, server: McpServer | null): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const { rest } = splitToml(text);
  while (rest.length && rest.at(-1)!.trim() === '') rest.pop();
  const lines = server ? [...rest, ...(rest.length ? [''] : []), ...renderToml(server)] : rest;
  return lines.length ? lines.join(eol) + eol : '';
}

// ------------------------------------------------------------ inspection

export type Level = 'ok' | 'warn' | 'fail';
export interface Finding {
  level: Level;
  message: string;
}
export interface ConfigReport {
  toolId: string;
  scope: Scope;
  file: string;
  findings: Finding[];
}

/**
 * What doctor says about one tool's config in one scope. Only files that
 * exist are reported; a missing file is simply "not connected".
 */
export function inspectMcpConfig(
  toolId: string,
  root: string,
  scope: Scope,
  active: { auth: Auth | null; capabilities: string[] },
): ConfigReport | null {
  const file = mcpConfigPath(toolId, root, scope);
  if (!file || !existsSync(file)) return null;
  const findings: Finding[] = [];
  const format = formatOf(toolId, file);
  const parsed = readMcp(file, format);
  if (parsed === null) {
    const comments = format !== 'toml' && looksLikeJsonc(file) ? t(' (comments would be lost)') : '';
    findings.push(
      format === 'toml'
        ? { level: 'warn', message: t`defines "${SERVER_KEY}" in a form rstcli cannot edit — leaving it alone` }
        : { level: 'fail', message: t`not valid JSON${comments} — the tool will ignore it, and rstcli will not overwrite it` },
    );
    return { toolId, scope, file, findings };
  }
  const server = parsed.mcpServers?.[SERVER_KEY];
  if (!server) return null;

  const ours = Array.isArray(server.args) && server.args.includes(MCP_PACKAGE);
  if (!ours) {
    findings.push({ level: 'warn', message: t`"${SERVER_KEY}" entry was not written by rstcli — leaving it alone` });
    return { toolId, scope, file, findings };
  }
  const env = server.env ?? {};
  if (env.RST_API_KEY && env.RST_API_KEY !== KEY_PLACEHOLDER) {
    // `reconnect` rewrites every scope that is actually connected. `install`
    // defaults to global, so it leaves a stale project file untouched.
    findings.push({ level: 'fail', message: t`contains a literal API key — run \`rstcli reconnect ${toolId}\` to restore the \${RST_API_KEY} placeholder` });
  }
  if (active.auth) {
    if (env.RST_PROJECT !== active.auth.project) {
      findings.push({ level: 'warn', message: t`project is "${env.RST_PROJECT ?? ''}", active profile uses "${active.auth.project}" — run \`rstcli reconnect ${toolId}\`` });
    }
    if (env.RST_API_BASE_URL !== active.auth.apiBaseUrl) {
      findings.push({ level: 'warn', message: t`API URL is ${env.RST_API_BASE_URL ?? '(unset)'}, active profile uses ${active.auth.apiBaseUrl} — run \`rstcli reconnect ${toolId}\`` });
    }
  }
  const at = server.args.indexOf('--tools');
  const written = at >= 0 ? (server.args[at + 1] ?? '').split(',').filter(Boolean) : [];
  const wanted = [...active.capabilities].sort().join(',');
  if (active.capabilities.length && written.sort().join(',') !== wanted) {
    findings.push({ level: 'warn', message: t`capabilities are ${written.join(',') || '(none)'}, last chosen were ${wanted} — run \`rstcli reconnect ${toolId}\`` });
  }
  const tool = findTool(toolId);
  if (tool && tool.expandsEnv === undefined) {
    findings.push({ level: 'warn', message: t`not verified that ${tool.name} expands \${RST_API_KEY} — launch it from a shell where the key is loaded (${envReloadCommand()})` });
  }
  if (!findings.length) findings.push({ level: 'ok', message: t('config matches the active profile') });
  return { toolId, scope, file, findings };
}

/**
 * Drops the RST server, leaving every other server and top-level key alone.
 * Returns null when there was nothing of ours to remove.
 */
export function removeMcpConfig(toolId: string, root: string, scope: Scope): WriteResult | null {
  const file = mcpConfigPath(toolId, root, scope);
  if (!file) return null;
  const format = formatOf(toolId, file);
  const existing = readMcp(file, format);
  if (!existing?.mcpServers?.[SERVER_KEY]) return null;
  return { toolId, file, backup: save(file, format, existing, null), changed: true };
}
