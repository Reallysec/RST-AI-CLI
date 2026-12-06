// Speaks just enough MCP stdio for the doctor probe test. Mode is argv[2].
// Lives outside test/ so `node --test` does not launch it as a test file.
import { createInterface } from 'node:readline';

const mode = process.argv[2] ?? 'ok';
const rl = createInterface({ input: process.stdin });
const send = (body, exit) => {
  process.stdout.write(`${JSON.stringify(body)}\n`, () => {
    if (exit) process.exit(0);
  });
};
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (msg.method === 'initialize' && mode === 'leak') {
    send({ jsonrpc: '2.0', id: msg.id, error: { message: `rejected ${process.env.RST_API_KEY}` } }, true);
    return;
  }
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '0' } },
    });
    return;
  }
  if (msg.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'rst_search' }, { name: 'rst_memory' }] } }, true);
  }
});
rl.on('close', () => process.exit(0));
