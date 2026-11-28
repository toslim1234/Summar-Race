/**
 * One place for the graphics budget. Touch devices (or `?quality=low`) start on the light path:
 * fewer instances, a shorter draw distance, no reflection/SSAO-style passes and a small shadow
 * map. The runtime governor in game.ts can then step the resolution and the remaining expensive
 * passes down further if frames still miss the display refresh.
 *
 * Set once at boot, before the world is built. Values are deliberately mutable so the governor
 * can switch shadows off at runtime.
 */
export interface QualityBudget {
  low: boolean;
  /** Instance density for decorative vegetation (0..1). Trees keep their own budget. */
  veg: number;
  /** Whole-tree density, applied where a tree also registers a collider. */
  treeDensity: number;
  /** Multiplier on per-object cull distances in the world chunks. */
  cull: number;
  /** Hero-tree LOD distance (m). */
  treeFar: number;
  shadowSize: number;
  shadowSpan: number;
  shadows: boolean;
  dust: number;
  fireflies: number;
  bloom: boolean;
  smaa: boolean;
  sharpen: boolean;
  reflection: boolean;
  kuwahara: boolean;
  msaa: number;
  /** Starting renderer pixel ratio. */
  dpr: number;
  /** Governor bounds (low path only). */
  minDpr: number;
  maxDpr: number;
}

export const Q: QualityBudget = {
  low: false,
  veg: 1,
  treeDensity: 1,
  cull: 1,
  treeFar: 130,
  shadowSize: 2048,
  shadowSpan: 55,
  shadows: true,
  dust: 260,
  fireflies: 110,
  bloom: true,
  smaa: true,
  sharpen: true,
  reflection: true,
  kuwahara: true,
  msaa: 4,
  dpr: 1,
  minDpr: 1,
  maxDpr: 1,
};

/** Read the URL overrides, then fill in the preset. */
export function configureQuality(low: boolean, touch: boolean, params: URLSearchParams): void {
  const num = (key: string, fallback: number): number => {
    const v = Number(params.get(key));
    return Number.isFinite(v) && v > 0 ? v : fallback;
  };
  const deviceDpr = Math.max(1, Math.min(3, globalThis.devicePixelRatio || 1));
  const msaaParam = Number(params.get("msaa"));
  const msaaOverride = params.has("msaa") && Number.isFinite(msaaParam)
    ? Math.max(0, Math.min(8, msaaParam))
    : null;

  if (!low) {
    Q.low = false;
    Q.veg = 1;
    Q.treeDensity = 1;
    Q.cull = 1;
    Q.treeFar = 130;
    Q.shadowSize = 2048;
    Q.shadowSpan = 55;
    Q.shadows = true;
    Q.dust = 260;
    Q.fireflies = 110;
    Q.bloom = true;
    Q.smaa = true;
    Q.sharpen = true;
    Q.reflection = true;
    Q.kuwahara = params.get("kuwahara") !== "0";
    Q.msaa = msaaOverride ?? 4;
    Q.smaa = Q.msaa === 0;
    Q.dpr = Math.min(deviceDpr, touch ? 1.35 : 1.5);
    Q.minDpr = Q.dpr;
    Q.maxDpr = Q.dpr;
    return;
  }

  Q.low = true;
  Q.veg = Math.min(1, num("veg", 0.62));
  Q.treeDensity = Math.min(1, num("trees", 0.82));
  Q.cull = Math.min(1, num("cull", 0.72));
  Q.treeFar = num("treefar", 70);
  Q.shadowSize = Math.max(256, Math.min(2048, num("shadow", 512)));
  Q.shadowSpan = Math.max(16, Math.min(90, num("shadowspan", 30)));
  Q.shadows = params.get("shadows") !== "0";
  Q.dust = Math.max(16, num("dust", 60));
  Q.fireflies = Math.max(8, num("fireflies", 30));
  Q.bloom = params.get("bloom") === "1";
  Q.smaa = params.get("smaa") === "1";
  Q.sharpen = params.get("sharpen") === "1";
  Q.reflection = params.get("reflection") === "1";
  Q.kuwahara = false;
  Q.msaa = msaaOverride ?? 0;
  Q.dpr = Math.min(1, num("dpr", 0.9));
  Q.minDpr = Math.min(Q.dpr, num("mindpr", 0.55));
  Q.maxDpr = Math.min(1, num("maxdpr", 1));
}
