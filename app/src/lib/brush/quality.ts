/** Brush image quality: "standard" keeps images small for modest devices; "high" keeps detail. */
export type ImageQuality = "standard" | "high";

const MAX: Record<ImageQuality, { tip: number; grain: number; gpu: number }> = {
  standard: { tip: 256, grain: 512, gpu: 512 },
  // 1024 px keeps a grain PNG under the 4 MB brush image limit.
  high: { tip: 1024, grain: 1024, gpu: 2048 },
};
let quality: ImageQuality = "standard";

export function setImageQuality(q: ImageQuality): void {
  quality = q in MAX ? q : "standard";
}

export function imageQuality(): ImageQuality {
  return quality;
}

/** Largest side kept: when importing a tip or grain, and when uploading any brush image to the GPU. */
export function imageMax(kind: "tip" | "grain" | "gpu"): number {
  return MAX[quality][kind];
}
