/**
 * Mic bench: the app's own on-device speech recognition over HTTP (POST raw
 * 16 kHz mono float32, back comes the text): the same model files
 * (onnx-community/whisper-tiny.en, q8) and library as whisperWorker.ts.
 *
 *   node scripts/mic-bench/stt-server.mjs <port> <dir with onnx-community/...>
 *
 * For a stronger model, scripts/echo-bench/stt-server.py takes 'small'.
 */
import http from 'node:http';
import { env, pipeline } from '@huggingface/transformers';

const [port, models] = process.argv.slice(2);
env.allowRemoteModels = false;
env.localModelPath = models;
const asr = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-tiny.en', {
  dtype: 'q8',
  session_options: { intraOpNumThreads: 2 },
});
let queue = Promise.resolve();
http
  .createServer((req, res) => {
    const parts = [];
    req.on('data', (d) => parts.push(d));
    req.on('end', () => {
      const b = Buffer.concat(parts);
      const pcm = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
      queue = queue.then(async () => {
        const out = await asr(pcm).catch(() => ({ text: '' }));
        res.end(out.text.trim());
      });
    });
  })
  .listen(Number(port), '127.0.0.1', () => console.log('ready'));
