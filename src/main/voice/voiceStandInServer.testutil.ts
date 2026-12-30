/**
 * A local stand-in for the services voice lines go to (tests only): Sei's
 * proxy and ElevenLabs. Raw TCP, because what is tested is how a connection
 * ends: closed or reset at the request, after the headers, half way through
 * the audio. Answers follow ElevenLabs' documented shapes.
 */
import net from 'node:net';

export interface SeenRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
  /** Which connection it came in on (1, 2, ...). */
  conn: number;
}

export type Answer =
  /** A complete answer; the connection stays open. */
  | { kind: 'reply'; status?: number; body?: string | Buffer; delayMs?: number }
  /** The connection ends as the request arrives. */
  | { kind: 'close' }
  | { kind: 'reset' }
  /** 200 with chunked audio that breaks after `body` (maybe nothing). */
  | { kind: 'cut'; body?: Buffer }
  /** Never answers. */
  | { kind: 'hang' };

export interface StandInServer {
  url: string;
  requests: SeenRequest[];
  /** Answers for the next requests, in order; then `fallback`. */
  script: Answer[];
  fallback: (req: SeenRequest) => Answer;
  close: () => Promise<void>;
}

const AUDIO = Buffer.from([0xff, 0xfb, 1, 2, 3, 4]);

export async function startStandInServer(): Promise<StandInServer> {
  const sockets = new Set<net.Socket>();
  let conns = 0;
  const state: StandInServer = {
    url: '',
    requests: [],
    script: [],
    fallback: () => ({ kind: 'reply', body: AUDIO }),
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
  const server = net.createServer({ noDelay: true }, (socket) => {
    const conn = ++conns;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    let buf = Buffer.alloc(0);
    socket.on('data', (d) => {
      buf = Buffer.concat([buf, typeof d === 'string' ? Buffer.from(d) : d]);
      for (;;) {
        const headEnd = buf.indexOf('\r\n\r\n');
        if (headEnd < 0) return;
        const [start, ...lines] = buf.subarray(0, headEnd).toString('latin1').split('\r\n');
        const headers = Object.fromEntries(
          lines.map((l) => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]),
        );
        const len = Number(headers['content-length'] ?? 0);
        if (buf.length < headEnd + 4 + len) return;
        const body = buf.subarray(headEnd + 4, headEnd + 4 + len).toString('utf8');
        buf = buf.subarray(headEnd + 4 + len);
        const [method, path] = start.split(' ');
        const req = { method, path, headers, body, conn };
        state.requests.push(req);
        answer(socket, state.script.shift() ?? state.fallback(req));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  state.url = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  return state;
}

function answer(socket: net.Socket, a: Answer): void {
  if (a.kind === 'hang') return;
  if (a.kind === 'close') return void socket.end();
  if (a.kind === 'reset') return void socket.resetAndDestroy();
  if (a.kind === 'cut') {
    socket.write('HTTP/1.1 200 OK\r\ncontent-type: audio/mpeg\r\ntransfer-encoding: chunked\r\n\r\n');
    if (a.body?.length) {
      socket.write(`${a.body.length.toString(16)}\r\n`);
      socket.write(a.body);
      socket.write('\r\n');
    }
    // Late enough for the client to have read what was sent.
    setTimeout(() => socket.resetAndDestroy(), 60);
    return;
  }
  const status = a.status ?? 200;
  const body = typeof a.body === 'string' ? Buffer.from(a.body) : (a.body ?? AUDIO);
  setTimeout(() => {
    if (socket.destroyed) return;
    socket.write(
      `HTTP/1.1 ${status} X\r\ncontent-type: ${status === 200 && typeof a.body !== 'string' ? 'audio/mpeg' : 'application/json'}\r\ncontent-length: ${body.length}\r\n\r\n`,
    );
    socket.write(body);
  }, a.delayMs ?? 0);
}
