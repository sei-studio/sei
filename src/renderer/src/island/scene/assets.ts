/** Addresses of the picture data. Only the addresses are in the bundle; the files are read when a scene is made. */
const FILES = import.meta.glob<string>('./assets/**/*.{bin,png}', { eager: true, query: '?url&no-inline', import: 'default' });

export function assetUrl(name: string): string {
  const u = FILES[`./assets/${name}`];
  if (!u) throw new Error(`island: no file ${name}`);
  return u;
}

export const FIGURES: string[] = Object.keys(FILES).filter((k) => k.startsWith('./assets/people/')).map((k) => k.slice(16, -4)).sort();
