# 交接

## 产品任务

按和同类产品的差距，补上接入闭环里能在本仓库做完的部分：`doctor` 要看到 MCP 服务器实际列出的工具；`list` 要分清「文件里有条目」和「工具里还要批准」；只给厂商文档写明了路径的客户端补配置。

## 已完成

- `src/mcp-probe.ts`：用 stdio 发 `initialize` 和 `tools/list`（一行一个 JSON，也认 Content-Length）。子进程环境里可以有 Key，返回的错误和工具名会把 Key 换成 `***`。参数不匹配 `[@A-Za-z0-9_.,:/-]` 时拒绝启动。
- `src/commands.ts`：`doctor` 在未加 `--offline`、包在 registry 上、已登录、且有 `npx` 时才探测。成功列出工具名（最多 12 个，JSON 里是完整列表）。失败则退出码 1。`list` / `doctor --json` 的接入状态：`yes` 是已写入且这个范围不用再批准；`file` 是已写入，但 Claude 仍要在工具里批准，Gemini / Qwen / Codex 的项目配置仍要信任目录。
- `src/tools.ts`：Forge 的整机配置写成 `~/forge/.mcp.json`（Forge README，2026-12）。项目级 `.mcp.json` 不写，那是 Claude Code 的文件。
- `src/agents.ts`：未核实会不会展开 `${RST_API_KEY}` 的工具，提示从已经加载 Key 的 shell 启动。
- `scripts/fake-mcp.mjs`：探测测试用的假服务器。不要放进 `test/`，`node --test` 会把它当成测试文件并一直等 stdin。
- `README.md`：Forge 路径、`yes` / `file`、`doctor` 会启动服务器。

## 不要重做

- 不要把配置改成远程 HTTP。编码平台的公开接口仍是 `npx @rst/mcp-server`。Splunk Copilot 的 `http://127.0.0.1:18100/mcp` 是另一个产品。
- 不要手改 Hermes 的 `~/.hermes/config.yaml`。那是整份代理配置，文档只保证 `command` / `args` / `url` / `headers` 展开 `${VAR}`，`env` 块的示例是明文，`hermes mcp add` 还会交互选工具。
- 不要手改 OpenClaw 的 `~/.openclaw/openclaw.json`。第三方说明把它当作密钥文件，且不展开环境变量。本仓库没有厂商文档证明占位符可用。
- 不要猜 Cline VS Code 扩展的配置路径。扩展从面板打开一份随系统变化的文件。CLI 的 `~/.cline/data/settings/cline_mcp_settings.json` 已经在写。
- `@rst/mcp-server` 未发布时，已登录的 `install` 仍不写配置，退出码仍是 1。
- npm 安装保持并发。Key 不写入 MCP 文件。`doctor` 的探测失败信息也不能带 Key。
- 空的能力选择仍然合法。

## 验证

```bash
env -u NO_UPDATE_NOTIFIER -u RSTCLI_HOME -u RSTCLI_LANG npm test
```

2026-12-07：103 通过，0 失败（上一轮 97）。`test/mcp-probe.test.mjs` 对假服务器做了握手，并断言错误文本里的 Key 被抹掉。`test/flow.test.mjs` 断言 Forge 只写 `~/forge/.mcp.json`、Claude 的 global 和 Gemini 的 project 在 `list --json` 里是 `file`、`doctor` 打印工具名且 JSON 不含 Key。

没有对真实的 `@rst/mcp-server` 做探测：这个包仍未发布，探测在包不存在时会跳过。

## 后续

- 包发布后，用真实 `npx -y @rst/mcp-server` 跑一次 `rstcli doctor`，确认工具名和退出码。
- 若 RST 以后提供编码用的 Streamable HTTP，再为 Cursor 这类未核实占位符的工具加 `url` 配置。在那之前不要发明端点。
- 用真实 npm 看并发全局安装会不会抢锁，再决定要不要把安装改成串行。
