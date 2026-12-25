// ---- T-CL-030 ---- Colour correction of a generated hanger picture against the real garment.
//
// The image model shifts colours (usually towards yellow). The reference is the opaque pixels of the cutout;
// the generated picture is shifted in CIE Lab by the difference of the medians, limited, and only inside the
// garment: the mask is eroded (removes the thin hook / clip bar), feathered inwards (the wall is never touched)
// and gated by similarity to the reference colours (hanger wood / metal stay as they are).
// Pure functions on raw buffers, no I/O.

export interface Rgba {
  data: Uint8Array | Buffer; // width * height * 4
  width: number;
  height: number;
}

export interface Rgb {
  data: Uint8Array | Buffer; // width * height * 3
  width: number;
  height: number;
}

export interface ColorDiff {
  /** Lab distance of the medians over the whole garment */
  whole: number;
  /** same over a centre patch (catches a shift that only looks good on average) */
  patch: number;
}

export interface CorrectionResult {
  data: Buffer;
  /** 0 = left as generated */
  strength: number;
  before: ColorDiff;
  after: ColorDiff;
}

type Lab = [number, number, number];

const MAX_SHIFT: Lab = [18, 15, 15];
const STRENGTHS = [1, 0.75, 0.5, 0.25];
const MIN_GAIN = 0.3;
const TOLERANCE = 0.05;

const LINEAR = Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});

const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
const fInv = (t: number) => (t > 0.206893 ? t * t * t : (t - 16 / 116) / 7.787);

export function rgbToLab(r: number, g: number, b: number): Lab {
  const R = LINEAR[r];
  const G = LINEAR[g];
  const B = LINEAR[b];
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047);
  const y = f(0.2126 * R + 0.7152 * G + 0.0722 * B);
  const z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

export function labToRgb(L: number, a: number, b: number): [number, number, number] {
  const fy = (L + 16) / 116;
  const x = 0.95047 * fInv(fy + a / 500);
  const y = fInv(fy);
  const z = 1.08883 * fInv(fy - b / 200);
  const out = (v: number) => {
    const c = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
    return Math.max(0, Math.min(255, Math.round(c * 255)));
  };
  return [
    out(3.2406 * x - 1.5372 * y - 0.4986 * z),
    out(-0.9689 * x + 1.8758 * y + 0.0415 * z),
    out(0.0557 * x - 0.204 * y + 1.057 * z),
  ];
}

function median(values: number[]): number {
  if (!values.length) return 0;
  values.sort((p, q) => p - q);
  return values[values.length >> 1];
}

function medianLab(labs: Lab[]): Lab {
  return [median(labs.map((l) => l[0])), median(labs.map((l) => l[1])), median(labs.map((l) => l[2]))];
}

const distance = (p: Lab, q: Lab) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);

/** Fraction of set pixels in the (2r+1) square around each pixel, via an integral image. */
function boxMean(mask: Float32Array, w: number, h: number, r: number): Float32Array {
  const W = w + 1;
  const sum = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += mask[y * w + x];
      sum[(y + 1) * W + x + 1] = sum[y * W + x + 1] + row;
    }
  }
  const out = new Float32Array(w * h);
  const area = (2 * r + 1) ** 2;
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w, x + r + 1);
      out[y * w + x] = (sum[y1 * W + x1] - sum[y0 * W + x1] - sum[y1 * W + x0] + sum[y0 * W + x0]) / area;
    }
  }
  return out;
}

const erode = (m: Float32Array, w: number, h: number, r: number) => boxMean(m, w, h, r).map((v) => (v > 0.999 ? 1 : 0));
const dilate = (m: Float32Array, w: number, h: number, r: number) => boxMean(m, w, h, r).map((v) => (v > 1e-6 ? 1 : 0));

/** Main reference colours (small deterministic k-means) used to recognise what belongs to the garment. */
function clusters(labs: Lab[], k = 8): Lab[] {
  const sorted = [...labs].sort((p, q) => p[0] - q[0]);
  let centres: Lab[] = Array.from({ length: k }, (_, i) => sorted[Math.floor(((i + 0.5) * sorted.length) / k)]);
  for (let it = 0; it < 8; it++) {
    const acc = centres.map(() => [0, 0, 0, 0]);
    for (const l of labs) {
      let best = 0;
      let bd = Infinity;
      for (let c = 0; c < centres.length; c++) {
        const d = distance(l, centres[c]);
        if (d < bd) {
          bd = d;
          best = c;
        }
      }
      acc[best][0] += l[0];
      acc[best][1] += l[1];
      acc[best][2] += l[2];
      acc[best][3]++;
    }
    centres = centres.map((c, i) => (acc[i][3] ? ([acc[i][0] / acc[i][3], acc[i][1] / acc[i][3], acc[i][2] / acc[i][3]] as Lab) : c));
  }
  return centres;
}

/** Sample the reference: every opaque pixel on a grid, plus the centre patch on its own. */
function referenceStats(ref: Rgba) {
  const all: Lab[] = [];
  const patch: Lab[] = [];
  const step = Math.max(1, Math.round(Math.sqrt((ref.width * ref.height) / 40000)));
  for (let y = 0; y < ref.height; y += step) {
    for (let x = 0; x < ref.width; x += step) {
      const i = (y * ref.width + x) * 4;
      if (ref.data[i + 3] <= 200) continue;
      const lab = rgbToLab(ref.data[i], ref.data[i + 1], ref.data[i + 2]);
      all.push(lab);
      if (y >= ref.height * 0.45 && y < ref.height * 0.6 && x >= ref.width * 0.35 && x < ref.width * 0.65) patch.push(lab);
    }
  }
  return { all, patch };
}

/**
 * @param ref  trimmed cutout of the real garment (RGBA)
 * @param gen  generated hanger picture (RGB)
 * @param alpha foreground alpha of the generated picture, one byte per pixel, same size as gen
 */
export function correctColors(ref: Rgba, gen: Rgb, alpha: Uint8Array | Buffer): CorrectionResult {
  const { width: w, height: h } = gen;
  const unchanged = (before: ColorDiff = { whole: 0, patch: 0 }): CorrectionResult => ({
    data: Buffer.from(gen.data),
    strength: 0,
    before,
    after: before,
  });
  const reference = referenceStats(ref);
  if (reference.all.length < 100 || alpha.length !== w * h) return unchanged();

  // garment core: opening drops thin parts of the hanger, then a small inward feather
  const solid = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) solid[i] = alpha[i] > 200 ? 1 : 0;
  const r = Math.max(1, Math.round(w * 0.012));
  const opened = dilate(erode(solid, w, h, r), w, h, r).map((v, i) => v * solid[i]) as Float32Array;
  const feather = Math.max(1, Math.round(w * 0.004));
  const weight = boxMean(erode(opened, w, h, feather), w, h, feather);

  const sample: { lab: Lab; w: number; inPatch: boolean }[] = [];
  const step = Math.max(1, Math.round(Math.sqrt((w * h) / 60000)));
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      const p = y * w + x;
      if (!opened[p]) continue;
      sample.push({
        lab: rgbToLab(gen.data[p * 3], gen.data[p * 3 + 1], gen.data[p * 3 + 2]),
        w: weight[p],
        inPatch: y >= h * 0.48 && y < h * 0.62 && x >= w * 0.4 && x < w * 0.6,
      });
    }
  }
  if (sample.length < 100) return unchanged();

  const refWhole = medianLab(reference.all);
  const refPatch = reference.patch.length >= 20 ? medianLab(reference.patch) : refWhole;
  const genWhole = medianLab(sample.map((s) => s.lab));
  const shift = refWhole.map((v, i) => Math.max(-MAX_SHIFT[i], Math.min(MAX_SHIFT[i], v - genWhole[i]))) as Lab;

  const centres = clusters(reference.all.length > 6000 ? reference.all.filter((_, i) => i % Math.ceil(reference.all.length / 6000) === 0) : reference.all);
  // 1 while the shifted pixel is close to one of the garment's own colours, fading to 0 for anything else
  const belongs = (lab: Lab) => {
    let best = Infinity;
    for (const c of centres) {
      const d = Math.hypot((lab[0] + shift[0] - c[0]) * 0.5, lab[1] + shift[1] - c[1], lab[2] + shift[2] - c[2]);
      if (d < best) best = d;
    }
    return Math.max(0, Math.min(1, 1 - (best - 14) / 14));
  };
  const gates = sample.map((s) => belongs(s.lab));

  const measure = (strength: number): ColorDiff => {
    const whole: Lab[] = [];
    const patch: Lab[] = [];
    for (let i = 0; i < sample.length; i++) {
      const s = sample[i];
      const k = strength * s.w * gates[i];
      const lab: Lab = [s.lab[0] + shift[0] * k, s.lab[1] + shift[1] * k, s.lab[2] + shift[2] * k];
      whole.push(lab);
      if (s.inPatch) patch.push(lab);
    }
    const wholeDiff = distance(medianLab(whole), refWhole);
    return { whole: wholeDiff, patch: patch.length >= 20 ? distance(medianLab(patch), refPatch) : wholeDiff };
  };

  const before = measure(0);
  let chosen = 0;
  let after = before;
  for (const s of STRENGTHS) {
    const m = measure(s);
    const gain = before.whole - m.whole + (before.patch - m.patch);
    // never make either measure worse
    if (m.whole <= before.whole + TOLERANCE && m.patch <= before.patch + TOLERANCE && gain > MIN_GAIN) {
      chosen = s;
      after = m;
      break;
    }
  }
  if (!chosen) return unchanged(before);

  const out = Buffer.from(gen.data);
  for (let p = 0; p < w * h; p++) {
    if (weight[p] <= 0) continue;
    const i = p * 3;
    const lab = rgbToLab(out[i], out[i + 1], out[i + 2]);
    const k = chosen * weight[p] * belongs(lab);
    if (k <= 0.004) continue;
    const [R, G, B] = labToRgb(lab[0] + shift[0] * k, lab[1] + shift[1] * k, lab[2] + shift[2] * k);
    out[i] = R;
    out[i + 1] = G;
    out[i + 2] = B;
  }
  return { data: out, strength: chosen, before, after };
}
