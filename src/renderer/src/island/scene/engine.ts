/**
 * Draws the island. Give it the loaded data and a canvas; it knows nothing about clocks, clicks or the app.
 *
 * Ported from the approved page. The still things are drawn once per turn at double size, one real sample per pixel is kept,
 * and the light pass on top (water, fire, outlines, people) runs as often as something moves.
 */
import {
  type Object3D, BufferAttribute, BufferGeometry, Camera, Color, DataTexture, DoubleSide, GLSL3, Mesh, NearestFilter, NoBlending, NormalBlending, Points, RawShaderMaterial, RGBAFormat, Scene, Texture,
  UnsignedByteType, Vector2, Vector3, Vector4, WebGLRenderer, WebGLRenderTarget, type IUniform, type ShaderMaterialParameters,
} from 'three';
import * as S from './shaders';
import { AXIS, camera, project, STEP, viewOf, type Cam, type Origin, startSteps } from './camera';
import { FALLS, LAND, LIGHTS, lowerBy, MODELS, PIVOT, ROCKS, UNDER, WATER, type Item } from './layout';
import { lab, R, type Vec3 } from './math';
import { CELL_H, CELL_W, points, type Data, type FallPicture, type Figure, type Land } from './load';
import { FALL_ID, WATER_ID, type Drawn, type Look } from './hit';
import { Frost } from './frost';
import { iceAt } from './winter';
import { bitsAt, PART, PORTAL_MODEL, stepAt, type Bit } from './portal';

/** A figure to draw. */
export interface Actor { id: string; at: Vec3; row: number; frame: number; sheet: Figure; /** 0 on whole picture pixels like the ground, 1 anywhere between (only while the camera glides) */ free?: number }
/** A thing somebody has: a picture that hangs on a foot, theirs or its own. Never clicked. */
export interface Extra {
  at: Vec3;
  tex: Texture;
  /** its part of the texture, and where that comes, in pixels from the foot */
  u: number; w: number; h: number; dx: number; dy: number;
  /** half the width of its shadow, 0 none */
  shade: number;
  /** before (-1) or after (1) the figures at the same distance */
  over: number;
  /** like the figure that has it */
  free?: number;
}

/** Row of the sky picture that lies behind the middle of the island. */
const SKY_ROW = 1000 + 300;

const tex = (d: Uint8Array, w: number, h: number): DataTexture => {
  const t = new DataTexture(d, w, h, RGBAFormat, UnsignedByteType, undefined, undefined, undefined, NearestFilter, NearestFilter);
  t.needsUpdate = true;
  return t;
};
const labTex = ({ px, w, h }: FallPicture): DataTexture => {
  const o = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) { const c = lab(px[i * 3], px[i * 3 + 1], px[i * 3 + 2]); o[i * 4] = c[0] * 255 + 0.5; o[i * 4 + 1] = (c[1] + 0.25) * 510 + 0.5; o[i * 4 + 2] = (c[2] + 0.25) * 510 + 0.5; o[i * 4 + 3] = 255; }
  return tex(o, w, h);
};
const paletteTex = (palette: Uint8Array): DataTexture => {
  const o = new Uint8Array(512 * 512 * 4), n = palette[0] + 1;
  for (let i = 0; i < 262144; i++) { const q = 1 + palette[1 + n * 3 + i] * 3; o[i * 4] = palette[q]; o[i * 4 + 1] = palette[q + 1]; o[i * 4 + 2] = palette[q + 2]; o[i * 4 + 3] = 255; }
  return tex(o, 512, 512);
};
type Uniforms = Record<string, IUniform>;
const material = (vertexShader: string, fragmentShader: string, uniforms: Uniforms, extra: ShaderMaterialParameters = {}): RawShaderMaterial =>
  new RawShaderMaterial({ glslVersion: GLSL3, vertexShader, fragmentShader, uniforms, side: DoubleSide, blending: NoBlending, ...extra });
const FLAT: ShaderMaterialParameters = { depthTest: false, depthWrite: false };

export class Engine {
  yaw = 0;
  /** where the middle of the screen lies on the island, in tiles from the pivot */
  pan: [number, number] = [0, 0];
  /** screen pixels per picture pixel */
  k = 1;
  /** the k that shows the whole island */
  private whole = 1;
  private near = 1;
  /** The k the whole town is seen with. The idle camera and the desktop keep the smaller one. */
  get fit(): number { return this.roomy && !this.glides ? this.near : this.whole; }
  /** the k that shows every land too; the same where that fits in */
  private least = 1;
  cw = 1;
  ch = 1;
  dpr = 1;
  /** 2: smooth picking of samples, 1: quick, for slow graphics while turning */
  fine: 1 | 2 = 2;
  time = 0;
  /** number of the building with a light line round it */
  selected = 0;
  /** 0..1: how far the things in front of buildings have faded */
  ghost = 0;
  ghostReady = false;
  night = 0;
  flame = 1;
  dirty = true;
  /** The camera glides: the picture moves by parts of a screen pixel, and people are drawn on the screen itself, not on the pixels of the ground. */
  glides = false;
  actors: Actor[] = [];
  extras: Extra[] = [];
  /** Changes when land comes: the picture is bigger then. */
  origin: Origin = [PIVOT[0], PIVOT[1], 0, 0];

  private readonly r: WebGLRenderer;
  private readonly none = new Camera();
  private readonly still = new Scene();
  private readonly folk = new Scene();
  private readonly men: { mesh: Mesh; actor: Actor | Extra | Bit | null; shadow: boolean }[] = [];
  private readonly portal: Item | undefined;
  private readonly manGeo = new BufferGeometry();
  private readonly quadGeo = new BufferGeometry();
  private readonly uCam = { value: new Vector4() };
  private readonly uBuf = { value: new Vector2() };
  private readonly uC = { value: new Vector4() };
  private W = 0;
  private H = 0;
  private big!: WebGLRenderTarget;
  private A!: WebGLRenderTarget;
  private B: WebGLRenderTarget | null = null;
  private S: WebGLRenderTarget | null = null;
  private readonly shared: Uniforms;
  private readonly uWinter = { value: 0 };
  private readonly uFlakes = { value: 0 };
  /** the snow of each shape, made when it is first seen in winter */
  private readonly snow = new WeakMap<BufferGeometry, BufferGeometry | null>();
  private icicles: Points[] = [];
  private cold: { palette: DataTexture; day?: DataTexture; night?: DataTexture } | null = null;
  private warm!: DataTexture;
  private readonly pm: RawShaderMaterial;
  private readonly res: RawShaderMaterial;
  private readonly light: RawShaderMaterial;
  private readonly man: RawShaderMaterial;
  private readonly blit: RawShaderMaterial;
  private readonly quads: Record<'res' | 'light' | 'blit', Scene>;
  private readonly box: Vec3[] = [];
  /** The same for land that came later. The town is framed without it, so that the houses never get smaller on the screen. */
  private more: Vec3[] = [];
  private readonly houses = new Map<number, Points>();
  private things: Points[] = [];
  private lands: { o: Object3D[]; free: () => void }[] = [];
  private readonly trash: { dispose(): void }[] = [];
  private sky: DataTexture;
  private zoomed = false;

  constructor(canvas: HTMLCanvasElement, private readonly data: Data, private readonly items: Item[], private readonly frost = new Frost(), /** In a window, where a large one is filled. */ private readonly roomy = false) {
    const r = (this.r = new WebGLRenderer({ canvas, antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: false }));
    r.autoClear = false;
    this.sky = data.sky;
    this.portal = items.find((i) => i.model === PORTAL_MODEL);
    const keep = <T extends { dispose(): void }>(o: T): T => { this.trash.push(o); return o; };
    this.quadGeo.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    keep(this.quadGeo);

    // how far the island reaches, for framing. Hanging plants do not count
    const box = this.box;
    for (const b of LAND) for (const x of b.x) for (const y of b.y) box.push([x, y, b.z], [x, y, b.bottom]);
    for (const u of UNDER) box.push([u[0], u[1], u[3] - u[4]]);
    for (const t of items) { const [a, b] = MODELS[t.model].box; for (const x of [a[0], b[0]]) for (const y of [a[1], b[1]]) for (const z of [a[2], b[2]]) box.push([t.at[0] + x * 0.8, t.at[1] + y * 0.8, t.at[2] + z]); }
    const shared: Uniforms = (this.shared = { uCam: this.uCam, uC: this.uC, uBuf: this.uBuf, uWinter: this.uWinter });

    // everything that stands
    this.pm = keep(material(S.pointVS, S.pointFS, { ...shared, uLo: { value: new Vector3() }, uAt: { value: new Vector3() }, uTurn: { value: new Vector3(1, 0, 0) }, uId: { value: 0 } }));
    for (const i of items) { const m = data.models.get(i.model)!, o = this.put(m.geo, m.lo, i.at, i.turn, i.half, i.id, i.model); if (i.building) this.houses.set(i.id, o); }
    for (const m of data.models.values()) keep(m.geo);
    const { land } = data;
    this.putLand(land, [0, 0, 0], keep);
    const wet = new Mesh(keep(waterGeometry()), keep(material(S.wetVS, S.wetFS, shared)));
    wet.frustumCulled = false;
    this.still.add(wet);

    this.res = keep(material(S.quadVS, S.resolveFS, { tA: { value: null }, tB: { value: null }, uSS: { value: 2 } }, FLAT));

    // the moving part
    const v4 = (a: number[][]): Vector4[] => a.map((q) => new Vector4(...q)), T = data.water.map((c) => new Vector3(...c));
    const rocks = ROCKS.map((p) => [...p, 0]);
    const uLP = { value: Array.from({ length: S.SPARE }, () => new Vector4()) }, uLN = { value: 0 };
    const uNight = { value: 0 }, uFlame = { value: 1 }, tSky = { value: this.sky as Texture }, tSkyN = { value: this.sky as Texture };
    this.light = keep(material(S.quadVS, S.sceneFS(WATER.length, FALLS.length, Math.max(1, rocks.length), LIGHTS), {
      uCam: this.uCam, uC: this.uC, uWinter: this.uWinter, uFlakes: this.uFlakes, uLP, uLN, uNight, uFlame, tSky, tSkyN,
      tA: { value: null }, tB: { value: null }, tA2: { value: null }, tB2: { value: null },
      tPal: { value: (this.warm = keep(paletteTex(data.palette))) }, tSide: { value: keep(labTex(data.falls.side)) }, tMist: { value: keep(labTex(data.falls.mist)) },
      tGate: { value: keep(labTex(data.portal.colours)) }, uStep: { value: 0 },
      uOff: { value: new Vector2() }, uSize: { value: new Vector2() }, uSky: { value: new Vector2() }, uPh: { value: 0 }, uT: { value: 0 }, uGhost: { value: 0 }, uSel: { value: 0 }, uSelOn: { value: 0 }, uLine: { value: 1 },
      wR: { value: v4(WATER.map((q) => [...q.x, ...q.y])) }, wZ: { value: v4(WATER.map((q) => [q.z, q.flow[1] === 'y' ? 1 : 0, q.round ?? 0, 0])) },
      fA: { value: v4(FALLS.map((f) => [f.at, ...f.span, f.top])) }, fB: { value: v4(FALLS.map((f) => [f.foot, f.side[1] === 'y' ? 1 : 0, f.side[0] === '+' ? 1 : -1, f.mist ? 1 : 0])) },
      rock: { value: v4(rocks.length ? rocks : [[0, 0, -99, 0]]) }, W0: { value: T[0] }, W1: { value: T[1] }, W2: { value: T[2] }, WW: { value: T[3] },
    }, FLAT));
    this.manGeo.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), 3));
    this.manGeo.setIndex([0, 1, 2, 1, 3, 2]);
    keep(this.manGeo);
    const { uOff, uSize } = this.light.uniforms;
    this.man = keep(material(S.manVS, S.manFS(LIGHTS), {
      uWinter: this.uWinter, uLP, uLN, uNight, uFlame, uOff, uSize, tMan: { value: null }, tA: { value: null }, tB: { value: null }, uBox: { value: new Vector4() }, uView: { value: new Vector4() }, uPad: { value: 0 }, uPart: { value: 0 }, uCell: { value: new Vector2() }, uFoot: { value: new Vector3() }, uShadow: { value: 0 }, uBit: { value: -1 }, uRim: { value: 0 }, uSel: { value: 0 }, uFade: { value: 1 }, uWorld: { value: new Vector3() },
    }, { ...FLAT, transparent: true, blending: NormalBlending }));
    keep(data.portal.parts.tex);
    this.blit = keep(material(S.quadVS, S.blitFS, { uNight, tSky, tSkyN, tS: { value: null }, uK: { value: new Vector3() }, uSh: { value: new Vector2() }, uSky: { value: new Vector2() } }, FLAT));
    const quad = (m: RawShaderMaterial): Scene => { const o = new Mesh(this.quadGeo, m), s = new Scene(); o.frustumCulled = false; s.add(o); return s; };
    this.quads = { res: quad(this.res), light: quad(this.light), blit: quad(this.blit) };
    this.frame();
  }

  private put(geo: BufferGeometry, lo: Vec3, at: Vec3, turn: number, half: number, id: number, model = ''): Points {
    const { pm } = this, o = new Points(geo, pm), a = (turn * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    o.frustumCulled = false;
    o.userData = { id, lo, model };
    o.onBeforeRender = () => { const u = pm.uniforms; u.uLo.value.set(...(o.userData.lo as Vec3)); u.uAt.value.set(...at); u.uTurn.value.set(c, s, half); u.uId.value = id; pm.uniformsNeedUpdate = true; };
    this.still.add(o);
    this.snowfall(o);
    return o;
  }
  /** The snow on one thing: drawn with it, gone with it. It comes a moment later when it was never needed before. */
  private snowfall(o: Points): void {
    o.clear();
    if (!this.uWinter.value || o.userData.model === '-') return;
    const g = o.geometry as BufferGeometry, had = this.snow.get(g);
    if (had) { this.cover(o, had); return; }
    if (had === null) return; // on its way
    this.snow.set(g, null);
    let gone = false;
    g.addEventListener('dispose', () => { gone = true; this.snow.get(g)?.dispose(); });
    const a = (n: string): never => g.getAttribute(n).array as never;
    void this.frost.snow({ P: a('aP'), N: a('aN'), C: a('aC'), V: a('aV') }, o.userData.model as string).then((part) => {
      if (gone) return;
      const s = points(part);
      this.snow.set(g, s);
      if (!this.uWinter.value) return;
      for (const t of this.still.children) if (t instanceof Points && t.geometry === g) this.cover(t, s);
      this.redraw();
    });
  }
  private cover(o: Points, s: BufferGeometry): void {
    const c = new Points(s, this.pm);
    c.frustumCulled = false;
    c.renderOrder = 1; // where it lies on a cube of the same place, it is the one that is seen
    c.onBeforeRender = o.onBeforeRender;
    o.clear();
    o.add(c);
  }
  /** Something came by itself and wants to be seen. */
  onChange: () => void = () => {};
  private redraw(): void { this.dirty = true; this.ghostReady = false; this.onChange(); }

  /** Winter or not. Settles when the land has turned; the snow on the houses follows one by one, the first time. */
  async setWinter(on: boolean): Promise<void> {
    this.winter = on;
    if (on && !this.cold) {
      const [palette] = await Promise.all([this.frost.palette(this.data.palette), this.frost.sky(bytesOf(this.sky), false)]);
      if (!this.cold) { this.cold = { palette: paletteTex(palette) }; this.trash.push(this.cold.palette); }
    }
    if (on && !this.ice) { // one waterfall at a time: together they hold the window for a tenth of a second
      const ice: NonNullable<Engine['ice']> = [];
      for (const f of FALLS) { await new Promise((r) => setTimeout(r)); const { lo, ...part } = iceAt(f, R); ice.push({ g: points(part), lo }); }
      if (!this.ice) { this.ice = ice; this.trash.push(...ice.map((i) => i.g)); }
    }
    if (this.winter !== on || !!this.uWinter.value === on) return;
    this.uWinter.value = on ? 1 : 0;
    this.flakes = this.falling;
    this.light.uniforms.tPal.value = on ? this.cold!.palette : this.warm;
    void this.skies();
    for (const o of [...this.still.children]) if (o instanceof Points) this.snowfall(o);
    this.still.remove(...this.icicles);
    this.icicles = on ? this.ice!.map(({ g, lo }) => this.put(g, lo, [0, 0, 0], 0, 0, 0, '-')) : [];
    this.redraw();
  }
  /** Falling snow, in winter. */
  set flakes(on: boolean) { this.falling = on; this.uFlakes.value = on && this.uWinter.value ? 1 : 0; }
  private falling = true;
  private winter = false;
  private ice: { g: BufferGeometry; lo: Vec3 }[] | null = null;
  private warmNight: DataTexture | null = null;
  /** The two skies of the season; a cold one that is not there yet is the usual one until it is. */
  private async skies(): Promise<void> {
    const show = (): void => {
      const u = this.light.uniforms, c = this.uWinter.value ? this.cold : null;
      u.tSky.value = c?.day ?? this.sky;
      if (this.warmNight) u.tSkyN.value = c?.night ?? this.warmNight;
    };
    show();
    if (!this.uWinter.value) return;
    for (const [key, from] of [['day', this.sky], ['night', this.warmNight]] as const) {
      const c = this.cold!;
      if (!from || c[key]) continue;
      const d = await this.frost.sky(bytesOf(from), key === 'night'), i = from.image as { width: number; height: number };
      if (!c[key]) this.trash.push((c[key] = tex(d, i.width, i.height)));
      show();
      this.onChange();
    }
  }
  private putLand(land: Land, [x, y, z]: Vec3, keep: <T extends { dispose(): void }>(o: T) => T): Object3D[] {
    const out: Object3D[] = [];
    if (x || y || z) land.geo.translate(x, y, z);
    if (land.hang) { const e = -8 - 0.5 / R; out.push(this.put(keep(land.hang), [e, e, e], [x, y, z], 0, 0, 0, '-')); }
    const m = new Mesh(keep(land.geo), keep(material(S.landVS, S.landFS, { ...this.shared, tLand: { value: keep(tex(land.px, land.w, land.h)) } })));
    m.frustumCulled = false;
    this.still.add(m);
    out.push(m);
    return out;
  }
  /** Makes the picture big enough for everything there is. */
  private frame(): void {
    let w = 0, up = 0, dn = 0;
    for (let a = 0; a < 360; a += 3) { const e = this.reach(a, true); w = Math.max(w, -e[0], e[1]); up = Math.max(up, -e[2]); dn = Math.max(dn, e[3]); }
    const W = Math.ceil(w + 12) * 2, H = Math.ceil(up + dn + 90);
    if (W === this.W && H === this.H) return;
    this.W = W; this.H = H;
    this.origin = [PIVOT[0], PIVOT[1], W / 2, Math.ceil(up + 14)];
    this.uC.value.set(...this.origin);
    const target = (tw: number, th: number, depthBuffer: boolean): WebGLRenderTarget => new WebGLRenderTarget(tw, th, { count: 2, depthBuffer, stencilBuffer: false, minFilter: NearestFilter, magFilter: NearestFilter, generateMipmaps: false });
    for (const t of [this.big, this.A, this.B]) t?.dispose();
    this.B = null;
    this.big = target(W * 2, H * 2, true);
    this.A = target(W, H, false);
    const r = this.res.uniforms, u = this.light.uniforms;
    [r.tA.value, r.tB.value] = this.big.textures;
    [u.tA.value, u.tB.value] = this.A.textures;
    [u.tA2.value, u.tB2.value] = this.A.textures;
    this.dirty = true;
    this.ghostReady = false;
    this.ghost = 0;
  }

  // ---- what comes by and by. The shapes belong to whoever hands them over, lands to the engine

  /** A house as its owner made it; null: as it was painted. */
  setHouse(id: number, shape: { geo: BufferGeometry; lo: Vec3 } | null): void {
    const o = this.houses.get(id), i = this.items.find((q) => q.id === id);
    if (!o || !i) return;
    const s = shape ?? this.data.models.get(i.model)!;
    o.geometry = s.geo;
    o.userData.lo = s.lo;
    this.snowfall(o);
    this.dirty = true;
  }
  setThings(list: readonly { shape: { geo: BufferGeometry; lo: Vec3 } | string; at: Vec3; turn?: number }[]): void {
    this.still.remove(...this.things);
    this.things = list.flatMap(({ shape, at, turn = 0 }) => { const s = typeof shape === 'string' ? this.data.models.get(shape) : shape; return s ? [this.put(s.geo, s.lo, at, turn, 0, 0, typeof shape === 'string' ? shape : 'thing')] : []; });
    this.dirty = true;
  }
  setLands(list: readonly { land: Land; at: Vec3 }[]): void {
    for (const l of this.lands) { this.still.remove(...l.o); l.free(); }
    this.more = [];
    this.lands = list.map(({ land, at }) => {
      const own: { dispose(): void }[] = [], o = this.putLand(land, at, (x) => { own.push(x); return x; });
      land.geo.computeBoundingBox();
      const { min, max } = land.geo.boundingBox!;
      for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z + 2.3]) this.more.push([x, y, z]);
      return { o, free: () => { for (const x of own) x.dispose(); } };
    });
    this.frame();
    this.dirty = true;
    if (this.cw > 1) this.size(this.cw, this.ch, this.dpr);
  }
  setLamps(list: readonly Vec3[]): void {
    const u = this.light.uniforms, n = Math.min(list.length, S.SPARE);
    list.slice(0, n).forEach((p, i) => { (u.uLP.value as Vector4[])[i].set(...p, 1.15); });
    u.uLN.value = n;
  }

  get cam(): Cam { return camera(this.yaw); }
  /** 0..7 */
  get view(): number { return viewOf(this.yaw); }
  get resting(): boolean { return Math.abs(this.yaw / STEP - Math.round(this.yaw / STEP)) < 1e-6; }
  get memory(): { textures: number; geometries: number } { return { ...this.r.info.memory }; }

  setNightSky(sky: DataTexture): void {
    this.trash.push(sky);
    this.warmNight = sky;
    void this.skies();
  }

  /** left, right, top, bottom of the island round the pivot, seen from this side */
  reach(deg: number, all = false): [number, number, number, number] {
    const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), e: [number, number, number, number] = [1e9, -1e9, 1e9, -1e9], [px, py] = PIVOT;
    for (const [x, y, z] of all ? [...this.box, ...this.more] : this.box) {
      const X = (x - px) * c - (y - py) * s, Y = (x - px) * s + (y - py) * c, u = (X - Y) * 24, v = (X + Y) * 12 - z * 29.3939;
      if (u < e[0]) e[0] = u; if (u > e[1]) e[1] = u; if (v < e[2]) e[2] = v; if (v > e[3]) e[3] = v;
    }
    return e;
  }

  /** Canvas size in its own pixels. */
  size(w: number, h: number, dpr: number): void {
    this.cw = w; this.ch = h; this.dpr = dpr;
    this.r.setPixelRatio(1);
    this.r.setSize(w, h, false);
    const f = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => this.reach(n * STEP));
    ({ whole: this.whole, near: this.near } = startSteps(f, w, h));
    if (this.more.length) { const g = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => this.reach(n * STEP, true)); this.least = Math.min(this.whole, Math.max(1, Math.floor(Math.min(w / (2 * Math.max(...g.map((e) => Math.max(e[1], -e[0])))), h / (2 * Math.max(...g.map((e) => Math.max(e[3] - AXIS, AXIS - e[2])))))))); } else this.least = this.whole;
    this.applyK(this.zoomed ? Math.max(this.k, this.least) : this.fit);
  }

  private applyK(k: number): void {
    this.k = k;
    const w = Math.ceil(this.cw / k) + 2, h = Math.ceil(this.ch / k) + 2;
    // On its way from one size to another it needs another part of the same picture each time, not another picture.
    if (k % 1 && this.S && this.S.width >= w && this.S.height >= h) this.S.viewport.set(0, 0, w, h);
    else if (!this.S || this.S.width !== w || this.S.height !== h || this.S.viewport.z !== w || this.S.viewport.w !== h) {
      this.S?.dispose();
      this.S = new WebGLRenderTarget(w, h, { depthBuffer: false, minFilter: NearestFilter, magFilter: NearestFilter, generateMipmaps: false });
    }
    this.light.uniforms.uSize.value.set(w, h);
  }

  /** the largest k there is */
  get most(): number { return Math.max(this.fit + 2, Math.ceil(2.7 * this.dpr)); }
  /** Another k where the pan is left as it is, for a view that is put together elsewhere. */
  level(k: number, sunk = k > this.fit ? 0 : 1): void { this.sunk = sunk; this.zoomed = k !== this.fit; if (k !== this.k) this.applyK(k); }
  /** How much of `low` counts while the camera is on its way from the whole town to a closer look. */
  private sunk = 1;

  /** Whole steps only, so pixels stay square; the spot at (x, y) stays where it is. True when something changed. */
  zoom(k: number, x: number, y: number): boolean {
    k = Math.min(Math.max(Math.round(k), this.least), this.most);
    if (k === this.k) return false;
    const a = (x - this.cw / 2) * (1 / this.k - 1 / k), b = (y - this.ch / 2) * (1 / this.k - 1 / k);
    const low = this.low;
    this.zoomed = k !== this.fit;
    this.applyK(k);
    if (k > this.fit) this.pan = this.held(this.yaw, -a, low - b); else this.pan = [0, 0];
    return true;
  }

  /** The pan after a drag by (du, dv) picture pixels; the middle of the screen never leaves the island. */
  held(yaw: number, du = 0, dv = 0): [number, number] {
    const e = this.reach(yaw, this.zoomed), a = (yaw * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), lx = ((e[1] - e[0]) / 2) * 0.92, ly = ((e[3] - e[2]) / 2) * 0.92;
    let X = this.pan[0] * c - this.pan[1] * s, Y = this.pan[0] * s + this.pan[1] * c;
    const u = Math.max(-lx, Math.min(lx, (X - Y) * 24 - du)), v = Math.max(-ly, Math.min(ly, (X + Y) * 12 - dv));
    X = (u / 24 + v / 12) / 2; Y = (v / 12 - u / 24) / 2;
    return [X * c + Y * s, -X * s + Y * c];
  }

  /** Art pixels the whole town stands lower than usual, so that a small window does not cut off the highest building. */
  get low(): number {
    if (this.k > this.fit && !(this.sunk && this.k % 1)) return 0;
    const h = this.ch / Math.min(this.k, this.fit), part = this.k > this.fit ? this.sunk : 1;
    if (this.lowFor[0] !== this.yaw || this.lowFor[1] !== h || this.lowFor[2] !== this.glides) this.lowFor = [this.yaw, h, this.glides, lowerBy(this.items, this.yaw, h, this.glides)];
    return this.lowFor[3] * part;
  }
  private lowFor: [number, number, boolean, number] = [NaN, 0, false, 0];
  /** the picture pixel in the middle of the screen */
  private centre(): [number, number] {
    const [c, s] = this.cam, X = this.pan[0] * c - this.pan[1] * s, Y = this.pan[0] * s + this.pan[1] * c;
    return [this.origin[2] + (X - Y) * 24, this.origin[3] + AXIS + (X + Y) * 12 - this.low];
  }
  /** whole picture pixels, then the rest in screen pixels, so nothing trembles by a whole picture pixel; whole screen pixels but for a camera that glides */
  offset(): [number, number, number, number] {
    const [x, y] = this.centre(), k = this.k, a = x - this.cw / 2 / k, b = y - this.ch / 2 / k, i = Math.floor(a), j = Math.floor(b);
    return this.glides ? [i, j, (a - i) * k, (b - j) * k] : [i, j, Math.round((a - i) * k), Math.round((b - j) * k)];
  }
  /** a spot of the island in canvas pixels */
  screen(p: Vec3): [number, number] {
    const q = project(p, this.cam, this.origin), o = this.offset();
    return [(q[0] - o[0]) * this.k - o[2], (q[1] - o[1]) * this.k - o[3]];
  }
  /** a canvas pixel in the picture */
  pixel(x: number, y: number): [number, number] {
    const o = this.offset();
    return [Math.floor((x + o[2]) / this.k) + o[0], Math.floor((y + o[3]) / this.k) + o[1]];
  }

  private drawStillTo(target: WebGLRenderTarget, hide?: number[]): void {
    const r = this.r, ss = this.fine, [c, s, k] = this.cam, w = this.W * ss, h = this.H * ss;
    this.uCam.value.set(c, s, k, ss);
    this.uBuf.value.set(w, h);
    for (const o of this.still.children) o.visible = !(hide && o.userData.id && hide.includes(o.userData.id));
    this.big.viewport.set(0, 0, w, h);
    this.big.scissor.set(0, 0, w, h);
    this.big.scissorTest = false;
    r.setRenderTarget(this.big);
    r.setClearColor(WHITE, 1);
    r.clear(true, true, false);
    r.render(this.still, this.none);
    this.res.uniforms.uSS.value = ss;
    r.setRenderTarget(target);
    r.render(this.quads.res, this.none);
  }

  /** What to fade from this side so no building is hidden for good. */
  fadeSet(): number[] | null { const f = this.data.land.fade[this.view] ?? []; return f.length && this.resting ? f : null; }
  drawStill(): void { this.drawStillTo(this.A); this.dirty = false; this.ghostReady = false; }
  prepareGhost(): boolean {
    const f = this.fadeSet();
    if (!f) return false;
    this.B ??= this.A.clone();
    if (!this.ghostReady) {
      this.drawStillTo(this.B, f);
      this.light.uniforms.tA2.value = this.B.textures[0];
      this.light.uniforms.tB2.value = this.B.textures[1];
      this.ghostReady = true;
    }
    return true;
  }
  private get front(): WebGLRenderTarget { return this.ghostReady && this.ghost > 0.5 && this.B ? this.B : this.A; }

  /** A foot in the picture. The ground has whole pixels and so has who stands on it; who walks while the camera glides goes on between them. */
  foot(a: { at: Vec3; free?: number }): Vec3 {
    const q = project(a.at, this.cam, this.origin), f = this.glides ? a.free ?? 0 : 0, x = Math.round(q[0]), y = Math.round(q[1]);
    return [x + (q[0] - x) * f, y + (q[1] - y) * f, q[2]];
  }

  /** Corner of the figure's cell, and its foot, in the picture. */
  private place(a: Actor): { x: number; y: number; footX: number; footY: number; depth: number } {
    const q = project(a.at, this.cam, this.origin), footX = Math.round(q[0]), footY = Math.round(q[1]);
    return { x: footX - CELL_W / 2, y: footY - a.sheet.foot[a.row][a.frame] + 2, footX, footY, depth: q[2] };
  }
  drawn(): Drawn[] {
    return this.actors.map((a) => {
      const p = this.place(a), { solid, w } = a.sheet, cx = a.frame * CELL_W, cy = a.row * CELL_H;
      return { id: a.id, x: p.x, y: p.y, w: CELL_W, h: CELL_H, footY: p.footY, depth: p.depth, solid: (x, y) => solid[(cy + y) * w + cx + x] === 1 };
    });
  }

  /** The Portal's small parts as they are now. */
  private bits(): Bit[] { return this.portal ? bitsAt(this.portal.at, this.view, stepAt(this.time), this.cam, this.origin) : []; }

  private castFigures(): void {
    const bits = this.bits(), count = this.actors.length + this.extras.length + bits.length;
    while (this.men.length < count * 2) {
      const shadow = this.men.length % 2 === 0, mesh = new Mesh(this.manGeo, this.man), m = { mesh, shadow, actor: null as Actor | Extra | Bit | null };
      mesh.frustumCulled = false;
      mesh.onBeforeRender = () => this.setMan(m.actor!, shadow);
      this.folk.add(mesh);
      this.men.push(m);
    }
    const far = [...this.actors, ...this.extras, ...bits].map((a) => ['front' in a ? a.order : project(a.at, this.cam, this.origin)[2] - ('tex' in a ? a.over * 0.01 : 0), a] as const).sort((p, q) => q[0] - p[0]);
    this.men.forEach((m, i) => { const n = i >> 1, a = far[n]?.[1] ?? null; m.actor = a; m.mesh.renderOrder = m.shadow ? n : 1000 + n; });
    this.only(() => true);
  }
  /** Shows only these of what castFigures has laid out. */
  private only(f: (a: Actor | Extra | Bit) => boolean): void {
    for (const m of this.men) m.mesh.visible = !!m.actor && f(m.actor) && !(m.shadow && ('front' in m.actor || ('tex' in m.actor && !m.actor.shade)));
  }
  private setBit(a: Bit): void {
    const u = this.man.uniforms, o = this.light.uniforms.uOff.value as Vector2, id = this.portal!.id, rim = this.selected === id ? (this.light.uniforms.uLine.value as number) : 0;
    // From behind the Portal itself is see-through. Its parts are there as long as it is.
    const pale = this.ghostReady && !!this.fadeSet()?.includes(id), g = pale ? this.A : this.front;
    u.uBox.value.set(a.x - o.x - rim, a.y - o.y - rim, PART + 2 * rim, PART + 2 * rim);
    u.uCell.value.set(a.u, a.v);
    u.tMan.value = this.data.portal.parts.tex;
    u.uFoot.value.set(a.x - o.x + PART / 2, a.y - o.y + PART / 2, a.depth);
    u.uWorld.value.set(...a.at);
    u.uShadow.value = 0;
    u.uBit.value = a.depth - a.front;
    u.uRim.value = rim;
    u.uSel.value = id;
    u.uFade.value = pale ? 1 - this.ghost * 0.72 : 1;
    u.tA.value = g.textures[0];
    u.tB.value = g.textures[1];
    this.man.uniformsNeedUpdate = true;
  }
  private setMan(a: Actor | Extra | Bit, shadow: boolean): void {
    if ('front' in a) { this.setBit(a); return; }
    const u = this.man.uniforms, o = this.light.uniforms.uOff.value as Vector2, q = this.foot(a), x = q[0] - o.x, y = q[1] - o.y, g = this.front;
    if (shadow) u.uBox.value.set(x - 12, y - 5, 27, 11);
    if ('tex' in a) {
      if (!shadow) u.uBox.value.set(x + a.dx, y + a.dy, a.w, a.h);
      u.uCell.value.set(a.u, 0);
      u.tMan.value = a.tex;
    } else {
      if (!shadow) u.uBox.value.set(x - CELL_W / 2, y - a.sheet.foot[a.row][a.frame] + 2, CELL_W, CELL_H);
      u.uCell.value.set(a.frame * CELL_W, a.row * CELL_H);
      u.tMan.value = a.sheet.tex;
    }
    u.uFoot.value.set(x, y, q[2]);
    u.uBit.value = -1;
    u.uWorld.value.set(...a.at);
    u.uShadow.value = shadow ? ('tex' in a ? a.shade / 12 : 1) : 0;
    u.tA.value = g.textures[0];
    u.tB.value = g.textures[1];
    this.man.uniformsNeedUpdate = true;
  }

  draw(): void {
    if (this.dirty) this.drawStill();
    const r = this.r, u = this.light.uniforms, b = this.blit.uniforms, [ox, oy, dx, dy] = this.offset(), k = this.k, sw = this.sky.image.width as number;
    u.uOff.value.set(ox, oy);
    u.uPh.value = (Math.floor(this.time * 8) % 24) / 24;
    u.uT.value = this.time;
    u.uStep.value = stepAt(this.time);
    u.uGhost.value = this.ghostReady ? this.ghost : 0;
    u.uSel.value = this.selected;
    u.uSelOn.value = this.selected ? 1 : 0;
    u.uLine.value = Math.max(1, Math.min(5, Math.round((1.7 * this.dpr) / k)));
    u.uNight.value = this.night;
    u.uFlame.value = this.flame;
    const c = this.centre(), turns = ((this.yaw % 360) + 360) % 360;
    const X = 480 - this.cw / 2 / k - (turns / 360) * sw + (c[0] - this.origin[2]) * 0.35 + sw * 8, Y = SKY_ROW - this.ch / 2 / k + (c[1] - this.origin[3] - AXIS) * 0.35;
    u.uSky.value.set(Math.round(X - dx / k), Math.round(Y - dy / k));
    if (this.glides) b.uSky.value.set((X % sw) * k, Y * k); else b.uSky.value.set(Math.round((X % sw) * k), Math.round(Y * k));
    b.uSh.value.set(dx, dy);
    this.castFigures();
    r.setRenderTarget(this.S);
    r.render(this.quads.light, this.none);
    const m = this.man.uniforms;
    m.uView.value.set(2 / this.S!.viewport.z, 2 / this.S!.viewport.w, -1, -1);
    m.uPart.value = m.uPad.value = 0;
    if (this.glides) this.only((a) => 'front' in a);
    r.render(this.folk, this.none);
    b.tS.value = this.S!.texture;
    b.uK.value.set(k, k % 1 || this.glides ? 1 : 0, this.ch);
    r.setRenderTarget(null);
    r.render(this.quads.blit, this.none);
    if (!this.glides) return;
    m.uView.value.set((2 * k) / this.cw, (-2 * k) / this.ch, (-2 * dx) / this.cw - 1, (2 * dy) / this.ch + 1);
    m.uPart.value = 0.5 / k;
    m.uPad.value = 1;
    this.only((a) => !('front' in a));
    r.render(this.folk, this.none);
  }

  /** True while something is see-through; look(..., true) then tells what. */
  get fading(): boolean { return this.front === this.B; }
  /** Reads the finished picture round a pixel. Waits for the graphics card, so only for clicks and a resting mouse. */
  look(x: number, y: number, reach: number, faded = false): Look {
    const x0 = Math.max(0, x - reach), y0 = Math.max(0, y - reach), w = Math.min(this.W, x + reach + 1) - x0, h = Math.min(this.H, y + reach + 1) - y0;
    if (w <= 0 || h <= 0) return () => null;
    const b = new Uint8Array(w * h * 4);
    this.r.readRenderTargetPixels(faded ? this.A : this.front, x0, y0, w, h, b, 0, 1);
    // The Portal's small parts are not in that picture, but a click on one is a click on the Portal.
    const parts = this.data.portal.parts.d, bits = this.bits().filter((q) => q.x < x0 + w && q.x + PART > x0 && q.y < y0 + h && q.y + PART > y0);
    return (px, py) => {
      const i = px - x0, j = py - y0, o = (j * w + i) * 4;
      if (i < 0 || j < 0 || i >= w || j >= h) return null;
      const at = { id: b[o + 3], depth: b[o + 3] === 255 ? 99 : ((b[o] * 65536 + b[o + 1] * 256 + b[o + 2]) / 16777215) * 80 - 40 };
      for (const q of bits) {
        const u = px - q.x, v = py - q.y;
        if (u >= 0 && v >= 0 && u < PART && v < PART && q.front < at.depth && parts.data[((q.v + v) * parts.width + q.u + u) * 4 + 3] > 127) { at.id = this.portal!.id; at.depth = q.front; }
      }
      return at;
    };
  }

  dispose(): void {
    this.frost.stop();
    for (const o of this.trash) o.dispose();
    for (const l of this.lands) l.free();
    for (const t of [this.big, this.A, this.B]) t?.dispose();
    this.data.sky.dispose();
    this.S?.dispose();
    this.still.clear();
    this.folk.clear();
    this.r.dispose();
  }
}
const WHITE = new Color(1, 1, 1);
const bytesOf = (t: DataTexture): Uint8Array => (t.image as { data: Uint8Array }).data;

function waterGeometry(): BufferGeometry {
  const P: number[] = [], N: number[] = [], Q: number[] = [], I: number[] = [], X: number[] = [];
  const sheet = (v: number[][], n: number[], q: number[][], id: number): void => {
    const a = P.length / 3;
    v.forEach((p, i) => { P.push(...p); N.push(...n); Q.push(...q[i]); I.push(id); });
    X.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  };
  WATER.forEach((w, i) => {
    const [x0, x1] = w.x, [y0, y1] = w.y, h = y1 - y0, r = w.round ?? 0;
    sheet([[x0, y0, w.z], [x1, y0, w.z], [x0, y1, w.z], [x1, y1, w.z]], [0, 0, 1], [[0, 0, r, h], [x1 - x0, 0, r, h], [0, h, r, h], [x1 - x0, h, r, h]], WATER_ID + i);
  });
  FALLS.forEach((f, i) => {
    const x = f.side[1] === 'x', g = f.side[0] === '+' ? 1 : -1, [a, b] = f.span, H = f.top - f.foot, m = f.mist ? H : 0, q = (s: number, z: number): number[] => (x ? [f.at, s, z] : [s, f.at, z]);
    sheet([q(a, f.top), q(b, f.top), q(a, f.foot), q(b, f.foot)], x ? [g, 0, 0] : [0, g, 0], [[0, 0, 0, m], [b - a, 0, 0, m], [0, H, 0, m], [b - a, H, 0, m]], FALL_ID + i);
  });
  const g = new BufferGeometry();
  for (const [name, v, n] of [['position', P, 3], ['aN', N, 3], ['aR', Q, 4], ['aId', I, 1]] as const) g.setAttribute(name, new BufferAttribute(new Float32Array(v), n));
  g.setIndex(X);
  return g;
}
