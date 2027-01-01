/**
 * Mic bench, step 2: a scene through the browser's own microphone processing
 * (the app's Electron, the app's getUserMedia constraints), because noise
 * suppression changes what the speech level sees. In real time.
 *
 *   node scripts/mic-bench/apm.cjs <in dir> <out dir> <scene name...>
 *   (starts Electron once per scene; needs a display, e.g. xvfb-run)
 */
const fs = require('node:fs');
const path = require('node:path');

if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process');
  const [inDir, outDir, ...names] = process.argv.slice(2);
  fs.mkdirSync(outDir, { recursive: true });
  for (const name of names) {
    const out = path.join(outDir, `${name}.s16`);
    if (fs.existsSync(out)) continue;
    const pcm = fs.readFileSync(path.join(inDir, `${name}.s16`));
    const wav = path.join(outDir, `${name}.wav`);
    const head = Buffer.alloc(44);
    head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVEfmt ', 8);
    head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
    head.writeUInt32LE(16000, 24); head.writeUInt32LE(32000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
    head.write('data', 36); head.writeUInt32LE(pcm.length, 40);
    fs.writeFileSync(wav, Buffer.concat([head, pcm]));
    const ms = pcm.length / 32;
    const r = spawnSync(require('electron'), [
      '--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${wav}%noloop`, '--autoplay-policy=no-user-gesture-required',
      `--user-data-dir=${path.join(outDir, `.p-${name}`)}`, __filename, out, String(ms),
    ], { timeout: ms + 40_000, stdio: ['ignore', 'inherit', 'ignore'] });
    fs.rmSync(wav, { force: true });
    fs.rmSync(path.join(outDir, `.p-${name}`), { recursive: true, force: true });
    if (r.status !== 0) console.log(`${name}: failed ${r.status} ${r.signal}`);
  }
} else {
  const { app, BrowserWindow, ipcMain } = require('electron');
  const [out, ms] = process.argv.slice(-2);
  app.disableHardwareAcceleration();
  app.whenReady().then(async () => {
    const w = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false } });
    ipcMain.on('done', (_e, buf, info) => {
      const f = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength >> 2);
      fs.writeFileSync(out, Buffer.from(Int16Array.from(f, (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32767)))).buffer));
      console.log(path.basename(out), JSON.stringify(info));
      app.exit(0);
    });
    ipcMain.on('fail', (_e, m) => { console.log(m); app.exit(3); });
    await w.loadFile(path.join(__dirname, 'apm.html'));
    await w.webContents.executeJavaScript(`run(${Number(ms)}, ${process.env.MIC_AGC === '1'})`);
  });
}
