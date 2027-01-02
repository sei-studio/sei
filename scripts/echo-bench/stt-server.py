"""Echo bench: local Whisper over HTTP (POST raw 16 kHz mono float32 -> text).

  uv run -q --with faster-whisper python scripts/echo-bench/stt-server.py <port> <model>

<model> is a faster-whisper name ('tiny.en' is the app's own on-device model,
'small' stands in for the cloud one). Free, on this machine only.
"""
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer

import numpy as np
from faster_whisper import WhisperModel

port, name = int(sys.argv[1]), sys.argv[2]
lang = sys.argv[3] if len(sys.argv) > 3 else "en"
model = WhisperModel(name, device="cpu", compute_type="int8", cpu_threads=2)


class H(BaseHTTPRequestHandler):
    def do_POST(self):
        pcm = np.frombuffer(self.rfile.read(int(self.headers["content-length"])), dtype=np.float32)
        segs, _ = model.transcribe(pcm, language=lang, beam_size=1, temperature=0.0,
                                   condition_on_previous_text=False, without_timestamps=True)
        out = " ".join(s.text.strip() for s in segs).encode()
        self.send_response(200)
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def log_message(self, *a):
        pass


print("ready", flush=True)
HTTPServer(("127.0.0.1", port), H).serve_forever()
