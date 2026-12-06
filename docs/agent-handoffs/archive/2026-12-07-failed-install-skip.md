# 交接

## 产品任务

继续收紧「登录 → 安装并接入 → list/doctor 确认」这条主路径。一次安装多个工具时，失败的那个不能留下 MCP 配置；装成功之后的下一步必须能加载已保存的 Key。

## 已完成

- `src/commands.ts`：`install` 在该工具结果为 `failed` 且它有可写配置时不调用 `writeMcpConfig`。`ok` / `skipped` / `manual`（Cursor）仍写。`--json` 在有跳过时多一个 `configSkipped` 数组。成功写入后提示 `eval "$(rstcli env)"`（Windows 为 `rstcli env | Out-String | Invoke-Expression`）。`--scope project` 且刚写入 Codex 时提示信任当前项目。`list` 只在某行是 `not on PATH` 时多一行，指向 `rstcli doctor`。
- `src/i18n.ts`：上述新文案的中文。
- `README.md`：排错里补了「失败不写配置」和 `not on PATH` 的下一步。
- `test/flow.test.mjs`：失败工具的配置文件不出现；Gemini 与 Cursor 的配置在再次 `list` 后仍在；退出码 1；JSON 的 `configSkipped`；无 MCP 文件的失败工具不报「未写入配置」；project 范围的信任提示；list 的 PATH 提示。

## 不要重做

- `@rst/mcp-server` 未发布时，已登录的 `install` 仍不写配置，退出码仍是 1。测试 `install refuses to connect when the MCP server package is not on the registry` 锁着这个结果。改成「只警告、退出码 0」是产品决定。
- npm 安装保持并发。测试 `install runs npm tools concurrently` 要求两个安装同时在飞。卸载仍串行。
- 空的能力选择仍然合法，会去掉 `--tools`。
- Key 不写入 MCP 文件。`doctor` 的 JSON 只有 `keyMatches`，没有 Key 本身。
- `cmd.exe` 里值含 `"` 或 `%` 的转义，以及 Codex TOML 多行字符串，维持现状。

## 验证

```bash
env -u NO_UPDATE_NOTIFIER -u RSTCLI_HOME -u RSTCLI_LANG npm test
```

2026-12-06：97 通过，0 失败（上一轮 95）。不要在跑测试的 shell 里留下 `NO_UPDATE_NOTIFIER=1`，否则「update notice」那条会失败。

另：临时 `RSTCLI_HOME`、`RSTCLI_LANG=zh`、`RSTCLI_NO_REMOTE_REGISTRY=1` 下跑 `node dist/index.js list`，没有 off-path 包时不出现额外提示。失败安装不写配置由 `test/flow.test.mjs` 用安装器替身覆盖，没有对真实 npm 重放 404。

## 后续

- 未发布 MCP server 时，已登录且工具都装成功的 `install` 是否改为退出码 0（仍不写配置，JSON 保留 `serverMissing: true`）。
- 用真实 npm 看并发全局安装会不会抢锁，再决定要不要把安装改成串行。
