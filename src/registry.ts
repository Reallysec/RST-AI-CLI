import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { configDir, readJson } from './config.js';
import { t } from './i18n.js';
import { type AiTool, TOOLS } from './tools.js';
import { net } from './version.js';

/**
 * Remote tool registry. Vendors change how their tools install far more often
 * than this CLI ships, so the registry can be refreshed from an npm package
 * without a release: `npm view @reallysec/ai-cli-registry rstcli` returns the
 * `rstcli` field of its package.json — one proxy-aware round trip, no install.
 *
 * Trust: a remote entry is data that becomes a shell command (`npm install -g
 * <target>`). Every field is validated against a tight shape, and anything
 * that is itself a command — `script`, `updateCommand` — is never taken from
 * the network: script-kind tools can only be shipped in this binary.
 */
export const REGISTRY_PACKAGE = '@reallysec/ai-cli-registry';
export const SCHEMA_VERSION = 1;
const REFRESH_EVERY_MS = 24 * 60 * 60 * 1000;

export interface RemoteRegistry {
  schemaVersion: number;
  tools: unknown[];
}

interface Cache {
  fetchedAt: string;
  version: string | null;
  /** The remote document as fetched — validated again on every load. null = not published / unreachable, retried next day. */
  remote: RemoteRegistry | null;
}

export const registryFile = () => join(configDir(), 'registry.json');

/** What the current process is using, for doctor. */
export const registryStatus: { source: 'builtin' | 'remote'; version: string | null; fetchedAt: string | null; rejected: string[] } = {
  source: 'builtin',
  version: null,
  fetchedAt: null,
  rejected: [],
};

const NPM_TARGET = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(@[A-Za-z0-9.+-]+)?$/;
const VSCODE_TARGET = /^[A-Za-z0-9][A-Za-z0-9-]*\.[A-Za-z0-9][A-Za-z0-9-]*$/;
const ID = /^[a-z0-9][a-z0-9-]*$/;
const BIN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const RELATIVE_FILE = /^(?!\.\.)(?!\/)(?![A-Za-z]:)[^\0]{1,200}$/;
const URL = /^https:\/\/[^\s"'`]+$/;

/** Returns the validated tool, or a reason it was refused. */
export function validateRemoteTool(raw: unknown): { tool: AiTool } | { error: string } {
  const r = raw as Record<string, unknown>;
  if (!r || typeof r !== 'object') return { error: 'not an object' };
  const str = (k: string) => (typeof r[k] === 'string' ? (r[k] as string) : undefined);
  const id = str('id');
  if (!id || !ID.test(id)) return { error: `bad id ${JSON.stringify(r.id)}` };
  const kind = str('kind');
  if (kind === 'script') return { error: `${id}: script-kind tools are never accepted from the network` };
  if (kind !== 'npm' && kind !== 'vscode' && kind !== 'manual') return { error: `${id}: bad kind ${JSON.stringify(kind)}` };
  const name = str('name');
  if (!name || name.length > 60 || /[\x00-\x1f]/.test(name)) return { error: `${id}: bad name` };
  const target = str('target');
  const targetOk = kind === 'npm' ? NPM_TARGET : kind === 'vscode' ? VSCODE_TARGET : URL;
  if (!target || !targetOk.test(target)) return { error: `${id}: bad ${kind} target ${JSON.stringify(target)}` };
  const bin = str('bin');
  if (bin !== undefined && !BIN.test(bin)) return { error: `${id}: bad bin` };
  const file = (k: string): string | null | undefined => {
    const v = r[k];
    if (v === undefined || v === null) return v as null | undefined;
    return typeof v === 'string' && RELATIVE_FILE.test(v) && !v.includes('..') ? v : undefined;
  };
  const mcpFile = file('mcpFile');
  if (mcpFile === undefined && r.mcpFile !== undefined) return { error: `${id}: bad mcpFile` };
  const globalMcpFile = file('globalMcpFile');
  if (globalMcpFile === undefined && r.globalMcpFile !== undefined) return { error: `${id}: bad globalMcpFile` };
  const note = str('note');
  if (note !== undefined && (note.length > 200 || /[\x00-\x1f]/.test(note))) return { error: `${id}: bad note` };
  const docs = str('docs');
  if (docs !== undefined && !URL.test(docs)) return { error: `${id}: bad docs url` };
  const expandsEnv = r.expandsEnv === true ? true : undefined;
  // updateCommand is a shell command: keep the builtin one if any, never the remote one.
  const builtin = TOOLS.find((x) => x.id === id);
  return {
    tool: {
      id,
      name,
      kind,
      target,
      ...(bin !== undefined ? { bin } : {}),
      mcpFile: mcpFile ?? null,
      ...(globalMcpFile !== undefined ? { globalMcpFile } : {}),
      ...(note !== undefined ? { note } : {}),
      ...(docs !== undefined ? { docs } : {}),
      ...(expandsEnv ? { expandsEnv } : {}),
      ...(builtin?.updateCommand ? { updateCommand: builtin.updateCommand } : {}),
    },
  };
}

/**
 * Merges a remote list over the builtin one: remote entries replace builtin
 * entries with the same id (except script-kind builtins, which stay as shipped),
 * new ids are appended, and builtin entries the remote does not mention are kept.
 */
export function mergeRegistry(remote: RemoteRegistry): { tools: AiTool[]; rejected: string[] } {
  const rejected: string[] = [];
  if (remote?.schemaVersion !== SCHEMA_VERSION || !Array.isArray(remote.tools)) {
    return { tools: TOOLS, rejected: [`schemaVersion ${remote?.schemaVersion} (want ${SCHEMA_VERSION})`] };
  }
  const byId = new Map(TOOLS.map((x) => [x.id, x]));
  for (const raw of remote.tools) {
    const v = validateRemoteTool(raw);
    if ('error' in v) {
      rejected.push(v.error);
      continue;
    }
    const current = byId.get(v.tool.id);
    if (current?.kind === 'script') continue; // the shipped installer command wins
    // mcpExtra and mcpShape decide what gets written into user config files, so
    // they only ever come from the build — and survive a remote replacement.
    const { mcpExtra, mcpShape } = current ?? {};
    byId.set(v.tool.id, { ...v.tool, ...(mcpExtra ? { mcpExtra } : {}), ...(mcpShape ? { mcpShape } : {}) });
  }
  return { tools: [...byId.values()], rejected };
}

function apply(tools: AiTool[]) {
  TOOLS.splice(0, TOOLS.length, ...tools);
}

/**
 * Loads the cached registry, refreshing from npm at most once a day. Never
 * throws and never blocks for more than the probe timeout; on any failure the
 * builtin list stays in force. RSTCLI_NO_REMOTE_REGISTRY=1 disables it.
 */
export async function refreshRegistry(now = Date.now(), timeoutMs = 4_000): Promise<void> {
  if (process.env.RSTCLI_NO_REMOTE_REGISTRY) return;
  let cache = readJson<Cache>(registryFile());
  const stale = !cache || now - Date.parse(cache.fetchedAt) > REFRESH_EVERY_MS;
  if (stale) {
    const remote = await net.viewField(REGISTRY_PACKAGE, 'rstcli', timeoutMs);
    const ok = Boolean(remote && typeof remote === 'object');
    const version = ok && typeof (remote as { version?: unknown }).version === 'string' ? (remote as { version: string }).version : null;
    // A miss is cached too, so an unpublished package costs one npm round trip a day, not one per command.
    // Keep the last good document when this fetch failed.
    cache = { fetchedAt: new Date(now).toISOString(), version: ok ? version : (cache?.version ?? null), remote: ok ? (remote as RemoteRegistry) : (cache?.remote ?? null) };
    try {
      mkdirSync(configDir(), { recursive: true });
      writeFileSync(registryFile(), JSON.stringify(cache, null, 2));
    } catch {
      /* cache is a convenience */
    }
  }
  if (cache?.remote) {
    // Validated on every load, not only when fetched: a hand-edited cache file is still input.
    const { tools, rejected } = mergeRegistry(cache.remote);
    registryStatus.rejected = rejected;
    apply(tools);
    registryStatus.source = 'remote';
    registryStatus.version = cache.version;
    registryStatus.fetchedAt = cache.fetchedAt;
  }
}

/** One line for doctor. */
export function describeRegistry(): string {
  if (registryStatus.source === 'builtin') return t`tool registry: builtin (${String(TOOLS.length)} tools)`;
  const label = `${REGISTRY_PACKAGE}${registryStatus.version ? `@${registryStatus.version}` : ''}`;
  return t`tool registry: ${label} fetched ${registryStatus.fetchedAt ?? ''} (${String(TOOLS.length)} tools)`;
}
