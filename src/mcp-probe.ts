import { spawn, type ChildProcess } from 'node:child_process';
import { pkg } from './version.js';

/** What `doctor` records after asking the local MCP server for its tool list. */
export interface McpProbeReport {
  result: 'ok' | 'failed' | 'skipped';
  /** Why a probe did not run, or why a run failed. Absent on success. */
  reason?: 'offline' | 'missing' | 'unknown' | 'no-auth' | 'no-npx' | 'timeout' | 'error';
  tools: string[];
  /** Scrubbed. Never contains the API key. */
  error?: string;
}

interface RpcError {
  message?: string;
}
interface Rpc {
  id?: number;
  result?: { tools?: { name?: unknown }[] };
  error?: RpcError;
}

export interface FrameState {
  buf: string;
}

/**
 * MCP stdio is either one JSON object per line, or LSP-style Content-Length
 * frames. Servers in the wild send both. Incomplete input stays in `state`.
 */
export function pushFrames(state: FrameState, chunk: string): Rpc[] {
  state.buf += chunk;
  const out: Rpc[] = [];
  while (state.buf.length) {
    if (/^content-length:/i.test(state.buf)) {
      const headerEnd = state.buf.indexOf('\r\n\r\n');
      if (headerEnd < 0) break;
      const match = /content-length:\s*(\d+)/i.exec(state.buf.slice(0, headerEnd));
      if (!match) {
        state.buf = state.buf.slice(headerEnd + 4);
        continue;
      }
      const start = headerEnd + 4;
      const len = Number(match[1]);
      if (state.buf.length < start + len) break;
      const body = state.buf.slice(start, start + len);
      state.buf = state.buf.slice(start + len);
      pushJson(out, body);
      continue;
    }
    const nl = state.buf.indexOf('\n');
    if (nl < 0) break;
    const line = state.buf.slice(0, nl).replace(/\r$/, '').trim();
    state.buf = state.buf.slice(nl + 1);
    if (line.startsWith('{')) pushJson(out, line);
  }
  return out;
}

function pushJson(out: Rpc[], body: string) {
  try {
    const msg = JSON.parse(body) as Rpc;
    if (msg && typeof msg === 'object') out.push(msg);
  } catch {
    // A log line that happens to start with `{` is not a reason to abort.
  }
}

export function scrub(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join('***');
  }
  return out;
}

export interface ProbeSpec {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  secrets?: string[];
}

// Backslash is allowed: Windows paths need it, and cmd.exe gives it no meaning.
const SAFE_ARG = /^[@A-Za-z0-9_.,:/\\-]+$/;

/**
 * Starts the server, speaks initialize + tools/list, then kills it.
 * The API key may be in `env` for the child; it is removed from every string
 * this function returns.
 */
export function probeMcpServer(spec: ProbeSpec): Promise<McpProbeReport> {
  const secrets = (spec.secrets ?? []).filter(Boolean);
  const unexpected = spec.args.find((arg) => !SAFE_ARG.test(arg));
  if (unexpected) {
    return Promise.resolve({ result: 'failed', reason: 'error', tools: [], error: 'refusing to launch with an unexpected argument' });
  }
  return new Promise((resolve) => {
    let settled = false;
    let child: ChildProcess;
    const finish = (report: McpProbeReport) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child?.kill('SIGKILL');
      if (report.error) report.error = scrub(report.error, secrets).slice(0, 300);
      report.tools = report.tools.map((name) => scrub(name, secrets));
      resolve(report);
    };
    const winShim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(spec.command);
    // A .cmd shim needs cmd.exe, which splits an unquoted command at spaces
    // (npx lives in C:\Program Files\nodejs by default). Quote it and pass one
    // string; the args were checked against SAFE_ARG above.
    const shimCommand = winShim ? `"${spec.command}" ${spec.args.join(' ')}` : null;
    if (shimCommand && /["%]/.test(spec.command)) {
      resolve({ result: 'failed', reason: 'error', tools: [], error: 'refusing to launch an unexpected command path' });
      return;
    }
    try {
      child = spawn(shimCommand ?? spec.command, shimCommand ? [] : spec.args, {
        shell: winShim,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: spec.env,
        windowsHide: true,
      });
    } catch (e) {
      resolve({ result: 'failed', reason: 'error', tools: [], error: scrub((e as Error).message, secrets) });
      return;
    }
    const timer = setTimeout(() => finish({ result: 'failed', reason: 'timeout', tools: [], error: 'timed out' }), spec.timeoutMs);
    let stderr = '';
    const state: FrameState = { buf: '' };
    const names = (msg: Rpc): string[] =>
      (msg.result?.tools ?? []).map((tool) => tool?.name).filter((name): name is string => typeof name === 'string');
    child.stdout?.on('data', (chunk: Buffer) => {
      for (const msg of pushFrames(state, String(chunk))) {
        if (msg.id === 1 && msg.error) {
          finish({ result: 'failed', reason: 'error', tools: [], error: msg.error.message || 'initialize failed' });
        } else if (msg.id === 1 && msg.result) {
          child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
          child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`);
        } else if (msg.id === 2 && msg.error) {
          finish({ result: 'failed', reason: 'error', tools: [], error: msg.error.message || 'tools/list failed' });
        } else if (msg.id === 2) {
          finish({ result: 'ok', tools: names(msg) });
        }
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += String(chunk);
      if (stderr.length > 4000) stderr = stderr.slice(-4000);
    });
    child.on('error', (e) => finish({ result: 'failed', reason: 'error', tools: [], error: e.message }));
    child.on('close', (code) => {
      finish({ result: 'failed', reason: 'error', tools: [], error: stderr.trim() || `exit ${code ?? 1}` });
    });
    child.stdin?.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'rstcli', version: pkg.version },
        },
      })}\n`,
    );
  });
}

/** Tests replace `probe`. Production calls the real handshake. */
export const mcpHooks = { probe: probeMcpServer };
