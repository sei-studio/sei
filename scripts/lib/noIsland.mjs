/**
 * Keeps the island home (T845) out of builds that do not offer it.
 *
 * App.tsx reads the flag at build time, so the bundler drops the island's code
 * by itself. It has already loaded the files by then, though, and every
 * picture and mesh they name is written to the build anyway (4.4 MB). This
 * plugin answers the import with nothing before any of that is read, and stops
 * the build if something of the island got in some other way.
 */

/** The one import in App.tsx that leads to the island. */
export const ISLAND_IMPORT = './island/IslandRoot';
const STUB = '\0no-island';
const SCENE = /[\\/]?src[\\/]island[\\/](scene|figure|looks?)[\\/]/;

/** Vite plugin for the renderer. Reads the value App.tsx compares: import.meta.env.VITE_SEI_ISLAND. */
export function noIsland() {
  let off = true;
  return {
    name: 'sei:no-island',
    enforce: 'pre',
    configResolved(config) {
      off = config.env.VITE_SEI_ISLAND !== '1';
    },
    resolveId(id) {
      return off && id === ISLAND_IMPORT ? STUB : null;
    },
    load(id) {
      return id === STUB ? 'export default () => null;' : null;
    },
    generateBundle(_options, bundle) {
      if (!off) return;
      const found = Object.values(bundle)
        .filter((f) => (f.type === 'asset' ? f.originalFileNames : f.moduleIds).some((n) => SCENE.test(n)))
        .map((f) => f.fileName);
      if (found.length > 0) {
        this.error(`${found.length} files of the island home are in a build without VITE_SEI_ISLAND=1 (${found.slice(0, 3).join(', ')}). See scripts/lib/noIsland.mjs.`);
      }
    },
  };
}
