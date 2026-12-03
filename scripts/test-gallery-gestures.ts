import assert from "node:assert/strict";
import {
  BOUNDARY_MAX_RESISTANCE_PX,
  PRESENTATION_BOUNDARY_MAX_RESISTANCE_PX,
  PRESENTATION_MAX_VERTICAL_ELASTIC_PX,
  applyRubberBand,
  canCarouselSwipe,
  clampPanOffset,
  computeElasticOffsets,
  decideSwipeTargetIndex,
  detectAxisIntent,
  isTapMovement,
  mapDeltaForRotation,
  mapPointForRotation,
  resolvePresentationOrientation,
} from "../src/lib/gallery-gestures";

function runTest(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    throw err;
  }
}

runTest("Tap detection accepts crisp small movements and rejects drags/holds", () => {
  assert.equal(isTapMovement(0, 80), true);
  assert.equal(isTapMovement(6, 150), true);
  assert.equal(isTapMovement(8, 350), true);
  assert.equal(isTapMovement(9, 100), false);
  assert.equal(isTapMovement(2, 420), false);
});

runTest("Axis intent detection yields cleanly between vertical scroll and horizontal drag", () => {
  assert.equal(detectAxisIntent(3, 4), "none");
  assert.equal(detectAxisIntent(-24, 5), "horizontal");
  assert.equal(detectAxisIntent(6, 18), "vertical");
  assert.equal(detectAxisIntent(12, 12), "horizontal");
});

runTest("Swipe target resolution honors distance threshold and flick velocity", () => {
  // Large leftward drag advances to next slide
  assert.equal(
    decideSwipeTargetIndex({
      currentIndex: 1,
      totalItems: 4,
      dragX: -140,
      velocityX: -0.1,
      slideWidth: 400,
    }),
    2
  );

  // Small slow drag stays on current slide
  assert.equal(
    decideSwipeTargetIndex({
      currentIndex: 1,
      totalItems: 4,
      dragX: -45,
      velocityX: -0.1,
      slideWidth: 400,
    }),
    1
  );

  // Fast flick past minimum distance advances even below width ratio
  assert.equal(
    decideSwipeTargetIndex({
      currentIndex: 1,
      totalItems: 4,
      dragX: -28,
      velocityX: -0.65,
      slideWidth: 400,
    }),
    2
  );

  // Opposing velocity vs drag does not advance accidentally
  assert.equal(
    decideSwipeTargetIndex({
      currentIndex: 1,
      totalItems: 4,
      dragX: 25,
      velocityX: -0.65,
      slideWidth: 400,
    }),
    1
  );

  // Clamped at bounds [0, totalItems - 1]
  assert.equal(
    decideSwipeTargetIndex({
      currentIndex: 0,
      totalItems: 3,
      dragX: 200,
      velocityX: 0.9,
      slideWidth: 400,
    }),
    0
  );
  assert.equal(
    decideSwipeTargetIndex({
      currentIndex: 2,
      totalItems: 3,
      dragX: -200,
      velocityX: -0.9,
      slideWidth: 400,
    }),
    2
  );
});

runTest("Rubber-band boundary resistance is monotonic and bounded", () => {
  assert.equal(applyRubberBand(0, 80), 0);
  const r1 = applyRubberBand(40, BOUNDARY_MAX_RESISTANCE_PX);
  const r2 = applyRubberBand(120, BOUNDARY_MAX_RESISTANCE_PX);
  const r3 = applyRubberBand(500, BOUNDARY_MAX_RESISTANCE_PX);
  assert.ok(r1 > 0 && r1 < 40);
  assert.ok(r2 > r1 && r2 < BOUNDARY_MAX_RESISTANCE_PX);
  assert.ok(r3 > r2 && r3 < BOUNDARY_MAX_RESISTANCE_PX);
});

runTest("Presentation elasticity targets (32px vertical, 36px boundary) keep normal gallery resistance intact", () => {
  assert.equal(PRESENTATION_MAX_VERTICAL_ELASTIC_PX, 32);
  assert.equal(PRESENTATION_BOUNDARY_MAX_RESISTANCE_PX, 36);
  assert.equal(BOUNDARY_MAX_RESISTANCE_PX, 76);

  const extremePresentation = computeElasticOffsets({
    dx: 400,
    dy: 400,
    currentIndex: 0,
    totalItems: 4,
    maxBoundaryResistance: PRESENTATION_BOUNDARY_MAX_RESISTANCE_PX,
    maxVerticalElastic: PRESENTATION_MAX_VERTICAL_ELASTIC_PX,
  });
  assert.ok(extremePresentation.x > 0 && extremePresentation.x < 36);
  assert.ok(extremePresentation.y > 0 && extremePresentation.y < 32);

  // Middle slide still preserves 1:1 horizontal tracking with reduced vertical elasticity
  const mid = computeElasticOffsets({
    dx: -100,
    dy: 80,
    currentIndex: 1,
    totalItems: 4,
    maxBoundaryResistance: PRESENTATION_BOUNDARY_MAX_RESISTANCE_PX,
    maxVerticalElastic: PRESENTATION_MAX_VERTICAL_ELASTIC_PX,
  });
  assert.equal(mid.x, -100);
  assert.ok(mid.y > 0 && mid.y < 32);

  // First slide dragged right: rubber-banded
  const startEdge = computeElasticOffsets({
    dx: 100,
    dy: 0,
    currentIndex: 0,
    totalItems: 4,
    maxBoundaryResistance: PRESENTATION_BOUNDARY_MAX_RESISTANCE_PX,
  });
  assert.ok(startEdge.x > 0 && startEdge.x < 36);

  // Last slide dragged left: rubber-banded
  const endEdge = computeElasticOffsets({
    dx: -100,
    dy: 0,
    currentIndex: 3,
    totalItems: 4,
    maxBoundaryResistance: PRESENTATION_BOUNDARY_MAX_RESISTANCE_PX,
  });
  assert.ok(endEdge.x < 0 && endEdge.x > -36);
});

runTest("Presentation orientation preference remains stable across resizes and avoids double rotation", () => {
  // Portrait physical + auto preference
  assert.deepEqual(
    resolvePresentationOrientation({
      viewportWidth: 390,
      viewportHeight: 844,
      preference: "auto",
    }),
    { isPhysicalLandscape: false, isEffectiveLandscape: false, isRotated90: false }
  );

  // Portrait physical + manual landscape preference => rotated 90deg + effective landscape
  assert.deepEqual(
    resolvePresentationOrientation({
      viewportWidth: 390,
      viewportHeight: 844,
      preference: "landscape",
    }),
    { isPhysicalLandscape: false, isEffectiveLandscape: true, isRotated90: true }
  );

  // Address bar resize in portrait keeps manual landscape intact
  assert.deepEqual(
    resolvePresentationOrientation({
      viewportWidth: 390,
      viewportHeight: 740,
      preference: "landscape",
    }),
    { isPhysicalLandscape: false, isEffectiveLandscape: true, isRotated90: true }
  );

  // Physical rotation into landscape while landscape preference is active drops CSS rotation without double-rotating
  assert.deepEqual(
    resolvePresentationOrientation({
      viewportWidth: 844,
      viewportHeight: 390,
      preference: "landscape",
    }),
    { isPhysicalLandscape: true, isEffectiveLandscape: true, isRotated90: false }
  );

  // Physical landscape + manual portrait toggle rotates into portrait cleanly
  assert.deepEqual(
    resolvePresentationOrientation({
      viewportWidth: 844,
      viewportHeight: 390,
      preference: "portrait",
    }),
    { isPhysicalLandscape: true, isEffectiveLandscape: false, isRotated90: true }
  );
});

runTest("90-degree clockwise rotation maps physical pointer deltas and center offsets accurately", () => {
  assert.deepEqual(mapDeltaForRotation(30, -15, false), { x: 30, y: -15 });
  // Rotated +90deg clockwise: physical down (+dy) = local right (+x), physical right (+dx) = local up (-y)
  assert.deepEqual(mapDeltaForRotation(25, 40, true), { x: 40, y: -25 });
  assert.deepEqual(mapPointForRotation(-10, 50, true), { x: 50, y: 10 });
});

runTest("Zoom state and pan clamping govern carousel availability properly", () => {
  assert.equal(canCarouselSwipe(1, false), true);
  assert.equal(canCarouselSwipe(1.5, false), false);
  assert.equal(canCarouselSwipe(1, true), false);

  assert.deepEqual(
    clampPanOffset({
      x: 120,
      y: -90,
      scale: 1,
      baseWidth: 300,
      baseHeight: 300,
      stageWidth: 400,
      stageHeight: 400,
    }),
    { x: 0, y: 0 }
  );

  // Scaled 2x => 600x600 on 400x400 stage => max pan is 100px per axis
  assert.deepEqual(
    clampPanOffset({
      x: 160,
      y: -140,
      scale: 2,
      baseWidth: 300,
      baseHeight: 300,
      stageWidth: 400,
      stageHeight: 400,
    }),
    { x: 100, y: -100 }
  );
});

console.log("All gallery gesture unit tests passed.");
