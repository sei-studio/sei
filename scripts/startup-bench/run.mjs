#!/usr/bin/env node
/**
 * T723 startup bench: launch the BUILT app (dist/, `npm run build` first)
 * under xvfb on a synthetic userData (makeFixture.ts) and read main's
 * `[sei] startup: <phase> +<ms>ms` lines. Prints the median and p90 of the
 * bootstrap_start -> migrations phase (the field's "migrations" phase) and its
 * sub-spans, then kills the app once ipc_ready has been stamped.
 *
 * Analytics stay off: POSTHOG_KEY is forced empty for the child.
 *
 * T744: `--until first_view` waits for the renderer's first view instead and
 * also prints the main-window spans (window_create_start -> ready_to_show)
 * and the renderer's own phases (ms since its navigation start), the
 * `[sei] startup: renderer ...` line.
 *
 * Usage: node scripts/startup-bench/run.mjs [--runs 15] [--shape current|legacy] [--chars 12] [--until ipc_ready|first_view]
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};
const runs = Number(arg('runs', '15'));
const shape = arg('shape', 'current');
const chars = arg('chars', '12');
const until = arg('until', 'ipc_ready');
const PROFILE = 'Sei Bench';

function launchOnce(configHome) {
  return new Promise((resolve) => {
    const env = { ...process.env, POSTHOG_KEY: '', POSTHOG_HOST: '', XDG_CONFIG_HOME: configHome, SEI_DEV_USERDATA: PROFILE };
    const child = spawn('xvfb-run', ['-a', path.join(repo, 'node_modules/.bin/electron'), '--no-sandbox', repo], {
      cwd: repo,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const marks = {};
    const extra = {};
    let buf = '';
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ }
      resolve({ marks, extra });
    };
    const onData = (d) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        const m = line.match(/\[sei\] startup: (\w+) \+(\d+)ms/);
        if (m) marks[m[1]] = Number(m[2]);
        const fv = line.match(/\[sei\] startup: first_view \S+ \+(\d+)ms/);
        if (fv) marks.first_view = Number(fv[1]);
        const s = line.match(/\[sei\] boot migrations: (.*)$/);
        if (s) extra.steps = s[1];
        const r = line.match(/\[sei\] startup: renderer (\d+)ms: (.*)$/);
        if (r) {
          extra.renderer = { renderer_ms: Number(r[1]) };
          for (const kv of r[2].split(' ')) {
            const [k, v] = kv.split('=');
            if (k && v !== undefined) extra.renderer[k] = Number(v);
          }
        }
        if (until === 'ipc_ready' && m && m[1] === 'ipc_ready') setTimeout(finish, 200);
        if (until === 'first_view' && r) setTimeout(finish, 200);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', finish);
    setTimeout(finish, 45_000);
  });
}

const q = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))];
};

const spans = [
  ['bootstrap_start', 'migrations'],
  // T780: the field's "main import" phase (the app graph boot.ts loads),
  // and where the work it no longer does lands.
  ['app_import_start', 'app_imported'],
  ['app_imported', 'ready'],
  ['app_import_start', 'window_created'],
  ['app_import_start', 'ipc_ready'],
  ['bootstrap_start', 'window_create_start'],
  ['window_create_start', 'window_created'],
  ['window_created', 'scope'],
  // 261231: what the boot-scope step consists of.
  ['window_created', 'scope_yield_done'],
  ['supabase_load_start', 'supabase_loaded'],
  ['session_file_read', 'scope'],
  ['scope', 'migrations'],
  ['migrations', 'ipc_ready'],
  ['scope', 'ipc_ready'],
  ['bootstrap_start', 'ipc_ready'],
  ...(until === 'first_view'
    ? [
        ['window_created', 'ready_to_show'],
        ['window_create_start', 'ready_to_show'],
        ['migrations', 'ready_to_show'],
        ['window_create_start', 'ipc_ready'],
        ['window_create_start', 'first_view'],
      ]
    : []),
];
const rendererPhases = {};
const results = spans.map(() => []);
const work = mkdtempSync(path.join(tmpdir(), 'sei-startup-bench-'));
try {
  for (let r = 0; r < runs; r++) {
    // Fresh fixture every run: the legacy shape migrates on its first launch.
    execFileSync(
      path.join(repo, 'node_modules/.bin/tsx'),
      [path.join(repo, 'scripts/startup-bench/makeFixture.ts'), path.join(work, PROFILE), shape, chars],
      { stdio: 'ignore' },
    );
    const { marks, extra } = await launchOnce(work);
    if (marks.migrations === undefined) {
      console.log(`run ${r}: no migrations mark (marks: ${JSON.stringify(marks)})`);
      continue;
    }
    spans.forEach(([a, b], i) => {
      if (marks[a] !== undefined && marks[b] !== undefined) results[i].push(marks[b] - marks[a]);
    });
    for (const [k, v] of Object.entries(extra.renderer ?? {})) (rendererPhases[k] ??= []).push(v);
    console.log(`run ${r}: bootstrap_start->migrations ${marks.migrations - marks.bootstrap_start} ms, scope->migrations ${marks.migrations - marks.scope} ms${extra.steps ? `  [${extra.steps}]` : ''}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(`\n${shape} profile, ${chars} characters, ${results[0].length} runs (first run included)`);
spans.forEach(([a, b], i) => {
  if (results[i].length) console.log(`${(a + ' -> ' + b).padEnd(42)} p50 ${q(results[i], 0.5)} ms   p90 ${q(results[i], 0.9)} ms`);
});
if (Object.keys(rendererPhases).length) {
  console.log('\nrenderer phases (ms since its navigation start)');
  for (const [k, xs] of Object.entries(rendererPhases)) {
    console.log(`${('renderer ' + k).padEnd(42)} p50 ${q(xs, 0.5)} ms   p90 ${q(xs, 0.9)} ms   (n ${xs.length})`);
  }
}
