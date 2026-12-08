import { join } from 'node:path';

/**
 * How a tool gets onto the machine.
 * - npm:    global npm package exposing a CLI binary
 * - vscode: VS Code extension, installed through the `code` CLI
 * - script: vendor's official install script, run per platform
 * - manual: desktop app with no scriptable installer — we only print the URL
 */
export type InstallKind = 'npm' | 'vscode' | 'script' | 'manual';

export interface AiTool {
  id: string;
  name: string;
  kind: InstallKind;
  /** npm package name, VS Code extension id, or docs/download page for `script` and `manual`. */
  target: string;
  /** Required for `script`: the vendor's own install command, per platform. */
  script?: { posix: string; win32: string };
  /** Shown before a `script` install runs — platform caveats worth knowing first. */
  note?: string;
  /** Executable to look for on PATH; absent for non-CLI tools. */
  bin?: string;
  /**
   * Project-relative config file: the `mcpServers` JSON shape, or Codex's
   * `[mcp_servers.*]` tables when it ends in `.toml`. null when the tool
   * stores MCP config somewhere this CLI does not write.
   */
  mcpFile: string | null;
  /**
   * Home-relative equivalent of `mcpFile` — one config for every project.
   * Only set where the vendor documents a real user-level path; null means
   * "we do not know where it lives", never "guess".
   */
  globalMcpFile?: string | null;
  /**
   * Whether the tool expands `${VAR}` inside an MCP server's `env` block —
   * the generated config relies on it for the API key. true = documented by
   * the vendor; undefined = not verified, doctor warns.
   */
  expandsEnv?: boolean;
  /**
   * The vendor's own updater, when it has one (`claude update`). `rstcli update`
   * calls this instead of re-running the installer, so a native install is
   * never replaced by an npm one.
   */
  updateCommand?: string;
  /**
   * Fields this tool's schema requires on top of command/args/env (Copilot's
   * `tools`). Built-in only: like `script`, the network never supplies it.
   */
  mcpExtra?: Record<string, unknown>;
  /** opencode stores servers under `mcp` in its own shape, not `mcpServers`. Built-in only. */
  mcpShape?: 'opencode';
  /** Where the install method was last checked against — for the drift check. */
  docs?: string;
}

export const TOOLS: AiTool[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    kind: 'script',
    target: 'https://docs.anthropic.com/en/docs/claude-code/setup',
    // Native installer is the documented path; `npm i -g @anthropic-ai/claude-code`
    // is now an "advanced" option and its engines field demands Node 22.
    script: {
      posix: 'curl -fsSL https://claude.ai/install.sh | bash',
      win32: 'powershell -NoProfile -Command "irm https://claude.ai/install.ps1 | iex"',
    },
    updateCommand: 'claude update',
    docs: 'https://docs.anthropic.com/en/docs/claude-code/setup',
    bin: 'claude',
    mcpFile: '.mcp.json',
    globalMcpFile: '.claude.json',
    expandsEnv: true,
  },
  {
    id: 'codex',
    docs: 'https://github.com/openai/codex#readme',
    name: 'OpenAI Codex CLI',
    kind: 'npm',
    target: '@openai/codex',
    bin: 'codex',
    // TOML; project file is only read in projects Codex trusts. The key is
    // forwarded with `env_vars`, which https://developers.openai.com/codex/mcp documents.
    mcpFile: join('.codex', 'config.toml'),
    globalMcpFile: join('.codex', 'config.toml'),
    expandsEnv: true,
  },
  {
    id: 'gemini',
    docs: 'https://github.com/google-gemini/gemini-cli#readme',
    name: 'Gemini CLI',
    kind: 'npm',
    target: '@google/gemini-cli',
    bin: 'gemini',
    mcpFile: join('.gemini', 'settings.json'),
    globalMcpFile: join('.gemini', 'settings.json'),
    expandsEnv: true,
  },
  {
    id: 'qwen',
    docs: 'https://github.com/QwenLM/qwen-code#readme',
    name: 'Qwen Code',
    kind: 'npm',
    target: '@qwen-code/qwen-code',
    bin: 'qwen',
    mcpFile: join('.qwen', 'settings.json'),
    globalMcpFile: join('.qwen', 'settings.json'),
    expandsEnv: true,
  },
  {
    id: 'opencode',
    docs: 'https://opencode.ai/docs/',
    name: 'opencode',
    kind: 'npm',
    target: 'opencode-ai',
    bin: 'opencode',
    // Own `mcp` schema (https://opencode.ai/docs/mcp-servers/). The global
    // directory is $XDG_CONFIG_HOME/opencode, ~/.config/opencode on every OS.
    mcpFile: 'opencode.json',
    globalMcpFile: join('.config', 'opencode', 'opencode.json'),
    mcpShape: 'opencode',
    expandsEnv: true,
  },
  {
    id: 'openclaw',
    name: 'OpenClaw',
    kind: 'script',
    target: 'https://docs.openclaw.ai/install',
    // The installer provisions a supported Node (24.16+ / 26.1+) itself; the npm
    // route additionally needs `--allow-scripts=openclaw` on npm >= 11.16.
    // --no-onboard: otherwise the script ends in `exec openclaw onboard`, an
    // interactive wizard that holds the rest of the rstcli run hostage. `iex`
    // cannot take parameters, hence the scriptblock form the vendor documents.
    script: {
      posix: 'curl -fsSL https://openclaw.ai/install.sh | bash -s -- --no-onboard',
      win32: 'powershell -NoProfile -Command "& ([scriptblock]::Create((irm https://openclaw.ai/install.ps1))) -NoOnboard"',
    },
    docs: 'https://www.npmjs.com/package/openclaw',
    bin: 'openclaw',
    mcpFile: null, // gateway config has its own schema
    // Reviewed 2026-10-08: on Windows the installer bypasses npm min-release-age/before for its own install.
    note: 'needs Node 24.16+ or 26.1+ (the installer provides one); run `openclaw onboard` afterwards. On Windows the installer ignores npm min-release-age/before for this install',
  },
  {
    id: 'hermes',
    name: 'Hermes Agent',
    kind: 'script',
    docs: 'https://hermes-agent.nousresearch.com/docs/',
    target: 'https://hermes-agent.nousresearch.com/docs/',
    bin: 'hermes',
    // ~/.hermes/config.yaml is the whole agent config, and its `env` block is
    // not documented to expand ${VAR}. `hermes mcp add` also prompts. Leave it.
    mcpFile: null,
    // Official channel is a vendor install script; the npm package of the same
    // name is a third-party bridge and is deliberately not used here.
    // --non-interactive skips the setup/gateway prompts and, on Linux, the
    // installer caching a sudo ticket that code from the repo's main branch
    // could then use silently (reviewed 2026-10-08).
    script: {
      posix: 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash -s -- --non-interactive',
      win32: 'powershell -NoProfile -Command "& ([scriptblock]::Create((irm https://hermes-agent.nousresearch.com/install.ps1))) -NonInteractive"',
    },
    note: 'run `hermes setup` afterwards; native Windows support is experimental — the vendor recommends WSL2',
  },
  {
    id: 'cline',
    name: 'Cline (VS Code)',
    kind: 'vscode',
    target: 'saoudrizwan.claude-dev',
    // Reads a global, OS-specific cline_mcp_settings.json, not a project file.
    mcpFile: null,
  },
  // Roo Code was dropped 2026-11: repo archived 2026-05, extension unpublished
  // from the marketplace 2026-11-01. A cached `roo-code` entry is pruned by doctor.
  {
    id: 'cline-cli',
    name: 'Cline CLI',
    kind: 'npm',
    // `@cline/cli` (bin `clite`) stopped at 0.0.13 in 2026-05; the README now says `npm i -g cline`.
    target: 'cline',
    docs: 'https://github.com/cline/cline#readme',
    bin: 'cline',
    // The CLI keeps its own file (https://docs.cline.bot/mcp/configuring-mcp-servers);
    // the VS Code extension's lives in OS-specific IDE storage.
    mcpFile: null,
    globalMcpFile: join('.cline', 'data', 'settings', 'cline_mcp_settings.json'),
  },
  {
    id: 'copilot',
    docs: 'https://github.com/github/copilot-cli#readme',
    name: 'GitHub Copilot CLI',
    kind: 'npm',
    target: '@github/copilot',
    bin: 'copilot',
    // Global only. Copilot's project scope reads .mcp.json — Claude Code's file —
    // so it already sees that entry; two tools writing one file would fight.
    // `tools` is required for local servers; `env` expands ${VAR}
    // (https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference).
    mcpFile: null,
    globalMcpFile: join('.copilot', 'mcp-config.json'),
    expandsEnv: true,
    mcpExtra: { tools: ['*'] },
  },
  {
    id: 'forge',
    name: 'ForgeCode',
    // The documented `curl -fsSL https://forgecode.dev/cli | sh` has answered 404
    // since 2026-10 (the whole docs site too). The npm package ships prebuilt
    // binaries for every platform, Windows included; it lags GitHub releases
    // (2.13.21 vs v2.14.0 on 2026-11-06). Back to the script once the URL works.
    kind: 'npm',
    target: '@antinomyhq/forge',
    docs: 'https://github.com/antinomyhq/forge#readme',
    bin: 'forge',
    // Project `.mcp.json` is Claude Code's file; writing both would clobber one.
    // Global path is the one the Forge README documents (checked 2026-12).
    // ${VAR} expansion in that file is not documented — doctor warns.
    mcpFile: null,
    globalMcpFile: join('forge', '.mcp.json'),
  },
  {
    id: 'cursor',
    name: 'Cursor',
    kind: 'manual',
    target: 'https://cursor.com/download',
    mcpFile: join('.cursor', 'mcp.json'),
    globalMcpFile: join('.cursor', 'mcp.json'),
    // expandsEnv: unverified — Cursor's docs do not say whether ${VAR} in `env` is expanded.
  },
];

export const findTool = (id: string) => TOOLS.find((t) => t.id === id) ?? null;
export const unknownIds = (ids: string[]) => ids.filter((id) => !findTool(id));

/** `target` may carry a dist-tag (`openclaw@latest`); the bare name is what npm reports. */
export function npmName(tool: AiTool): string {
  const at = tool.target.lastIndexOf('@');
  return at > 0 ? tool.target.slice(0, at) : tool.target;
}

/** RST capabilities exposed to whichever tool gets configured. */
export const CAPABILITIES = [
  { value: 'rst-search', name: 'RST Search' },
  { value: 'rst-memory', name: 'RST Memory' },
  { value: 'rst-dataset', name: 'RST Dataset' },
  { value: 'rst-appdev', name: 'RST AppDev' },
];

export const CAPABILITY_IDS = CAPABILITIES.map((c) => c.value);
export const unknownCapabilities = (ids: string[]) => ids.filter((id) => !CAPABILITY_IDS.includes(id));
