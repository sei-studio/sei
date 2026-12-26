/**
 * PROBE_ABLATE: takes one part of the request away (or adds one line at the
 * end) before it is sent, to see what a rate depends on. Names joined with
 * "+" apply together; a comma list plays every scene once per arm.
 */
type Params = { system?: unknown; messages: Array<{ role: string; content: unknown }>; tools?: unknown };
type Block = { type: string; text?: string };

const mapText = (v: unknown, fn: (t: string) => string): unknown =>
  typeof v === 'string' ? fn(v) : Array.isArray(v) ? v.map((b: Block) => (typeof b.text === 'string' ? { ...b, text: fn(b.text) } : b)).filter((b: Block) => b.text !== '') : v;
const cut = (p: Params, from: string, to: string, put = ''): Params => {
  let hit = false;
  const system = mapText(p.system, (t) => {
    const a = t.indexOf(from);
    const b = a < 0 ? -1 : t.indexOf(to, a);
    if (b < 0) return t;
    hit = true;
    return t.slice(0, a) + put + t.slice(b + to.length);
  });
  if (!hit) throw new Error(`ablate: "${from.slice(0, 30)}" is not in the prompt`);
  return { ...p, system };
};
const says = (p: Params, fn: (t: string) => string): Params => ({ ...p, messages: p.messages.map((m) => (m.role === 'user' ? { ...m, content: mapText(m.content, fn) } : m)) });
const tail = (p: Params, note: string): Params => {
  const messages = p.messages.slice();
  const last = messages[messages.length - 1];
  const content = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : (last.content as Block[]);
  messages[messages.length - 1] = { ...last, content: [...content, { type: 'text', text: note }] };
  return { ...p, messages };
};
const day = (): string => new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const half = (): string => {
  const d = new Date(Math.round(Date.now() / 1_800_000) * 1_800_000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const NOW = /\n?\[now: [^\]]*\]/;

const VARIANTS: Record<string, (p: Params) => Params> = {
  // The clock: the tail stamp, the per-line stamps, both.
  notail: (p) => says(p, (t) => t.replace(NOW, '')),
  noclock: (p) => cut(says(p, (t) => t.replace(NOW, '').replace(/^\[\d+ \w+ \d\d:\d\d\] /gm, '')), 'The current date and time is', '\n'),
  // The hour in one place only: once in the status block, rounded to the half
  // hour, or on the first player line of the window.
  coarse: (p) => cut(says(p, (t) => t.replace(NOW, '').replace(/^\[(\d+ \w+) \d\d:\d\d\] /gm, '[$1] ')), 'The current date and time is', '\n', `It is ${day()}, around ${half()}.\n`),
  clocktool: (p) => cut(says(p, (t) => t.replace(NOW, '').replace(/^\[(\d+ \w+) \d\d:\d\d\] /gm, '[$1] ')), 'The current date and time is', '\n', `Today is ${day()}. You can look at the clock with clock() when the player asks what time it is or you need the time for a plan.\n`),
  firststamp: (p) => {
    let seen = false;
    return cut(says(p, (t) => t.replace(NOW, '').replace(/^\[\d+ \w+ \d\d:\d\d\] /gm, (m) => (seen ? '' : ((seen = true), m)))), 'The current date and time is', '\n', `Today is ${day()}.\n`);
  },
  // The prompt: the self-harm sentence, the memory check read last.
  nocrisis: (p) => cut(p, 'When the user mentions self-harm', 'local crisis line. '),
  nolimits: (p) => cut(p, 'HARD LIMITS', 'every time.'),
  noask: (p) => cut(p, 'Ask about the player when it fits', 'random small talk.'),
  nomemcheck: (p) => cut(p, 'Memory check:', 'just reply.'),
  // One line after the last message.
  asked: (p) => tail(p, '[you asked how they are doing a moment ago. what they said next is their answer]'),
};

export function ablate<T>(names: string, params: T): T {
  let p = params as unknown as Params;
  for (const n of names.split('+').filter((x) => x && x !== 'control')) {
    if (!VARIANTS[n]) throw new Error(`PROBE_ABLATE: no variant ${n}`);
    p = VARIANTS[n](p);
  }
  return p as unknown as T;
}
