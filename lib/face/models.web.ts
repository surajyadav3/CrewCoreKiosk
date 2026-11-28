import { Asset } from 'expo-asset';
import type { FaceLandmarker } from '@mediapipe/tasks-vision';

/**
 * Website version of models.ts. Metro picks this file for web builds; the
 * Android / iOS app keeps using models.ts unchanged.
 *
 * The SAME .tflite files run here through LiteRT.js (Google's TFLite runtime
 * compiled to WebAssembly), so embeddings made on the website are comparable
 * with embeddings made on the tablets. ML Kit has no web version, so face
 * detection uses MediaPipe Face Landmarker instead.
 */
// The WebAssembly files must match the installed package versions.
const LITERT_WASM = 'https://cdn.jsdelivr.net/npm/@litertjs/core@2.5.3/wasm/';
const MEDIAPIPE_WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm';
const LANDMARKER_MODEL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

/** Same shape as react-native-fast-tflite's TensorflowModel, so pipeline.web.ts reads like pipeline.ts. */
export type WebModel = {
  inputs: { shape: number[] }[];
  run: (inputs: Float32Array[]) => Promise<Float32Array[]>;
};

export type FaceModels = {
  detector: FaceLandmarker;
  facenet: WebModel;
  spoofA: WebModel;
  spoofB: WebModel;
  /** Null when it failed to load: the cover check is then skipped, punching still works. */
  cover: WebModel | null;
};

let loading: Promise<FaceModels> | null = null;

export function getFaceModels(): Promise<FaceModels> {
  if (!loading) {
    loading = Promise.all([loadDetector(), loadTflite()])
      .then(([detector, tflite]) => Promise.all([
        tflite(require('../../assets/models/facenet_512.tflite')),
        tflite(require('../../assets/models/spoof_2_7.tflite')),
        tflite(require('../../assets/models/spoof_4_0.tflite')),
        // Only a photo check, so it must never stop the face engine from starting.
        tflite(require('../../assets/models/selfie_multiclass.tflite')).catch((err) => {
          console.warn('Face cover model failed to load; cover check off:', err);
          return null;
        }),
      ]).then(([facenet, spoofA, spoofB, cover]) => ({ detector, facenet, spoofA, spoofB, cover })))
      .catch((err) => {
        loading = null; // allow a retry
        throw err;
      });
  }
  return loading;
}

async function loadDetector(): Promise<FaceLandmarker> {
  const { FaceLandmarker, FilesetResolver } = require('@mediapipe/tasks-vision') as typeof import('@mediapipe/tasks-vision');
  const fileset = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM);
  return FaceLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: LANDMARKER_MODEL, delegate: 'CPU' },
    runningMode: 'IMAGE',
    numFaces: 2, // two, so the "one person at a time" check can see a second face
    outputFaceBlendshapes: true,
    outputFacialTransformationMatrixes: true,
  });
}

async function loadTflite() {
  const { loadLiteRt, loadAndCompile, Tensor } = require('@litertjs/core') as typeof import('@litertjs/core');
  await loadLiteRt(LITERT_WASM);

  return async (asset: number): Promise<WebModel> => {
    const model = await loadAndCompile(Asset.fromModule(asset).uri, { accelerator: 'wasm' });
    const inputs = model.getInputDetails().map((d) => ({ shape: Array.from(d.shape, (n) => (n > 0 ? n : 1)) }));
    return {
      inputs,
      async run([input]) {
        const x = new Tensor(input, inputs[0].shape);
        const [y, ...rest] = await model.run(x);
        x.delete();
        const out = Float32Array.from(y.toTypedArray() as Float32Array);
        [y, ...rest].forEach((t) => t.delete());
        return [out];
      },
    };
  };
}
