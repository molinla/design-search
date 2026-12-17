import { Codex } from '../server/codex.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
const controller = new AbortController();
const c = new Codex(controller.signal);
const exit = once(c.proc, 'close');
let interrupt,
  ack = false,
  finished = false;
const send = c.send.bind(c),
  receive = c.receive.bind(c);
c.send = (msg) => {
  if (msg.method === 'turn/interrupt') interrupt = msg.id;
  send(msg);
};
c.receive = (msg) => {
  receive(msg);
  if (msg.method === 'turn/started') controller.abort();
  if (msg.id != null && msg.id === interrupt) ack = !msg.error;
  if (msg.method === 'turn/completed') finished = msg.params.turn.status;
};
try {
  await c.init();
  await assert.rejects(
    c.ask('给出 2 个手机界面设计搜索词', {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
      additionalProperties: false,
    }),
    { name: 'AbortError' },
  );
} finally {
  await c.close();
}
await exit;
console.log('turn/interrupt', { sent: !!interrupt, ack, finished });
assert.ok(interrupt && (ack || finished === 'interrupted'));
