# 开发与发布

面向 rstcli 的维护者。使用说明见 [README](../README.md)。

## 本地开发

```bash
npm ci
npm test                         # build + node --test
npx tsc -p tsconfig.json --noEmit
```

测试不碰网络、不碰真实 `$HOME`、不真装任何东西：主流程用例通过 `install.js` 的 `hooks` 和 `version.js` 的 `net` 注入假的 spawn / registry，并用 `RSTCLI_HOME` 把整个配置树重定向到临时目录。

手动运行 CLI 时，三个环境变量一起设上：

```bash
export RSTCLI_HOME=/tmp/rstcli-sandbox NO_UPDATE_NOTIFIER=1 RSTCLI_NO_REMOTE_REGISTRY=1
node dist/index.js doctor --offline
```

`RSTCLI_HOME` 为空字符串时会回退到真实 `$HOME`。在 Git Bash 下传给 Node 的路径要用 `cygpath -w` 转换。

## 跨平台验证

一律在容器里做，不要在宿主机上真装工具。CI 跑 Node 18 / 20 / 22，改了测试或构建脚本后，三个版本都要在本地验证一遍——只在新版本 Node 上验证，会漏掉老版本才有的问题（例如 `node --test` 的 glob 参数要 Node 21+）。

```bash
for v in 18 20 22; do
  MSYS_NO_PATHCONV=1 docker run --rm -v "$PWD:/src:ro" node:$v-slim sh -c \
    'mkdir /w && cd /src && tar --exclude=node_modules --exclude=.git -cf - . | tar -xf - -C /w && cd /w && npm ci && npm test'
done
```

验证打包后的安装：

```bash
npm pack
MSYS_NO_PATHCONV=1 docker run --rm \
  -v "$PWD/reallysec-ai-cli-<版本>.tgz:/tmp/pkg.tgz:ro" \
  node:22-slim sh -c 'npm install -g /tmp/pkg.tgz && rstcli doctor'
```

验证 VS Code 扩展那条路，需要在容器里装完整的 deb，并以非 root 用户运行：

```bash
curl -fsSL "https://update.code.visualstudio.com/latest/linux-deb-x64/stable" -o /tmp/code.deb
apt-get install -y /tmp/code.deb
useradd -m tester && su tester -c 'DONT_PROMPT_WSL_INSTALL=1 rstcli install cline -y --no-connect'
```

## README 截图与标识

`.github/assets/` 下的 `install.gif`、`list.png`、`doctor.png` 是用 [VHS](https://github.com/charmbracelet/vhs) 在容器里录的真实输出。命令输出有变化时重新生成（需要 Docker，约 1 分钟）：

```bash
sh .github/assets/demo/render.sh
```

录制环境由 `demo/setup.sh` 搭建：从当前代码打包安装 rstcli，用假凭据登录，再装三个**只有 package.json 的空壳包**冒充已安装的工具——不会真装任何 AI 工具。`@rst/mcp-server` 发布之前，「已接入」状态是直接调用 rstcli 的写配置函数生成的。改录制内容就改 `demo/*.tape`。

`product-mark.svg` 是产品标识，沿用组织内 RST AI Copilot 系列的规范：128×128、圆角 28 的渐变方块，白色图形，右上角 AI 星芒。rstcli 用 RST 品牌蓝（`#0066B3`）和终端提示符 `>_`。

## 工具注册表

内置注册表在 `src/tools.ts`。每个工具的 `docs` 字段记录最后一次核对安装方式时参考的厂商文档。

### 远端注册表

CLI 每天执行一次 `npm view @reallysec/ai-cli-registry rstcli`（走 npm 自己的代理和镜像配置，不下载、不安装），把返回的 `rstcli` 字段合并到内置列表上，缓存在 `~/.rstcli/registry.json`。拉不到时用上次的缓存，再不行用内置列表。`doctor` 会显示当前用的是内置还是远端的哪个版本，以及被拒绝的条目。

安全边界：远端条目最终会变成 `npm install -g <target>`，所以每个字段都按白名单正则校验（包名、扩展 id、bin、相对路径、https URL）。**`script` 类工具和 `updateCommand` 永远不从网络接受**——它们是 shell 命令，只能随 CLI 发版；远端也不能覆盖内置的 script 类工具。`schemaVersion` 和 CLI 认识的版本不一致时，整份注册表忽略。`test/registry.test.mjs` 覆盖了 9 种恶意条目。

npm 包名、VS Code 扩展 id、配置路径之类的变化，改完 `src/tools.ts` 后发布注册表即可，用户一天内生效，不用发 CLI 新版：

```bash
npm run registry:build          # 从 src/tools.ts 生成 registry/package.json（只含 npm / vscode / manual 类）
cd registry && npm version patch && npm publish
```

### 安装方式漂移检查

厂商改安装方式不会通知我们。`npm run check:registry` 对注册表逐项核对：

- **npm 类**：包是否存在、是否被 deprecated、`bin` 名是否一致、`engines.node`、最后发布时间是否超过 180 天。
- **script 类**：
  - 安装脚本 URL 是否可达（不可达为 fail）。
  - 我们在命令末尾传的参数（如 `--no-onboard`、`-NonInteractive`）是否仍出现在脚本里（不在为 fail，说明厂商可能删掉了这个参数）。
  - 脚本里是否出现了 `scripts/script-hashes.json` 没记录过的下载域名（warn）。
  - 除 openclaw、hermes 外，内容哈希是否和记录的一致（warn）。这两家的安装脚本几乎每周都变，逐字审读成了噪音，2026-10 还因此把 forge 安装地址 404 的真问题埋了一个月，所以对它们只检查参数和域名（名单在 `check-registry.mjs` 的 `VOLATILE`）。
- **VS Code 类**：扩展 id 在 marketplace 上是否还在。

有发现时退出码为 1。加 `--json` 只输出一行 `{ ok, checkedAt, findings: [{ id, level, msg }] }`，退出码不变。

`.github/workflows/registry-check.yml` 每周一 03:00 UTC 自动运行，有发现即失败。

**检测是自动的，修改必须人工完成。** 报出新域名或哈希变化，说明厂商改了安装脚本：先把新脚本下载到单独的目录读一遍（只读，不执行），确认安全后再执行（会重新记录域名和哈希）：

```bash
npm run check:registry -- --update-hashes
```

### n8n 每日检查（可选）

比 GitHub 的每周检查更及时。导入 `scripts/n8n-registry-check.json`，流程是：每天 09:00 跑检查 → 和上次结果比对 → 有变化才推送。同一项漂移只通知一次，修好后会再推一条「恢复正常」。导入后要改三处：

1. **Run check:registry 节点**：把 `/opt/rst-cli-helper` 换成服务器上本仓库的路径，并先在该目录执行 `npm ci`。n8n 跑在 Docker 里时，这里是容器内的路径，要把仓库挂载进去，容器里也要有 `npm`。
   n8n 2.x 默认禁用 Execute Command 节点，需要从 `NODES_EXCLUDE` 环境变量里移除 `n8n-nodes-base.executeCommand`（例如 `NODES_EXCLUDE='["n8n-nodes-base.localFileTrigger"]'`），然后重启 n8n。用 Docker Compose 时，变量要写在服务的 `environment:` 下，并重建容器。
2. **Notify 节点**：把 URL 里的 `REPLACE_ME` 换成企业微信群机器人的 key。用飞书时，URL 换成飞书机器人的 webhook，body 改为 `{ msg_type: 'text', content: { text: $json.text } }`。
3. **激活 workflow**。「只在变化时通知」靠 workflow static data 实现，只有激活后的定时执行才会保存状态；手动点 Test 每次都会推送。

## 发布

```powershell
cd rst-cli-helper

npm test                                   # 所有用例必须全过
npm version patch --no-git-tag-version     # 有行为变化用 minor
npm publish                                # 会弹 passkey 授权链接
```

踩过的坑：

- `npm publish` 必须在**真交互终端**里跑。账号用 passkey，非 TTY 直接 403。
- 打包由 `prepare` 钩子触发（`prepublishOnly` 在 `npm pack` 时不执行，`prepack` 在 git 安装时不执行）。`build` 脚本会先删掉 `dist`，避免已删除源文件的产物残留在包里。
- 发布后 registry 元数据大约有 30 秒延迟。`npm view` 报 404 不代表发布失败，用下面两条确认：

```powershell
npm access list packages
curl -I https://registry.npmjs.org/@reallysec/ai-cli/-/ai-cli-<版本>.tgz
```

发布后验证：`npm view @reallysec/ai-cli version`、`rstcli doctor`。
