// ═══════════════════════════════════════════════════════
//  deepfront graphics: procedural noise, normal / roughness / occlusion maps, HDR skies, soft shadows,
//  planar water reflections, light through leaves / snow / skin, particles, volumetric light, colour grade.
//  Everything here only draws; no game rule depends on it.
// ═══════════════════════════════════════════════════════
import * as THREE from 'three';

const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
const clamp01 = x => x < 0 ? 0 : x > 1 ? 1 : x;

// ── quality levels ──
export const LEVELS = [
  { id: 'low',    name: 'НИЗКАЯ',  cloud: 0, msaa: 0, shadow: 1024, tap: 0, ao: 0, refl: 0,    reflEvery: 0, vol: 0,  bloom: 0, part: 0.5, motes: 0,    detail: 0, treeShadow: 0 },
  { id: 'medium', name: 'СРЕДНЯЯ', cloud: 12, msaa: 2, shadow: 2048, tap: 1, ao: 1, refl: 0.25, reflEvery: 3, vol: 6,  bloom: 1, part: 0.5, motes: 500,  detail: 1, treeShadow: 0 },
  { id: 'high',   name: 'ВЫСОКАЯ', cloud: 24, msaa: 4, shadow: 2048, tap: 1, ao: 1, refl: 0.4,  reflEvery: 2, vol: 12, bloom: 1, part: 0.5, motes: 1100, detail: 1, treeShadow: 1 },
  { id: 'ultra',  name: 'УЛЬТРА',  cloud: 40, msaa: 4, shadow: 4096, tap: 1, ao: 2, refl: 0.6,  reflEvery: 1, vol: 22, bloom: 1, part: 1,   motes: 2000, detail: 1, treeShadow: 1 },
];

// ── weak computers: which video card draws the page, and does it need the light mode? ──
// ?lite=1 / ?lite=0 in the address force it on or off; a computer that could not keep up is remembered for two weeks (game.js, adaptRes)
const gpuName = pref => { try { const g = document.createElement('canvas').getContext('webgl2', { powerPreference: pref }); if (!g) return ''; const e = g.getExtension('WEBGL_debug_renderer_info'), n = String(g.getParameter(e ? e.UNMASKED_RENDERER_WEBGL : g.RENDERER)); const l = g.getExtension('WEBGL_lose_context'); if (l) l.loseContext(); return n; } catch (e) { return ''; } };
const isWeak = n => /GeForce (GT |G)?[2-7]\d\d[MA]?\b|\bNVS\b|Quadro (K?[46]\d\d|FX)|[^U]HD Graphics|Radeon(\(TM\))? (HD|R5)|SwiftShader|llvmpipe|Basic Render/i.test(n);
export const GPU = (() => { let pref = 'high-performance', name = gpuName(pref);
  if (isWeak(name)) { const n = gpuName('low-power'); if (n && n !== name && !isWeak(n)) { pref = 'low-power'; name = n; } }      // an old card next to a better built-in one
  let lite = isWeak(name); try { if (Date.now() - (+localStorage.getItem('df_lite') || 0) < 12096e5) lite = true; } catch (e) {}
  const q = /[?&]lite=([01])/.exec(location.search); if (q) lite = q[1] === '1'; return { pref, name, lite, forced: !!q }; })();
export const LITE = GPU.lite;

// ── the look of each map. az / el: where the sun stands (the same as in the baked sky); k: sky brightness ──
const LOOK = {
  valley: { az: 52, el: 34, k: 0.60, sun: [1.7, 0xfff4e6], hemi: [0.62, 0xd2dae2, 0x5a5a48], fog: 0xa9b3bb, near: 420, far: 3100, gnd: [0.17, 0.17, 0.10], vol: [0.22, 0xf4ece0, 0.0016], disc: 0, amb: 0.8,
            atm: [0.35, 0.00010, 110], cl: [0.42, 620, 980, 1.0], wave: 1.25, grade: { exp: 1.10, con: 1.06, sat: 1.1, shadow: [0.97, 1.0, 1.05], high: [1.04, 1.01, 0.95], vig: 0.28 }, tree: 0xd2d4c0, motes: [0xfff2cc, 0.05, 0.25, 0.5], dust: 0x8f8264 },
  ice:    { az: 52, el: 21, k: 0.56, sun: [1.5, 0xfff2e6], hemi: [0.5, 0xccd8e6, 0x8a98ac], fog: 0xaebac6, near: 320, far: 2800, gnd: [0.5, 0.54, 0.6], vol: [0.2, 0xf0ece8, 0.0018], disc: 0, amb: 0.75,
            atm: [0.35, 0.00013, 130], cl: [0.46, 640, 960, 0.9], wave: 1.15, grade: { exp: 0.96, con: 1.08, sat: 1.0, shadow: [0.93, 0.99, 1.1], high: [1.04, 1.01, 0.97], vig: 0.3 }, tree: 0xc2ccd2, motes: [0xffffff, 0.07, 1.1, 0.9], dust: 0xe6edf4 },
  storm:  { az: 52, el: 42, k: 1.7, sun: [0.75, 0x9db8e0], hemi: [1.0, 0x7a90ae, 0x20262e], fog: 0x18212b, near: 60, far: 940, gnd: [0.012, 0.014, 0.018], vol: [0.25, 0x8fb0e0, 0.004], disc: 0,
            atm: [0.25, 0.0006, 80], cl: [0.74, 520, 980, 1.6], wave: 2.3, grade: { exp: 2.2, con: 1.0, sat: 0.9, shadow: [0.92, 1.0, 1.12], high: [1.0, 1.0, 1.03], vig: 0.42 }, tree: 0xb8c8c2, motes: null, dust: 0x3a4148 },
  canyon: { az: 52, el: 40, k: 0.60, sun: [1.9, 0xfff4e4], hemi: [0.55, 0xd4d8de, 0x8a6244], fog: 0xb8b0a2, near: 480, far: 3700, gnd: [0.34, 0.22, 0.12], vol: [0.2, 0xf2e6d4, 0.0014], disc: 0, amb: 0.75,
            atm: [0.3, 0.00009, 90], cl: [0.24, 700, 1050, 0.9], wave: 0, grade: { exp: 0.88, con: 1.1, sat: 1.05, shadow: [1.0, 0.99, 1.03], high: [1.04, 1.0, 0.94], vig: 0.3 }, tree: 0xc9b98c, motes: [0xf0d2a0, 0.05, 0.5, 2.4], dust: 0xc9a472 },
  ruins:  { az: 52, el: 27, k: 0.80, sun: [1.4, 0xffeed8], hemi: [0.55, 0xc4c6ca, 0x5a5146], fog: 0xa39a8c, near: 220, far: 2300, gnd: [0.16, 0.145, 0.12], vol: [0.25, 0xeee0cc, 0.0022], disc: 0, amb: 0.75,
            atm: [0.2, 0.00030, 45], cl: [0.36, 620, 900, 0.8], wave: 0, grade: { exp: 1.10, con: 1.16, sat: 0.95, shadow: [0.97, 1.0, 1.04], high: [1.06, 1.01, 0.92], vig: 0.36 }, tree: 0xb8b4a4, motes: [0xd8cfc0, 0.055, 0.35, 0.9], dust: 0x8a8070 },
};
const SKY_S = { storm: 8 };           // the baked pictures hold x·S/(1+x·S), gamma 2.2

// ═══════════ PROCEDURAL TEXTURES (tileable noise → height → normal, roughness, occlusion) ═══════════
function rng(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function tileNoise(seed) {           // value noise with period p
  const r = rng(seed), T = new Float32Array(262144); for (let i = 0; i < 262144; i++) T[i] = r();
  return (x, y, p) => { const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, m = v => ((v % p) + p) % p;
    const x0 = m(xi), x1 = m(xi + 1), y0 = m(yi) * 512, y1 = m(yi + 1) * 512, u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const a = T[y0 + x0], b = T[y0 + x1], c = T[y1 + x0], d = T[y1 + x1]; return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v; };
}
const fbmT = (n, x, y, p, o) => { let s = 0, a = .5, t = 0; for (let i = 0; i < o; i++) { s += n(x * p + i * 17, y * p + i * 31, p) * a; t += a; a *= .5; p *= 2; } return s / t; };
// cellular noise, tileable: distances to the nearest and second-nearest point
function cellT(seed, p) { const r = rng(seed), P = new Float32Array(p * p * 2); for (let i = 0; i < P.length; i++) P[i] = r();
  return (x, y) => { x *= p; y *= p; const X = Math.floor(x), Y = Math.floor(y); let a = 9, b = 9; for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) { const cx = ((X + i) % p + p) % p, cy = ((Y + j) % p + p) % p, k = (cy * p + cx) * 2, dx = X + i + P[k] - x, dy = Y + j + P[k + 1] - y, d = dx * dx + dy * dy; if (d < a) { b = a; a = d; } else if (d < b) b = d; } return [Math.sqrt(a), Math.sqrt(b)]; }; }
// height map → one RGBA map: normal x, normal y, roughness, occlusion
function packMap(S, h, strength, rough) {
  const d = new Uint8Array(S * S * 4), m = S - 1, bl = new Float32Array(S * S);
  const R = 5; for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { let s = 0; for (const [i, j] of [[R, 0], [-R, 0], [0, R], [0, -R], [R, R], [-R, -R], [R, -R], [-R, R]]) s += h[((y + j) & m) * S + ((x + i) & m)]; bl[y * S + x] = s / 8; }
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = y * S + x, dx = (h[y * S + ((x + 1) & m)] - h[y * S + ((x - 1) & m)]) * strength, dy = (h[((y + 1) & m) * S + x] - h[((y - 1) & m) * S + x]) * strength, l = 1 / Math.hypot(dx, dy, 1);
    d[i * 4] = (0.5 - dx * l * 0.5) * 255; d[i * 4 + 1] = (0.5 - dy * l * 0.5) * 255; d[i * 4 + 2] = clamp01(rough(h[i])) * 255; d[i * 4 + 3] = clamp01(1 - Math.max(0, bl[i] - h[i]) * 5) * 255;
  }
  return dataTex(d, S);
}
function dataTex(d, S) { const t = new THREE.DataTexture(d, S, S, THREE.RGBAFormat); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true; return t; }
function field(S, f) { const h = new Float32Array(S * S); for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) h[y * S + x] = f(x / S, y / S); return h; }

const TEX = (() => {
  const S = 512, n = tileNoise(5), n2 = tileNoise(9), c1 = cellT(3, 7), c2 = cellT(4, 26);
  // rock: broken ledges (ridged noise, stretched sideways) with chips and fine grain
  const rid = (f) => 1 - Math.abs(f * 2 - 1);
  const rock = field(S, (x, y) => { const w = (fbmT(n2, x, y, 3, 4) - .5) * .5, a = rid(fbmT(n, x + w * .3, y + w, 4, 6)), b = rid(fbmT(n2, x, y + w * .6, 9, 5)), l = fbmT(n, x + .4, y * 1 + w * .25, 6, 3), st = l * 7 - Math.floor(l * 7); return .36 * a * a + .22 * b + .16 * fbmT(n2, x, y, 24, 4) + .07 * st * st + .13 * fbmT(n, x, y, 12, 5); });
  const conc = field(S, (x, y) => { const p = c2(x, y)[0], w = fbmT(n, x, y, 6, 3) * .22, [a, b] = c1(x + w, y - w); return .62 + .2 * fbmT(n, x, y, 12, 5) - .09 * Math.max(0, .13 - p) / .13 * clamp01((n2(x * 26, y * 26, 26) - .6) * 4) - .13 * Math.exp(-(b - a) * 40) * clamp01((fbmT(n2, x, y, 3, 2) - .55) * 8); });
  // grass: thousands of short blades laid over each other
  const grass = (() => { const h = new Float32Array(S * S), R = rng(31); for (let k = 0; k < 15000; k++) { let x = R() * S, y = R() * S; const a = -1.57 + (R() - .5) * 2.4, l = 9 + R() * 16, v = .25 + .75 * k / 15000 * (.7 + R() * .3); for (let q = 0; q < l; q++) { const t = q / l; h[((y | 0) & 511) * S + ((x | 0) & 511)] = v * (.45 + .55 * t); if (t < .5) h[((y | 0) & 511) * S + ((x + 1 | 0) & 511)] = v * (.4 + .5 * t); x += Math.cos(a + t * .5); y += Math.sin(a + t * .5); } } return h; })();
  const soil = field(S, (x, y) => { const p = c2(x, y)[0]; return .55 * fbmT(n, x, y, 10, 6) + .3 * Math.max(0, .42 - p) + .22 * fbmT(n2, x, y, 40, 3); });
  const metal = field(S, (x, y) => .7 + .12 * fbmT(n, x, y, 24, 4) + .1 * fbmT(n2, x * 1, y, 3, 3) - (c2(x, y)[0] < .1 && n(x * 26, y * 26, 26) > .6 ? .16 : 0));
  // water: a sum of ripples, all tileable
  const R = rng(77), W = Array.from({ length: 46 }, (_, i) => { const k = 2 + i * .62, a = (R() - .5) * 2.3 + .6; return [Math.round(Math.cos(a) * k), Math.round(Math.sin(a) * k), R() * 6.28, 1 / Math.pow(k, 1.05)]; });
  const water = field(256, (x, y) => { let s = 0; for (const [a, b, p, m] of W) { const v = Math.sin((a * x + b * y) * 6.28318 + p); s += (1 - Math.abs(v)) * m; } return s * .32; });
  // plain noise: 4 independent fbm channels
  const nd = new Uint8Array(256 * 256 * 4); for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) { const i = (y * 256 + x) * 4, u = x / 256, v = y / 256; nd[i] = fbmT(n, u, v, 4, 5) * 255; nd[i + 1] = fbmT(n2, u, v, 8, 4) * 255; nd[i + 2] = fbmT(n, u + .3, v + .1, 16, 3) * 255; nd[i + 3] = n2(u * 64, v * 64, 64) * 255; }
  // smoke atlas, 2×2: soft dot, two puffs, a streak. RG: normal, B: detail, A: density
  const A = 256, H2 = A / 2, at = new Uint8Array(A * A * 4), hp = new Float32Array(A * A);
  for (let y = 0; y < A; y++) for (let x = 0; x < A; x++) { const t = (y < H2 ? 0 : 2) + (x < H2 ? 0 : 1), u = (x % H2 + .5) / H2 * 2 - 1, v = (y % H2 + .5) / H2 * 2 - 1, r = Math.hypot(u, v); let a;
    if (t === 0) a = Math.pow(clamp01(1 - r), 2);
    else if (t === 3) a = Math.pow(clamp01(1 - Math.abs(v) * 6), 1.5) * clamp01(1 - Math.abs(u) * 1.02) * (0.25 + .75 * clamp01(u * .5 + .5));
    else { const f = fbmT(t === 1 ? n : n2, u * .5 + .5, v * .5 + .5, 4, 5), f2 = fbmT(n, u * .5 + .7, v * .5 + .2, 8, 4); a = clamp01((1 - r * 1.06) * 1.5 + (f - .56) * 2.3 + (f2 - .5) * .8) * clamp01((1 - r) * 5); a = a * a * (3 - 2 * a); }
    hp[y * A + x] = a; }
  for (let y = 0; y < A; y++) for (let x = 0; x < A; x++) { const i = y * A + x, q = (X, Y) => hp[Math.min(A - 1, Math.max(0, Y)) * A + Math.min(A - 1, Math.max(0, X))], dx = (q(x + 3, y) - q(x - 3, y)) * 2.2, dy = (q(x, y + 3) - q(x, y - 3)) * 2.2, u = (x % H2) / H2 * 2 - 1, v = (y % H2) / H2 * 2 - 1;
    at[i * 4] = clamp01(.5 + (u * .55 - dx * .5) * .5) * 255; at[i * 4 + 1] = clamp01(.5 + (v * .55 - dy * .5) * .5) * 255; at[i * 4 + 2] = fbmT(n2, x / H2, y / H2, 8, 3) * 255; at[i * 4 + 3] = hp[i] * 255; }
  const atlas = dataTex(at, A); atlas.wrapS = atlas.wrapT = THREE.ClampToEdgeWrapping; atlas.anisotropy = 1;
  return {
    rock: packMap(S, rock, 8, h => .98 - h * .28), conc: packMap(S, conc, 7, h => 1.0 - h * .22), soil: packMap(S, soil, 8, h => 1.02 - h * .22), grass: packMap(S, grass, 1.6, h => 1.05 - h * .3),
    metal: packMap(S, metal, 5, h => 1.25 - h * .72), water: packMap(256, water, 5, () => 1), noise: dataTex(nd, 256), atlas,
  };
})();

let NOISE3 = null;
function noise3() {
  if (NOISE3) return NOISE3; const N = 64, d = new Uint8Array(N * N * N * 2), n = rng(12), T = new Float32Array(4096 * 4); for (let i = 0; i < T.length; i++) T[i] = n();
  const lat = (p, o) => { const L = new Float32Array(p * p * p); for (let i = 0; i < L.length; i++) L[i] = T[(i * 7 + o) % T.length]; return L; };
  const vn = (L, p, x, y, z) => { x *= p; y *= p; z *= p; const X = x | 0, Y = y | 0, Z = z | 0; let u = x - X, v = y - Y, w = z - Z; u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v); w = w * w * (3 - 2 * w); const a = X % p, b = (X + 1) % p, c = (Y % p) * p, e = ((Y + 1) % p) * p, f = (Z % p) * p * p, g = ((Z + 1) % p) * p * p, l = (s, t, k) => s + (t - s) * k; return l(l(l(L[f + c + a], L[f + c + b], u), l(L[f + e + a], L[f + e + b], u), v), l(l(L[g + c + a], L[g + c + b], u), l(L[g + e + a], L[g + e + b], u), v), w); };
  const wl = p => { const P = new Float32Array(p * p * p * 3); for (let i = 0; i < P.length; i++) P[i] = n(); return (x, y, z) => { x *= p; y *= p; z *= p; const X = x | 0, Y = y | 0, Z = z | 0; let m = 9; for (let k = -1; k < 2; k++) for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) { const q = ((((Z + k + p) % p) * p + (Y + j + p) % p) * p + (X + i + p) % p) * 3, a = X + i + P[q] - x, b = Y + j + P[q + 1] - y, c = Z + k + P[q + 2] - z, e = a * a + b * b + c * c; if (e < m) m = e; } return 1 - Math.min(1, Math.sqrt(m)); }; };
  const L4 = lat(4, 3), L8 = lat(8, 91), L16 = lat(16, 511), w4 = wl(4), w8 = wl(8), w14 = wl(14); let i = 0;
  for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const u = x / N, v = y / N, w = z / N, a = vn(L4, 4, u, v, w) * .55 + vn(L8, 8, u, v, w) * .3 + vn(L16, 16, u, v, w) * .15, b4 = w4(u, v, w), b8 = w8(u, v, w), b = b4 * .65 + b8 * .35; d[i++] = clamp01(a * .55 + b * .55) * 255; d[i++] = clamp01(b8 * .6 + w14(u, v, w) * .4) * 255; }
  const t = new THREE.Data3DTexture(d, N, N, N); t.format = THREE.RGFormat; t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping; t.minFilter = t.magFilter = THREE.LinearFilter; t.unpackAlignment = 1; t.needsUpdate = true; return (NOISE3 = t);
}

// ═══════════ SHARED UNIFORMS ═══════════
const blank = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1); blank.needsUpdate = true;
export const U = {
  uGQ: { value: 1 }, uGT: { value: 0 }, uGWet: { value: 0 }, uGFlash: { value: 0 },
  uTRock: { value: TEX.rock }, uTConc: { value: TEX.conc }, uTSoil: { value: TEX.soil }, uTGrass: { value: TEX.grass }, uTMetal: { value: TEX.metal }, uTWater: { value: TEX.water }, uTNoise: { value: TEX.noise },
  uSky: { value: blank }, uSkyK: { value: 1 }, uSkyS: { value: 1 }, uSunDir: { value: V3(0.45, 0.8, 0.35).normalize() }, uSunCol: { value: V3(1, 1, 1) }, uAmb: { value: V3(1, 1, 1) }, uFogC: { value: new THREE.Color() }, uDisc: { value: 1 },
  uAtm: { value: V3(1, .0004, 110) }, uCl: { value: new THREE.Vector4(.4, 620, 980, 1) }, uClOn: { value: 1 }, uWave: { value: .8 }, uErode: { value: null }, uErK: { value: 0 },
  uRefl: { value: null }, uReflM: { value: new THREE.Matrix4() }, uReflOn: { value: 0 }, uHeightT: { value: blank }, uHeightR: { value: new THREE.Vector4(4000, 3000, 0, 0) },
};
const SKY_GLSL = `
uniform sampler2D uSky; uniform float uSkyK, uSkyS, uGFlash; uniform vec3 uSunDir, uSunCol, uFogC;
vec3 skyTex(vec3 d) { float e = asin(clamp(d.y, 0.0, 1.0)); vec2 uv = vec2(atan(d.x, d.z) * 0.15915494, sqrt(e * 0.63661977)); uv.y = clamp(uv.y, 0.002, 0.998);
  vec3 y = pow(textureLod(uSky, uv, 0.0).rgb, vec3(2.2)); return min(y / max(vec3(0.012), 1.0 - y), vec3(60.0)) / uSkyS * uSkyK * (1.0 + uGFlash * 22.0); }
// the haze's colour in a direction: warm and bright towards the sun (forward scattering), bluer away from it
uniform vec3 uAtm;
vec3 hazeCol(vec3 d) { float m = max(dot(d, uSunDir), 0.0); return uFogC * mix(vec3(0.90, 0.97, 1.07), vec3(1.0), m) + uSunCol * uAtm.x * (0.035 * pow(m, 5.0) + 0.07 * pow(m, 40.0)); }
vec3 skyCol(vec3 d) { float h = clamp(d.y, 0.0, 1.0); return mix(skyTex(d), hazeCol(normalize(vec3(d.x, 0.02, d.z))), exp(-h * 17.0) * 0.96); }
// scattering between the eye and a surface: air (blue scattered in, red let through) and low haze that thins with height
vec3 scatter(vec3 c, vec3 P, float near, float far) { vec3 v = P - cameraPosition; float L = length(v); vec3 d = v / max(L, 0.001);
  float y0 = max(0.0, cameraPosition.y), dy = v.y, H = uAtm.z; float hz = abs(dy) < 1.0 ? exp(-y0 / H) : (exp(-y0 / H) - exp(-max(0.0, P.y) / H)) * H / dy; hz = clamp(hz, 0.0, 1.0);
  vec3 bt = vec3(0.55, 0.9, 1.45) * uAtm.y * uAtm.x; vec3 tr = exp(-bt * L * (0.35 + 0.65 * exp(-y0 / 1400.0))); vec3 airC = mix(vec3(0.60, 0.78, 1.0), vec3(1.0, 0.88, 0.70), pow(max(dot(d, uSunDir), 0.0), 3.0)) * dot(uFogC, vec3(0.45));
  c = c * tr + airC * (1.0 - tr); float f = smoothstep(near, far, L) * (0.55 + 0.45 * hz) ; f = max(f, 1.0 - exp(-uAtm.y * 0.9 * L * hz)); f = mix(f, 1.0, smoothstep(far * 0.85, far * 1.15, L)); return mix(c, hazeCol(d), f); }

`;

// ═══════════ SURFACE DETAIL: patched into three's standard shader ═══════════
// GFX_SURF 1 walls and concrete (world space), 3 vehicles (their own space), 4 rock (world space), 2 the ground, 5 the sea
// GFX_SSS  1 leaves, 2 skin and hide, 3 snow
const C = THREE.ShaderChunk;
C.fog_pars_vertex += `
#if defined( GFX_SURF ) || defined( GFX_SSS )
  varying vec3 vGP; varying vec3 vGN;
  #if GFX_SURF == 3
    varying mat3 vGM;
  #endif
#endif
`;
C.fog_vertex += `
#if ( defined( GFX_SURF ) || defined( GFX_SSS ) ) && defined( STANDARD )
  #if GFX_SURF == 3
    vec3 gsc = vec3( length( modelMatrix[0].xyz ), length( modelMatrix[1].xyz ), length( modelMatrix[2].xyz ) );
    vGP = position * gsc; vGN = normalize( normal / gsc );
    vGM = mat3( viewMatrix ) * mat3( modelMatrix[0].xyz / gsc.x, modelMatrix[1].xyz / gsc.y, modelMatrix[2].xyz / gsc.z );
  #else
    vec4 gwp = vec4( transformed, 1.0 ); vec3 gwn = objectNormal;
    #ifdef USE_INSTANCING
      gwp = instanceMatrix * gwp; gwn = mat3( instanceMatrix ) * gwn;
    #endif
    vGP = ( modelMatrix * gwp ).xyz; vGN = normalize( mat3( modelMatrix ) * gwn );
  #endif
#endif
`;
C.fog_fragment = `
#if defined( USE_FOG ) && defined( STANDARD ) && ( defined( GFX_SURF ) || defined( GFX_SSS ) )
  #if GFX_SURF == 3
    // vehicles know their distance, not their world position: the plain version
    { float ff = smoothstep( fogNear, fogFar, vFogDepth ); gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, ff ); }
  #else
    gl_FragColor.rgb = scatter( gl_FragColor.rgb, vGP, fogNear, fogFar );
  #endif
#else
` + C.fog_fragment + `
#endif
`;
// the shadows of the clouds drift over the ground
C.lights_fragment_begin = C.lights_fragment_begin.replace('getDirectionalLightInfo( directionalLight, directLight );', `getDirectionalLightInfo( directionalLight, directLight );
		#if defined( GFX_SURF ) && defined( STANDARD ) && GFX_SURF != 3
			directLight.color *= cloudShade( vGP );
		#endif`);
const CLOUD_MAP = `
uniform vec4 uCl; uniform float uClOn;
float cloudCov( vec2 p, sampler2D t, float tm ) { p += vec2( tm * 7.0, tm * 2.6 ); float w = textureLod( t, p * 0.00013, 0.0 ).r * 0.62 + textureLod( t, p * 0.00047 + 0.37, 0.0 ).g * 0.38; return clamp( ( w - ( 0.70 - uCl.x * 0.42 ) ) * 5.0, 0.0, 1.0 ); }
`;
const FRAG_PARS = `
varying vec3 vGP; varying vec3 vGN;
#if GFX_SURF == 3
  varying mat3 vGM;
#endif
uniform float uGQ, uGT, uGWet; uniform vec3 uAmb;
uniform sampler2D uTRock, uTConc, uTSoil, uTMetal, uTWater, uTNoise, uTGrass;
${SKY_GLSL}
${CLOUD_MAP}
float cloudShade( vec3 p ) { if ( uClOn < 0.5 || uGQ < 0.5 ) return 1.0; vec2 q = p.xz + uSunDir.xz / max( 0.2, uSunDir.y ) * ( uCl.y + 80.0 - p.y ); return 1.0 - 0.62 * smoothstep( 0.12, 0.75, cloudCov( q, uTNoise, uGT ) ) * step( p.y, uCl.y ); }
uniform sampler2D uErode, uHeightT; uniform float uErK; uniform vec4 uHeightR;
vec3 gG = vec3( 0.0 ); float gAO = 1.0; float gWater = 0.0;
vec3 gFlat( vec3 p ) { vec3 c = cross( dFdx( p ), dFdy( p ) ); float l = length( c ); return l > 1e-14 ? c / l : vec3( 0.0, 1.0, 0.0 ); }      // the face's own normal, safe on one-pixel edges
// triplanar sample: returns roughness (x) and occlusion (y); adds the surface gradient to gG
vec2 gTri( sampler2D t, vec3 p, vec3 n, float sc, float str ) {
  vec3 w = pow( abs( n ), vec3( 5.0 ) ) + 1e-5; w /= ( w.x + w.y + w.z );
  vec4 a = texture2D( t, p.zy * sc ), b = texture2D( t, p.xz * sc ), c = texture2D( t, p.xy * sc );
  vec2 A = a.xy * 2.0 - 1.0, B = b.xy * 2.0 - 1.0, D = c.xy * 2.0 - 1.0;
  gG += ( vec3( 0.0, A.y, A.x ) * w.x + vec3( B.x, 0.0, B.y ) * w.y + vec3( D.x, D.y, 0.0 ) * w.z ) * str;
  return a.zw * w.x + b.zw * w.y + c.zw * w.z;
}
`;
C.roughnessmap_pars_fragment += `
#if ( defined( GFX_SURF ) || defined( GFX_SSS ) ) && defined( STANDARD )
${FRAG_PARS}
#endif
`;
C.roughnessmap_fragment += `
#if ( defined( GFX_SURF ) || defined( GFX_SSS ) ) && defined( STANDARD )
  float gDist = length( vViewPosition );
  if ( uGQ > 0.5 ) {
  #if GFX_SURF == 1 || GFX_SURF == 4
    vec3 gn = gFlat( vGP ); float gf = 1.0 - smoothstep( 90.0, 420.0, gDist );
    if ( gf > 0.0 ) {
      #if GFX_SURF == 4
        vec2 ra = gTri( uTRock, vGP, gn, 0.21, 1.15 * gf ); ra = mix( ra, gTri( uTRock, vGP, gn, 0.83, 0.5 * gf ), 0.35 );
      #else
        vec2 ra = gTri( uTConc, vGP, gn, 0.31, 0.75 * gf );
      #endif
      gAO = mix( 1.0, ra.y, gf ); roughnessFactor *= mix( 1.0, ra.x, gf );
      diffuseColor.rgb *= mix( 1.0, 0.74 + 0.28 * ra.y, gf );
    }
    // grime: broad stains, darker streaks running down the walls
    float gd = texture2D( uTNoise, vGP.xz * 0.021 + vGP.y * 0.013 ).r, gs = texture2D( uTNoise, vec2( ( vGP.x + vGP.z ) * 0.16, vGP.y * 0.018 ) ).g;
    diffuseColor.rgb *= mix( 1.0, 0.68 + 0.62 * gd, 0.6 ) * mix( 1.0, 0.72 + 0.5 * gs, ( 1.0 - abs( gn.y ) ) * 0.55 );
  #elif GFX_SURF == 6
    { vec3 gn = normalize( vGN ); vec4 l1 = texture2D( uTGrass, vGP.xz * 0.34 + vGP.y * vec2( 0.31, 0.27 ) ), l2 = texture2D( uTSoil, vGP.zy * 0.7 + vGP.x * 0.4 ); float gf = 1.0 - smoothstep( 60.0, 220.0, gDist );
      float rim = dot( gn, normalize( cameraPosition - vGP ) ); if ( gf > 0.0 && rim < 0.42 && texture2D( uTNoise, vGP.xz * 0.9 + vGP.y * 0.7 ).a > rim * 2.1 + 0.18 ) discard;    // ragged leafy outline
      gG += vec3( l1.x * 2.0 - 1.0, l2.y * 2.0 - 1.0, l1.y * 2.0 - 1.0 ) * 2.1 * gf; float lf = l1.w * l2.w; gAO = mix( 1.0, lf, 0.8 * gf ); diffuseColor.rgb *= mix( 1.0, ( 0.2 + 1.0 * lf ) * ( 1.75 - l1.z ), gf ) * ( 0.7 + 0.6 * texture2D( uTNoise, vGP.xz * 0.19 ).g ) * mix( vec3( 1.15, 1.0, 0.7 ), vec3( 0.9, 1.05, 0.8 ), l2.z ); }
  #elif GFX_SURF == 3
    float gf = 1.0 - smoothstep( 40.0, 170.0, gDist );
    if ( gf > 0.0 ) {
      vec3 gn = gFlat( vGP );
      vec2 ra = gTri( uTMetal, vGP, gn, 0.55, 0.5 * gf );
      gAO = mix( 1.0, ra.y, gf * 0.7 ); roughnessFactor = clamp( roughnessFactor * mix( 1.0, ra.x * 1.25, gf ), 0.04, 1.0 );
      float gd = texture2D( uTNoise, vGP.xz * 0.11 + vGP.y * 0.07 ).r;
      diffuseColor.rgb *= mix( 1.0, 0.78 + 0.44 * gd, gf * 0.7 );
    }
  #endif
  #if ( GFX_SURF == 1 || GFX_SURF == 4 || GFX_SURF == 3 )
    if ( uGWet > 0.0 ) { roughnessFactor *= mix( 1.0, 0.45, uGWet ); diffuseColor.rgb *= mix( 1.0, 0.72, uGWet ); }
  #endif
  }
  #ifdef GFX_GROUND
    GFX_GROUND
  #endif
#endif
`;
C.normal_fragment_maps += `
#if defined( GFX_SURF ) && defined( STANDARD )
  #if GFX_SURF == 3
    normal = normalize( normal + vGM * gG );
  #elif GFX_SURF == 5
    normal = normalize( mat3( viewMatrix ) * normalize( vec3( gG.x, 1.0, gG.z ) ) );
  #else
    normal = normalize( normal + mat3( viewMatrix ) * gG );
  #endif
#endif
`;
C.aomap_fragment += `
#if ( defined( GFX_SURF ) || defined( GFX_SSS ) ) && defined( STANDARD )
  reflectedLight.indirectDiffuse *= gAO; reflectedLight.indirectSpecular *= gAO;
  reflectedLight.directDiffuse *= mix( 1.0, gAO, 0.35 );
  #if defined( GFX_SSS ) && NUM_DIR_LIGHTS > 0
    // light that enters the surface and comes out again: a softer terminator, and a glow when the sun is behind it
    if ( uGQ > 0.5 ) {
      #if GFX_SSS == 1
        vec3 gT = vec3( 0.95, 1.25, 0.35 ); float gB = 1.0, gW = 0.55;
      #elif GFX_SSS == 2
        vec3 gT = vec3( 1.0, 0.36, 0.2 ); float gB = 0.45, gW = 0.35;
      #else
        vec3 gT = vec3( 0.6, 0.8, 1.0 ); float gB = 0.12, gW = 0.4;
      #endif
      vec3 gL = directLight.direction; float gNL = dot( normal, gL );
      float gWr = max( 0.0, ( gNL + gW ) / ( ( 1.0 + gW ) * ( 1.0 + gW ) ) ) - max( 0.0, gNL );
      float gBk = pow( saturate( dot( geometryViewDir, - normalize( gL + normal * 0.35 ) ) ), 3.0 ) * gB;
      reflectedLight.directDiffuse += diffuseColor.rgb * directLight.color * gT * ( max( 0.0, gWr ) + gBk ) * 0.3183;
    }
  #endif
#endif
`;
// light mode: the detail code is left out of the shaders altogether (quicker to compile, too)
const liteSrc = c => LITE ? c.replace(/uGQ > 0\.5/g, 'false').replace(/uGQ < 0\.5/g, 'true') : c;
if (LITE) for (const k of ['roughnessmap_pars_fragment', 'roughnessmap_fragment', 'aomap_fragment']) C[k] = liteSrc(C[k]);
// ── soft shadows: the penumbra widens with the height of whatever casts it ──
C.shadowmap_pars_fragment = C.shadowmap_pars_fragment.replace(/\/\/ Hardware PCF with LinearFilter[\s\S]*?\) \* 0\.2;/, `
				vec2 texelSize = vec2( 1.0 ) / shadowMapSize;
				float phi = interleavedGradientNoise( gl_FragCoord.xy ) * PI2;
				#ifdef GFX_SOFT
				  // is the caster more than ~5 m (and ~14 m) above the surface? then blur more
				  float fr = 0.0; for ( int i = 0; i < 3; i ++ ) { vec2 q = shadowCoord.xy + vogelDiskSample( i, 3, phi ) * texelSize * shadowRadius * 2.4;
				    fr += ( 1.0 - texture( shadowMap, vec3( q, shadowCoord.z - 0.0021 ) ) ) + ( 1.0 - texture( shadowMap, vec3( q, shadowCoord.z - 0.006 ) ) ); }
				  vec2 radius = shadowRadius * texelSize * ( 0.75 + fr * 0.55 );
				  shadow = 0.0; for ( int i = 0; i < 9; i ++ ) shadow += texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( i, 9, phi ) * radius, shadowCoord.z ) );
				  shadow /= 9.0;
				#else
				  vec2 radius = shadowRadius * texelSize;
				  shadow = 0.0; for ( int i = 0; i < 5; i ++ ) shadow += texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( i, 5, phi ) * radius, shadowCoord.z ) );
				  shadow *= 0.2;
				#endif
				// no hard edge where the shadow map ends
				vec2 ed = abs( shadowCoord.xy - 0.5 ) * 2.0; shadow = mix( shadow, 1.0, smoothstep( 0.86, 1.0, max( ed.x, ed.y ) ) );`);

// every standard material gets the shared uniforms; the kind of surface sits in userData (it survives clone())
export function hook(sh, ud) {
  Object.assign(sh.uniforms, U);
  const d = (ud.gs || ud.ss ? `#define GFX_SURF ${ud.gs || 0}\n` : '') + (ud.ss ? `#define GFX_SSS ${ud.ss}\n` : '') + (LITE ? '' : '#define GFX_SOFT\n') + (ud.gdef || '');
  sh.vertexShader = d + sh.vertexShader; sh.fragmentShader = d + sh.fragmentShader;
}
THREE.Material.prototype.onBeforeCompile = function (sh) { if (this.isMeshStandardMaterial) hook(sh, this.userData); };
THREE.Material.prototype.customProgramCacheKey = function () { return this.onBeforeCompile.toString() + (this.isMeshStandardMaterial ? 'g' + (this.userData.gs || 0) + '_' + (this.userData.ss || 0) : ''); };
export const gkey = m => '|g' + (m.userData.gs || 0) + '_' + (m.userData.ss || 0);
export function surf(m, gs, ss) { for (const q of Array.isArray(m) ? m : [m]) { if (!q || !q.isMeshStandardMaterial) continue; if (gs) q.userData.gs = gs; if (ss) q.userData.ss = ss; } return m; }
export function surfAll(root, gs, ss) { root.traverse(o => { if (o.isMesh) surf(o.material, gs, ss); }); }

// ═══════════ THE GROUND ═══════════
// flat triangles → one smooth, shared-vertex surface (far fewer vertices too); colours blend across it
export function smoothGround(geo) {
  const p = geo.attributes.position, c = geo.attributes.color, t = geo.attributes.uv, UV = [], map = new Map(), idx = new Uint32Array(p.count), P = [], CC = [], K = [];
  for (let i = 0; i < p.count; i++) { const key = Math.round(p.getX(i) * 4) * 100003 + Math.round(p.getZ(i) * 4); let j = map.get(key);
    if (j === undefined) { j = K.length; map.set(key, j); P.push(p.getX(i), p.getY(i), p.getZ(i)); CC.push(0, 0, 0); UV.push(t.getX(i), t.getY(i)); K.push(0); }
    idx[i] = j; CC[j * 3] += c.getX(i); CC[j * 3 + 1] += c.getY(i); CC[j * 3 + 2] += c.getZ(i); K[j]++; }
  for (let j = 0; j < K.length; j++) for (let k = 0; k < 3; k++) CC[j * 3 + k] /= K[j];
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(CC, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2)); g.setIndex(new THREE.BufferAttribute(idx, 1)); g.computeVertexNormals();
  geo.dispose(); return g;
}
const GROUND = (id) => {
  const rockTint = { valley: '0.16,0.15,0.13', ice: '0.16,0.17,0.19', storm: '0.15,0.16,0.17', canyon: '0.0,0.0,0.0', ruins: '0.17,0.15,0.12' }[id];
  return `
  { vec3 P = vGP; vec3 Nw = normalize( vGN ); float slope = 1.0 - Nw.y;
    vec4 n1 = texture2D( uTNoise, P.xz * 0.0021 ), n2 = texture2D( uTNoise, P.zx * 0.0137 + 0.31 ), n3 = texture2D( uTNoise, P.xz * 0.083 );
    // procedural noise breaks the ground up at three scales, so no tile repeats
    float mac = n1.r * 0.55 + n2.g * 0.3 + n3.b * 0.15;
    diffuseColor.rgb *= 0.62 + mac * 0.78;
    if ( uGQ > 0.5 ) {
      float f1 = 1.0 - smoothstep( 60.0, 260.0, gDist ), f2 = 1.0 - smoothstep( 500.0, 1500.0, gDist );
      vec4 s1 = texture2D( uTSoil, P.xz * 0.23 ), s2 = texture2D( uTSoil, P.zx * 0.047 + 0.17 );
      vec2 g1 = ( s1.xy * 2.0 - 1.0 ) * f1 * 0.85 + ( s2.yx * 2.0 - 1.0 ) * f2 * 0.55;
      float rk = smoothstep( ${id === 'canyon' ? '0.10, 0.24' : '0.16, 0.36'}, slope + ( n2.r - 0.5 ) * 0.16 );
      gG += vec3( g1.x, 0.0, g1.y ) * ( 1.0 - rk );
      roughnessFactor = mix( 1.0, s1.z, f1 * 0.6 ); gAO = mix( 1.0, s1.w * 0.6 + s2.w * 0.4, f2 );
      diffuseColor.rgb *= mix( 1.0, 0.72 + 0.36 * s1.w, f1 );
      ${id === 'valley' || id === 'storm' ? `// grass: greener and yellower patches, bare earth between them
      float gp = smoothstep( 0.42, 0.62, n2.b * 0.5 + n1.g * 0.5 ); diffuseColor.rgb *= mix( mix( vec3( 1.02, 0.94, 0.72 ), vec3( 0.66, 0.92, 0.42 ), gp ), vec3( 1.0 ), rk );
      diffuseColor.rgb *= 0.86 + 0.32 * n3.a * f1;
      { float f0 = ( 1.0 - smoothstep( 14.0, 85.0, gDist ) ) * ( 1.0 - rk ) * smoothstep( 1.2, 2.6, P.y ); if ( f0 > 0.0 ) { vec4 gA = texture2D( uTGrass, P.xz * 0.42 ), gC = texture2D( uTGrass, P.zx * 0.23 + 0.37 ); float gk = f0 * ( 0.45 + 0.55 * gp ); gG += vec3( gA.x * 2.0 - 1.0, 0.0, gA.y * 2.0 - 1.0 ) * 0.55 * gk; diffuseColor.rgb *= mix( 1.0, ( 0.45 + 0.85 * gA.w * mix( 0.6, 1.1, gC.w ) ) * ( 1.55 - gA.z * 0.6 ), gk ); gAO *= mix( 1.0, gA.w, gk * 0.6 ); } }` : ''}
      ${id === 'canyon' || id === 'ruins' ? `// wind ripples in the sand
      { float ph = dot( P.xz, vec2( 0.86, 0.5 ) ) * ${id === 'canyon' ? '2.6' : '1.7'} + n2.r * 26.0 + n3.g * 3.0; float am = smoothstep( 0.4, 0.62, n1.b + n2.g * 0.3 ) * ( 1.0 - rk ) * ( 1.0 - smoothstep( 30.0, 130.0, gDist ) ) * ${id === 'canyon' ? '0.30' : '0.16'};
        gG += vec3( 0.86, 0.0, 0.5 ) * cos( ph ) * am; diffuseColor.rgb *= 1.0 + sin( ph ) * am * 0.22; }` : ''}
      if ( rk > 0.01 ) { vec2 ra = gTri( uTRock, P, Nw, 0.034, 2.1 * rk * f2 ); if ( f1 > 0.0 ) ra = mix( ra, gTri( uTRock, P, Nw, 0.24, 0.8 * rk * f1 ), 0.4 * f1 );
        ${id === 'canyon' ? '{ float yy = P.y + ( n1.r - 0.5 ) * 14.0 + ( n2.r - 0.5 ) * 3.0; float b1 = texture2D( uTNoise, vec2( yy * 0.021, 0.3 ) ).r, b2 = texture2D( uTNoise, vec2( yy * 0.09, 0.7 ) ).g, bn = b1 * 0.6 + b2 * 0.4; diffuseColor.rgb *= mix( 1.0, ( 0.42 + 0.7 * ra.y ) * ( 0.55 + 0.95 * smoothstep( 0.32, 0.68, bn ) ), rk ); diffuseColor.rgb *= mix( vec3( 1.0 ), mix( vec3( 0.92, 0.74, 0.62 ), vec3( 1.1, 1.06, 1.0 ), smoothstep( 0.4, 0.6, b1 ) ), rk ); gG.y += ( b2 - 0.5 ) * 1.4 * rk; }' : `vec3 rc = vec3( ${rockTint} ) * ( 0.55 + 0.9 * texture2D( uTNoise, P.xy * 0.011 + P.z * 0.007 ).r ) * ( 0.4 + 0.75 * ra.y ); ${id === 'valley' || id === 'storm' ? 'rc = mix( rc, rc * vec3( 0.75, 1.05, 0.5 ), smoothstep( 0.5, 0.7, n2.g ) * 0.6 );' : ''} diffuseColor.rgb = mix( diffuseColor.rgb, rc * ${id === 'ice' || id === 'storm' ? '1.0' : '1.0'}, rk * ${id === 'ice' ? '0.8' : '0.85'} );`}
        gAO = mix( gAO, ra.y, rk ); roughnessFactor = mix( roughnessFactor, ra.x, rk ); }
      // erosion: gullies cut down the slopes, sharp ribs between them, debris (or snow, or grass) lying in the channels
      if ( uErK > 0.5 ) { vec4 er = texture2D( uErode, P.xz / uHeightR.xy + 0.5 ); float ek = er.w * f2; gG += vec3( er.x, 0.0, er.y ) * ek * ${id === 'canyon' ? '0.55' : '0.95'};
        float gu = 1.0 - smoothstep( 0.22, 0.62, er.z ), rb = smoothstep( 0.62, 0.9, er.z ); gAO *= mix( 1.0, 0.5 + 0.6 * er.z, ek ); diffuseColor.rgb *= mix( 1.0, 0.72 + 0.5 * er.z, ek );
        ${id === 'ice' ? 'diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.62, 0.66, 0.72 ), gu * ek * 0.85 * smoothstep( 0.75, 0.45, slope ) ); diffuseColor.rgb *= 1.0 - rb * ek * 0.25;' : id === 'valley' ? 'diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.075, 0.095, 0.03 ), gu * ek * 0.6 * smoothstep( 0.62, 0.35, slope ) );' : id === 'storm' ? 'diffuseColor.rgb *= 1.0 - gu * ek * 0.35; roughnessFactor = mix( roughnessFactor, 0.28, gu * ek * 0.7 );' : 'diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 1.25, 1.12, 0.95 ), gu * ek * 0.6 );'} }
      ${id === 'ice' ? `// snow: soft, with grains that catch the sun
      float sn = ( 1.0 - rk ) * smoothstep( 0.35, 0.6, diffuseColor.b ); roughnessFactor = mix( roughnessFactor, 0.62, sn );
      if ( gDist < 70.0 ) { vec3 gc = floor( P * 26.0 ); float gh = fract( sin( dot( gc, vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 ); totalEmissiveRadiance += uSunCol * step( 0.9985, fract( gh + dot( normalize( vViewPosition ), vec3( 3.1, 5.3, 2.7 ) ) ) ) * sn * 0.55 * ( 1.0 - gDist / 70.0 ); }` : ''}
      ${id === 'storm' ? `// rain: everything dark and wet, puddles in the hollows with rings from the drops
      { float pd = smoothstep( 0.57, 0.64, n2.r * 0.6 + n1.b * 0.4 ) * ( 1.0 - smoothstep( 0.004, 0.03, slope ) ); diffuseColor.rgb *= mix( 0.62, 0.35, pd ); roughnessFactor = mix( 0.5, 0.05, pd ); gG *= 1.0 - pd * 0.96; gAO = mix( gAO, 1.0, pd );
        if ( pd > 0.0 && gDist < 60.0 ) { vec2 c = P.xz * 1.6, ci = floor( c ); float h = fract( sin( dot( ci, vec2( 41.3, 289.1 ) ) ) * 43758.5 ), a = fract( uGT * 1.1 + h ); vec2 q = fract( c ) - 0.5; float r = length( q ), w = sin( ( r - a * 0.5 ) * 60.0 ) * exp( -abs( r - a * 0.5 ) * 26.0 ) * ( 1.0 - a ); gG.xz += q / max( r, 0.02 ) * w * 0.35 * pd; } }` : ''}
      ${id === 'ruins' ? 'roughnessFactor = mix( roughnessFactor, 0.85, 0.3 );' : ''}
    }
    // the shore: wet sand just above the water line
    ${id === 'canyon' || id === 'ruins' ? '' : '{ float w = 1.0 - smoothstep( 0.5, 1.9, P.y + ( n3.r - 0.5 ) * 0.9 ); diffuseColor.rgb *= mix( 1.0, 0.55, w ); roughnessFactor = mix( roughnessFactor, 0.22, w * 0.8 ); }'}
  }`.replace(/\/\/[^\n]*\n/g, '\n').replace(/\n/g, ' ');
};
export function groundMaterial(m, id) {
  m.flatShading = false; m.userData.gs = 2; if (id === 'ice') m.userData.ss = 3;
  const old = m.onBeforeCompile, body = liteSrc(GROUND(id));
  m.onBeforeCompile = sh => { old.call(m, sh); hook(sh, m.userData); sh.fragmentShader = '#define GFX_GROUND 1\n' + sh.fragmentShader; C_ground(sh, body); };
  m.customProgramCacheKey = () => 'ground3_' + id;
}
// the ground / sea code goes where the roughness chunk ends
function C_ground(sh, body) {
  sh.fragmentShader = sh.fragmentShader.replace('#include <roughnessmap_fragment>', C.roughnessmap_fragment.replace(/#ifdef GFX_GROUND\s+GFX_GROUND\s+#endif/, () => body));
}

// ═══════════ EROSION ═══════════
// gullies that run down the slope and branch: cosine ridges laid across the slope direction in jittered cells
const fr1 = v => v - Math.floor(v), hx = (x, y) => fr1(Math.sin(x * 127.1 + y * 311.7) * 43758.5453), hy = (x, y) => fr1(Math.sin(x * 269.5 + y * 183.3) * 43758.5453);
function ero(px, py, dx, dy) { const ix = Math.floor(px), iy = Math.floor(py), fx = px - ix, fy = py - iy; let a = 0, b = 0, c = 0, wt = 0;
  for (let i = -2; i <= 1; i++) for (let j = -2; j <= 1; j++) { const qx = fx + i - hx(ix - i, iy - j) * .5, qy = fy + j - hy(ix - i, iy - j) * .5, w = Math.exp(-(qx * qx + qy * qy) * 2), m = (qx * dx + qy * dy) * 6.28318, s = -Math.sin(m) * w; wt += w; a += Math.cos(m) * w; b += s * dx; c += s * dy; } return [a / wt, b / wt, c / wt]; }
// carve the height grid itself: only downwards and only on steep ground, so gorges never get narrower and flat places stay put
export function erodeGrid(pos, NX, NZ, SX, SZ, amp, keep) {
  const W = NX + 1, h = new Float32Array(pos.count), cx = SX / NX, cz = SZ / NZ; for (let i = 0; i < pos.count; i++) h[i] = pos.getY(i);
  for (let z = 1; z < NZ; z++) for (let x = 1; x < NX; x++) { const i = z * W + x, gx = (h[i + 1] - h[i - 1]) / (2 * cx), gz = (h[i + W] - h[i - W]) / (2 * cz), g = Math.hypot(gx, gz), m = clamp01((g - .34) / .5); if (m <= 0 || h[i] < 14) continue; const X = pos.getX(i), Z = pos.getZ(i); if (keep && keep(X, Z)) continue;
    const k = Math.min(1, g) / Math.max(g, .001), dx = gz * k, dz = -gx * k, e1 = ero(X / 105, Z / 105, dx, dz), e2 = ero(X / 52 + 3.7, Z / 52 + 1.3, dx - e1[2] * .5, dz + e1[1] * .5), e = (e1[0] + e2[0] * .5) / 1.5;
    pos.setY(i, Math.max(3, h[i] - amp * m * m * (3 - 2 * m) * (.5 - .5 * e))); }
}
const EROSION = `varying vec2 vUv; uniform sampler2D uHeightT; uniform vec4 uHeightR;
vec2 h2( vec2 p ) { return fract( sin( vec2( dot( p, vec2( 127.1, 311.7 ) ), dot( p, vec2( 269.5, 183.3 ) ) ) ) * 43758.5453 ); }
vec3 ero( vec2 p, vec2 dir ) { vec2 ip = floor( p ), fp = p - ip; vec3 v = vec3( 0.0 ); float wt = 0.0; for ( int i = -2; i <= 1; i ++ ) for ( int j = -2; j <= 1; j ++ ) { vec2 o = vec2( float( i ), float( j ) ), q = fp + o - h2( ip - o ) * 0.5; float w = exp( -dot( q, q ) * 2.0 ), m = dot( q, dir ) * 6.28318; wt += w; v += vec3( cos( m ), -sin( m ) * dir ) * w; } return v / wt; }
float ht( vec2 uv ) { return texture2D( uHeightT, uv ).r; }
void main() { vec2 P = ( vUv - 0.5 ) * uHeightR.xy, e = 11.0 / uHeightR.xy;
  // slope of the smoothed ground
  vec2 g = vec2( ht( vUv + vec2( e.x, 0.0 ) ) - ht( vUv - vec2( e.x, 0.0 ) ), ht( vUv + vec2( 0.0, e.y ) ) - ht( vUv - vec2( 0.0, e.y ) ) ) / 22.0; float sl = length( g ), m = smoothstep( 0.16, 0.5, sl );
  vec2 dir = vec2( g.y, -g.x ) * min( 1.0, 1.25 / max( sl, 0.001 ) * min( sl, 1.0 ) ); vec3 acc = vec3( 0.0 ); float a = 0.6, f = 1.0; vec2 p = P / 62.0;
  for ( int i = 0; i < 5; i ++ ) { vec3 q = ero( p * f + float( i ) * 7.3, dir + vec2( acc.z, -acc.y ) * 0.55 ); acc += q * vec3( 1.0, f, f ) * a; a *= 0.48; f *= 1.95; }
  float h = clamp( acc.x * 0.5 + 0.5, 0.0, 1.0 ); gl_FragColor = vec4( clamp( acc.yz * 6.28318 * 0.11, -2.5, 2.5 ), h, m ); }`;
// ═══════════ THE SEA ═══════════
export function heightTexture(H, SX, SZ) {      // the sea floor, for depth colour and foam
  const W = 512, D = 384, a = new Uint16Array(W * D * 4);
  for (let j = 0; j < D; j++) for (let i = 0; i < W; i++) { const h = H((i + .5) / W * SX - SX / 2, (j + .5) / D * SZ - SZ / 2), k = (j * W + i) * 4; a[k] = THREE.DataUtils.toHalfFloat(Math.max(-60, Math.min(900, h))); a[k + 3] = THREE.DataUtils.toHalfFloat(1); }
  if (U.uHeightT.value !== blank) U.uHeightT.value.dispose();
  const t = new THREE.DataTexture(a, W, D, THREE.RGBAFormat, THREE.HalfFloatType); t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
  U.uHeightT.value = t; U.uHeightR.value.set(SX, SZ, 0, 0);
}
// eight Gerstner waves: crests sharpen and water moves forward under them; they shrink in the shallows and where the grid is too coarse
const WAVES = `
#define SHOAL
uniform float uWave;
vec3 waves( vec2 p, float k, float sp, out vec3 n, out float cr ) {
  vec3 o = vec3( 0.0 ); n = vec3( 0.0 ); cr = 0.0; float t = uGT; float A = uWave * k;
  float L = 62.0, am = 0.42, a = 0.35;
  for ( int i = 0; i < ${LITE ? 4 : 8}; i ++ ) { vec2 d = vec2( cos( a ), sin( a ) ); float w = 6.28318 / L, f = am * A * ( 1.0 - smoothstep( L * 0.14, L * 0.34, sp ) ), ph = w * dot( d, p ) - sqrt( 9.8 * w ) * t + float( i ) * 1.7; float s = sin( ph ), c = cos( ph ); float q = min( 0.95, 0.75 / ( w * am * 8.0 + 0.001 ) * 0.5 );
    o += vec3( d.x * c * f * q, s * f, d.y * c * f * q ); n += vec3( d.x, 0.0, d.y ) * w * f * c; cr += s * f * w * 1.9; L *= 0.665; am *= 0.70; a += ( mod( float( i ), 2.0 ) < 0.5 ? 1.0 : -1.0 ) * ( 0.55 + float( i ) * 0.21 ); }
  return o; }
float shoal( vec2 p ) { vec2 uv = p / uHeightR.xy + 0.5; if ( uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 ) return 1.0; float d = -textureLod( uHeightT, uv, 0.0 ).r; return clamp( 0.10 + d * 0.16, 0.10, 1.0 ); }
`;
// rings of vertices round the camera: 0.6 m apart up close, wide far out
export function seaGeometry() { const R = 150, A = 168, p = [], ix = []; for (let i = 0; i <= R; i++) { const r = i === 0 ? 0 : 0.6 * (Math.pow(1.0565, i) - 1) / 0.0565 * 0.62; for (let k = 0; k < A; k++) { const a = k / A * 6.28318 + (i % 2) * 3.14159 / A; p.push(Math.sin(a) * r, 0, Math.cos(a) * r); } }
  for (let i = 0; i < R; i++) for (let k = 0; k < A; k++) { const a = i * A + k, b = i * A + (k + 1) % A, c = a + A, d = b + A; if (i % 2) ix.push(a, c, d, a, d, b); else ix.push(a, c, b, b, c, d); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); const n = new Float32Array(p.length); for (let i = 1; i < n.length; i += 3) n[i] = 1; g.setAttribute('normal', new THREE.BufferAttribute(n, 3)); g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(p.length / 3 * 2), 2)); g.setIndex(ix); return g; }
export function seaMaterial(m, id) {
  m.flatShading = false; m.userData.gs = 5; m.roughness = 0.08; m.metalness = 0; m.opacity = 1;
  const deep = { valley: '0.012,0.075,0.10', ice: '0.014,0.06,0.095', storm: '0.004,0.010,0.016' }[id] || '0.012,0.07,0.1', shal = { valley: '0.075,0.19,0.17', ice: '0.09,0.23,0.27', storm: '0.012,0.028,0.034' }[id] || '0.07,0.24,0.22';
  m.onBeforeCompile = sh => {
    hook(sh, m.userData); sh.uniforms.uSeaR = m.userData.seaR;
    sh.vertexShader = 'uniform float uGT; uniform sampler2D uHeightT; uniform vec4 uHeightR; varying vec2 vS; varying float vCrest;\n' + WAVES + sh.vertexShader.replace('#include <begin_vertex>', `vec3 transformed; { vec2 p = position.xz + cameraPosition.xz; vS = p; float r = length( position.xz ), sp = max( 0.5, r * 0.035 ); vec3 g; float cr; vec3 o = waves( p, shoal( p ), sp, g, cr ); vCrest = cr; transformed = vec3( p.x + o.x, o.y, p.y + o.z ); }`);
    C_ground(sh, `
    { vec2 p = vGP.xz; float t = uGT; float fd = 1.0 / ( 1.0 + gDist * 0.0035 );
      vec2 a = texture2D( uTWater, p * 0.011 + vec2( t * 0.006, t * 0.004 ) ).xy, b = texture2D( uTWater, p.yx * 0.037 + vec2( -t * 0.013, t * 0.009 ) ).xy, c = texture2D( uTWater, p * 0.13 + vec2( t * 0.03, -t * 0.022 ) ).xy;
      vec2 g = ( a * 2.0 - 1.0 ) * 0.42 + ( b * 2.0 - 1.0 ) * 0.36 * fd + ( c * 2.0 - 1.0 ) * 0.26 * fd * fd;
      vec3 wn; float cr; waves( vS, shoal( vS ), max( 0.3, gDist * 0.006 ), wn, cr ); gCrest = cr;
      if ( any( lessThan( vS, uSeaR.xy ) ) || any( greaterThan( vS, uSeaR.zw ) ) ) discard;
      gG = vec3( g.x, 0.0, g.y ) * ${id === 'storm' ? '0.7' : '0.42'} + vec3( -wn.x, 0.0, -wn.z ); roughnessFactor = 0.07 + gDist * 0.00012; diffuseColor.rgb = vec3( 0.0 ); }`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <roughnessmap_pars_fragment>', () => C.roughnessmap_pars_fragment).replace('vec3 gG = vec3( 0.0 );', WAVES + 'uniform vec4 uSeaR; varying vec2 vS; varying float vCrest; float gCrest = 0.0;\nvec3 gG = vec3( 0.0 );'); sh.fragmentShader = 'uniform sampler2D uRefl; uniform mat4 uReflM; uniform float uReflOn;\n' + sh.fragmentShader.replace('#include <opaque_fragment>', `
      { vec3 V = normalize( cameraPosition - vGP ), N = normalize( vec3( gG.x, 1.0, gG.z ) );
        vec3 Nf = normalize( mix( vec3( 0.0, 1.0, 0.0 ), N, 0.85 ) );
        vec2 huv = vGP.xz / uHeightR.xy + 0.5; float dep = 40.0; if ( huv.x > 0.0 && huv.x < 1.0 && huv.y > 0.0 && huv.y < 1.0 ) dep = max( 0.0, vGP.y - texture2D( uHeightT, huv ).r );
        float F = 0.02 + 0.98 * pow( 1.0 - max( 0.0, dot( Nf, V ) ), 5.0 ); F *= 0.92;
        vec3 R = reflect( -V, Nf ); R.y = abs( R.y ); vec3 refl = skyCol( normalize( R + vec3( 0.0, 0.03, 0.0 ) ) );
        if ( uReflOn > 0.5 ) { vec4 q = uReflM * vec4( vGP.x, 0.0, vGP.z, 1.0 ); vec2 ruv = q.xy / q.w + N.xz * vec2( 0.16, 0.22 ) / ( 1.0 + gDist * 0.004 ); vec4 pr = texture2D( uRefl, clamp( ruv, 0.002, 0.998 ) ); refl = pr.rgb; }
        float ab = exp( -dep * 0.22 ); vec3 L = uSunDir; float up = saturate( L.y );
        vec3 body = mix( vec3( ${deep} ), vec3( ${shal} ), ab ) * ( uAmb * 1.6 + uSunCol * up * 0.42 );
        // light scattered through the crests towards the viewer
        body += vec3( ${shal} ) * uSunCol * pow( saturate( dot( V, -normalize( L * vec3( 1.0, 0.0, 1.0 ) + N * 0.4 ) ) ), 3.0 ) * saturate( 0.25 + vGP.y * 0.7 ) * 0.9;
        vec3 col = mix( body, refl, F ) + reflectedLight.directSpecular * 1.4;
        // foam along the shore, moving in and out, and a few white caps
        float fn = texture2D( uTNoise, vGP.xz * 0.11 + uGT * 0.012 ).r * 0.6 + texture2D( uTNoise, vGP.zx * 0.31 - uGT * 0.02 ).g * 0.4;
        float wv = 0.5 + 0.5 * sin( dep * 3.4 - uGT * 1.3 + fn * 5.0 ); float foam = smoothstep( 0.95, 0.03, dep ) * smoothstep( 0.44, 0.72, fn + wv * 0.22 );
        foam += smoothstep( ${id === 'storm' ? '0.60, 0.72' : '0.69, 0.80'}, texture2D( uTNoise, vGP.xz * 0.017 + uGT * 0.004 ).r * 0.5 + fn * 0.5 ) * 0.4 * ( 1.0 - smoothstep( 200.0, 900.0, gDist ) );
        foam += smoothstep( 0.52, 0.95, gCrest + ( fn - 0.5 ) * 0.7 ) * 0.75 * ( 1.0 - smoothstep( 300.0, 1100.0, gDist ) );      // breaking crests
        col = mix( col, vec3( 0.8, 0.86, 0.88 ) * ( uAmb * 2.2 + uSunCol * up * 0.32 ), saturate( foam ) );
        outgoingLight = col; diffuseColor.a = mix( saturate( dep * 1.5 ) * mix( 0.55, 0.985, 1.0 - ab ), 1.0, max( F, saturate( foam ) ) ); }
      #include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => 'sea4_' + id;
}

// ═══════════ PARTICLES ═══════════
// one instanced draw call; lit smoke puffs, burning fire, stretched sparks; drawn after the scene with soft edges
const PN = 2400;
export const particles = (() => {
  const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]);
  const mk = (n, s) => { const a = new THREE.InstancedBufferAttribute(new Float32Array(PN * s), s); a.setUsage(THREE.DynamicDrawUsage); g.setAttribute(n, a); return a; };
  const aP = mk('aP', 4), aC = mk('aC', 4), aV = mk('aV', 4), aK = mk('aK', 4);
  const mat = new THREE.ShaderMaterial({
    uniforms: Object.assign({ uAtlas: { value: TEX.atlas }, uDepth: { value: null }, uNF: { value: new THREE.Vector2(0.3, 7000) }, uRes: { value: new THREE.Vector2(1, 1) }, uFN: { value: new THREE.Vector2(1, 2) } }, { uSunDir: U.uSunDir, uSunCol: U.uSunCol, uAmb: U.uAmb, uFogC: U.uFogC, uGFlash: U.uGFlash }),
    vertexShader: `attribute vec4 aP, aC, aV, aK; varying vec2 vUv; varying vec4 vC, vK; varying float vZ; varying vec3 vL;
      uniform vec3 uSunDir;
      void main() { vC = aC; vK = aK; vec3 c = ( viewMatrix * vec4( aP.xyz, 1.0 ) ).xyz; vec2 q = position.xy; vec2 o;
        if ( aK.x > 2.5 ) { vec3 v = ( viewMatrix * vec4( aV.xyz, 0.0 ) ).xyz; float l = length( v.xy ); vec2 d = l > 0.01 ? v.xy / l : vec2( 1.0, 0.0 ); o = d * q.x * ( aP.w + l * aV.w ) + vec2( -d.y, d.x ) * q.y * aP.w; vL = vec3( 0.0, 0.0, 1.0 ); }
        else { float s = sin( aK.y ), k = cos( aK.y ); o = vec2( q.x * k - q.y * s, q.x * s + q.y * k ) * aP.w; vec3 L = ( viewMatrix * vec4( uSunDir, 0.0 ) ).xyz; vL = vec3( L.x * k + L.y * s, -L.x * s + L.y * k, L.z ); }
        c.xy += o; vZ = -c.z; float t = floor( aK.x + 0.5 ); vUv = ( q * 0.49 + 0.5 + vec2( mod( t, 2.0 ), floor( t / 2.0 ) ) ) * 0.5; gl_Position = projectionMatrix * vec4( c, 1.0 ); }`,
    fragmentShader: `uniform sampler2D uAtlas, uDepth; uniform vec2 uNF, uRes, uFN; uniform vec3 uSunCol, uAmb, uFogC; uniform float uGFlash; varying vec2 vUv; varying vec4 vC, vK; varying float vZ; varying vec3 vL;
      // aK: tile, rotation, light mode (0 lit, 1 glowing, 2 fire), age 0..1
      void main() { vec4 t = texture2D( uAtlas, vUv ); float d = texture2D( uDepth, gl_FragCoord.xy / uRes ).r; float z = uNF.x * uNF.y / ( uNF.y - d * ( uNF.y - uNF.x ) );
        float soft = vK.z > 0.5 && vK.z < 1.5 ? 0.4 : 1.8; float a = t.a * vC.a * clamp( ( z - vZ ) / soft, 0.0, 1.0 ) * clamp( ( vZ - 0.5 ) / 1.5, 0.0, 1.0 ); if ( a < 0.003 ) discard;
        float fog = clamp( ( vZ - uFN.x ) / ( uFN.y - uFN.x ), 0.0, 1.0 ); vec3 n = vec3( t.xy * 2.0 - 1.0, 0.55 ); float nl = max( 0.0, dot( normalize( n ), vL ) ), back = pow( max( 0.0, -vL.z ), 3.0 ) * ( 1.0 - t.a ) * 1.6;
        vec3 lit = vC.rgb * ( uAmb * ( 1.35 + n.y * 0.35 ) + uSunCol * ( 0.10 + 0.30 * nl + 0.25 * back ) + uGFlash * 0.6 );
        if ( vK.z < 0.5 ) { gl_FragColor = vec4( mix( lit, uFogC, fog ) * a, a ); }
        else if ( vK.z < 1.5 ) { gl_FragColor = vec4( vC.rgb * a * 4.5 * ( 1.0 - fog ), a * 0.06 ); }
        else { float k = vK.w, h = clamp( ( t.b * 0.75 + t.a * 0.6 ) * 1.25 - k * 1.75, 0.0, 1.0 ); vec3 fire = mix( vec3( 1.0, 0.12, 0.015 ), vec3( 1.0, 0.62, 0.2 ), h ) * h * h * 13.0; gl_FragColor = vec4( ( mix( lit * 0.55, uFogC, fog ) + fire * ( 1.0 - fog ) ) * a, a ); } }`,
    transparent: true, depthTest: false, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  });
  const mesh = new THREE.Mesh(g, mat); mesh.frustumCulled = false; const sc = new THREE.Scene(); sc.add(mesh); sc.matrixWorldAutoUpdate = false;
  const pool = Array.from({ length: PN }, () => ({ on: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, max: 1, s0: 1, s1: 1, a0: 1, drag: 0, grav: 0, r: 1, g: 1, b: 1, tile: 0, rot: 0, spin: 0, mode: 0, str: 0, d: 0 }));
  let idx = 0, live = 0; const col = new THREE.Color(), alive = [];
  function spawn(x, y, z, o) {
    const p = pool[idx]; idx = (idx + 1) % PN; p.on = true; p.x = x; p.y = y; p.z = z; p.vx = o.vx || 0; p.vy = o.vy || 0; p.vz = o.vz || 0;
    p.life = p.max = o.life || 1; p.s0 = (o.s0 || 1) * .5; p.s1 = (o.s1 ?? o.s0 ?? 1) * .5; p.a0 = o.a ?? 1; p.drag = o.drag || 0; p.grav = o.grav || 0;
    col.set(o.color ?? 0xffffff); p.r = col.r; p.g = col.g; p.b = col.b; p.mode = o.fire ? 2 : o.add ? 1 : 0; p.str = o.str || 0;
    p.tile = o.str ? 3 : o.add ? 0 : 1 + (Math.random() * 2 | 0); p.rot = Math.random() * 6.28; p.spin = (Math.random() - .5) * (o.spin ?? .7);
    if (!o.add) { p.s0 *= 1.25; p.s1 *= 1.25; }
  }
  function update(dt, cam) {
    alive.length = 0; const cx = cam.position.x, cy = cam.position.y, cz = cam.position.z;
    for (const p of pool) { if (!p.on) continue; p.life -= dt; if (p.life <= 0) { p.on = false; continue; }
      const dr = Math.exp(-p.drag * dt); p.vx *= dr; p.vy = p.vy * dr - p.grav * dt; p.vz *= dr; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.rot += p.spin * dt;
      p.d = (p.x - cx) ** 2 + (p.y - cy) ** 2 + (p.z - cz) ** 2; alive.push(p); }
    alive.sort((a, b) => b.d - a.d); let n = 0;
    for (const p of alive) { const k = 1 - p.life / p.max, i = n * 4, e = p.mode === 0 ? 1 - (1 - k) * (1 - k) : k; n++;
      aP.array[i] = p.x; aP.array[i + 1] = p.y; aP.array[i + 2] = p.z; aP.array[i + 3] = p.s0 + (p.s1 - p.s0) * e;
      aC.array[i] = p.r; aC.array[i + 1] = p.g; aC.array[i + 2] = p.b; aC.array[i + 3] = p.a0 * (1 - k) * (k < .08 && p.mode !== 1 ? k * 12.5 : 1);
      aV.array[i] = p.vx; aV.array[i + 1] = p.vy; aV.array[i + 2] = p.vz; aV.array[i + 3] = p.str; aK.array[i] = p.tile; aK.array[i + 1] = p.rot; aK.array[i + 2] = p.mode; aK.array[i + 3] = k; }
    live = g.instanceCount = n; if (n) for (const a of [aP, aC, aV, aK]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * 4); a.needsUpdate = true; }
  }
  const R = () => Math.random() - 0.5, M = Math.random;
  const api = {
    scene: sc, mat, live: () => live, update, spawn, dust: 0x8f8264,
    mgflash(pos, d) { spawn(pos.x + d.x * .12, pos.y + d.y * .12, pos.z + d.z * .12, { life: .045, s0: .55, s1: .2, color: 0xffd890, add: true }); if (M() < .3) spawn(pos.x + d.x * .3, pos.y + d.y * .3, pos.z + d.z * .3, { vx: d.x * 3, vy: .5, vz: d.z * 3, life: .5, s0: .2, s1: .9, color: 0xb9b4aa, a: .2, drag: 3 }); },
    muzzle(pos, d) {
      spawn(pos.x, pos.y, pos.z, { life: .1, s0: 9, s1: 4, color: 0xffb060, add: true, a: .8 });
      for (let i = 1; i < 5; i++) spawn(pos.x + d.x * i * 1.3, pos.y + d.y * i * 1.3, pos.z + d.z * i * 1.3, { vx: d.x * 16, vy: d.y * 16, vz: d.z * 16, life: .16 + M() * .08, s0: 3.4 - i * .4, s1: 4.4 - i * .3, color: 0x6a625a, fire: true, a: .95, drag: 4 });
      for (let i = 0; i < 10; i++) spawn(pos.x, pos.y, pos.z, { vx: d.x * 60 + R() * 22, vy: d.y * 60 + R() * 22, vz: d.z * 60 + R() * 22, life: .18 + M() * .2, s0: .16, s1: .06, str: .022, color: 0xffb45a, add: true, drag: 3 });
      for (let i = 0; i < 9; i++) spawn(pos.x + d.x * i * .7, pos.y + d.y * i * .7, pos.z + d.z * i * .7, { vx: d.x * (22 - i) + R() * 5, vy: d.y * 14 + R() * 4 + 1.6, vz: d.z * (22 - i) + R() * 5, life: 1.8 + M() * 1.6, s0: 2, s1: 8 + M() * 4, color: 0xb4aea4, a: .42, drag: 1.9 });
    },
    // dust knocked off the ground by a gun firing close above it, or by a blast
    ring(x, y, z, r, n = 14) { for (let i = 0; i < n; i++) { const a = i / n * 6.283 + M() * .4; spawn(x + Math.cos(a) * r * .3, y + .4, z + Math.sin(a) * r * .3, { vx: Math.cos(a) * r * 2.2, vy: 1 + M() * 2, vz: Math.sin(a) * r * 2.2, life: 1.4 + M() * 1.2, s0: r * .25, s1: r * .95, color: api.dust, a: .38, drag: 2.4 }); } },
    splash(pos, big = 1) {
      for (let i = 0; i < 16; i++) spawn(pos.x + R() * 2 * big, .4, pos.z + R() * 2 * big, { vx: R() * 5 * big, vy: (12 + M() * 18) * Math.sqrt(big), vz: R() * 5 * big, life: 1.5 + M() * .4, s0: 1.4 * big, s1: 4.2 * big, color: 0xeaf2f5, a: .6, grav: 24, drag: .4 });
      for (let i = 0; i < 14; i++) spawn(pos.x, .4, pos.z, { vx: R() * 16 * big, vy: 8 + M() * 16 * Math.sqrt(big), vz: R() * 16 * big, life: 1.1, s0: .5, s1: .25, color: 0xf4fafc, a: .9, grav: 26 });
      for (let i = 0; i < 10; i++) { const a = i * .628; spawn(pos.x + Math.cos(a) * 2 * big, .25, pos.z + Math.sin(a) * 2 * big, { vx: Math.cos(a) * 7 * big, vz: Math.sin(a) * 7 * big, life: 2.2, s0: 2 * big, s1: 7 * big, color: 0xe6f0f2, a: .34, drag: 1.6 }); }
    },
    wake(pos, s = 1) { spawn(pos.x + R(), .25, pos.z + R(), { vx: R() * 1.2, vz: R() * 1.2, life: 3.2, s0: 2 * s, s1: 7 * s, color: 0xf0f4f2, a: .5, drag: .6 }); if (M() < .5) spawn(pos.x + R() * 3, .5, pos.z + R() * 3, { vx: R() * 5, vy: 3 + M() * 4, vz: R() * 5, life: .8, s0: .5, s1: 1.8, color: 0xf6fafa, a: .5, grav: 12 }); },
    spark(pos) {
      spawn(pos.x, pos.y, pos.z, { life: .09, s0: 2.4, s1: .8, color: 0xffc070, add: true });
      for (let i = 0; i < 12; i++) spawn(pos.x, pos.y, pos.z, { vx: R() * 44, vy: R() * 34 + 8, vz: R() * 44, life: .25 + M() * .4, s0: .11, s1: .04, str: .018, color: 0xffc060, add: true, grav: 22 });
      spawn(pos.x, pos.y, pos.z, { vx: R() * 3, vy: R() * 3 + 1, vz: R() * 3, life: 1, s0: .8, s1: 3.2, color: 0x5a5550, a: .4, drag: 1 });
    },
    blood(pos) { for (let i = 0; i < 6; i++) spawn(pos.x + R() * .2, pos.y + R() * .2, pos.z + R() * .2, { vx: R() * 2.5, vy: 1 + M() * 1.5, vz: R() * 2.5, life: .5 + M() * .3, s0: .25, s1: .7, color: 0x6e0d0a, a: .85, grav: 6, drag: 1.5 }); },
    dirt(pos) {
      for (let i = 0; i < 4; i++) spawn(pos.x, pos.y, pos.z, { vx: R() * 4, vy: M() * 6 + 2, vz: R() * 4, life: 1 + M() * .6, s0: .7, s1: 2.8, color: api.dust, a: .5, grav: 3, drag: 2 });
      for (let i = 0; i < 6; i++) spawn(pos.x, pos.y, pos.z, { vx: R() * 9, vy: M() * 9 + 4, vz: R() * 9, life: .8, s0: .22, s1: .16, color: 0x4a4032, a: 1, grav: 18 });
    },
    explosion(pos, big = 1) {
      const b = big, q = Math.sqrt(big), n = Math.min(2.2, q);
      spawn(pos.x, pos.y, pos.z, { life: .16, s0: 26 * b, s1: 14 * b, color: 0xffb870, add: true, a: .9 });
      spawn(pos.x, pos.y, pos.z, { life: .5, s0: 16 * b, s1: 9 * b, color: 0xff7a30, add: true, a: .4 });
      for (let i = 0; i < 16 * n; i++) { const a = M() * 6.28, e = M() * 1.4, v = (6 + M() * 13) * q; spawn(pos.x + R() * 2 * b, pos.y + R() * 2 * b, pos.z + R() * 2 * b, { vx: Math.cos(a) * Math.cos(e) * v, vy: Math.sin(e) * v + 3, vz: Math.sin(a) * Math.cos(e) * v, life: .9 + M() * .9, s0: 2.6 * b, s1: (7.5 + M() * 3) * b, color: 0x2e2a27, fire: true, a: .95, drag: 2.4, grav: -1.5, spin: 1.6 }); }
      for (let i = 0; i < 26 * n; i++) spawn(pos.x, pos.y, pos.z, { vx: R() * 70 * q, vy: M() * 50 * q + 4, vz: R() * 70 * q, life: .7 + M() * .9, s0: .3, s1: .08, str: .02, color: i % 2 ? 0xff8a3a : 0xffd27a, add: true, grav: 26, drag: .7 });
      for (let i = 0; i < 12 * n; i++) spawn(pos.x + R() * 2, pos.y, pos.z + R() * 2, { vx: R() * 34 * q, vy: M() * 30 * q + 8, vz: R() * 34 * q, life: 1.2 + M() * .8, s0: .4 + M() * .4, s1: .3, color: 0x26221e, a: 1, grav: 26, spin: 9 });
      for (let i = 0; i < 14 * n; i++) spawn(pos.x + R() * 4 * b, pos.y + R() * 3 * b + 1, pos.z + R() * 4 * b, { vx: R() * 9, vy: M() * 6 + 3, vz: R() * 9, life: 3 + M() * 2.6, s0: 4 * b, s1: (12 + M() * 5) * b, color: 0x3a3632, a: .5, drag: 1, grav: -.6 });
    },
    smoke(pos, dark) { spawn(pos.x + R(), pos.y + R(), pos.z + R(), { vx: R() * 2 + 1, vy: 2.2, vz: R() * 2 + .4, life: 3 + M() * 1.4, s0: 1.5, s1: 8, color: dark ? 0x24211f : 0x6a6660, a: .5, drag: .35 }); },
    fire(pos) { spawn(pos.x + R(), pos.y + R(), pos.z + R(), { vy: 3.4, vx: R(), vz: R(), life: .8 + M() * .3, s0: 1.7, s1: 3, color: 0x201c1a, fire: true, a: .9, drag: .6 }); if (M() < .35) spawn(pos.x + R() * 2, pos.y, pos.z + R() * 2, { vx: R() * 4, vy: 5 + M() * 5, vz: R() * 4, life: 1.2, s0: .1, s1: .04, color: 0xff9a40, add: true, grav: -1 }); },
    trail(pos) { spawn(pos.x, pos.y, pos.z, { life: .5, s0: .8, s1: 1.6, color: 0xfff1d0, a: .45 }); },
    mtrail(pos) { spawn(pos.x, pos.y, pos.z, { vx: R() * 1.5, vy: R() * 1.5 + .5, vz: R() * 1.5, life: 2.4, s0: 1.1, s1: 5.5, color: 0xdedcd6, a: .5, drag: .8 }); },
    mflame(pos) { spawn(pos.x, pos.y, pos.z, { life: .06, s0: 2.6, s1: 1, color: 0xffb860, add: true }); },
    flare(pos, v) { spawn(pos.x, pos.y, pos.z, { vx: v.x, vy: v.y, vz: v.z, life: 2.6, s0: 3.2, s1: 1.4, color: 0xfff0b0, add: true, a: .4, grav: 9, drag: .6 }); },
    flareSmoke(pos) { spawn(pos.x, pos.y, pos.z, { vy: .5, life: 1.8, s0: 1, s1: 4.5, color: 0xe8e6e0, a: .34, drag: 1 }); },
    bubble(pos, s = 1) { spawn(pos.x + R() * s, pos.y + R() * s, pos.z + R() * s, { vx: R() * 1.5, vy: 2.5 + M() * 3, vz: R() * 1.5, life: 1.6 + M(), s0: .35 * s, s1: .8 * s, color: 0xdff6ff, a: .7, grav: -2.5, drag: .8 }); },
    burst(pos, big = 1) { spawn(pos.x, pos.y, pos.z, { life: .35, s0: 18 * big, s1: 8, color: 0xfff0c0, add: true, a: .6 }); for (let i = 0; i < 40; i++) spawn(pos.x + R() * 6 * big, pos.y + R() * 6 * big, pos.z + R() * 6 * big, { vx: R() * 24 * big, vy: R() * 24 * big + 6, vz: R() * 24 * big, life: 2 + M() * 2, s0: .8 + M(), s1: 2.5, color: 0xe6f8ff, a: .8, grav: -6, drag: 1.5 }); if (pos.y > -30) for (let i = 0; i < 24; i++) spawn(pos.x + R() * 8 * big, .5, pos.z + R() * 8 * big, { vx: R() * 6, vy: 18 + M() * 26 * big, vz: R() * 6, life: 2.2, s0: 3 * big, s1: 7 * big, color: 0xf2f6f6, a: .9, grav: 24, drag: .3 }); },
    heal(pos) { for (let i = 0; i < 16; i++) spawn(pos.x + R() * 8, pos.y + R() * 6, pos.z + R() * 8, { vx: R() * 6, vy: 4, vz: R() * 6, life: 1, s0: 1, s1: .3, color: 0x9bff7a, add: true, a: .35 }); },
    // what tracks and wheels throw up behind a moving machine
    trackDust(x, y, z, vx, vz, s) { spawn(x + R() * s, y + .3, z + R() * s, { vx: vx + R() * 1.6, vy: .8 + M() * 1.2, vz: vz + R() * 1.6, life: 1.6 + M() * 1.4, s0: .9 * s, s1: (3.6 + M() * 2) * s, color: api.dust, a: .3, drag: 1.3 }); },
  };
  return api;
})();

// ═══════════ THE RENDERER ═══════════
export function createGfx({ renderer, scene, camera, sun, hemi, SKY, SUN_DIR, MOBILE }) {
  const G = { level: 2, auto: true, freeze: false, U, look: LOOK.valley, frame: 0 };
  sun.shadow.map = null; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.toneMapping = THREE.NoToneMapping;
  const canHDR = !!renderer.extensions.get('EXT_color_buffer_float') || !!renderer.extensions.get('EXT_color_buffer_half_float');

  // ── sky dome ──
  const domeMat = new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, fog: false, uniforms: U,
    vertexShader: 'varying vec3 vp; void main(){ vp = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: SKY_GLSL + `varying vec3 vp; uniform float uDisc; void main(){ vec3 d = normalize(vp); vec3 c = skyCol(d); float m = dot(d, uSunDir);
      c += uSunCol * uDisc * ( smoothstep(0.99994, 0.99998, m) + 0.02 * pow(max(m, 0.0), 900.0) + 0.004 * pow(max(m, 0.0), 90.0) ) * smoothstep(0.0, 0.05, d.y); gl_FragColor = vec4(c, 1.0); }` });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(5000, 40, 24), domeMat); dome.renderOrder = -1; dome.frustumCulled = false; scene.add(dome);
  dome.onBeforeRender = (r, s, cam) => { dome.position.copy(camera.position); dome.updateMatrixWorld(); dome.modelViewMatrix.multiplyMatrices(cam.matrixWorldInverse, dome.matrixWorld); };
  // the same sky, with ground below, lights everything (image-based light)
  const envS = new THREE.Scene(), envGnd = { value: V3(.2, .2, .15) };
  envS.add(new THREE.Mesh(new THREE.SphereGeometry(100, 40, 24), new THREE.ShaderMaterial({ side: THREE.BackSide, uniforms: Object.assign({ gnd: envGnd }, U),
    vertexShader: domeMat.vertexShader, fragmentShader: SKY_GLSL + `varying vec3 vp; uniform vec3 gnd; void main(){ vec3 d = normalize(vp); vec3 s = min(skyCol(vec3(d.x, max(d.y, 0.0), d.z)), vec3(9.0)); s += uSunCol * 0.05 * pow(max(dot(d, uSunDir), 0.0), 24.0); gl_FragColor = vec4(mix(gnd, s, smoothstep(-0.06, 0.03, d.y)), 1.0); }` })));
  let envRT = null;
  function bakeEnv() { const pm = new THREE.PMREMGenerator(renderer), old = envRT, f = U.uGFlash.value; U.uGFlash.value = 0; envRT = pm.fromScene(envS, 0.015); U.uGFlash.value = f; scene.environment = envRT.texture; scene.environmentIntensity = 1.12; pm.dispose(); if (old) old.dispose(); }
  const skies = {}, loader = new THREE.TextureLoader(); let mapId = null;
  function sky(id) {
    if (skies[id]) return skies[id];
    return (skies[id] = new Promise(ok => loader.load('sky/' + id + '.webp', t => { t.colorSpace = THREE.NoColorSpace; t.wrapS = THREE.RepeatWrapping; t.generateMipmaps = false; t.minFilter = t.magFilter = THREE.LinearFilter; ok(t); }, undefined, () => { delete skies[id]; ok(null); })));
  }
  G.applyMap = id => {
    const L = G.look = LOOK[id] || LOOK.valley; mapId = id;
    const a = L.az * Math.PI / 180, e = L.el * Math.PI / 180; SUN_DIR.set(Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a)); U.uSunDir.value.copy(SUN_DIR);
    SKY.set(L.fog); scene.fog.color.copy(SKY); scene.fog.near = L.near; scene.fog.far = L.far; U.uFogC.value.copy(SKY);
    sun.color.set(L.sun[1]); sun.intensity = L.sun[0]; hemi.intensity = L.hemi[0]; hemi.color.set(L.hemi[1]); hemi.groundColor.set(L.hemi[2]);
    U.uSunCol.value.set(sun.color.r, sun.color.g, sun.color.b).multiplyScalar(L.sun[0]);
    U.uSkyK.value = L.k; U.uSkyS.value = SKY_S[id] || 1; U.uDisc.value = L.disc; U.uGWet.value = id === 'storm' ? 1 : 0; U.uGFlash.value = 0;
    U.uAmb.value.set(SKY.r, SKY.g, SKY.b).multiplyScalar(id === 'storm' ? 1.2 : L.amb); envGnd.value.set(...L.gnd);
    U.uAtm.value.set(...L.atm); U.uCl.value.set(...L.cl); U.uWave.value = L.wave;
    particles.dust = L.dust; setMotes(); applyGrade();
    sky(id).then(t => { if (t && mapId === id) { U.uSky.value = t; bakeEnv(); } });
  };

  // ── drifting motes: pollen, snow, sand, ash (GPU only: they wrap round the camera) ──
  const moteG = new THREE.BufferGeometry(); { const n = 2000, a = new Float32Array(n * 3); for (let i = 0; i < n * 3; i++) a[i] = Math.random() * 50; moteG.setAttribute('position', new THREE.BufferAttribute(a, 3)); }
  const moteU = { col: { value: new THREE.Color() }, sz: { value: .05 }, fall: { value: .3 }, wind: { value: .5 }, cam: { value: V3(0, 0, 0) }, px: { value: 600 }, uGT: U.uGT, uSunDir: U.uSunDir, uSunCol: U.uSunCol, uAmb: U.uAmb };
  const motes = new THREE.Points(moteG, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: moteU,
    vertexShader: `uniform float uGT, sz, fall, wind, px; uniform vec3 cam, uSunDir; varying float vA;
      void main() { vec3 p = position; float t = uGT; p += vec3( t * wind + sin( t * 0.7 + position.y ) * 0.6, -t * fall, t * wind * 0.4 + cos( t * 0.6 + position.x ) * 0.6 ); p = mod( p - cam, 50.0 ) - 25.0 + cam;
        vec4 v = viewMatrix * vec4( p, 1.0 ); float z = -v.z; gl_Position = projectionMatrix * v; float s = sz * px / max( z, 0.1 ); gl_PointSize = clamp( s, 1.5, 9.0 ); float d = distance( p, cam );
        vA = min( 1.0, s / 1.5 ) * smoothstep( 25.0, 15.0, d ) * smoothstep( 0.6, 2.5, d ) * ( 0.35 + 1.4 * pow( max( 0.0, dot( normalize( p - cam ), uSunDir ) ), 6.0 ) ); }`,
    fragmentShader: `uniform vec3 col, uSunCol, uAmb; varying float vA; void main() { float r = length( gl_PointCoord - 0.5 ) * 2.0; float a = ( 1.0 - r * r ) * vA; if ( a < 0.01 ) discard; gl_FragColor = vec4( col * ( uAmb * 1.5 + uSunCol * 0.28 ), a * 0.8 ); }` }));
  motes.frustumCulled = false; motes.renderOrder = 3; scene.add(motes);
  function setMotes() { const m = G.look.motes, n = LEVELS[G.level].motes; motes.visible = !!m && n > 0; if (!m) return; moteU.col.value.set(m[0]); moteU.sz.value = m[1]; moteU.fall.value = m[2]; moteU.wind.value = m[3]; moteG.setDrawRange(0, mapId === 'ice' ? n : n * .6 | 0); }

  // ── screen passes ──
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)), qs = new THREE.Scene(), qc = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1); qs.add(quad); quad.frustumCulled = false; qs.matrixWorldAutoUpdate = false;
  const VS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
  const pass = (u, fs, defines = {}) => new THREE.ShaderMaterial({ uniforms: u, vertexShader: VS, fragmentShader: fs, defines, depthTest: false, depthWrite: false });
  const DEPTH = `uniform sampler2D tDepth; uniform vec2 nf; float lin( float d ) { return nf.x * nf.y / ( nf.y - d * ( nf.y - nf.x ) ); }`;
  const nf = { value: new THREE.Vector2(.3, 7000) }, tDepth = { value: null }, invP = { value: new THREE.Matrix4() }, camW = { value: new THREE.Matrix4() };
  // occlusion (R) and light in the air (GBA), at half resolution
  const aoU = { tDepth, nf, invP, camW, texel: { value: new THREE.Vector2() }, tShadow: { value: null }, shM: { value: new THREE.Matrix4() }, shOn: { value: 0 }, proj: { value: new THREE.Vector2() }, sunDir: U.uSunDir, volC: { value: V3(1, 1, 1) }, volD: { value: 0 }, sunS: { value: V3(0, 0, 0) }, tScene: { value: null }, fr: { value: 0 }, aoOn: { value: 1 } };
  const mkAO = (steps, ao) => pass(aoU, `precision highp sampler2DShadow; ${DEPTH}
    varying vec2 vUv; uniform mat4 invP, camW, shM; uniform vec2 texel, proj; uniform sampler2DShadow tShadow; uniform sampler2D tScene; uniform float shOn, volD, fr, aoOn; uniform vec3 sunDir, volC, sunS;
    vec3 vpos( vec2 uv ) { float z = lin( texture2D( tDepth, uv ).r ); return vec3( ( uv * 2.0 - 1.0 ) * proj * z, -z ); }
    float ign( vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }
    void main() {
      float d = texture2D( tDepth, vUv ).r; vec3 P = vpos( vUv ); float z = -P.z, n = ign( gl_FragCoord.xy ), ao = 1.0;
      if ( aoOn > 0.5 && z < 420.0 ) {
        vec3 dx1 = vpos( vUv + vec2( texel.x, 0.0 ) ) - P, dx2 = P - vpos( vUv - vec2( texel.x, 0.0 ) ), dy1 = vpos( vUv + vec2( 0.0, texel.y ) ) - P, dy2 = P - vpos( vUv - vec2( 0.0, texel.y ) );
        vec3 N = normalize( cross( abs( dx1.z ) < abs( dx2.z ) ? dx1 : dx2, abs( dy1.z ) < abs( dy2.z ) ? dy1 : dy2 ) );
        float R = 0.9 + z * 0.022, rs = min( 0.16, R / ( z * proj.y * 2.0 ) ), o = 0.0;
        for ( int i = 0; i < AO_N; i ++ ) { float a = ( float( i ) + n ) * 2.3999632, r = sqrt( ( float( i ) + 0.5 ) / float( AO_N ) ) * rs; vec2 q = vUv + vec2( cos( a ) * proj.y / proj.x, sin( a ) ) * r; vec3 v = vpos( q ) - P; float l = dot( v, v ); o += max( 0.0, dot( v, N ) - 0.018 * R - z * 0.0008 ) / ( l + 0.02 * R * R ) * max( 0.0, 1.0 - l / ( R * R ) ) * R; }
        ao = clamp( 1.0 - o * 1.55 / float( AO_N ), 0.0, 1.0 ); ao = mix( ao, 1.0, smoothstep( 260.0, 420.0, z ) );
      }
      vec3 vol = vec3( 0.0 );
      #if VOL_N > 0
      if ( volD > 0.0 ) {
        vec3 o = camW[3].xyz, D = mat3( camW ) * normalize( P ); float T = min( length( P ), 900.0 ), Ts = min( T, 230.0 ); float mu = dot( D, sunDir );
        float ph = 0.045 + 0.35 * pow( max( mu, 0.0 ), 5.0 ) + 0.9 * pow( max( mu, 0.0 ), 28.0 ); float acc = 0.0, t = 0.0;
        for ( int i = 0; i < VOL_N; i ++ ) { float a = ( float( i ) + n ) / float( VOL_N ); a *= a; float nt = a * Ts, dt = nt - t; t = nt; vec3 p = o + D * nt; float s = 1.0;
          if ( shOn > 0.5 ) { vec4 c = shM * vec4( p, 1.0 ); if ( all( greaterThan( c.xyz, vec3( 0.0 ) ) ) && all( lessThan( c.xyz, vec3( 1.0 ) ) ) ) s = texture( tShadow, vec3( c.xy, c.z - 0.0008 ) ); }
          acc += s * dt * exp( -max( 0.0, p.y - 4.0 ) * 0.011 ); }
        acc += max( 0.0, T - Ts ) * 0.7 * exp( -max( 0.0, o.y + D.y * ( Ts + T ) * 0.5 - 4.0 ) * 0.011 ); vol = volC * ph * ( 1.0 - exp( -acc * volD ) );
        // shafts between trees, roofs and ridges: smear the bright sky away from the sun on the screen
        if ( sunS.z > 0.0 ) { vec2 dl = ( sunS.xy - vUv ) / 18.0; vec2 q = vUv + dl * n; float s = 0.0, w = 1.0; for ( int i = 0; i < 18; i ++ ) { if ( q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0 ) break; s += step( 0.99999, texture2D( tDepth, q ).r ) * w; w *= 0.945; q += dl; }
          vol += volC * s / 11.3 * sunS.z * 0.2 * exp( -length( ( sunS.xy - vUv ) * vec2( proj.x / proj.y, 1.0 ) ) * 2.6 ); }
      }
      #endif
      gl_FragColor = vec4( ao, vol ); }`, { AO_N: ao, VOL_N: steps });
  // volumetric clouds: a march through a layer of 3D noise, lit through its own depth; you can fly into it
  const clU = Object.assign({ tDepth, nf, camW, proj: aoU.proj, n3: { value: null }, maxD: { value: 5200 } }, U);
  const mkCloud = steps => pass(clU, `precision highp sampler3D; ${DEPTH} varying vec2 vUv; uniform mat4 camW; uniform vec2 proj; uniform sampler3D n3; uniform sampler2D uTNoise; uniform float uGT, maxD; uniform vec3 uAmb;
    ${SKY_GLSL} ${CLOUD_MAP}
    float dens( vec3 p, float fine ) { float h = ( p.y - uCl.y ) / ( uCl.z - uCl.y ); if ( h <= 0.0 || h >= 1.0 ) return 0.0; float c = cloudCov( p.xz, uTNoise, uGT ); if ( c < 0.02 ) return 0.0; vec3 q = p + vec3( uGT * 7.0, 0.0, uGT * 2.6 );
      float n = texture( n3, q * vec3( 0.0019, 0.0026, 0.0019 ) ).r, pr = smoothstep( 0.0, 0.16, h ) * ( 1.0 - smoothstep( 0.25 + 0.5 * c, 1.0, h ) ); float d = n * pr - ( 1.0 - c ) * 0.62 - 0.16; if ( d <= 0.0 ) return 0.0;
      if ( fine > 0.5 ) { d -= ( texture( n3, q * 0.0063 + vec3( 0.0, uGT * 0.004, 0.0 ) ).g * 0.24 + texture( n3, q * 0.021 ).g * 0.10 ) * ( 1.0 - clamp( d * 2.2, 0.0, 1.0 ) ); if ( d <= 0.0 ) return 0.0; } return min( 1.0, d * 7.0 ) * 0.030 * uCl.w; }
    float hg( float c, float g ) { return ( 1.0 - g * g ) / ( 12.566 * pow( 1.0 + g * g - 2.0 * g * c, 1.5 ) ); }
    void main() { float dp = texture2D( tDepth, vUv ).r, z = lin( dp ); vec3 V = vec3( ( vUv * 2.0 - 1.0 ) * proj, -1.0 ); float vl = length( V ), T = dp > 0.99999 ? 1e6 : z * vl; vec3 o = camW[3].xyz, D = mat3( camW ) * ( V / vl );
      float iy = 1.0 / ( abs( D.y ) < 1e-4 ? 1e-4 : D.y ), a = ( uCl.y - o.y ) * iy, b = ( uCl.z - o.y ) * iy, t0 = max( 0.0, min( a, b ) ), t1 = min( min( max( a, b ), T ), maxD ); gl_FragColor = vec4( 0.0 ); if ( t1 <= t0 ) return; t1 = min( t1, t0 + 2400.0 );
      float dt = ( t1 - t0 ) / float( CL_N ), n = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ), tr = 1.0, wd = 0.0, ws = 0.0; vec3 C = vec3( 0.0 ); float mu = dot( D, uSunDir ), ph = mix( hg( mu, 0.72 ), hg( mu, -0.2 ), 0.4 ), ph2 = mix( hg( mu, 0.35 ), 0.0796, 0.5 );
      vec3 sunC = uSunCol * 2.6, amb = uAmb * 1.55 + uGFlash * 0.5;
      for ( int i = 0; i < CL_N; i ++ ) { float t = t0 + ( float( i ) + n ) * dt; vec3 p = o + D * t; float d = dens( p, 1.0 ); if ( d <= 0.0 ) continue;
        float od = dens( p + uSunDir * 22.0, 1.0 ) * 40.0 + dens( p + uSunDir * 70.0, 0.0 ) * 70.0 + dens( p + uSunDir * 160.0, 0.0 ) * 120.0; float h = ( p.y - uCl.y ) / ( uCl.z - uCl.y );
        vec3 L = sunC * ( ph * exp( -od ) + ph2 * 0.75 * exp( -od * 0.28 ) ) * ( 1.0 - 0.55 * exp( -od * 2.2 - d * 90.0 ) ) + amb * ( 0.42 + 0.58 * h ); float e = exp( -d * dt ), k = tr * ( 1.0 - e ); C += L * k; wd += t * k; ws += k; tr *= e; if ( tr < 0.02 ) break; }
      float al = 1.0 - tr; if ( al < 0.003 ) return; float dist = wd / max( ws, 0.001 ); float hz = 1.0 - exp( -dist * 0.00034 ); C = mix( C, hazeCol( D ) * al, hz ); float fd = 1.0 - smoothstep( maxD * 0.55, maxD * 0.98, dist ); gl_FragColor = vec4( C, al ) * fd; }`, { CL_N: steps });
  let clM = null, clA = null, clB = null;
  const blurU = { tex: { value: null }, tDepth, nf, texel: { value: new THREE.Vector2() } };
  const blurM = pass(blurU, `${DEPTH} varying vec2 vUv; uniform sampler2D tex; uniform vec2 texel;
    void main() { float z = lin( texture2D( tDepth, vUv ).r ); vec4 s = vec4( 0.0 ); float w = 0.0; for ( int j = -2; j <= 2; j ++ ) for ( int i = -2; i <= 2; i ++ ) { vec2 q = vUv + vec2( float( i ), float( j ) ) * texel; float k = exp( -abs( lin( texture2D( tDepth, q ).r ) - z ) / ( 0.4 + z * 0.03 ) ) + 0.0001; s += texture2D( tex, q ) * k; w += k; } gl_FragColor = s / w; }`);
  const downU = { tex: { value: null }, texel: { value: new THREE.Vector2() }, first: { value: 0 } };
  const downM = pass(downU, `varying vec2 vUv; uniform sampler2D tex; uniform vec2 texel; uniform float first; vec3 s( vec2 o ) { vec3 c = texture2D( tex, vUv + o * texel ).rgb; if ( ! ( c.r + c.g + c.b < 1e5 ) ) c = vec3( 0.0 ); c = min( c, vec3( 24.0 ) ); if ( first > 0.5 ) { float l = max( c.r, max( c.g, c.b ) ); c *= max( 0.0, l - 1.15 ) / max( l, 0.001 ); c /= 1.0 + l * 0.12; } return c; }
    void main() { gl_FragColor = vec4( s( vec2( 0.0 ) ) * 0.25 + ( s( vec2( -1.0 ) ) + s( vec2( 1.0 ) ) + s( vec2( -1.0, 1.0 ) ) + s( vec2( 1.0, -1.0 ) ) ) * 0.1875, 1.0 ); }`);
  const upU = { tex: { value: null }, tex2: { value: null }, texel: { value: new THREE.Vector2() } };
  const upM = pass(upU, `varying vec2 vUv; uniform sampler2D tex, tex2; uniform vec2 texel; void main() { vec3 c = vec3( 0.0 ); c += texture2D( tex, vUv + texel * vec2( -1.0, 0.0 ) ).rgb + texture2D( tex, vUv + texel * vec2( 1.0, 0.0 ) ).rgb + texture2D( tex, vUv + texel * vec2( 0.0, 1.0 ) ).rgb + texture2D( tex, vUv + texel * vec2( 0.0, -1.0 ) ).rgb; c += texture2D( tex, vUv ).rgb * 2.0; gl_FragColor = vec4( texture2D( tex2, vUv ).rgb + c / 6.0 * 0.85, 1.0 ); }`);
  const finU = { tScene: { value: null }, tAO: { value: null }, tPart: { value: null }, tBloom: { value: null }, tCl: { value: null }, on: { value: new THREE.Vector4() }, exp: { value: 1 }, con: { value: 1 }, sat: { value: 1 }, sh: { value: V3(1, 1, 1) }, hi: { value: V3(1, 1, 1) }, vig: { value: .3 }, t: U.uGT, uSunCol: U.uSunCol };
  const finM = pass(finU, `varying vec2 vUv; uniform sampler2D tScene, tAO, tPart, tBloom, tCl; uniform vec4 on; uniform float exp, con, sat, vig, t; uniform vec3 sh, hi;
    vec3 fit( vec3 v ) { vec3 a = v * ( v + 0.0245786 ) - 0.000090537, b = v * ( 0.983729 * v + 0.4329510 ) + 0.238081; return a / b; }
    vec3 aces( vec3 c ) { const mat3 A = mat3( 0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777 ), B = mat3( 1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602 ); return clamp( B * fit( A * ( c / 0.6 ) ), 0.0, 1.0 ); }
    void main() {
      vec3 c = texture2D( tScene, vUv ).rgb; if ( ! ( c.r + c.g + c.b < 1e5 ) ) c = texture2D( tScene, vUv + vec2( 2.0 / float( textureSize( tScene, 0 ).x ), 0.0 ) ).rgb; if ( ! ( c.r + c.g + c.b < 1e5 ) ) c = vec3( 0.0 ); c = max( c, 0.0 );
      if ( on.x > 0.5 ) { vec4 a = texture2D( tAO, vUv ); c *= mix( vec3( 1.0 ), vec3( a.r ) + ( 1.0 - a.r ) * vec3( 0.10, 0.07, 0.05 ), 0.9 ); c += a.gba; }
      if ( on.w > 0.5 ) { vec4 k = texture2D( tCl, vUv ); c = c * ( 1.0 - k.a ) + k.rgb; }
      if ( on.y > 0.5 ) { vec4 p = texture2D( tPart, vUv ); c = c * ( 1.0 - p.a ) + p.rgb; }
      if ( on.z > 0.5 ) c += texture2D( tBloom, vUv ).rgb * 0.13;
      c = aces( c * exp );
      // colour grade: cool shadows, warm lights, contrast round middle grey, saturation, a soft vignette
      float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ); c *= mix( sh, hi, smoothstep( 0.02, 0.6, l ) ); c = mix( vec3( dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ) ), c, sat );
      c = pow( max( c, 0.0 ), vec3( 0.4545 ) ); c = clamp( ( c - 0.46 ) * con + 0.46, 0.0, 1.0 );
      vec2 q = vUv - 0.5; c *= 1.0 - vig * smoothstep( 0.12, 0.62, dot( q, q ) * 1.35 );
      c += ( fract( sin( dot( gl_FragCoord.xy + fract( t ) * 61.0, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ) - 0.5 ) * 0.013;
      gl_FragColor = vec4( c, 1.0 ); }`);
  function applyGrade() { const g = G.look.grade; finU.exp.value = g.exp; finU.con.value = g.con; finU.sat.value = g.sat; finU.sh.value.set(...g.shadow); finU.hi.value.set(...g.high); finU.vig.value = g.vig; }
  const draw = (m, rt) => { quad.material = m; renderer.setRenderTarget(rt); renderer.render(qs, qc); };

  // ── targets ──
  let rt = null, aoA = null, aoB = null, pRT = null, mips = [], W = 0, Hh = 0, aoM = null, reflRT = null;
  const T = (w, h, o = {}) => { const t = new THREE.WebGLRenderTarget(Math.max(1, w | 0), Math.max(1, h | 0), Object.assign({ type: canHDR ? THREE.HalfFloatType : THREE.UnsignedByteType, depthBuffer: false }, o)); t.texture.generateMipmaps = false; return t; };
  function build() {
    const q = LEVELS[G.level], s = renderer.getDrawingBufferSize(new THREE.Vector2()); W = s.x; Hh = s.y;
    for (const t of [rt, aoA, aoB, pRT, reflRT, clA, clB, ...mips]) if (t) { if (t.depthTexture) t.depthTexture.dispose(); t.dispose(); }
    rt = T(W, Hh, { depthBuffer: true, samples: q.msaa, depthTexture: new THREE.DepthTexture(W, Hh) });
    aoA = aoB = pRT = reflRT = null; mips = [];
    if (q.ao) { aoA = T(W / 2, Hh / 2); aoB = T(W / 2, Hh / 2); if (aoM) aoM.dispose(); aoM = mkAO(q.vol, q.ao > 1 ? 14 : 8); }
    clA = clB = null; if (q.cloud) { const k = q.cloud > 30 ? .5 : q.cloud > 20 ? .36 : .25; clA = T(W * k, Hh * k); clB = T(W * k, Hh * k); if (clM) clM.dispose(); clM = mkCloud(q.cloud); clU.n3.value = noise3(); }
    pRT = T(W * q.part, Hh * q.part);
    if (q.bloom) for (let i = 0, w = W / 2, h = Hh / 2; i < 5; i++, w /= 2, h /= 2) mips.push([T(w, h), T(w, h)]), mips.flat();
    mips = mips.flat();
    if (q.refl) { reflRT = T(W * q.refl, Hh * q.refl, { depthBuffer: true }); U.uRefl.value = reflRT.texture; } else U.uRefl.value = null;
    U.uReflOn.value = 0;
  }
  G.resize = () => { W = 0; };
  G.target = () => { if (!rt || !W) build(); return rt; };
  G.setLevel = (i, auto = false) => {
    G.level = Math.max(0, Math.min(LEVELS.length - 1, i)); G.auto = auto; const q = LEVELS[G.level];
    U.uGQ.value = q.detail; if (sun.shadow.mapSize.x !== q.shadow) { sun.shadow.mapSize.set(q.shadow, q.shadow); if (sun.shadow.map) { sun.shadow.map.dispose(); if (sun.shadow.map.depthTexture) sun.shadow.map.depthTexture.dispose(); sun.shadow.map = null; } renderer.shadowMap.needsUpdate = true; }
    G.treeShadow = !!q.treeShadow; W = 0; U.uClOn.value = q.cloud ? 1 : 0; if (puffs) puffs.visible = !q.cloud; setMotes(); G.shadowSoft(); if (G.onLevel) G.onLevel();
  };
  // the shadow's softness stays the same in metres whatever area the map covers
  G.shadowSoft = () => { const s = sun.shadow.camera.right || 120, tx = 2 * s / sun.shadow.mapSize.x; sun.shadow.radius = Math.max(1.4, 0.16 / tx); sun.shadow.normalBias = Math.max(.12, tx * 3.2); sun.shadow.bias = -Math.max(.00012, tx * .0011); };

  // ── planar reflection of the sea (y = 0) ──
  const mCam = new THREE.PerspectiveCamera(), pl = new THREE.Plane(), cp = new THREE.Vector4(), qv = new THREE.Vector4(), fr = new THREE.Frustum(), pm4 = new THREE.Matrix4(), tgt = V3(0, 0, 0), up = V3(0, 1, 0);
  let sea = null; const seaBox = new THREE.Box3(); G.setSea = (mesh, r) => { sea = mesh; if (mesh) { seaBox.min.set(r.x, -1, r.y); seaBox.max.set(r.z, 1, r.w); } U.uReflOn.value = 0; };
  function reflect() {
    const q = LEVELS[G.level]; if (!sea || !sea.parent || !q.refl || !reflRT || camera.position.y < 0.6 || camera.position.y > 900) { U.uReflOn.value = 0; return; }
    if (U.uReflOn.value && G.frame % q.reflEvery) return;
    camera.updateMatrixWorld(); fr.setFromProjectionMatrix(pm4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)); if (!fr.intersectsBox(seaBox)) { U.uReflOn.value = 0; return; }
    const e = camera.matrixWorld.elements, p = camera.position; mCam.position.set(p.x, -p.y, p.z); mCam.up.set(e[4], -e[5], e[6]); tgt.set(p.x - e[8], -(p.y - e[9]), p.z - e[10]); mCam.lookAt(tgt); mCam.far = camera.far; mCam.updateMatrixWorld();
    const pr = mCam.projectionMatrix.copy(camera.projectionMatrix); mCam.projectionMatrixInverse.copy(pr).invert();
    U.uReflM.value.set(.5, 0, 0, .5, 0, .5, 0, .5, 0, 0, .5, .5, 0, 0, 0, 1).multiply(pr).multiply(mCam.matrixWorldInverse);
    pl.setFromNormalAndCoplanarPoint(up, tgt.set(0, .15, 0)).applyMatrix4(mCam.matrixWorldInverse); cp.set(pl.normal.x, pl.normal.y, pl.normal.z, pl.constant);
    qv.set((Math.sign(cp.x) + pr.elements[8]) / pr.elements[0], (Math.sign(cp.y) + pr.elements[9]) / pr.elements[5], -1, (1 + pr.elements[10]) / pr.elements[14]); cp.multiplyScalar(2 / cp.dot(qv)); pr.elements[2] = cp.x; pr.elements[6] = cp.y; pr.elements[10] = cp.z + 1; pr.elements[14] = cp.w;
    const m = motes.visible; sea.visible = motes.visible = false; const gq = U.uGQ.value; U.uGQ.value = 0; renderer.setRenderTarget(reflRT); renderer.clear(); renderer.render(scene, mCam); U.uGQ.value = gq; sea.visible = true; motes.visible = m; U.uReflOn.value = 1;
  }

  // ── a frame ──
  const sv = V3(0, 0, 0), sz = new THREE.Vector2();
  G.begin = () => renderer.setRenderTarget(G.target());
  G.end = () => renderer.setRenderTarget(null);
  G.render = (dt, now) => {
    renderer.getDrawingBufferSize(sz); if (sz.x !== W || sz.y !== Hh || !rt) build();
    const q = LEVELS[G.level], L = G.look; G.frame++; U.uGT.value = now / 1000 % 3600; U.uFogC.value.copy(scene.fog.color);
    moteU.cam.value.copy(camera.position); moteU.px.value = Hh * .8;
    reflect();
    renderer.setRenderTarget(rt); renderer.render(scene, camera);
    nf.value.set(camera.near, camera.far); tDepth.value = rt.depthTexture;
    const tn = Math.tan(camera.fov * Math.PI / 360);
    aoU.proj.value.set(tn * camera.aspect, tn); camW.value.copy(camera.matrixWorld);
    const cl = q.cloud && clA && cloudObj && cloudObj.parent && cloudObj.visible;
    if (cl) { draw(clM, clA); blurU.tex.value = clA.texture; blurU.texel.value.set(.62 / clA.width, .62 / clA.height); draw(blurM, clB); finU.tCl.value = clB.texture; }
    if (q.ao) { aoU.texel.value.set(2 / W, 2 / Hh);
      const sm = sun.castShadow && sun.shadow.map && sun.shadow.map.depthTexture; aoU.shOn.value = sm ? 1 : 0; if (sm) { aoU.tShadow.value = sm; aoU.shM.value.copy(sun.shadow.matrix); }
      const vc = new THREE.Color(L.vol[1]); aoU.volC.value.set(vc.r, vc.g, vc.b).multiplyScalar(L.vol[0] * Math.min(3.2, L.sun[0]) * .62); aoU.volD.value = q.vol ? L.vol[2] : 0;
      sv.copy(SUN_DIR).multiplyScalar(1000).add(camera.position).project(camera); const f = SUN_DIR.dot(tgt.set(0, 0, -1).applyQuaternion(camera.quaternion)); aoU.sunS.value.set(sv.x * .5 + .5, sv.y * .5 + .5, f > .1 && Math.abs(sv.x) < 1.5 && Math.abs(sv.y) < 1.6 ? clamp01((f - .1) * 2) * clamp01((1.6 - Math.max(Math.abs(sv.x), Math.abs(sv.y))) * 2) : 0);
      draw(aoM, aoA); blurU.tex.value = aoA.texture; blurU.texel.value.set(2 / W, 2 / Hh); draw(blurM, aoB); finU.tAO.value = aoB.texture;
    }
    const hasP = particles.live() > 0;
    if (hasP) { const m = particles.mat.uniforms; m.uDepth.value = rt.depthTexture; m.uNF.value.copy(nf.value); m.uRes.value.set(pRT.width, pRT.height); m.uFN.value.set(scene.fog.near, scene.fog.far); renderer.setRenderTarget(pRT); const a = renderer.getClearAlpha(); renderer.setClearColor(0, 0); renderer.clear(); renderer.render(particles.scene, camera); renderer.setClearAlpha(a); finU.tPart.value = pRT.texture; }
    if (q.bloom && mips.length) {
      let src = rt.texture, w = W, h = Hh; for (let i = 0; i < 5; i++) { const d = mips[i * 2]; downU.tex.value = src; downU.first.value = i ? 0 : 1; downU.texel.value.set(1 / w, 1 / h); draw(downM, d); src = d.texture; w = d.width; h = d.height; }
      for (let i = 3; i >= 0; i--) { const lo = i === 3 ? mips[8] : mips[(i + 1) * 2 + 1], o = mips[i * 2 + 1]; upU.tex.value = lo.texture; upU.tex2.value = mips[i * 2].texture; upU.texel.value.set(1 / lo.width, 1 / lo.height); draw(upM, o); } finU.tBloom.value = mips[1].texture;
    }
    finU.tScene.value = rt.texture; finU.on.value.set(q.ao ? 1 : 0, hasP ? 1 : 0, q.bloom ? 1 : 0, cl ? 1 : 0); draw(finM, null);
  };
  G.stats = () => ({ level: LEVELS[G.level].id, auto: G.auto, W, H: Hh, refl: U.uReflOn.value, live: particles.live() });

  // ── clouds you can fly through: soft billboards instead of solid lumps ──
  let cloudObj = null, puffs = null;
  G.clouds = list => { const c = new THREE.Group(); cloudObj = c; puffs = list.length ? puffMesh(list) : null; if (puffs) { c.add(puffs); puffs.visible = !LEVELS[G.level].cloud; } return c; };
  const puffMesh = list => {
    const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute('aP', new THREE.InstancedBufferAttribute(new Float32Array(list.flatMap(e => [e[0], e[1], e[2], (e[4] || 60) * 1.5])), 4)); g.instanceCount = list.length;
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: Object.assign({ uAtlas: { value: TEX.atlas } }, U),
      vertexShader: `attribute vec4 aP; varying vec2 vUv, vQ; varying float vZ, vF; varying vec3 vL; uniform vec3 uSunDir; uniform float uGT; void main() { vec3 w = aP.xyz; w.x += mod( uGT * 3.0, 40.0 ) * 0.0; vec4 c = viewMatrix * vec4( w, 1.0 ); vQ = position.xy; float r = fract( aP.x * 0.137 + aP.z * 0.071 ) * 6.283, s = sin( r ), k = cos( r ); vec2 q = position.xy; c.xy += vec2( q.x * k - q.y * s, ( q.x * s + q.y * k ) * 0.62 ) * aP.w; vec3 L = ( viewMatrix * vec4( uSunDir, 0.0 ) ).xyz; vL = vec3( L.x * k + L.y * s, -L.x * s + L.y * k, L.z ); vZ = -c.z; vF = fract( r * 7.0 ); vUv = ( q * 0.49 + 0.5 + vec2( vF > 0.5 ? 1.0 : 0.0, vF > 0.5 ? 0.0 : 1.0 ) ) * 0.5; gl_Position = projectionMatrix * c; }`,
      fragmentShader: `uniform sampler2D uAtlas; uniform vec3 uSunCol, uAmb, uFogC; uniform float uGFlash; varying vec2 vUv, vQ; varying float vZ, vF; varying vec3 vL; void main() { vec4 t = texture2D( uAtlas, vUv ); float a = t.a * 0.6 * smoothstep( 4.0, 90.0, vZ ); if ( a < 0.004 ) discard; vec3 n = normalize( vec3( t.xy * 2.0 - 1.0, 0.6 ) ); vec3 c = uAmb * 1.7 + uSunCol * ( 0.12 + 0.2 * max( 0.0, dot( n, vL ) ) + 0.3 * pow( max( 0.0, -vL.z ), 4.0 ) * ( 1.0 - t.a ) ) + uGFlash * 0.3; gl_FragColor = vec4( mix( c, uFogC, clamp( ( vZ - 700.0 ) / 3300.0, 0.0, 0.85 ) ), a * ( 1.0 - smoothstep( 2200.0, 4200.0, vZ ) ) ); }` }));
    m.frustumCulled = false; m.renderOrder = 2; return m;
  };
  // ── the fine erosion map: baked once per map on the graphics card (2 m per texel) ──
  let erRT = null; const erM = pass(U, EROSION);
  G.terrain = (H, SX, SZ) => { heightTexture(H, SX, SZ); if (!erRT) { erRT = new THREE.WebGLRenderTarget(2048, 1536, { type: canHDR ? THREE.HalfFloatType : THREE.UnsignedByteType, depthBuffer: false, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true }); erRT.texture.anisotropy = 4; }
    U.uErode.value = null; draw(erM, erRT); renderer.setRenderTarget(null); U.uErode.value = erRT.texture; U.uErK.value = canHDR ? 1 : 0; };
  // ── a beam of light in the air (searchlights, headlights) ──
  G.beam = (len, r, color, k = 1) => { const g = new THREE.CylinderGeometry(.35, r, len, 72, 6, true); g.translate(0, -len / 2, 0); g.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { col: { value: new THREE.Color(color) }, k: { value: k }, len: { value: len } },
      vertexShader: 'varying vec3 vN, vV; varying float vD; void main(){ vD = position.z; vec4 p = modelViewMatrix * vec4(position, 1.0); vN = normalMatrix * normal; vV = -p.xyz; gl_Position = projectionMatrix * p; }',
      fragmentShader: 'uniform vec3 col; uniform float k, len; varying vec3 vN, vV; varying float vD; void main(){ float f = smoothstep(0.0, 1.0, pow(clamp(abs(dot(normalize(vN + 1e-6), normalize(vV))), 0.0, 1.0), 2.6)), d = clamp(abs(vD) / len, 0.0, 1.0); gl_FragColor = vec4(col * k * f * pow(1.0 - d, 1.6), 1.0); }' })); m.frustumCulled = false; m.renderOrder = 3; return m; };
  // ── the flat cut-out trees: they take the map's light, sway, glow when the sun is behind them ──
  G.treeLight = (m, top) => { m.userData.tl = 1; m.onBeforeCompile = sh => { Object.assign(sh.uniforms, U);
    sh.vertexShader = 'varying vec3 vTW; varying float vTH, vTR; uniform float uGT;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      { vec3 b = instanceMatrix[3].xyz; vTR = fract( sin( dot( b.xz, vec2( 12.98, 78.23 ) ) ) * 43758.5 ); vTH = position.y; float w = sin( uGT * 1.3 + b.x * 0.05 + vTR * 6.0 ) * 0.014 + sin( uGT * 3.1 + b.z * 0.2 ) * 0.005; transformed.x += w * position.y * position.y; }`).replace('#include <project_vertex>', '#include <project_vertex>\nvTW = ( modelMatrix * instanceMatrix * vec4( transformed, 1.0 ) ).xyz;');
    sh.fragmentShader = 'varying vec3 vTW; varying float vTH, vTR; uniform vec3 uAmb;\n' + SKY_GLSL + sh.fragmentShader.replace('#include <fog_fragment>', 'gl_FragColor.rgb = scatter( gl_FragColor.rgb, vTW, fogNear, fogFar );').replace('#include <map_fragment>', `float tD = distance( cameraPosition, vTW );
      ${top ? 'if ( abs( cameraPosition.y - vTW.y ) < 0.42 * tD ) discard;' : ''}
      #include <map_fragment>
      if ( diffuseColor.a < 0.42 ) discard;
      if ( tD < 8.0 && fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) > ( tD - 2.0 ) / 6.0 ) discard;
      { vec3 V = normalize( cameraPosition - vTW ); float bk = pow( max( 0.0, dot( V, -uSunDir ) ), 4.0 ); vec3 alb = diffuseColor.rgb; float sd = 0.5 + 0.5 * dot( normalize( V.xz + 0.0001 ), normalize( uSunDir.xz ) );
        diffuseColor.rgb = alb * mix( vec3( 0.80, 0.80, 0.78 ), vec3( 1.10, 0.92, 0.72 ), vTR ) * ( uAmb * 1.5 + uSunCol * ( 0.10 + 0.24 * sd ) * ( 0.35 + 0.65 * vTH ) + uGFlash * 0.4 ) * mix( 0.42, 1.12, smoothstep( 0.0, 0.75, vTH ) ) + alb * vec3( 0.95, 1.2, 0.35 ) * uSunCol * bk * 0.55; }`); };
    m.customProgramCacheKey = () => 'tree4' + !!top; m.needsUpdate = true; return m; };
  return G;
}
