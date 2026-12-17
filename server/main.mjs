import { fileURLToPath } from 'node:url';
import { createApp, lan } from './http.mjs';

const port = Number(process.env.PORT || 4318);
const host = process.env.HOST || '0.0.0.0';
const dir = process.env.DATA_DIR || fileURLToPath(new URL('../data/', import.meta.url));
const app = createApp({ dir });
app.server.listen(port, host, () => {
  for (const ip of host === '0.0.0.0' ? ['127.0.0.1', ...lan()] : [host])
    console.log('设计素材库 http://' + ip + ':' + port);
});
for (const sig of ['SIGINT', 'SIGTERM'])
  process.once(sig, async () => {
    await app.close();
  });
