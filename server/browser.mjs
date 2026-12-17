import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
const bridge = readFileSync(new URL('collect.ego.js', import.meta.url), 'utf8');

async function round(code, signal) {
  signal.throwIfAborted();
  return await new Promise((resolve, reject) => {
    const proc = spawn(process.env.EGO_BIN || 'ego-browser', ['nodejs'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    // EgoLite versions write the script console to either standard stream.
    let output = '',
      error = '';
    const stop = () => proc.kill('SIGTERM');
    signal.addEventListener('abort', stop, { once: true });
    proc.stdout.setEncoding('utf8').on('data', (s) => {
      output += s;
      if (output.length > 3000000) stop();
    });
    proc.stderr.setEncoding('utf8').on('data', (s) => {
      error += s;
      if (error.length > 3000000) stop();
    });
    proc.on('error', () => reject(Error('无法启动 EgoLite，请检查 EGO_BIN')));
    proc.stdin.on('error', () => {});
    proc.on('close', () => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted) return reject(signal.reason);
      const detail = output + '\n' + error;
      const prefix = 'DESIGN_RESULT ';
      const line = detail.split('\n').find((s) => s.startsWith(prefix));
      if (line) {
        try {
          return resolve(JSON.parse(line.slice(prefix.length)));
        } catch {}
      }
      if (/user.control|control of this task space|takeover|take.over/i.test(detail))
        return reject(Error('浏览器已由用户接管，停止此任务'));
      reject(Error('未能读取站点，请检查 EgoLite 和平台会话后重试'));
    });
    proc.stdin.end(code);
  });
}

// Only a JSON value crosses the bridge. No model- or client-supplied program is run.
export class Browser {
  name = '素材检索-' + randomUUID();
  async call(source, params, signal) {
    const input = { name: this.name, page: this.page, source, ...params };
    this.started = true;
    const value = await round(
      'const input=' + JSON.stringify(input) + ';\n' + bridge,
      AbortSignal.any([signal, AbortSignal.timeout(65000)]),
    );
    this.page = value.page;
    if (value.needUser) this.handed = true;
    if (value.error) throw Error(value.error);
    return value.rows;
  }
  async close() {
    if (!this.started || this.handed) return;
    await round(
      'const s=(await listTaskSpaces()).find(x=>x.name===' +
        JSON.stringify(this.name) +
        '); if(s&&s.ownership!=="user"&&s.ownership!=="agentDelegatedToUser"){const t=await useTaskSpace(s.id);await t.finish({keep:[]})} console.log("DESIGN_RESULT {}")',
      AbortSignal.timeout(7000),
    ).catch(() => {});
  }
}
