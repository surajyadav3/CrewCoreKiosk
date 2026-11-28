import FaceDetection, { type Face } from '@react-native-ml-kit/face-detection';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import * as FileSystem from 'expo-file-system';
import { toByteArray } from 'base64-js';
// The decoder alone — jpeg-js's index also pulls in the encoder, which needs Node's Buffer.
import decodeJpeg from 'jpeg-js/lib/decoder';
import type { TensorflowModel } from 'react-native-fast-tflite';
import { getFaceModels } from './models';
import { COVER_SIZE, coverBox, coverPixel, coverProblem, lightProblem, type CheckMode } from './checks';

/** A problem with the photo the person can fix (shown on screen, never sent to the server). */
export class FaceError extends Error {}

export type FaceAnalysis = {
  /** L2-normalised 512-d FaceNet embedding. */
  embedding: number[];
  liveness: { live: boolean; score: number };
  /** Small JPEG of the whole frame (base64, no data: prefix) — stored as punch / review evidence. */
  photoBase64: string;
  /** Local URI of the aligned face crop, for the on-screen thumbnail. */
  faceUri: string;
};

const WORK_WIDTH = 720;
const FACENET_SIZE = 160;
const SPOOF_SIZE = 80;
const SPOOF_SCALES = [2.7, 4.0];

type Box = { x: number; y: number; w: number; h: number };
type Rgba = { width: number; height: number; data: Uint8Array };
/** Collects the temporary image files one analysis writes, so they can be deleted afterwards. */
type Temp = string[];

// ---------------------------------------------------------------------------

/**
 * Runs the full on-device pipeline on a camera photo:
 * normalise → ML Kit face detection → quality gates → lighting and cover
 * checks → FaceNet embedding + MiniFASNet liveness → small evidence photo.
 *
 * `mode` sets how strict the lighting and cover checks are: registration
 * ('enroll') refuses anything doubtful, a punch only the clearly bad photos.
 */
export async function analyzeFacePhoto(photoUri: string, mode: CheckMode = 'punch'): Promise<FaceAnalysis> {
  // Every image written along the way. A kiosk takes hundreds of photos a day
  // and nothing else empties the cache, so all but the thumbnail are deleted.
  const temp: Temp = [photoUri];
  let keep: string | undefined;
  try {
    const models = await getFaceModels();

    // Re-encoding bakes in EXIF rotation, so ML Kit's face box and every crop
    // below share one pixel coordinate system.
    const work = await manipulateAsync(photoUri, [{ resize: { width: WORK_WIDTH } }], {
      compress: 0.92,
      format: SaveFormat.JPEG,
    });
    temp.push(work.uri);
    const W = work.width;
    const H = work.height;

    const faces = await FaceDetection.detect(work.uri, {
      performanceMode: 'accurate',
      classificationMode: 'all',
      minFaceSize: 0.15,
    });
    const face = pickFace(faces, W);
    const box: Box = { x: face.frame.left, y: face.frame.top, w: face.frame.width, h: face.frame.height };

    // Cover first: a mask or dark glasses also upsets the lighting numbers, and
    // "remove your mask" is the message that helps. Lighting reads the crop FaceNet uses.
    const covered = await checkCover(models.cover, work.uri, box, W, H, mode, temp);
    if (covered) throw new FaceError(covered);
    const faceCrop = await faceSquare(work.uri, box, W, H, temp);
    const light = lightProblem(faceCrop.rgba, mode);
    if (light) throw new FaceError(light);

    const [vector, liveness, photo] = await Promise.all([
      embed(models.facenet, faceCrop.rgba),
      checkLiveness([models.spoofA, models.spoofB], work.uri, box, W, H, temp),
      manipulateAsync(work.uri, [{ resize: { width: 480 } }], { compress: 0.6, format: SaveFormat.JPEG, base64: true }),
    ]);
    temp.push(photo.uri);

    keep = faceCrop.uri;
    return { embedding: vector, liveness, photoBase64: photo.base64 ?? '', faceUri: faceCrop.uri };
  } finally {
    for (const uri of temp) {
      if (uri !== keep) FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
    }
  }
}

/**
 * Deletes photos left behind by earlier sessions (including the thumbnails
 * analyzeFacePhoto keeps for the screen). Call once when the kiosk starts.
 */
export async function clearFacePhotoCache(): Promise<void> {
  const root = FileSystem.cacheDirectory;
  if (!root) return;
  for (const dir of ['Camera/', 'ImageManipulator/']) {
    try {
      const names = await FileSystem.readDirectoryAsync(root + dir);
      await Promise.all(names.map((n) => FileSystem.deleteAsync(root + dir + n, { idempotent: true }).catch(() => {})));
    } catch {
      // The folder does not exist until the first photo is taken.
    }
  }
}

/** Quality gates — the same rules for enrollment and punching, so embeddings stay comparable. */
function pickFace(faces: Face[], imageWidth: number): Face {
  if (!faces.length) throw new FaceError('No face found. Please look straight at the camera.');
  const sorted = [...faces].sort((a, b) => b.frame.width * b.frame.height - a.frame.width * a.frame.height);
  const [face, second] = sorted;
  if (second && second.frame.width * second.frame.height > 0.35 * face.frame.width * face.frame.height) {
    throw new FaceError('Only one person at a time, please.');
  }
  if (face.frame.width / imageWidth < 0.2) throw new FaceError('Please come closer to the camera.');
  if (Math.abs(face.rotationY) > 20 || Math.abs(face.rotationZ) > 15) {
    throw new FaceError('Please face the camera straight on.');
  }
  const l = face.leftEyeOpenProbability;
  const r = face.rightEyeOpenProbability;
  if (l != null && r != null && l < 0.25 && r < 0.25) throw new FaceError('Please keep your eyes open.');
  return face;
}

// ---------------------------------------------------------------------------
// FaceNet
// ---------------------------------------------------------------------------

/** Square crop on the face box (as in the reference FaceNet Android app), at FaceNet's input size. */
function faceSquare(uri: string, box: Box, W: number, H: number, temp: Temp) {
  const side = Math.min(Math.max(box.w, box.h), W, H);
  const crop = clampBox({ x: box.x + box.w / 2 - side / 2, y: box.y + box.h / 2 - side / 2, w: side, h: side }, W, H);
  return cropToPixels(uri, crop, FACENET_SIZE, FACENET_SIZE, temp);
}

async function embed(model: TensorflowModel, rgba: Rgba) {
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
  const raw = Array.from(out as Float32Array);
  const norm = Math.sqrt(raw.reduce((s, x) => s + x * x, 0)) || 1;
  return raw.map((x) => x / norm);
}

// ---------------------------------------------------------------------------
// Covered face (mask, hand, object) — see checks.ts
// ---------------------------------------------------------------------------

async function checkCover(model: TensorflowModel | null, uri: string, box: Box, W: number, H: number, mode: CheckMode, temp: Temp) {
  if (!model) return null;
  try {
    const crop = coverBox(box, W, H);
    const { rgba } = await cropToPixels(uri, crop, COVER_SIZE, COVER_SIZE, temp);
    const [out] = await model.run([toTensor(rgba, model, coverPixel)]);
    return coverProblem(out as Float32Array, box, crop, mode);
  } catch (err) {
    // A fault in this check must not stop anyone punching.
    console.warn('Face cover check skipped:', err);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Liveness (MiniFASNet, two scales)
// ---------------------------------------------------------------------------

async function checkLiveness(models: TensorflowModel[], uri: string, box: Box, W: number, H: number, temp: Temp) {
  const summed = [0, 0, 0];
  for (let i = 0; i < models.length; i++) {
    const crop = scaledBox(box, SPOOF_SCALES[i], W, H);
    const { rgba } = await cropToPixels(uri, crop, SPOOF_SIZE, SPOOF_SIZE, temp);
    // Raw 0-255, BGR channel order.
    const input = toTensor(rgba, models[i], (r, g, b) => [b, g, r]);
    const [out] = await models[i].run([input]);
    softmax(Array.from(out as Float32Array)).forEach((p, k) => (summed[k] += p));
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

async function cropToPixels(uri: string, box: Box, width: number, height: number, temp: Temp): Promise<{ rgba: Rgba; uri: string }> {
  const out = await manipulateAsync(
    uri,
    [{ crop: { originX: box.x, originY: box.y, width: box.w, height: box.h } }, { resize: { width, height } }],
    { compress: 1, format: SaveFormat.JPEG, base64: true }
  );
  temp.push(out.uri);
  const decoded = decodeJpeg(toByteArray(out.base64 ?? ''), { useTArray: true, formatAsRGBA: true });
  if (decoded.width !== width || decoded.height !== height) {
    throw new Error(`Unexpected crop size ${decoded.width}x${decoded.height}`);
  }
  return { rgba: decoded as Rgba, uri: out.uri };
}

/** Packs RGBA pixels into the model's float input, honouring NHWC or NCHW layout. */
function toTensor(rgba: Rgba, model: TensorflowModel, px: (r: number, g: number, b: number) => number[]) {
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
