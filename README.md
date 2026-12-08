<p align="center">
  <img src=".github/assets/product-mark.svg" width="96" height="96" alt="rstcli">
</p>

<h1 align="center">rstcli</h1>

<p align="center">
  <b>一条命令装好主流 AI 编码工具，并把它们接入 RST 平台。</b><br>
  Claude Code、Codex、Gemini CLI、Qwen Code、Cursor 等 12 个工具，安装、接入、升级、排错都在一个命令里。
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@reallysec/ai-cli"><img src="https://img.shields.io/npm/v/@reallysec/ai-cli" alt="npm"></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/node/v/@reallysec/ai-cli" alt="node"></a>
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> · <a href="#支持的工具">支持的工具</a> · <a href="#命令">命令</a> · <a href="#排错">排错</a> · <a href="docs/DEVELOPMENT.md">开发与发布</a>
</p>

```bash
npm install -g @reallysec/ai-cli
rstcli install
```

<p align="center">
  <img src=".github/assets/install.gif" width="820" alt="rstcli install：分组选择工具、选择 RST 能力、确认计划">
</p>

> [!IMPORTANT]
> RST 的 MCP server（`@rst/mcp-server`）尚未发布。在它上线前，`rstcli install` 只安装工具，**不会**写入 RST 配置——写一份启动必然失败的配置比不写更糟。安装、升级、卸载等功能不受影响。

## 为什么用 rstcli

每个 AI 编码工具的安装方式都不一样（npm、厂商脚本、VS Code 扩展、桌面应用），MCP 配置的位置和格式也各不相同（`.mcp.json`、`settings.json`、`config.toml`……）。手动给每个工具接入 RST，要查文档、复制粘贴，还容易把 API Key 明文写进会提交到仓库的配置里。

rstcli 把这些收成一个流程：

- **一处安装 12 个工具**：Claude Code、Codex、Gemini CLI、Qwen Code、Cursor 等，各自走官方推荐的安装方式。
- **一处接入 RST**：自动写入每个工具的 MCP 配置，只增删自己那一条，其余内容原样保留。
- **Key 不落盘**：配置里只写 `${RST_API_KEY}` 占位符，Key 从环境变量读取。
- **改错了能撤销**：写入前先备份，`disconnect` 一键移除，`restore` 从备份恢复。
- **出问题能查**：`doctor` 检查运行环境、凭据和每份配置。
- **跨平台**：macOS、Linux、Windows，中英文输出。

## 支持的工具

| id | 工具 | 安装方式 | 接入 RST：整机（global） | 接入 RST：当前项目（project） |
| --- | --- | --- | --- | --- |
| `claude-code` | Claude Code | 官方安装脚本；升级走 `claude update` | `~/.claude.json` | `.mcp.json` |
| `codex` | OpenAI Codex CLI | npm `@openai/codex` | `~/.codex/config.toml` | `.codex/config.toml`¹ |
| `gemini` | Gemini CLI | npm `@google/gemini-cli` | `~/.gemini/settings.json` | `.gemini/settings.json` |
| `qwen` | Qwen Code | npm `@qwen-code/qwen-code` | `~/.qwen/settings.json` | `.qwen/settings.json` |
| `opencode` | opencode | npm `opencode-ai` | `~/.config/opencode/opencode.json` | `opencode.json`² |
| `cursor` | Cursor | 手动下载 | `~/.cursor/mcp.json` | `.cursor/mcp.json` |
| `copilot` | GitHub Copilot CLI | npm `@github/copilot` | `~/.copilot/mcp-config.json` | —³ |
| `cline-cli` | Cline CLI | npm `cline` | `~/.cline/data/settings/cline_mcp_settings.json` | — |
| `openclaw` | OpenClaw | 官方安装脚本 | — | — |
| `hermes` | Hermes Agent | 官方安装脚本 | — | — |
| `forge` | ForgeCode | npm `@antinomyhq/forge` | `~/forge/.mcp.json` | —⁴ |
| `cline` | Cline | VS Code 扩展 | — | — |

¹ Codex 只在受信任的项目里读取项目级配置。
² opencode 的配置可以带注释（JSONC）。已有文件里有注释时，rstcli 会拒绝改写，以免把注释弄丢。
³ Copilot CLI 会读取当前项目的 `.mcp.json`，也就是 Claude Code 的项目配置，两个工具写同一个文件会互相覆盖，所以 rstcli 只给 Copilot 写整机配置。对 Claude Code 用 `--scope project` 接入后，Copilot 在这个项目里也会读到那条 `rst` 配置。不过那条配置不带 Copilot 字段表里标为必填的 `tools` 字段（官方的项目级示例里同样没有），能否生效未实测。
⁴ Forge 的项目配置也是 `.mcp.json`，和 Claude Code 同一个文件，所以只写整机的 `~/forge/.mcp.json`。厂商文档没有说明它会不会展开 `${RST_API_KEY}`，`doctor` 会提示从已经加载 Key 的 shell 启动。

`—` 表示该工具用自有格式或 IDE 内部存储保存配置，rstcli 只负责安装，不猜测配置位置。

Roo Code 已于 2026-11 移出支持列表：它的仓库已归档，扩展也已从 VS Code 插件市场下架。

## 快速开始

需要 Node.js 18.17 或更高版本。安装 VS Code 扩展还需要 `code` 命令在 PATH 上。

**1. 安装 rstcli**

```bash
npm install -g @reallysec/ai-cli
```

**2. 登录 RST**

```bash
rstcli auth login
```

按提示填写 API Base URL、API Key 和 Project。凭据保存在 `~/.rstcli/auth.json`：macOS / Linux 上权限为 0600；Windows 上不额外设权限，依靠用户目录本身的访问控制。

**3. 安装工具并接入**

```bash
rstcli install                    # 交互式勾选工具和 RST 能力
rstcli install claude-code gemini # 或直接指定
```

执行前会先列出计划（要运行的命令、要写的配置文件），确认后才动手。装好后用 `rstcli list` 查看各工具的安装和接入状态：

<p align="center">
  <img src=".github/assets/list.png" width="820" alt="rstcli list：每个工具的安装状态、版本，以及整机和当前项目是否已接入 RST">
</p>

**4. 导出 API Key**

配置里只有占位符，工具启动时从环境变量读取 Key：

```bash
eval "$(rstcli env)"                        # bash / zsh
rstcli env | Out-String | Invoke-Expression # PowerShell
```

想长期生效，把 `RST_API_KEY` 加进 shell 配置文件或系统环境变量。

**5. 在工具里批准 RST server**

MCP 配置写入后，各工具首次使用时还需要批准一次：

- **Claude Code**：运行 `claude`，批准 `rst` server（批准前显示为 pending）。
- **Gemini / Qwen**：使用 project 配置时，需要信任当前目录，否则 server 保持禁用。
- **Codex**：使用 project 配置时，需要信任当前项目。

## 常见用法

```bash
# 只对当前项目生效（配置写进当前目录，可以提交到仓库）
rstcli install claude-code --scope project

# 只接入部分 RST 能力
rstcli install claude-code --capabilities rst-search,rst-memory

# 只安装，不写 RST 配置
rstcli install --all --no-connect

# 先看会执行什么，不做任何改动
rstcli install --all --dry-run

# 升级所有已装工具（已是最新的会跳过）
rstcli update --all

# 卸载工具，并删掉它的 RST 配置
rstcli uninstall gemini --purge-config

# 保留工具，只断开 RST
rstcli disconnect gemini

# 切换账号后，按新凭据重写所有已接入的配置
rstcli auth use staging
rstcli reconnect --all

# 配置改坏了，从备份恢复
rstcli restore claude-code --list
rstcli restore claude-code --latest

# 检查一切是否正常
rstcli doctor
```

## 命令

**安装与升级**

| 命令 | 说明 |
| --- | --- |
| `rstcli install [tools...]` | 安装工具；已登录时同时接入 RST。可以指定版本，如 `gemini@0.50.1` |
| `rstcli update [tools...]` | 升级已安装且版本落后的工具。npm 工具按 registry 版本比较；VS Code 扩展直接重装到最新；脚本类重跑厂商安装器（有自带更新命令的，如 `claude update`，优先用它） |
| `rstcli uninstall <tools...>` | 卸载工具；加 `--purge-config` 同时删掉 RST 配置。脚本类和手动下载的工具只提示怎么手动删除 |
| `rstcli self-update` | 把 rstcli 自己升级到最新版 |

**接入 RST**

| 命令 | 说明 |
| --- | --- |
| `rstcli disconnect [tools...]` | 从 MCP 配置里删掉 `rst` 这一条，工具保留 |
| `rstcli reconnect [tools...]` | 按当前凭据重写已接入的配置 |
| `rstcli restore <tool>` | 从备份恢复某个工具的配置 |
| `rstcli env` | 输出导出环境变量的命令，用法见「快速开始」第 4 步。直接在终端运行会拒绝（Key 会显示在屏幕上），确实要看加 `--show` |

**凭据**

| 命令 | 说明 |
| --- | --- |
| `rstcli auth login` | 保存 API Base URL、Key、Project |
| `rstcli auth status [--check]` | 查看当前凭据（Key 掩码显示）；`--check` 向 API 确认 Key 是否仍有效 |
| `rstcli auth list` | 列出所有凭据 profile |
| `rstcli auth use [name]` | 切换当前 profile |
| `rstcli auth logout` | 删除凭据 |

**查看与诊断**

| 命令 | 说明 |
| --- | --- |
| `rstcli list` | 各工具的安装与接入状态 |
| `rstcli doctor` | 检查运行环境、凭据、已装工具和每份配置 |
| `rstcli forget [tools...]` | 只从本地缓存删掉记录，不卸载任何东西 |

别名：`i` = install，`up` = update，`rm` = uninstall，`ls` = list。每个命令的 `--help` 末尾都有示例。

### install 选项

| 选项 | 说明 |
| --- | --- |
| `--scope global\|project` | 配置写到哪里：`global` 整机一套（默认），`project` 只写当前目录 |
| `--capabilities <list>` | 要接入的 RST 能力，逗号分隔 |
| `--all` | 选中全部工具 |
| `--no-connect` | 只安装，不写 RST 配置 |
| `--dry-run` | 只打印计划，不做任何改动 |
| `--force` | 已安装也重新安装 |
| `-y, --yes` | 跳过所有确认；能力沿用上次的选择，第一次运行则接入全部能力 |
| `-v, --verbose` | 显示安装器的完整输出 |
| `--json` | 机器可读输出，需搭配 `-y` 或 `--dry-run` |

RST 能力默认有 `rst-search`、`rst-memory`、`rst-dataset`、`rst-appdev`。登录后会从服务端拉取最新列表。

## 配置与安全

### 写入的配置

大多数工具使用 `mcpServers` JSON 格式，rstcli 只增删其中的 `rst` 一条：

```json
{
  "mcpServers": {
    "rst": {
      "command": "npx",
      "args": ["-y", "@rst/mcp-server", "--tools", "rst-search,rst-memory"],
      "env": {
        "RST_API_BASE_URL": "https://api.rst.example.com",
        "RST_API_KEY": "${RST_API_KEY}",
        "RST_PROJECT": "account-all-resources"
      }
    }
  }
}
```

Codex 使用 TOML，rstcli 只增删自己的两张表，文件里其余内容（包括注释）原样保留。Codex 不展开 `${VAR}`，所以用它的 `env_vars` 从启动环境转发 Key：

```toml
[mcp_servers.rst]
command = "npx"
args = ["-y","@rst/mcp-server","--tools","rst-search"]
env_vars = ["RST_API_KEY"]

[mcp_servers.rst.env]
RST_API_BASE_URL = "https://api.rst.example.com"
RST_PROJECT = "account-all-resources"
```

opencode 把服务器放在 `mcp` 下，命令和参数合成一个数组，Key 用它自己的 `{env:...}` 语法引用：

```json
{
  "mcp": {
    "rst": {
      "type": "local",
      "command": ["npx", "-y", "@rst/mcp-server", "--tools", "rst-search"],
      "environment": {
        "RST_API_BASE_URL": "https://api.rst.example.com",
        "RST_API_KEY": "{env:RST_API_KEY}",
        "RST_PROJECT": "account-all-resources"
      },
      "enabled": true
    }
  }
}
```

Copilot CLI 的格式和上面的 JSON 相同，只多一个必填的 `"tools": ["*"]`。

### 安全设计

- **API Key 永不写进配置文件**，`--json` 输出也永不包含 Key。project 配置通常会提交到仓库，所以这一点没有例外。
- **写入前先备份**：已有文件备份为 `<文件名>.bak-<时间戳>`，只保留最近 3 份。用 `--scope project` 时，建议把 `*.bak-*` 加进 `.gitignore`。
- **不覆盖坏掉的配置**：已有文件不是合法 JSON，或者 TOML 里的 `rst` 是别的写法，rstcli 会拒绝改写并告诉你原因。
- **凭据文件不备份**：备份等于多一份明文 Key，`auth logout` 之后还会留在磁盘上。
- **厂商脚本先给你看**：走官方安装脚本的工具（`curl | bash` 或 PowerShell），执行前会完整打印命令并要求确认。会弹交互向导的脚本（OpenClaw、Hermes）用非交互参数运行，装完提示你自己执行 `openclaw onboard` / `hermes setup`。
- **远端注册表不接受 shell 命令**：rstcli 每天从 npm 拉一次工具注册表（`@reallysec/ai-cli-registry`），这样厂商改包名时不用等 rstcli 发版。注册表里的每个字段都按白名单校验，安装脚本和更新命令只能随 rstcli 发版更新。设置 `RSTCLI_NO_REMOTE_REGISTRY=1` 可以完全关闭。

### 多套凭据

```bash
rstcli auth login --name prod    --api-base-url https://api.rst.example.com     --project prod
rstcli auth login --name staging --api-base-url https://staging.rst.example.com --project staging
rstcli auth use staging
```

`--api-key <key>` 会留在 shell 历史和进程列表里。在脚本里请改用 `--api-key-stdin`，或者设置 `RST_API_KEY` 环境变量：

```bash
printf '%s' "$KEY" | rstcli auth login --api-key-stdin --api-base-url https://api.rst.example.com --project prod
```

`auth login` 默认会向 API 校验一次凭据：被明确拒绝时报错；网络不通时只提示，不阻塞。加 `--no-verify` 跳过校验。

## 排错

先跑 `rstcli doctor`。它检查运行环境、凭据、已装工具，并逐份检查已写入的 RST 配置：

<p align="center">
  <img src=".github/assets/doctor.png" width="820" alt="rstcli doctor：环境、登录、工具、配置四组检查结果">
</p>

| 结果 | 含义 | 怎么修 |
| --- | --- | --- |
| fail | 配置文件不是合法 JSON | 修好或移走该文件 |
| fail | 配置里是明文 Key，而不是 `${RST_API_KEY}` | `rstcli reconnect <tool>` |
| warn | 项目或 API 地址和当前凭据不一致 | `rstcli reconnect <tool>` |
| warn | 接入的能力和上次选择不一致 | `rstcli reconnect <tool>` |
| warn | `rst` 条目不是 rstcli 写的 | rstcli 不会改动它，需要时手动处理 |
| warn | Codex 的 `config.toml` 里 `rst` 是别的写法（点号键或内联表） | 删掉那一项，再重跑 `rstcli install codex` |
| warn | 未确认该工具会展开 `${RST_API_KEY}`（Cursor、Cline CLI） | Server 认证失败时，优先排查这一点 |

其他常见情况：

- **`list` 显示 `not on PATH`**：工具已经用 npm 全局安装，但 npm 的全局 bin 目录不在 PATH 里。表下会提示去跑 `rstcli doctor`，那里有把这个目录加进 PATH 的具体做法。
- **`list` 的 `yes` 和 `file`**：`yes` 表示配置已经写入，这个范围不需要再批准。`file` 表示配置已经写入，但 Claude 还要在工具里批准，Gemini / Qwen / Codex 的项目配置还要信任当前目录。rstcli 看不到工具内部的批准状态。
- **`doctor` 会试着启动 MCP server**：包已经在 registry 上、并且已经登录时，它用保存的 Key 拉起 `@rst/mcp-server`，列出服务器实际返回的工具，然后结束进程。Key 不会出现在输出里。`--offline`、包不存在、或还没登录时不启动。服务器没有正常响应时退出码为 1。
- **安装失败**：结果行只显示最后几行输出，完整日志在 `~/.rstcli/logs/` 下，路径会打印出来。常见错误（权限不足、包不存在、Node 版本太低、网络问题、缺少 `code` 命令）会附带下一步建议。同一次安装里失败的工具不会写入 MCP 配置；装成功的工具、以及需要手动下载的工具（如 Cursor）仍会写入。
- **手动卸载后状态没更新**：rstcli 每次都实际探测工具是否存在，本地缓存只作参考，`doctor` 会自动清理过期记录。桌面应用这类探测不到的工具，用 `rstcli forget <tool>` 手动清除。

## 在脚本和 CI 中使用

- **`--json`**：`list`、`doctor`、`auth status` 可以直接用。`install`、`update`、`uninstall`、`disconnect`、`reconnect` 使用 `--json` 时从不提问，必须搭配 `-y` 或 `--dry-run`。
- **非交互环境**：没有 TTY 时，如果缺少 `-y` 或工具 id，会直接报错退出，不会卡在提示上。
- **退出码**：`0` 成功（也包括 dry-run，以及确认时选了 No）；`1` 参数错误、未登录、有工具安装失败、`doctor` 发现问题；`130` 按了 Ctrl+C。

环境变量：

| 变量 | 作用 |
| --- | --- |
| `RST_API_KEY` | 工具启动 RST server 时读取的 Key；`auth login` 也会读取 |
| `RSTCLI_LANG` | 输出语言 `zh` / `en`，默认跟随系统区域；`--lang` 优先 |
| `RSTCLI_HOME` | 把 `~/.rstcli` 和所有全局配置路径重定向到另一个目录（测试用） |
| `RSTCLI_NO_REMOTE_REGISTRY` | 设为 `1` 时只用内置工具列表 |
| `NO_UPDATE_NOTIFIER` | 设为 `1` 时不提示 rstcli 新版本（默认每天最多检查一次） |
| `NO_COLOR` / `FORCE_COLOR` | 关闭 / 强制彩色输出；`--no-color` 优先 |

命令名、选项名、工具 id、`ok / warn / fail / skip / info` 状态标签和 `--json` 的字段名不随语言变化，可以放心 grep。

## 开发与发布

见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)：本地测试、跨平台验证、远端注册表、安装方式漂移检查、发版流程。

## 许可

MIT
