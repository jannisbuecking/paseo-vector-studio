import type { BBox } from "../shared/contracts";

export interface SnapGuideLine {
  orientation: "v" | "h";
  /** Coordinate along the perpendicular axis in PDF points (x for vertical line, y for horizontal line). */
  posPt: number;
  /** Visible line span [startPt, endPt] along the guide's axis in PDF points. */
  startPt: number;
  endPt: number;
  isPageCenter?: boolean;
}

export interface SnapResult {
  snappedDxPt: number;
  snappedDyPt: number;
  guides: SnapGuideLine[];
}

/**
 * Compute Figma/Keynote-style magnetic snap guides for a dragged bounding box against
 * other elements' edges/centers and the page center.
 */
export function computeSmartSnap(
  movingBBox: BBox,
  rawDxPt: number,
  rawDyPt: number,
  otherBBoxes: readonly BBox[],
  pageWidthPt: number,
  pageHeightPt: number,
  thresholdPt = 4.0,
): SnapResult {
  const x0 = movingBBox[0] + rawDxPt;
  const y0 = movingBBox[1] + rawDyPt;
  const x1 = movingBBox[2] + rawDxPt;
  const y1 = movingBBox[3] + rawDyPt;
  const cx = (x0 + x1) * 0.5;
  const cy = (y0 + y1) * 0.5;

  const movingXs = [x0, cx, x1];
  const movingYs = [y0, cy, y1];

  let bestDxAdjust = 0;
  let bestXDist = thresholdPt + 1e-6;
  let bestVGuide: SnapGuideLine | null = null;

  let bestDyAdjust = 0;
  let bestYDist = thresholdPt + 1e-6;
  let bestHGuide: SnapGuideLine | null = null;

  // 1. Page center vertical & horizontal snap (slightly prioritized for clean centering)
  const pageMidX = pageWidthPt * 0.5;
  const pageMidY = pageHeightPt * 0.5;
  const dPageX = Math.abs(cx - pageMidX);
  if (dPageX <= thresholdPt) {
    bestXDist = dPageX;
    bestDxAdjust = pageMidX - cx;
    bestVGuide = {
      orientation: "v",
      posPt: pageMidX,
      startPt: 0,
      endPt: pageHeightPt,
      isPageCenter: true,
    };
  }
  const dPageY = Math.abs(cy - pageMidY);
  if (dPageY <= thresholdPt) {
    bestYDist = dPageY;
    bestDyAdjust = pageMidY - cy;
    bestHGuide = {
      orientation: "h",
      posPt: pageMidY,
      startPt: 0,
      endPt: pageWidthPt,
      isPageCenter: true,
    };
  }

  // 2. Other elements' edges & centers
  for (const ob of otherBBoxes) {
    const oXs = [ob[0], (ob[0] + ob[2]) * 0.5, ob[2]];
    const oYs = [ob[1], (ob[1] + ob[3]) * 0.5, ob[3]];

    for (const mx of movingXs) {
      for (const ox of oXs) {
        const d = Math.abs(mx - ox);
        if (d < bestXDist) {
          bestXDist = d;
          bestDxAdjust = ox - mx;
          bestVGuide = {
            orientation: "v",
            posPt: ox,
            startPt: Math.min(y0, ob[1]) - 8,
            endPt: Math.max(y1, ob[3]) + 8,
            isPageCenter: false,
          };
        }
      }
    }

    for (const my of movingYs) {
      for (const oy of oYs) {
        const d = Math.abs(my - oy);
        if (d < bestYDist) {
          bestYDist = d;
          bestDyAdjust = oy - my;
          bestHGuide = {
            orientation: "h",
            posPt: oy,
            startPt: Math.min(x0, ob[0]) - 8,
            endPt: Math.max(x1, ob[2]) + 8,
            isPageCenter: false,
          };
        }
      }
    }
  }

  const guides: SnapGuideLine[] = [];
  if (bestVGuide) guides.push(bestVGuide);
  if (bestHGuide) guides.push(bestHGuide);

  return {
    snappedDxPt: Math.round((rawDxPt + bestDxAdjust) * 10) / 10,
    snappedDyPt: Math.round((rawDyPt + bestDyAdjust) * 10) / 10,
    guides,
  };
}
