/**
 * Two languages, one lookup. Source strings are the keys, so English needs no
 * table and an untranslated string still prints — never a blank.
 *
 *   t`saved ${file}`      → key "saved {0}"
 *   t('aborted')          → key "aborted"
 *
 * Language: --lang (pre-scanned in index.ts) > RSTCLI_LANG > the OS locale.
 */
export type Lang = 'en' | 'zh';

function detect(): Lang {
  const env = (process.env.RSTCLI_LANG || process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || '').toLowerCase();
  if (env.startsWith('zh')) return 'zh';
  if (env.startsWith('en') || env === 'c' || env === 'posix') return 'en';
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase().startsWith('zh') ? 'zh' : 'en';
  } catch {
    return 'en';
  }
}

let current: Lang = detect();
export const lang = () => current;
export const setLang = (l: string) => {
  if (l !== 'en' && l !== 'zh') throw new Error(`unknown language: ${l} (valid: en, zh)`);
  current = l;
};

export function t(strings: TemplateStringsArray | string, ...values: unknown[]): string {
  const parts = typeof strings === 'string' ? [strings] : [...strings];
  const key = parts.map((s, i) => (i < parts.length - 1 ? `${s}{${i}}` : s)).join('');
  const template = (current === 'zh' && ZH[key]) || key;
  return template.replace(/\{(\d+)\}/g, (_, i) => String(values[Number(i)] ?? ''));
}

/** Simplified Chinese. Keys are the English source strings with {n} placeholders. */
export const ZH: Record<string, string> = {
  // ---- shared
  'aborted': '已取消',
  'Proceed?': '继续？',
  '\nplan:': '\n计划：',
  '\ndry run — nothing was changed': '\n试运行 — 未做任何更改',
  'nothing to do': '无事可做',
  'installed': '已安装',
  'updated': '已更新',
  'uninstalled': '已卸载',
  'skipped': '跳过',
  'failed': '失败',
  'manual': '需手动',
  '--json needs -y or --dry-run (it never prompts)': '--json 需搭配 -y 或 --dry-run（它从不提问）',
  'no TTY — {0}': '没有终端（TTY）— {0}',
  'unknown tool: {0}{1}\nvalid: {2}': '未知工具：{0}{1}\n可用：{2}',
  ' (did you mean {0}?)': '（是不是想输 {0}？）',
  'unknown scope: {0} (valid: global, project)': '未知 scope：{0}（可用：global、project）',
  'pass -y to confirm': '加 -y 跳过确认',
  'pass tool ids and -y': '传入工具 id 并加 -y',

  // ---- auth
  '--api-key-stdin needs a pipe: rstcli auth login --api-key-stdin < key.txt': '--api-key-stdin 需要管道输入：rstcli auth login --api-key-stdin < key.txt',
  'pass --api-base-url, --api-key-stdin (or $RST_API_KEY) and --project': '请传 --api-base-url、--api-key-stdin（或 $RST_API_KEY）和 --project',
  'RST API Base URL': 'RST API 地址',
  'must start with http:// or https://': '必须以 http:// 或 https:// 开头',
  'RST API Key': 'RST API Key',
  'Project': '项目',
  'API key is required': '必须提供 API Key',
  'API base URL must start with http:// or https://': 'API 地址必须以 http:// 或 https:// 开头',
  'the API rejected these credentials (HTTP {0})': 'API 拒绝了这组凭据（HTTP {0}）',
  'could not verify credentials: {0}': '无法校验凭据：{0}',
  '\nsaved {0}': '\n已保存 {0}',
  '  profile {0}  project {1}  key {2}': '  profile {0}  项目 {1}  key {2}',
  'not logged in — run `rstcli auth login`': '未登录 — 请运行 `rstcli auth login`',
  'file     {0}': '文件     {0}',
  'profile  {0}': 'profile  {0}',
  'url      {0}': '地址     {0}',
  'project  {0}': '项目     {0}',
  'key      {0}': 'key      {0}',
  'api      {0} — the key is accepted': 'api      {0} — Key 可用',
  'api      {0} — run `rstcli auth login` with a fresh key': 'api      {0} — 请用新 Key 重新 `rstcli auth login`',
  'api      {0} — {1}': 'api      {0} — {1}',
  'rejected (HTTP {0})': '被拒绝（HTTP {0}）',
  'unreachable': '无法连接',
  'no profiles — run `rstcli auth login --name <profile>`': '没有任何 profile — 请运行 `rstcli auth login --name <profile>`',
  'no credentials stored — run `rstcli auth login`': '没有保存的凭据 — 请运行 `rstcli auth login`',
  'pass a profile name: rstcli auth use <name>': '请指定 profile：rstcli auth use <name>',
  'Active profile': '当前 profile',
  'unknown profile: {0} (have: {1})': '未知 profile：{0}（已有：{1}）',
  'active profile is now {0}': '当前 profile 已切换为 {0}',
  'already logged out': '已经是登出状态',
  'unknown profile: {0}': '未知 profile：{0}',
  'profile "{0}"': 'profile "{0}"',
  'every profile in {0}': '{0} 中的全部 profile',
  'Delete {0}?': '删除 {0}？',
  'removed {0}': '已删除 {0}',
  'removed {0} old backup(s) of the credential file': '已清理 {0} 个旧版遗留的凭据备份',

  // ---- list
  '\nunknown = nothing to probe (desktop app, or no `code` CLI)   - = not applicable': '\nunknown = 无法探测（桌面应用，或没有 `code` 命令）   - = 不适用',
  'yes = in the file, no further approval   file = in the file, still needs approval in the tool':
    'yes = 已写入，无需再批准   file = 已写入，还要在工具里批准',
  'not on PATH: npm has the package but its bin is missing — run `rstcli doctor` for the fix':
    '不在 PATH：npm 里已有这个包，但可执行文件不在 PATH — 运行 `rstcli doctor` 查看修法',

  // ---- picker
  // key hints under every inquirer prompt
  space: '空格',
  navigate: '移动',
  select: '选择',
  all: '全选',
  invert: '反选',
  submit: '确认',
  'AI tools to install': '要安装的 AI 工具',
  'tools to update': '要升级的工具',
  'CLI tools (npm)': '命令行工具（npm）',
  'VS Code extensions': 'VS Code 扩展',
  'Vendor install script': '厂商安装脚本',
  'Desktop apps (manual download)': '桌面应用（手动下载）',
  'VS Code extension {0}': 'VS Code 扩展 {0}',
  'vendor script — {0}': '厂商脚本 — {0}',
  'download from {0}': '从 {0} 下载',
  'connects to RST via its MCP config': '通过其 MCP 配置接入 RST',
  'install only — own config format': '只安装 — 自有配置格式，不写入',
  ' (installed{0})': '（已安装{0}）',
  'RST capabilities to connect': '要接入的 RST 能力',
  'pass --capabilities <list>': '请传 --capabilities <list>',
  'unknown capability: {0} (valid: {1})': '未知能力：{0}（可用：{1}）',

  // ---- install
  '{0} is not an npm tool — a version cannot be pinned': '{0} 不是 npm 工具 — 无法指定版本',
  'manual download — {0}': '手动下载 — {0}',
  'already installed': '已安装',
  '      note: {0}': '      注意：{0}',
  // tool notes from src/tools.ts (shown through the line above)
  'needs Node 24.16+ or 26.1+ (the installer provides one); run `openclaw onboard` afterwards. On Windows the installer ignores npm min-release-age/before for this install':
    '需要 Node 24.16+ 或 26.1+（安装器会自带）；装完运行 `openclaw onboard`。Windows 上安装器会绕过本次安装的 npm min-release-age/before 设置',
  'run `hermes setup` afterwards; native Windows support is experimental — the vendor recommends WSL2':
    '装完运行 `hermes setup`；原生 Windows 支持仍属实验性，厂商推荐用 WSL2',
  '      connect -> {0}': '      接入 -> {0}',
  '      no {0} config this CLI can write — skipped': '      该工具没有本 CLI 能写的 {0} 配置 — 跳过',
  'wrote {0}{1}': '已写入 {0}{1}',
  ' (backup: {0})': '（备份：{0}）',
  '\nnot logged in — nothing was connected to RST. Run `rstcli auth login`, then re-run.': '\n未登录 — 没有接入 RST。请先 `rstcli auth login`，再运行一次。',
  '{0}: config skipped — the install did not succeed': '{0}：未写入配置 — 安装没有成功',
  '\nthe generated config reads the key from the environment. Load it in this shell with:': '\n生成的配置从环境变量读取 Key。在当前 shell 里加载：',
  '  claude-code  run `claude`, approve the "rst" server (shows as pending until then)': '  claude-code  运行 `claude`，批准 "rst" server（批准前显示为 pending）',
  '  gemini/qwen  trust this folder, otherwise the server stays disabled': '  gemini/qwen  信任当前目录，否则 server 保持禁用',
  '  codex        trust this project, otherwise the server stays disabled': '  codex        信任当前项目，否则 server 保持禁用',
  '\nthen approve the server inside each tool once:': '\n然后在每个工具里批准一次该 server：',
  '\ntip: config backups land next to the file — add "*.bak-*" to .gitignore': '\n提示：配置备份与原文件同目录 — 把 "*.bak-*" 加进 .gitignore',

  // ---- update
  'manual — download the current build from {0}': '需手动 — 从 {0} 下载最新版本',
  'not installed — use `rstcli install {0}`': '未安装 — 用 `rstcli install {0}`',
  'installed outside npm -g — cannot compare versions, skipped': '不是通过 npm -g 安装的 — 无法比较版本，跳过',
  '{0} — registry unreachable, skipped': '{0} — registry 无法访问，跳过',
  '{0} up to date': '{0} 已是最新',
  'marketplace': '扩展市场',
  'vendor script': '厂商脚本',
  '{0} → reinstall from {1}  {2}': '{0} → 从{1}重装  {2}',
  '\nnothing to update': '\n没有需要升级的',
  'now {0}': '当前 {0}',

  // ---- uninstall
  'name at least one tool: rstcli uninstall <tools...>': '至少指定一个工具：rstcli uninstall <tools...>',
  'remove by hand — {0}': '需手动删除 — {0}',
  '      drop "{0}" from {1}': '      从 {1} 删除 "{0}"',
  'updated {0}{1}': '已更新 {0}{1}',
  'these still need removing by hand': '这些需要手动删除',
  'these are still installed': '这些仍然在机器上',
  'once they are gone, drop them from the cache: rstcli forget {0}': '删掉之后再从缓存移除：rstcli forget {0}',

  // ---- disconnect / config checks
  'name at least one tool, or pass --all: rstcli disconnect <tools...>': '至少指定一个工具，或加 --all：rstcli disconnect <tools...>',
  'not connected': '未接入',
  'drop "{0}" from {1} file(s)': '从 {1} 个文件删除 "{0}"',
  '\nnothing to disconnect': '\n没有可断开的',
  'disconnected': '已断开',
  '{0}: config not written — {1}': '{0}：配置未写入 — {1}',
  '{0}: config not changed — {1}': '{0}：配置未改 — {1}',
  '{0} defines "{1}" in a form rstcli cannot edit — remove that entry, then re-run': '{0} 里的 "{1}" 写法 rstcli 无法编辑 — 删掉这一项后再运行',
  'defines "{0}" in a form rstcli cannot edit — leaving it alone': '"{0}" 的写法 rstcli 无法编辑 — 保持原样',
  '\nnothing was changed': '\n未做任何更改',
  '"{0}" entry was not written by rstcli — leaving it alone': '"{0}" 条目不是 rstcli 写的 — 不动它',
  'contains a literal API key — run `rstcli reconnect {0}` to restore the ${RST_API_KEY} placeholder': '含有明文 API Key — 运行 `rstcli reconnect {0}` 恢复为 ${RST_API_KEY} 占位符',
  'project is "{0}", active profile uses "{1}" — run `rstcli reconnect {2}`': '项目是 "{0}"，当前 profile 是 "{1}" — 运行 `rstcli reconnect {2}`',
  'API URL is {0}, active profile uses {1} — run `rstcli reconnect {2}`': 'API 地址是 {0}，当前 profile 是 {1} — 运行 `rstcli reconnect {2}`',
  'capabilities are {0}, last chosen were {1} — run `rstcli reconnect {2}`': '能力是 {0}，上次选的是 {1} — 运行 `rstcli reconnect {2}`',
  'not valid JSON{0} — the tool will ignore it, and rstcli will not overwrite it': '不是合法 JSON{0} — 工具会忽略它，rstcli 也不会覆盖它',
  '{0} is not valid JSON{1} — fix or move it, then re-run': '{0} 不是合法 JSON{1} — 修好或移走后再运行',
  ' (comments would be lost)': '（注释会被丢掉）',
  'not verified that {0} expands ${RST_API_KEY} — launch it from a shell where the key is loaded (eval "$(rstcli env)")':
    '未验证 {0} 是否会展开 ${RST_API_KEY} — 从已经加载 Key 的 shell 启动它（eval "$(rstcli env)"）',
  'config matches the active profile': '配置与当前 profile 一致',
  'configs': '配置',
  'drop the "rst" server from MCP configs; the tools stay installed': '从 MCP 配置里删掉 "rst" server；工具本身保留',
  'every tool that is connected': '所有已接入的工具',
  'global, project, or all': 'global、project 或 all',
  'remove the rst entry from both scopes, keep the tool': '从两个 scope 删掉 rst 条目，保留工具',
  'clean this folder only': '只清理当前目录',

  // ---- usability pass
  'name the tools to install, or pass --all': '指定要安装的工具，或加 --all',
  'name the tools to update, or pass --all': '指定要升级的工具，或加 --all',
  'not logged in — installing only. Run `rstcli auth login` first to also connect the tools to RST.': '未登录 — 只安装不接入。先 `rstcli auth login` 才能把工具接到 RST。',
  'no capabilities': '无能力',
  '      connect -> {0}  ({1})': '      接入 -> {0}  （{1}）',
  '{0} already up to date': '{0} 已是最新，未改动',
  '{0} connected': '{0} 已接入',
  '{0} already connected': '{0} 已是接入状态',
  '  active profile is now {0} (was {1})': '  当前 profile 已切换为 {0}（原为 {1}）',
  'could not reach {0} ({1}) — saving anyway; check the URL or VPN, or pass --no-verify': '连不上 {0}（{1}）— 仍已保存；检查地址或 VPN，或加 --no-verify 跳过校验',
  '\nno problems, {0} warning(s) above': '\n没有问题，上面有 {0} 条警告',
  'not on PATH': '不在 PATH',
  '{0}: npm has {1} but `{2}` is not on PATH — add npm\'s global bin dir (`npm prefix -g`/bin) to PATH': '{0}：npm 里有 {1} 但 `{2}` 不在 PATH — 把 npm 全局 bin 目录（`npm prefix -g`/bin）加进 PATH',

  // ---- P1..P6
  '{0} is not on the npm registry — nothing was connected. The RST MCP server has to be published (or the registry mirrored) first': '{0} 不在 npm registry 上 — 没有接入任何工具。需要先发布 RST MCP server（或镜像到内网 registry）',
  'could not confirm that {0} exists on the registry — connecting anyway': '无法确认 {0} 在 registry 上（离线？）— 仍然接入',
  '{0} is on the registry': '{0} 在 registry 上',
  '{0} answered: {1}': '{0} 已响应：{1}',
  '{0} answered, and advertised no tools': '{0} 已响应，但没有列出工具',
  '{0} did not answer — {1}': '{0} 没有响应 — {1}',
  'no response': '没有响应',
  '{0} is not on the npm registry — every generated config would start a server that does not exist': '{0} 不在 npm registry 上 — 生成的每份配置都会去启动一个不存在的 server',
  '{0}: registry not reachable, existence not checked': '{0}：registry 不可达，未检查是否存在',
  'name at least one tool, or pass --all: rstcli reconnect <tools...>': '至少指定一个工具，或加 --all：rstcli reconnect <tools...>',
  '\nnothing is connected — use `rstcli install` first': '\n没有任何已接入的工具 — 先 `rstcli install`',
  'rewrite for profile {0} — project {1}, {2}': '按 profile {0} 重写 — 项目 {1}，{2}',
  'already up to date': '已是最新，未改动',
  'reconnected': '已重连',
  '{0} connected tool(s) still point at the previous profile — run `rstcli reconnect --all`': '{0} 个已接入工具仍指向原 profile — 运行 `rstcli reconnect --all`',
  '{0} has no {1} config this CLI writes': '{0} 没有本 CLI 会写的 {1} 配置',
  'no backups of {0} — nothing to restore': '{0} 没有备份 — 无可恢复',
  'taken': '时间',
  'valid': '合法',
  'backup': '备份',
  'pass --latest, or --list to see the choices': '加 --latest，或 --list 查看可选备份',
  'pass --latest to restore, or --list to see the backups': '加 --latest 才会恢复，或用 --list 查看备份',
  'restore {0} from': '把 {0} 恢复到',
  'not valid JSON': '不是合法 JSON',
  '{0} is not valid JSON — pick another backup': '{0} 不是合法 JSON — 换一个备份',
  'overwrite {0} with the {1} backup?': '用 {1} 的备份覆盖 {0}？',
  'restored {0} from {1}{2}': '已从 {1} 恢复 {0}{2}',
  ' (previous content: {0})': '（原内容：{0}）',
  'this prints your API key — pipe it (eval "$(rstcli env)") or pass --show': '这会打印你的 API Key — 请用管道（eval "$(rstcli env)"）或加 --show',
  '--scope project in your home directory would write the global files — cd into a project, or use --scope global': '在家目录用 --scope project 写的就是 global 文件 — 请 cd 到项目目录，或用 --scope global',
  'rewrite connected configs for the active profile (after `auth use`)': '按当前 profile 重写已接入的配置（`auth use` 之后用）',
  'comma separated capabilities (default: last chosen)': '逗号分隔的能力（默认：上次选择）',
  'put a config back from one of its .bak-* copies': '从 .bak-* 备份恢复配置文件',
  'which config: global or project': '哪份配置：global 或 project',
  'show the backups and exit': '只列出备份',
  'take the newest backup without asking': '直接用最新的备份',
  'print shell exports for the active profile: eval "$(rstcli env)"': '打印当前 profile 的环境变量导出：eval "$(rstcli env)"',
  'sh (default on unix), pwsh (default on Windows), fish, cmd': 'sh（unix 默认）、pwsh（Windows 默认）、fish、cmd',
  'print even on a terminal (the key becomes visible)': '在终端上也打印（Key 会明文可见）',
  'after switching profiles, point every connected tool at it': '切换 profile 后，把所有已接入工具指向它',
  'see what a reconnect would rewrite': '看看 reconnect 会重写什么',
  'pick a backup interactively': '交互式选一个备份',
  'roll back to the newest backup, no questions': '直接回滚到最新备份',
  'load the key into this shell': '把 Key 载入当前 shell',
  'same for PowerShell': 'PowerShell 同理',

  // ---- registry refresh
  '{0} → {1}  {2}': '{0} → {1}  {2}',
  'vendor updater': '厂商自带更新器',

  // ---- remote registry
  'tool registry: builtin ({0} tools)': '工具注册表：内置（{0} 个工具）',
  'tool registry: {0} fetched {1} ({2} tools)': '工具注册表：{0}，拉取于 {1}（{2} 个工具）',
  'remote registry entry ignored — {0}': '远端注册表条目被忽略 — {0}',

  // ---- forget
  'nothing cached in {0}': '{0} 里没有缓存',
  'name at least one tool, or pass --all': '至少指定一个工具，或加 --all',
  '{0}: dropped from {1}': '{0}：已从 {1} 移除',
  '{0}: was not cached, nothing to drop': '{0}：本来就不在缓存里',
  '\nnothing was uninstalled — run `rstcli uninstall` for that': '\n没有卸载任何东西 — 卸载请用 `rstcli uninstall`',

  // ---- doctor
  'environment': '环境',
  'login': '登录',
  'tools': '工具',
  '{0} {1} (update check skipped)': '{0} {1}（已跳过更新检查）',
  '{0} {1} — {2} available: npm install -g {3}@latest': '{0} {1} — 可升级到 {2}：npm install -g {3}@latest',
  '{0} {1} (latest)': '{0} {1}（最新）',
  'node {0} (need >= {1})': 'node {0}（需要 >= {1}）',
  '{0} not found on PATH': 'PATH 里找不到 {0}',
  'no credentials at {0} — run `rstcli auth login` to connect tools': '{0} 没有凭据 — 接入工具前请运行 `rstcli auth login`',
  'RST_API_KEY in this shell does not match the saved key — reload it: eval "$(rstcli env)"': '当前 shell 的 RST_API_KEY 与已保存的 Key 不一致 — 重新载入：eval "$(rstcli env)"',
  '{0} connected tool(s) still have the previous project or API URL — run `rstcli reconnect --all`': '{0} 个已接入工具仍是之前的项目或 API 地址 — 运行 `rstcli reconnect --all`',
  'saved key changed — reload this shell: eval "$(rstcli env)"': '保存的 Key 已更换 — 在当前 shell 重新载入：eval "$(rstcli env)"',
  '{0}: installed, not connected': '{0}：已安装，未接入',
  'RST_API_KEY is exported': 'RST_API_KEY 已导出',
  'RST_API_KEY not exported — configs reference ${RST_API_KEY} at runtime': 'RST_API_KEY 未导出 — 配置在运行时引用 ${RST_API_KEY}',
  '{0}: no longer on this machine — dropped from {1}': '{0}：已不在机器上 — 从 {1} 移除',
  '{0}: cannot be probed on this machine — `rstcli forget {1}` if it is gone': '{0}：本机无法探测 — 若已删除请 `rstcli forget {1}`',
  'no known AI tool found on this machine — run `rstcli install`': '本机没有找到任何已知 AI 工具 — 请运行 `rstcli install`',
  '{0}: connected ({1})': '{0}：已接入（{1}）',
  '{0}: config written ({1}) — approve it in the tool before it will run': '{0}：配置已写入（{1}）— 在工具里批准后才会运行',
  '{0}: connected ({1}); config written ({2}) — approve it in the tool before it will run':
    '{0}：已接入（{1}）；配置已写入（{2}）— 在工具里批准后才会运行',
  '{0}: installed — MCP config format not written by this CLI': '{0}：已安装 — 其 MCP 配置格式本 CLI 不写入',
  '{0}: installed, not connected — run `rstcli install {1}`': '{0}：已安装，未接入 — 请运行 `rstcli install {1}`',
  '\n{0} problem(s) found': '\n发现 {0} 个问题',
  '\nall checks passed': '\n全部检查通过',

  // ---- self-update
  'could not reach the registry — check `npm config get proxy` and retry': '无法访问 registry — 检查 `npm config get proxy` 后重试',
  '{0} {1} is the latest': '{0} {1} 已是最新',
  'updated to {0} — restart rstcli to use it': '已升级到 {0} — 重新运行 rstcli 生效',
  'update failed — {0}': '升级失败 — {0}',
  'exit code {0}': '退出码 {0}',
  'update available: {0} → {1}  npm install -g {2}@latest': '有新版本：{0} → {1}  npm install -g {2}@latest',

  // ---- install.ts
  'no write access to the global npm prefix. Either re-run with sudo, or give npm a writable prefix: `npm config set prefix ~/.npm-global` and add ~/.npm-global/bin to PATH':
    '没有全局 npm 目录的写权限。用 sudo 重跑，或给 npm 一个可写目录：`npm config set prefix ~/.npm-global`，再把 ~/.npm-global/bin 加进 PATH',
  'package not found on the registry — check `npm config get registry` and any proxy rewriting it': 'registry 上找不到该包 — 检查 `npm config get registry` 以及是否有代理改写',
  'needs a newer Node than {0} — switch with nvm/volta/fnm, then retry': '需要比 {0} 更新的 Node — 用 nvm/volta/fnm 切换后重试',
  'could not reach the registry — check `npm config get proxy` / HTTPS_PROXY and retry': '无法访问 registry — 检查 `npm config get proxy` / HTTPS_PROXY 后重试',
  'install Node.js (it ships npm) — https://nodejs.org': '安装 Node.js（自带 npm）— https://nodejs.org',
  "install VS Code, then run \"Shell Command: Install 'code' command in PATH\" — https://code.visualstudio.com": '安装 VS Code，然后执行 "Shell Command: Install \'code\' command in PATH" — https://code.visualstudio.com',
  ' (full log: {0})': '（完整日志：{0}）',
  'exit code {0}: {1}': '退出码 {0}：{1}',
  'already installed — {0}': '已安装 — {0}',
  'extension {0}': '扩展 {0}',
  'on PATH ({0})': '在 PATH 上（{0}）',
  '{0} not found on PATH — {1}': 'PATH 里找不到 {0} — {1}',
  'dry run: {0}': '试运行：{0}',
  'remove manually — {0}': '需手动删除 — {0}',
  'not installed': '未安装',
  'probing global npm packages…': '正在探测全局 npm 包…',
  'probing VS Code extensions…': '正在探测 VS Code 扩展…',

  // ---- index.ts (commander)
  'RST AI tooling quick installer': 'RST AI 工具一键安装器',
  'plain output (also honours NO_COLOR / FORCE_COLOR)': '不带颜色（同时遵守 NO_COLOR / FORCE_COLOR）',
  'output language: en or zh (default: follows the system locale)': '输出语言：en 或 zh（默认跟随系统）',
  'install AI coding tools and connect them to RST (accepts tool@version for npm tools)': '安装 AI 编码工具并接入 RST（npm 工具可写 tool@version 指定版本）',
  'select every known tool': '选中全部已知工具',
  'comma separated RST capabilities to connect': '要接入的 RST 能力，逗号分隔',
  'write MCP config for the whole machine or this project only': 'MCP 配置写整机（global）还是只写当前项目（project）',
  'reinstall even when already on PATH': '已在 PATH 上也重新安装',
  'print what would run, change nothing': '只打印将执行的命令，不做更改',
  'install only, write no RST config': '只安装，不写 RST 配置',
  'show full installer output': '显示安装器完整输出',
  'show full uninstaller output': '显示卸载器完整输出',
  'skip prompts and confirmation': '跳过全部交互与确认',
  'skip prompts': '跳过交互',
  'skip confirmation': '跳过确认',
  'machine readable output (needs -y or --dry-run)': '机器可读输出（需搭配 -y 或 --dry-run）',
  'machine readable output': '机器可读输出',
  'machine readable output (key masked)': '机器可读输出（Key 掩码）',
  'upgrade installed tools that are behind the registry': '把落后于 registry 的已装工具升级到最新',
  'update everything already installed': '升级全部已安装的工具',
  'remove tools installed through this CLI': '卸载通过本 CLI 安装的工具',
  'also drop the "rst" server from their MCP config': '同时从其 MCP 配置里删掉 "rst" server',
  'drop tools from the install cache without uninstalling them': '只从安装缓存里删掉条目，不卸载任何东西',
  'clear the whole cache': '清空整个缓存',
  'installed / connected status of every known tool': '每个已知工具的安装与接入状态',
  'check environment and installed tools': '检查运行环境、凭据与已装工具',
  'skip the update check': '跳过更新检查',
  'upgrade rstcli itself to the latest release on npm': '把 rstcli 自己升级到 npm 最新版',
  'only say whether a newer release exists': '只报告是否有新版本',
  'RST credentials, used when connecting tools': 'RST 凭据，接入工具时使用',
  'save RST API credentials': '保存 RST API 凭据',
  'lands in shell history and `ps` — prefer --api-key-stdin or $RST_API_KEY': '会留在 shell 历史和 `ps` 里 — 优先用 --api-key-stdin 或 $RST_API_KEY',
  'read the key from stdin: rstcli auth login --api-key-stdin < key.txt': '从标准输入读取 Key：rstcli auth login --api-key-stdin < key.txt',
  'store under a named profile (default: the active one)': '保存到指定 profile（默认：当前生效的）',
  'skip the credential check against the API': '跳过向 API 校验凭据',
  'show the active credentials': '查看当前生效的凭据',
  'also ask the API whether the key is still accepted': '同时向 API 确认 Key 是否仍有效',
  'list stored profiles': '列出所有 profile',
  'switch the active profile': '切换当前 profile',
  'remove stored credentials': '删除保存的凭据',
  'remove one profile instead of the active one': '删除指定 profile 而非当前的',
  'remove every profile': '删除全部 profile',
  'output the version number': '输出版本号',
  'display help for command': '显示命令帮助',
  // help examples
  'save RST credentials': '保存 RST 凭据',
  'pick tools, connect them to RST': '选择工具并接入 RST',
  'what is installed and connected': '看看装了什么、接了什么',
  'check the environment': '检查环境',
  'pick tools and capabilities interactively': '交互式选择工具与能力',
  'install two tools, connect with cached capabilities': '安装两个工具，用上次的能力接入',
  'pin a version, write config into this folder': '指定版本，配置写到当前目录',
  'preview every command without running any': '预览全部命令，不执行',
  'CI: everything, no prompts, JSON result': 'CI：全装、不提问、JSON 结果',
  'see which tools are behind the registry': '看看哪些工具落后于 registry',
  'upgrade two tools': '升级两个工具',
  'remove the tool and its "rst" MCP entry': '卸载工具并删掉它的 "rst" MCP 条目',
  'preview only': '只预览',
  'the app was removed by hand; stop listing it': '应用已手动删除，不要再列出',
  'start the cache over': '清空缓存重来',
  'full check, including whether a newer rstcli exists': '完整检查，含 rstcli 是否有新版',
  'same, without touching the network': '同上，但不联网',
  'for scripts; exit code 1 when something is wrong': '给脚本用；有问题时退出码 1',
  'interactive': '交互式',
  'Examples:': '示例：',
  'Docs: {0}': '文档：{0}',
  // commander framework text (patched in index.ts)
  'Usage:': '用法：',
  'Arguments:': '参数：',
  'Options:': '选项：',
  'Commands:': '命令：',
  '(default: {0})': '（默认：{0}）',
  "error: unknown command '{0}'": '错误：未知命令 \'{0}\'',
  "error: unknown option '{0}'": '错误：未知选项 \'{0}\'',
  "error: missing required argument '{0}'": '错误：缺少必需参数 \'{0}\'',
  "error: option '{0}' argument missing": '错误：选项 \'{0}\' 缺少参数',
  '(Did you mean {0}?)': '（是不是想输 {0}？）',
  'error: {0}': '错误：{0}',
};
