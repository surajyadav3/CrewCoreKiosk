declare module 'jpeg-js/lib/decoder' {
  export default function decode(
    data: Uint8Array | ArrayBuffer,
    opts?: { useTArray?: boolean; formatAsRGBA?: boolean; colorTransform?: boolean; maxResolutionInMP?: number }
  ): { width: number; height: number; data: Uint8Array };
}

declare module '*.tflite' {
  const asset: number;
  export default asset;
}
