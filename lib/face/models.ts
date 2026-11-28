import type { TensorflowModel } from 'react-native-fast-tflite';

/**
 * On-device models (all Apache-2.0):
 *  - facenet_512.tflite  FaceNet (Inception-ResNet v1), 160x160 RGB in, 512-d embedding out.
 *    From github.com/shubham0204/FaceRecognition_With_FaceNet_Android.
 *  - spoof_2_7 / spoof_4_0  MiniFASNet anti-spoofing (minivision-ai/Silent-Face-Anti-Spoofing),
 *    80x80 BGR in, 3-class logits out (class 1 = real face). Run on two crops of the
 *    face at 2.7x and 4.0x the face box. TFLite conversion from
 *    github.com/shubham0204/OnDevice-Face-Recognition-Android.
 *  - selfie_multiclass.tflite  MediaPipe's multiclass selfie segmenter, 256x256 RGB in,
 *    6 classes per pixel out. Used to tell whether a mask, hand or object covers the face
 *    (see checks.ts).
 *
 * IMPORTANT: enrolled embeddings are only comparable with embeddings from the
 * SAME model. Swapping facenet_512.tflite means re-enrolling everyone
 * (kiosk_face_embeddings.model records which model produced each row).
 */
export type FaceModels = {
  facenet: TensorflowModel;
  spoofA: TensorflowModel;
  spoofB: TensorflowModel;
  /** Null when it failed to load: the cover check is then skipped, punching still works. */
  cover: TensorflowModel | null;
};

let loading: Promise<FaceModels> | null = null;

export function getFaceModels(): Promise<FaceModels> {
  if (!loading) {
    // Required lazily: the library installs its native bindings on import, and
    // an import-time throw would take down the whole kiosk screen. Here it just
    // rejects, and the kiosk shows "Face engine failed to load".
    loading = Promise.resolve()
      .then(() => require('react-native-fast-tflite') as typeof import('react-native-fast-tflite'))
      .then(({ loadTensorflowModel }) => Promise.all([
        loadTensorflowModel(require('../../assets/models/facenet_512.tflite')),
        loadTensorflowModel(require('../../assets/models/spoof_2_7.tflite')),
        loadTensorflowModel(require('../../assets/models/spoof_4_0.tflite')),
        // Only a photo check, so it must never stop the face engine from starting.
        loadTensorflowModel(require('../../assets/models/selfie_multiclass.tflite')).catch((err) => {
          console.warn('Face cover model failed to load; cover check off:', err);
          return null;
        }),
      ]))
      .then(([facenet, spoofA, spoofB, cover]) => ({ facenet, spoofA, spoofB, cover }))
      .catch((err) => {
        loading = null; // allow a retry
        throw err;
      });
  }
  return loading;
}
