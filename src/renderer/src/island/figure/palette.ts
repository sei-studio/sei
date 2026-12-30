import type { Palette, RGB, Spec } from './types';
import { ramp, hex2rgb, rgb2hex, rgb2lch, lch2rgb } from './color';
// skin in pale or blue-lit portraits comes out grey: pull it back to a skin hue unless it is clearly another colour
const mix = (a: RGB, b: RGB, f: number): RGB => a.map((v, i) => Math.round(v * (1 - f) + b[i] * f)) as RGB;
const humanSkin = (h: string): string => {
  let [L, C, H] = rgb2lch(...hex2rgb(h));
  if (C > 0.05 && H > 95 && H < 350) return h;
  const d = ((H - 55 + 540) % 360) - 180;
  H = 55 + Math.max(-14, Math.min(14, d));
  if (d < -120 || d > 120 || C < 0.02) H = 52;
  return rgb2hex(lch2rgb(Math.min(0.915, L), Math.max(0.042, C), (H + 360) % 360));
};
// blue, green, violet or grey skin is kept as answered; only human tones go through the skin ramp
const oddSkin = (h: string | undefined): h is string => {
  if (!h) return false;
  const [L, C, H] = rgb2lch(...hex2rgb(h));
  return (C > 0.02 && H > 115 && H < 350) || (C <= 0.012 && L < 0.8);
};
export function palette(c: Spec['c'], sh: Record<string, string> = {}, check = false): Palette {
  const p: Palette = {};
  const R = (k: string, h: string, kind?: string): RGB[] => (p[k] = ramp(h, kind, sh[k]));
  if (oddSkin(c.skin0)) R('skin', c.skin0);
  else R('skin', humanSkin(c.skin || '#f6d3bd'), 'skin');
  R('hair', c.hair || '#6b4a3a');
  R('hair2', c.hair2 || c.hair || '#6b4a3a');
  R('eyeL', c.eyeL || c.eyeR || '#5a78c8');
  R('eyeR', c.eyeR || c.eyeL || '#5a78c8');
  R('top', c.top || '#7d8fb5');
  R('top2', c.top2 || '#e9e4da');
  R('bottom', c.bottom || '#4b4f66');
  R('shoe', c.shoe || '#5b4338');
  R('trim', c.trim || '#d9ad4e');
  R('ring', '#f2c14e');
  R('sleeve', c.sleeve || c.top || '#e9e4da');
  R('collar', c.collar || (rgb2lch(...hex2rgb(c.top || '#7d8fb5'))[0] > 0.85 ? c.top2 || '#8a93ad' : '#f1ede6'));
  R('cape', c.cape || '#3b4369');
  R('glove', c.glove || '#3a3540');
  R('legwear', c.legwear || '#2e2b38');
  R('beard', c.beard || c.hair || '#8a8078');
  p.brow = [0, 1, 2, 3, 4, 5].map((i) => mix(p.hair[Math.min(2, i)], p.skin[1], 0.25));
  R('beak', c.beak || '#f0a83c');
  R('clip', c.clip || '#d9ad4e');
  R('clip2', c.clip2 || '#4f8ee0');
  R('band', c.band || '#e8e4f0');
  R('held', c.held || '#7fd0e8');
  R('hood', c.hood || c.cape || c.top || '#7d8fb5');
  R('acc', c.acc || '#d9ad4e');
  R('acc2', c.acc2 || '#4f8ee0');
  R('apron', c.apron || '#efeae0');
  R('puff', c.tail2 || c.earIn || '#f4e8d8');
  R('ear', c.ear || c.hair || '#6b4a3a');
  R('earIn', c.earIn || '#eeb0a0');
  R('hat', c.hat || '#8a5a3c');
  R('wood', '#b98a5a');
  R('metal', '#b8c0ce');
  R('horn', c.horn || '#d8cdb8');
  R('tailc', c.tail || c.horn || c.ear || '#7a4a68');
  R('wing', c.wing || '#f4f2f4');
  R('hat2', c.hat2 || c.trim || '#e9e4da');
  R('stripe', c.stripe || (rgb2lch(...hex2rgb(c.top2 || '#eeeeee'))[0] > 0.7 ? rgb2hex(p.top[2]) : '#f2eee6'));
  if (check) R('stripe', rgb2hex(rgb2lch(...p.top2[3])[0] > 0.62 ? mix(p.top2[3], p.top[2], 0.5) : mix(p.top2[3], [238, 226, 208], 0.5)));
  R('mark', c.mark || '#3a3540');
  R('frame', c.frame || '#4a4456');
  R('lens', c.lens || '#3a4a6e');
  R('glow', c.glow || '#ffd96a');
  R('glass', c.glass || '#1d2a55');
  if (c.body) {
    R('body', c.body);
    p.skin = p.body;
    R('body2', c.body2 || c.body);
    const L = rgb2lch(...hex2rgb(c.body));
    p.mark2 = L[0] > 0.55 ? p.body.map((v, i) => p.body[Math.max(0, i - 2)]) : p.body.map((v, i) => p.body[Math.min(5, i + 2)]);
  }
  const sk = p.skin;
  p.freckle = [0, 1, 2, 3, 4, 5].map(() => mix(sk[3], sk[1], 0.55));
  R('plaster', c.plaster || '#f0c98c');
  R('sole', '#f4f1ea');
  p.cuff = p.bottom.map((v, i) => p.bottom[Math.min(5, i + 1)].map((q, j) => Math.round(q * 0.6 + [236, 232, 222][j] * 0.4)) as RGB);
  p.stub = p.hair.map((v, i) => mix(v, p.skin[Math.min(5, i)], c.bareSides ? 0.93 : 0.5));
  const lash = mix(p.hair[0], [38, 26, 46], 0.6);
  p.lash = [0, 1, 2, 3].map(() => lash);
  p.stubble = p.skin.map((v, i) => mix(v, p.beard[2], 0.3));
  R('maskc', c.maskc || '#2b2b33');
  p.white = [0, 1, 2, 3, 4, 5].map(() => mix([250, 250, 255], sk[4], 0.12));
  p.blush = [0, 1, 2, 3, 4, 5].map(() => mix(sk[3], [236, 110, 110], 0.38));
  p.mouth = [sk[0], mix(sk[1], [170, 50, 60], 0.6), [214, 110, 110], sk[2]];
  for (const k in p) if (p[k].length === 6 && k !== 'white' && k !== 'blush') p[k][6] = mix(p[k][0], p[k][1], 0.45);
  return p;
}
