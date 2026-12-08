# 给代理（Cursor、Codex 等）

## 分支与 PR

- 只推送自己的分支（`cursor/*`、`codex/*`），并开 draft PR。
- 不合并 PR，不推送 `main`。
- Claude Code 负责集成：读 PR 描述里的交接、审计 diff、rebase 到最新 `main`、验证，然后把 PR 标为 ready。合并由维护者决定。

## 交接

- 交接写在 PR 描述里，不提交成仓库文件（不要新建 `docs/agent-handoffs/` 之类的目录）。
- 建议小节：产品任务、已完成、不要重做、验证、后续。
- 不要写入密钥、令牌或连接串。

## 验证

```bash
npm test
```

CI 在 Ubuntu（Node 18/20/22）和 Windows（Node 22）上跑。涉及路径、spawn 或 shell 的改动要考虑 Windows：路径里有反斜杠和空格，npm/npx 是 `.cmd` 包装脚本。
