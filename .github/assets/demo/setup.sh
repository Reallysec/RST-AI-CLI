# Sourced (hidden) at the start of every tape. Builds a throwaway demo machine:
# rstcli from the packed tarball, a fake login, and three "installed" tools
# that are empty placeholder packages — no real AI tool is ever installed.
DEMO_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
export HOME=/tmp/demo RSTCLI_HOME=/tmp/demo NO_UPDATE_NOTIFIER=1 RSTCLI_NO_REMOTE_REGISTRY=1 RSTCLI_LANG=zh
export RST_API_KEY=sk-demo-0000000000000000
mkdir -p /tmp/demo/.rstcli /tmp/fake /tmp/demo/bin /tmp/demo/projects/my-app
cd /tmp/demo

npm install -g --silent "$DEMO_DIR/pkg.tgz" >/dev/null 2>&1

fake() { # fake <npm name> <version> <bin>
  dir=/tmp/fake/$3
  mkdir -p "$dir"
  printf '{"name":"%s","version":"%s","bin":{"%s":"cli.js"}}\n' "$1" "$2" "$3" > "$dir/package.json"
  printf '#!/bin/sh\necho %s\n' "$2" > "$dir/cli.js"
  npm install -g --silent "$dir" >/dev/null 2>&1
}
fake @google/gemini-cli 0.53.1 gemini
fake @openai/codex 0.44.0 codex
printf '#!/bin/sh\necho "2.1.89 (Claude Code)"\n' > /tmp/demo/bin/claude && chmod +x /tmp/demo/bin/claude
export PATH=/tmp/demo/bin:$PATH

cat > .rstcli/auth.json <<'JSON'
{"current":"default","profiles":{"default":{"apiBaseUrl":"https://api.rst.example.com","apiKey":"sk-demo-0000000000000000","project":"account-all-resources"}}}
JSON
# What `install` writes once @rst/mcp-server is published; written directly
# here because the package is not on the registry yet.
node --input-type=module -e "
const { writeMcpConfig } = await import('$(npm root -g)/@reallysec/ai-cli/dist/agents.js');
const auth = { apiBaseUrl: 'https://api.rst.example.com', apiKey: '', project: 'account-all-resources' };
for (const id of ['claude-code', 'codex', 'gemini']) writeMcpConfig(id, '/tmp/demo', auth, ['rst-search', 'rst-memory'], 'global');
" >/dev/null
printf '{"tools":["claude-code","codex","gemini"],"capabilities":["rst-search","rst-memory"],"updatedAt":"2026-10-08T00:00:00.000Z"}\n' > .rstcli/installed.json
cd /tmp/demo/projects/my-app
clear
echo demo-ready  # the tapes Wait for this line
