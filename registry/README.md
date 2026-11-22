# @reallysec/ai-cli-registry

Data-only package. `rstcli` runs `npm view @reallysec/ai-cli-registry rstcli` once a day and
merges the `rstcli` field over its builtin tool list, so a vendor changing its npm package
name, bin, or VS Code extension id can be fixed here without releasing the CLI.

- `schemaVersion` must stay `1` for current CLIs; bump only with a CLI release that understands the new shape.
- Only `npm`, `vscode` and `manual` tools are honoured; `script` entries are rejected by the CLI (they are shell commands).
- Regenerate from the CLI source: `npm run registry:build` in the CLI repo, then `npm version` + `npm publish` here.
