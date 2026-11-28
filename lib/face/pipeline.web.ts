import type { FaceLandmarkerResult } from '@mediapipe/tasks-vision';
import { getFaceModels, type WebModel } from './models.web';
import { COVER_SIZE, coverBox, coverPixel, coverProblem, lightProblem, type CheckMode } from './checks';

/**
 * Website version of pipeline.ts (Metro picks this file for web builds).
 *
 * The maths — crops, FaceNet standardisation, MiniFASNet scales, quality
 * gates — is copied from pipeline.ts so that faces registered on the website
 * produce the same kind of embedding as on the tablets. Keep the two in sync.
 * Only the platform pieces differ: images go through a <canvas> instead of
 * expo-image-manipulator, and MediaPipe stands in for ML Kit.
 */

/** A problem with the photo the person can fix (shown on screen, never sent to the server). */
export class FaceError extends Error {}

export type FaceAnalysis = {
  /** L2-normalised 512-d FaceNet embedding. */
  embedding: number[];
  liveness: { live: boolean; score: number };
  /** Small JPEG of the whole frame (base64, no data: prefix) — stored as punch / review evidence. */
  photoBase64: string;
  /** data: URI of the face crop, for the on-screen thumbnail. */
  faceUri: string;
};

const WORK_WIDTH = 720;
const FACENET_SIZE = 160;
const SPOOF_SIZE = 80;
const SPOOF_SCALES = [2.7, 4.0];

type Box = { x: number; y: number; w: number; h: number };
type Rgba = { width: number; height: number; data: Uint8ClampedArray };
/** The ML Kit fields pickFace() relies on, derived from MediaPipe's output. */
type Face = { box: Box; yaw: number; roll: number; leftEyeOpen?: number; rightEyeOpen?: number };

// ---------------------------------------------------------------------------

export async function analyzeFacePhoto(photoUri: string, mode: CheckMode = 'punch'): Promise<FaceAnalysis> {
  const models = await getFaceModels();
  const img = await loadImage(photoUri);

  // expo-camera's web capture mirrors front-camera photos (selfie view), while
  // the tablets' photos are not mirrored. Flip back so a face registered here
  // matches the same face punching on a tablet.
  const W = WORK_WIDTH;
  const H = Math.round((img.naturalHeight * W) / img.naturalWidth);
  const work = makeCanvas(W, H);
  const ctx = work.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.setTransform(-1, 0, 0, 1, W, 0);
  ctx.drawImage(img, 0, 0, W, H);
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  const face = pickFace(toFaces(models.detector.detect(work), W, H), W);

  // Cover first: a mask or dark glasses also upsets the lighting numbers, and
  // "remove your mask" is the message that helps. Lighting reads the crop FaceNet uses.
  const covered = await checkCover(models.cover, work, face.box, W, H, mode);
  if (covered) throw new FaceError(covered);
  const faceCrop = faceSquare(work, face.box, W, H);
  const light = lightProblem(faceCrop.rgba, mode);
  if (light) throw new FaceError(light);

  const vector = await embed(models.facenet, faceCrop.rgba);
  const liveness = await checkLiveness([models.spoofA, models.spoofB], work, face.box, W, H);
  const photo = makeCanvas(480, Math.round((H * 480) / W));
  photo.getContext('2d')!.drawImage(work, 0, 0, photo.width, photo.height);

  return {
    embedding: vector,
    liveness,
    photoBase64: photo.toDataURL('image/jpeg', 0.6).split(',')[1] ?? '',
    faceUri: faceCrop.uri,
  };
}

/** Nothing to clear on the website: photos never leave memory. (Tablets: see pipeline.ts.) */
export async function clearFacePhotoCache(): Promise<void> {}

/** Quality gates — the same rules as pipeline.ts, so embeddings stay comparable. */
function pickFace(faces: Face[], imageWidth: number): Face {
  if (!faces.length) throw new FaceError('No face found. Please look straight at the camera.');
  const sorted = [...faces].sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h);
  const [face, second] = sorted;
  if (second && second.box.w * second.box.h > 0.35 * face.box.w * face.box.h) {
    throw new FaceError('Only one person at a time, please.');
  }
  if (face.box.w / imageWidth < 0.2) throw new FaceError('Please come closer to the camera.');
  if (Math.abs(face.yaw) > 20 || Math.abs(face.roll) > 15) {
    throw new FaceError('Please face the camera straight on.');
  }
  const l = face.leftEyeOpen;
  const r = face.rightEyeOpen;
  if (l != null && r != null && l < 0.25 && r < 0.25) throw new FaceError('Please keep your eyes open.');
  return face;
}

/** MediaPipe landmarks → ML Kit-style face box, head yaw/roll (degrees) and eye-open probabilities. */
function toFaces(res: FaceLandmarkerResult, W: number, H: number): Face[] {
  return res.faceLandmarks.map((pts, i) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of pts) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
    const box = { x: minX * W, y: minY * H, w: (maxX - minX) * W, h: (maxY - minY) * H };

    // Roll: tilt of the line through the outer eye corners.
    const a = pts[33];
    const b = pts[263];
    let roll = (Math.atan2((b.y - a.y) * H, (b.x - a.x) * W) * 180) / Math.PI;
    if (roll > 90) roll -= 180;
    if (roll < -90) roll += 180;

    // Yaw: how far the face's forward axis (3rd column of the pose matrix)
    // points sideways. The translation's position tells the matrix layout.
    let yaw = 0;
    const m = res.facialTransformationMatrixes?.[i]?.data;
    if (m && m.length === 16) {
      const colMajor = Math.abs(m[14]) >= Math.abs(m[11]);
      const fx = colMajor ? m[8] : m[2];
      const fz = m[10];
      yaw = (Math.atan2(Math.abs(fx), Math.abs(fz)) * 180) / Math.PI;
    }

    const blink = (name: string) => res.faceBlendshapes?.[i]?.categories.find((c) => c.categoryName === name)?.score;
    const bl = blink('eyeBlinkLeft');
    const br = blink('eyeBlinkRight');
    return {
      box,
      yaw,
      roll,
      leftEyeOpen: bl == null ? undefined : 1 - bl,
      rightEyeOpen: br == null ? undefined : 1 - br,
    };
  });
}

// ---------------------------------------------------------------------------
// FaceNet
// ---------------------------------------------------------------------------

/** Square crop on the face box (as in the reference FaceNet Android app), at FaceNet's input size. */
function faceSquare(src: HTMLCanvasElement, box: Box, W: number, H: number) {
  const side = Math.min(Math.max(box.w, box.h), W, H);
  const crop = clampBox({ x: box.x + box.w / 2 - side / 2, y: box.y + box.h / 2 - side / 2, w: side, h: side }, W, H);
  return cropToPixels(src, crop, FACENET_SIZE, FACENET_SIZE, true);
}

async function embed(model: WebModel, rgba: Rgba) {
  // Per-image standardisation: (x - mean) / max(std, 1/sqrt(N)) over all RGB values.
  const n = FACENET_SIZE * FACENET_SIZE * 3;
  let sum = 0;
  for (let i = 0; i < rgba.data.length; i += 4) sum += rgba.data[i] + rgba.data[i + 1] + rgba.data[i + 2];
  const mean = sum / n;
  let sq = 0;
  for (let i = 0; i < rgba.data.length; i += 4) {
    for (let c = 0; c < 3; c++) sq += (rgba.data[i + c] - mean) ** 2;
  }
  const std = Math.max(Math.sqrt(sq / n), 1 / Math.sqrt(n));

  const input = toTensor(rgba, model, (r, g, b) => [(r - mean) / std, (g - mean) / std, (b - mean) / std]);
  const [out] = await model.run([input]);
  const raw = Array.from(out);
  const norm = Math.sqrt(raw.reduce((s, x) => s + x * x, 0)) || 1;
  return raw.map((x) => x / norm);
}

// ---------------------------------------------------------------------------
// Covered face (mask, hand, object) — see checks.ts
// ---------------------------------------------------------------------------

async function checkCover(model: WebModel | null, src: HTMLCanvasElement, box: Box, W: number, H: number, mode: CheckMode) {
  if (!model) return null;
  try {
    const crop = coverBox(box, W, H);
    const { rgba } = cropToPixels(src, crop, COVER_SIZE, COVER_SIZE, false);
    const [out] = await model.run([toTensor(rgba, model, coverPixel)]);
    return coverProblem(out, box, crop, mode);
  } catch (err) {
    // A fault in this check must not stop anyone punching.
    console.warn('Face cover check skipped:', err);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Liveness (MiniFASNet, two scales)
// ---------------------------------------------------------------------------

async function checkLiveness(models: WebModel[], src: HTMLCanvasElement, box: Box, W: number, H: number) {
  const summed = [0, 0, 0];
  for (let i = 0; i < models.length; i++) {
    const crop = scaledBox(box, SPOOF_SCALES[i], W, H);
    const { rgba } = cropToPixels(src, crop, SPOOF_SIZE, SPOOF_SIZE, false);
    // Raw 0-255, BGR channel order.
    const input = toTensor(rgba, models[i], (r, g, b) => [b, g, r]);
    const [out] = await models[i].run([input]);
    softmax(Array.from(out)).forEach((p, k) => (summed[k] += p));
  }
  const label = summed.indexOf(Math.max(...summed));
  return { live: label === 1, score: Number((summed[1] / models.length).toFixed(4)) };
}

/** Port of FaceSpoofDetector.getScaledBox — enlarge the face box by `scale`, shifted to stay in-frame. */
function scaledBox(box: Box, scale: number, W: number, H: number): Box {
  const s = Math.min((H - 1) / box.h, (W - 1) / box.w, scale);
  const nw = box.w * s;
  const nh = box.h * s;
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  let x1 = cx - nw / 2;
  let y1 = cy - nh / 2;
  let x2 = cx + nw / 2;
  let y2 = cy + nh / 2;
  if (x1 < 0) { x2 -= x1; x1 = 0; }
  if (y1 < 0) { y2 -= y1; y1 = 0; }
  if (x2 > W - 1) { x1 -= x2 - (W - 1); x2 = W - 1; }
  if (y2 > H - 1) { y1 -= y2 - (H - 1); y2 = H - 1; }
  return clampBox({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 }, W, H);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function clampBox(b: Box, W: number, H: number): Box {
  const x = Math.max(0, Math.min(Math.floor(b.x), W - 1));
  const y = Math.max(0, Math.min(Math.floor(b.y), H - 1));
  const w = Math.max(1, Math.min(Math.floor(b.w), W - x));
  const h = Math.max(1, Math.min(Math.floor(b.h), H - y));
  return { x, y, w, h };
}

function makeCanvas(width: number, height: number) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

function loadImage(uri: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read the photo. Please try again.'));
    img.src = uri;
  });
}

function cropToPixels(src: HTMLCanvasElement, box: Box, width: number, height: number, withUri: boolean) {
  const c = makeCanvas(width, height);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, box.x, box.y, box.w, box.h, 0, 0, width, height);
  const rgba: Rgba = ctx.getImageData(0, 0, width, height);
  return { rgba, uri: withUri ? c.toDataURL('image/jpeg', 0.9) : '' };
}

/** Packs RGBA pixels into the model's float input, honouring NHWC or NCHW layout. */
function toTensor(rgba: Rgba, model: WebModel, px: (r: number, g: number, b: number) => number[]) {
  const { width, height, data } = rgba;
  const shape = model.inputs[0]?.shape ?? [1, height, width, 3];
  const nchw = shape.length === 4 && shape[1] === 3 && shape[3] !== 3;
  const plane = width * height;
  const out = new Float32Array(plane * 3);
  for (let i = 0; i < plane; i++) {
    const v = px(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
    if (nchw) {
      out[i] = v[0];
      out[plane + i] = v[1];
      out[2 * plane + i] = v[2];
    } else {
      out[i * 3] = v[0];
      out[i * 3 + 1] = v[1];
      out[i * 3 + 2] = v[2];
    }
  }
  return out;
}

function softmax(x: number[]) {
  const m = Math.max(...x);
  const e = x.map((v) => Math.exp(v - m));
  const s = e.reduce((a, b) => a + b, 0);
  return e.map((v) => v / s);
}
