// Ships supabase-js inside dist/main as ONE CommonJS file (261231, launch
// speed). In a packaged app every node_modules package is unpacked next to
// app.asar (electron-builder.yml asarUnpack), so loading the package opened
// about 40 separate files during the launch, each its own open, read and, on
// Windows, antivirus check. The bundle lives in app.asar, which is open
// already. Same code as the package's own `require` entry, except that esbuild
// takes tslib's ES module build (same helpers). Names are kept (whitespace and
// syntax are shortened, identifiers are not).
//
// src/main/auth/supabaseSdk.ts loads it, and falls back to the package.
import { build } from 'esbuild';

/** What supabaseSdk.ts reads; the plugin puts the emitted file's URL there. */
export const BUNDLE_URL_TOKEN = 'import.meta.env.SEI_SUPABASE_BUNDLE';
export const BUNDLE_FILE = 'supabase-js.cjs';

/** @returns {Promise<{ code: string, inputs: string[], externals: string[] }>} */
export async function bundleSupabase(root = process.cwd()) {
  const out = await build({
    stdin: { contents: "module.exports = require('@supabase/supabase-js');", resolveDir: root, loader: 'js' },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    minifyWhitespace: true,
    minifySyntax: true,
    legalComments: 'inline',
    metafile: true,
    write: false,
    logLevel: 'silent',
  });
  const externals = Object.values(out.metafile.outputs)
    .flatMap((o) => o.imports)
    .filter((i) => i.external)
    .map((i) => i.path);
  return { code: out.outputFiles[0].text, inputs: Object.keys(out.metafile.inputs), externals };
}

/** Rollup plugin for the main build: emits the file and hands supabaseSdk.ts its URL. */
export function supabaseBundlePlugin() {
  let ref = '';
  return {
    name: 'sei-supabase-bundle',
    enforce: /** @type {const} */ ('pre'),
    async buildStart() {
      const { code } = await bundleSupabase();
      ref = this.emitFile({ type: 'asset', fileName: BUNDLE_FILE, source: code });
    },
    /** @param {string} code @param {string} id */
    transform(code, id) {
      if (!/[\\/]auth[\\/]supabaseSdk\.ts$/.test(id)) return null;
      if (!code.includes(BUNDLE_URL_TOKEN)) this.error(`${id}: ${BUNDLE_URL_TOKEN} not found`);
      return { code: code.replaceAll(BUNDLE_URL_TOKEN, `import.meta.ROLLUP_FILE_URL_${ref}`), map: null };
    },
  };
}
