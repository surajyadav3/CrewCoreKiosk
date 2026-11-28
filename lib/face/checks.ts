/**
 * Photo checks shared by pipeline.ts (tablets) and pipeline.web.ts (website):
 * is the face lit well enough, and is anything covering it?
 *
 * A face registered behind a mask, a hand or in poor light produces an
 * embedding of the cover / the shadow, and that employee then fails every
 * punch. So registration is strict, and a punch is refused with a message the
 * person can act on instead of a bare "face not recognised".
 *
 * The limits were chosen from an offline run on public photos, not from kiosk
 * cameras. Tune them here if staff are refused in normal conditions.
 */

export type CheckMode = 'punch' | 'enroll';
export type Box = { x: number; y: number; w: number; h: number };
export type Pixels = { width: number; height: number; data: Uint8Array | Uint8ClampedArray };

const LIMITS = {
  // Registration happens once, with a manager present: insist on a good photo.
  enroll: { minBright: 70, maxBright: 215, minBalance: 0.6, minSharp: 12, maxCover: 0.25 },
  // Punching happens every day in whatever light the outlet has: only stop the clearly bad photos.
  punch: { minBright: 45, maxBright: 235, minBalance: 0.4, minSharp: 6, maxCover: 0.35 },
} as const;

// ---------------------------------------------------------------------------
// Lighting and sharpness — measured on the 160x160 face crop FaceNet sees
// ---------------------------------------------------------------------------

export function measureLight(face: Pixels) {
  const { width: w, height: h, data } = face;
  const grey = new Float32Array(w * h);
  let sum = 0;
  let left = 0;
  let right = 0;
  const half = w >> 1;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const g = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
      grey[i] = g;
      sum += g;
      if (x < half) left += g; else right += g;
    }
  }
  left /= half * h;
  right /= (w - half) * h;

  // Sharpness: variance of the Laplacian (low = blurred).
  let s = 0;
  let s2 = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap = grey[i - 1] + grey[i + 1] + grey[i - w] + grey[i + w] - 4 * grey[i];
      s += lap;
      s2 += lap * lap;
      n++;
    }
  }
  const mean = s / n;
  return {
    brightness: sum / (w * h),
    balance: Math.min(left, right) / Math.max(left, right, 1),
    sharpness: s2 / n - mean * mean,
  };
}

/** A message for the person if the light is not good enough, otherwise null. */
export function lightProblem(face: Pixels, mode: CheckMode): string | null {
  const l = LIMITS[mode];
  const m = measureLight(face);
  if (m.brightness < l.minBright) return 'It is too dark. Please move to better light.';
  if (m.brightness > l.maxBright) return 'There is too much light on your face. Please move away from direct light.';
  if (m.balance < l.minBalance) return 'One side of your face is in shadow. Please face the light.';
  if (m.sharpness < l.minSharp) return 'The photo is blurred. Please hold still.';
  return null;
}

// ---------------------------------------------------------------------------
// Covered face — selfie_multiclass segmentation model
// ---------------------------------------------------------------------------

/** Side of the square image the segmentation model takes. */
export const COVER_SIZE = 256;
const COVER_CLASSES = 6; // 0 background, 1 hair, 2 body skin, 3 face skin, 4 clothes, 5 other (accessories)

/** The square the model looks at: the face plus its surroundings, which it needs to tell a face from a cover. */
export function coverBox(face: Box, W: number, H: number): Box {
  const side = Math.min(Math.max(face.w, face.h) * 2, W, H);
  const x = Math.max(0, Math.min(Math.floor(face.x + face.w / 2 - side / 2), W - 1));
  const y = Math.max(0, Math.min(Math.floor(face.y + face.h / 2 - side / 2), H - 1));
  return { x, y, w: Math.max(1, Math.min(Math.floor(side), W - x)), h: Math.max(1, Math.min(Math.floor(side), H - y)) };
}

/** The model's pixel scaling: -1..1 per channel, RGB. */
export const coverPixel = (r: number, g: number, b: number) => [r / 127.5 - 1, g / 127.5 - 1, b / 127.5 - 1];

/**
 * Share of the face that is not face: for the lower half (nose, mouth, chin)
 * and the upper half (eyes, forehead). Face skin and hair count as visible, so
 * beards and fringes pass; a mask (clothes), a hand (body skin), a phone or
 * sunglasses (other) do not.
 *
 * `logits` is the model output for the `crop` square (COVER_SIZE x COVER_SIZE x 6);
 * `face` and `crop` are in the same photo coordinates.
 */
export function measureCover(logits: Float32Array, face: Box, crop: Box) {
  if (logits.length !== COVER_SIZE * COVER_SIZE * COVER_CLASSES) {
    throw new Error(`Unexpected cover model output size ${logits.length}`);
  }
  const sx = COVER_SIZE / crop.w;
  const sy = COVER_SIZE / crop.h;
  // An ellipse a little inside the face box, so the background at its corners is not counted.
  const cx = (face.x + face.w / 2 - crop.x) * sx;
  const cy = (face.y + face.h / 2 - crop.y) * sy;
  const rx = 0.4 * face.w * sx;
  const ry = 0.45 * face.h * sy;
  const split = (face.y + 0.48 * face.h - crop.y) * sy;

  const total = [0, 0]; // [upper, lower]
  const covered = [0, 0];
  for (let y = 0; y < COVER_SIZE; y++) {
    const dy = (y - cy) / ry;
    const part = y >= split ? 1 : 0;
    for (let x = 0; x < COVER_SIZE; x++) {
      const dx = (x - cx) / rx;
      if (dx * dx + dy * dy > 1) continue;
      const o = (y * COVER_SIZE + x) * COVER_CLASSES;
      let best = 0;
      for (let c = 1; c < COVER_CLASSES; c++) if (logits[o + c] > logits[o + best]) best = c;
      total[part]++;
      if (best !== 1 && best !== 3) covered[part]++;
    }
  }
  return { upper: total[0] ? covered[0] / total[0] : 0, lower: total[1] ? covered[1] / total[1] : 0 };
}

/** A message for the person if something covers the face, otherwise null. */
export function coverProblem(logits: Float32Array, face: Box, crop: Box, mode: CheckMode): string | null {
  const max = LIMITS[mode].maxCover;
  const c = measureCover(logits, face, crop);
  if (c.lower > max) return 'Your face is covered. Please remove your mask, hand or anything in front of your nose and mouth.';
  if (c.upper > max) return 'Your face is covered. Please remove sunglasses, cap or anything in front of your eyes.';
  return null;
}
