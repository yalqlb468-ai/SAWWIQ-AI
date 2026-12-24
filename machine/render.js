#!/usr/bin/env node
// Usage: node render.js build/<slug>/jobs.json
// Needs: node 18+, Google Chrome / Chromium on PATH (or CHROME_BIN env).
const fs = require('fs'), { spawn } = require('child_process');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const jobsFile = process.argv[2];
if (!jobsFile) { console.error('usage: node render.js build/<slug>/jobs.json'); process.exit(2); }
const jobs = JSON.parse(fs.readFileSync(jobsFile, 'utf8')).jobs;
const PORT = Number(process.env.CDP_PORT || 9333);
const CHROME = process.env.CHROME_BIN || 'google-chrome';

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.p = new Map(); this.e = new Map(); }
  static async connect(u) {
    const ws = new WebSocket(u);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    const c = new CDP(ws);
    ws.onmessage = m => {
      const o = JSON.parse(m.data);
      if (o.id && c.p.has(o.id)) { const { res, rej } = c.p.get(o.id); c.p.delete(o.id); o.error ? rej(new Error(JSON.stringify(o.error))) : res(o.result); }
      else if (o.method) { const k = o.method + '|' + (o.sessionId || ''); (c.e.get(k) || []).forEach(f => f(o.params)); c.e.set(k, []); }
    };
    return c;
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.p.set(id, { res, rej });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
      setTimeout(() => { if (this.p.has(id)) { this.p.delete(id); rej(new Error('timeout ' + method)); } }, 30000);
    });
  }
  once(m, s) { const k = m + '|' + (s || ''); return new Promise(r => { const a = this.e.get(k) || []; a.push(r); this.e.set(k, a); }); }
}

(async () => {
  const chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    '--allow-file-access-from-files', '--force-device-scale-factor=1',
    '--remote-debugging-port=' + PORT, '--user-data-dir=/tmp/chrome-render-' + PORT, 'about:blank'], { stdio: 'ignore' });
  let ver = null;
  for (let i = 0; i < 80; i++) { try { const r = await fetch('http://127.0.0.1:' + PORT + '/json/version'); if (r.ok) { ver = await r.json(); break; } } catch (e) { } await sleep(250); }
  if (!ver) { console.error('Chrome devtools not reachable on port ' + PORT); process.exit(1); }
  const cdp = await CDP.connect(ver.webSocketDebuggerUrl);
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId: S } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Page.enable', {}, S);
  for (const j of jobs) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: j.w, height: j.h, deviceScaleFactor: 1, mobile: false, screenWidth: j.w, screenHeight: j.h }, S);
    const loaded = cdp.once('Page.loadEventFired', S);
    await cdp.send('Page.navigate', { url: 'file://' + j.html }, S);
    await Promise.race([loaded, sleep(15000)]);
    await sleep(1500);
    await cdp.send('Runtime.evaluate', { expression: 'document.fonts.ready.then(()=>1)', awaitPromise: true }, S);
    await sleep(350);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }, S);
    fs.writeFileSync(j.out, Buffer.from(data, 'base64'));
    console.log('ok', j.out);
  }
  chrome.kill('SIGKILL');
  process.exit(0);
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
