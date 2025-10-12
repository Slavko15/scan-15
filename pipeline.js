const DEBUG_VIEWS = [
  { key: "original", label: "Original" },
  { key: "grayscale", label: "Grayscale" },
  { key: "preprocessed", label: "Preprocessed" },
  { key: "blurred", label: "Blurred" },
  { key: "binary", label: "Binary / Threshold" },
  { key: "paperMask", label: "Paper Mask" },
  { key: "edges", label: "Edges" },
  { key: "finalMask", label: "Final Mask" },
  { key: "contours", label: "Contours" },
  { key: "largestContour", label: "Largest Contour" },
  { key: "quad", label: "Quad Warp" },
  { key: "enhanced", label: "Enhanced" }
];

const LUT_CACHE = new Map();

function now() {
  return (typeof performance !== "undefined" ? performance.now() : Date.now());
}

function timeStage(times, key, fn) {
  const t0 = now();
  const result = fn();
  times[key] = Math.round((now() - t0) * 10) / 10;
  return result;
}

function ensureOdd(value) {
  return value % 2 === 0 ? value + 1 : value;
}

function clamp(v, min, max) {
  return Math.min(Math.max(v, min), max);
}

function buildGammaLUT(gamma) {
  const key = gamma.toFixed(3);
  if (LUT_CACHE.has(key)) return LUT_CACHE.get(key);
  const lut = new Uint8Array(256);
  const inv = 1 / gamma;
  for (let i = 0; i < 256; i += 1) {
    lut[i] = clamp(Math.pow(i / 255, inv) * 255, 0, 255) | 0;
  }
  LUT_CACHE.set(key, lut);
  return lut;
}

function applyGamma(mat, gamma) {
  if (Math.abs(gamma - 1) < 0.001) return;
  const lut = buildGammaLUT(gamma);
  const lookUp = new cv.Mat(1, 256, cv.CV_8UC1);
  for (let i = 0; i < 256; i++) lookUp.data[i] = lut[i];
  cv.LUT(mat, lookUp, mat);
  lookUp.delete();
}

function applyPaperEnhancement(mat) {
  const gray = new cv.Mat();
  cv.cvtColor(mat, gray, cv.COLOR_RGBA2GRAY, 0);

  const grayFloat = new cv.Mat();
  gray.convertTo(grayFloat, cv.CV_32F);

  const background = new cv.Mat();
  const sigma = Math.max(Math.max(mat.cols, mat.rows) / 24, 3);
  cv.GaussianBlur(grayFloat, background, new cv.Size(0, 0), sigma, sigma, cv.BORDER_REPLICATE);

  const epsilon = new cv.Mat(background.rows, background.cols, background.type(), new cv.Scalar(1e-3));
  cv.add(background, epsilon, background);
  epsilon.delete();

  const normalizedFloat = new cv.Mat();
  cv.divide(grayFloat, background, normalizedFloat);
  cv.normalize(normalizedFloat, normalizedFloat, 0, 255, cv.NORM_MINMAX);

  const normalized = new cv.Mat();
  normalizedFloat.convertTo(normalized, cv.CV_8U);

  const smoothed = new cv.Mat();
  cv.bilateralFilter(normalized, smoothed, 5, 50, 50, cv.BORDER_DEFAULT);

  const denoised = new cv.Mat();
  cv.medianBlur(smoothed, denoised, 3);
  cv.equalizeHist(denoised, denoised);

  const claheApplied = new cv.Mat();
  let claheInstance = null;
  if (typeof cv.createCLAHE === "function") {
    claheInstance = cv.createCLAHE(2.0, new cv.Size(8, 8));
    claheInstance.apply(denoised, claheApplied);
  } else {
    denoised.copyTo(claheApplied);
  }

  const binary = new cv.Mat();
  cv.adaptiveThreshold(
    claheApplied,
    binary,
    255,
    cv.ADAPTIVE_THRESH_GAUSSIAN_C,
    cv.THRESH_BINARY,
    31,
    8
  );
  cv.bitwise_not(binary, binary);

  const refined = new cv.Mat();
  cv.medianBlur(binary, refined, 3);

  cv.cvtColor(refined, mat, cv.COLOR_GRAY2RGBA, 0);

  if (claheInstance) claheInstance.delete();

  gray.delete();
  grayFloat.delete();
  background.delete();
  normalizedFloat.delete();
  normalized.delete();
  smoothed.delete();
  denoised.delete();
  claheApplied.delete();
  binary.delete();
  refined.delete();
}

function drawContoursToMat(mat, contours, color) {
  if (!contours?.length) return;
  const rgba = new cv.Mat(mat.rows, mat.cols, cv.CV_8UC4, new cv.Scalar(0, 0, 0, 255));
  cv.cvtColor(mat, rgba, cv.COLOR_GRAY2RGBA, 0);
  contours.forEach((cnt) => cv.drawContours(rgba, [cnt], -1, color, 2, cv.LINE_AA));
  cv.cvtColor(rgba, mat, cv.COLOR_RGBA2GRAY, 0);
  rgba.delete();
}

function sortPointsClockwise(pts) {
  const centroid = pts.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 });
  centroid.x /= pts.length;
  centroid.y /= pts.length;
  return pts
    .map((p) => ({
      point: p,
      angle: Math.atan2(p.y - centroid.y, p.x - centroid.x)
    }))
    .sort((a, b) => a.angle - b.angle)
    .map((entry) => entry.point);
}

function getPerspectiveSize(settings, quad) {
  const width = settings.quad.width;
  const height = settings.quad.height;
  if (!settings.quad.autoScaleA4 || !quad) {
    return { width, height };
  }
  const dstRatio = width / height;
  const contourRatio = (() => {
    const p0 = quad[0];
    const p1 = quad[1];
    const p2 = quad[2];
    const p3 = quad[3];
    const top = Math.hypot(p0.x - p1.x, p0.y - p1.y);
    const right = Math.hypot(p1.x - p2.x, p1.y - p2.y);
    const bottom = Math.hypot(p2.x - p3.x, p2.y - p3.y);
    const left = Math.hypot(p3.x - p0.x, p3.y - p0.y);
    const avgW = (top + bottom) / 2;
    const avgH = (left + right) / 2;
    return avgW / (avgH || 1);
  })();
  const ratio = (dstRatio + contourRatio) / 2;
  return {
    width,
    height: Math.round(width / ratio)
  };
}

function computePerspectiveScore(contour) {
  if (!contour) return 0;
  const rect = cv.minAreaRect(contour);
  const size = rect.size;
  const longSide = Math.max(size.height, size.width);
  const shortSide = Math.min(size.height, size.width);
  if (longSide === 0) return 0;
  const ratio = shortSide / longSide;
  return clamp(ratio, 0, 1);
}

function buildTitle(reasons) {
  return reasons.filter(Boolean).join("\n");
}

export class DocumentPipeline {
  constructor() {
    this.offscreen = document.createElement("canvas");
    this.ctx = this.offscreen.getContext("2d", { willReadFrequently: true });
    this.prevSize = { width: 0, height: 0 };
  }

  ensureSize(width, height) {
    if (this.prevSize.width === width && this.prevSize.height === height) return;
    this.offscreen.width = width;
    this.offscreen.height = height;
    this.prevSize = { width, height };
  }

  process(video, settings) {
    if (!video?.videoWidth || !video?.videoHeight || !cv?.Mat) {
      return null;
    }

    const times = {};
    const stageMats = {};
    const overlays = { contours: [], candidates: [], best: null };
    const diag = { rejections: [] };

    this.ensureSize(video.videoWidth, video.videoHeight);
    this.ctx.drawImage(video, 0, 0, this.offscreen.width, this.offscreen.height);

    const src = timeStage(times, "capture", () => cv.imread(this.offscreen));
    stageMats.original = src.clone();

    // Brightness / contrast / gamma adjustments
    timeStage(times, "preprocess", () => {
      const { brightness, contrast, gamma } = settings.preprocess;
      if (Math.abs(contrast - 1) > 0.001 || Math.abs(brightness) > 0.01) {
        src.convertTo(src, -1, contrast, brightness);
      }
      if (Math.abs(gamma - 1) > 0.001) {
        applyGamma(src, gamma);
      }
    });

    const gray = timeStage(times, "grayscale", () => {
      const mat = new cv.Mat();
      if (settings.preprocess.gray === "average") {
        const rgba = src.clone();
        const channels = new cv.MatVector();
        cv.split(rgba, channels);
        const r = channels.get(0);
        const g = channels.get(1);
        const b = channels.get(2);
        const tmp = new cv.Mat();
        cv.addWeighted(r, 1 / 3, g, 1 / 3, 0, tmp);
        cv.addWeighted(tmp, 1, b, 1 / 3, 0, mat);
        tmp.delete();
        r.delete();
        g.delete();
        b.delete();
        channels.delete();
        rgba.delete();
      } else {
        cv.cvtColor(src, mat, cv.COLOR_RGBA2GRAY, 0);
      }
      return mat;
    });
    stageMats.grayscale = gray.clone();

    const preprocessed = gray.clone();

    timeStage(times, "blur", () => {
      const { blurType, kernelSize, denoise } = settings.preprocess;
      const k = ensureOdd(kernelSize);
      if (blurType === "gaussian" && k > 1) {
        cv.GaussianBlur(preprocessed, preprocessed, new cv.Size(k, k), 0, 0, cv.BORDER_DEFAULT);
      } else if (blurType === "median" && k > 1) {
        cv.medianBlur(preprocessed, preprocessed, k);
      } else if (blurType === "bilateral" && k > 1) {
        cv.cvtColor(src, preprocessed, cv.COLOR_RGBA2GRAY, 0);
        cv.bilateralFilter(preprocessed, preprocessed, k, denoise, denoise / 2);
      }
    });

    if (settings.preprocess.morphology !== "none" && settings.preprocess.morphKernel > 1 && settings.preprocess.morphIterations > 0) {
      timeStage(times, "morph", () => {
        const morphType = settings.preprocess.morphology === "open" ? cv.MORPH_OPEN : cv.MORPH_CLOSE;
        const k = ensureOdd(settings.preprocess.morphKernel);
        const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(k, k));
        cv.morphologyEx(preprocessed, preprocessed, morphType, kernel, new cv.Point(-1, -1), settings.preprocess.morphIterations);
        kernel.delete();
      });
    }

    stageMats.preprocessed = preprocessed.clone();

    const blurred = preprocessed.clone();
    stageMats.blurred = blurred.clone();

    const binary = timeStage(times, "threshold", () => {
      const mat = new cv.Mat();
      const { mode, adaptiveBlock, adaptiveC, manualThreshold, invert } = settings.threshold;
      const inv = invert ? cv.THRESH_BINARY_INV : cv.THRESH_BINARY;
      if (mode === "otsu") {
        cv.threshold(blurred, mat, 0, 255, inv | cv.THRESH_OTSU);
      } else if (mode === "adaptiveMean" || mode === "adaptiveGaussian") {
        const adaptiveMethod = mode === "adaptiveMean" ? cv.ADAPTIVE_THRESH_MEAN_C : cv.ADAPTIVE_THRESH_GAUSSIAN_C;
        cv.adaptiveThreshold(blurred, mat, 255, adaptiveMethod, inv, ensureOdd(adaptiveBlock), adaptiveC);
      } else {
        cv.threshold(blurred, mat, manualThreshold, 255, inv);
      }
      return mat;
    });
    stageMats.binary = binary.clone();

    const edges = timeStage(times, "edges", () => {
      const mat = new cv.Mat();
      const { cannyLow, cannyHigh, aperture, dilateKernel, dilateIterations } = settings.edges;
      cv.Canny(binary, mat, cannyLow, cannyHigh, aperture, true);
      if (dilateKernel > 1) {
        const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(dilateKernel, dilateKernel));
        const iterations = Math.max(dilateIterations, 1);
        cv.dilate(mat, mat, kernel, new cv.Point(-1, -1), iterations);
        kernel.delete();
      }
      return mat;
    });
    stageMats.edges = edges.clone();

    const paperMask = timeStage(times, "paperMask", () => {
      const normalized = new cv.Mat();
      let claheInstance = null;
      if (typeof cv.createCLAHE === "function") {
        claheInstance = cv.createCLAHE(2.0, new cv.Size(8, 8));
        claheInstance.apply(gray, normalized);
      } else {
        cv.equalizeHist(gray, normalized);
      }
      const blurredMask = new cv.Mat();
      cv.GaussianBlur(normalized, blurredMask, new cv.Size(5, 5), 0, 0, cv.BORDER_REPLICATE);

      const mask = new cv.Mat();
      const blockSize = ensureOdd(clamp(settings.threshold.adaptiveBlock ?? 31, 25, 41));
      const cValue = clamp(settings.threshold.adaptiveC ?? 8, 5, 12);
      cv.adaptiveThreshold(
        blurredMask,
        mask,
        255,
        cv.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv.THRESH_BINARY_INV,
        blockSize,
        cValue
      );

      const openKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
      cv.morphologyEx(mask, mask, cv.MORPH_OPEN, openKernel);
      openKernel.delete();

      const closeKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
      cv.morphologyEx(mask, mask, cv.MORPH_CLOSE, closeKernel);
      closeKernel.delete();

      if (claheInstance) claheInstance.delete();
      normalized.delete();
      blurredMask.delete();
      return mask;
    });
    stageMats.paperMask = paperMask.clone();

    const finalMask = timeStage(times, "finalMask", () => {
      const combined = new cv.Mat();
      cv.bitwise_or(edges, paperMask, combined);
      return combined;
    });
    stageMats.finalMask = finalMask.clone();

    let bestCandidate = null;
    const contourOut = new cv.Mat.zeros(finalMask.rows, finalMask.cols, cv.CV_8UC1);
    const largestOut = new cv.Mat.zeros(finalMask.rows, finalMask.cols, cv.CV_8UC1);

    timeStage(times, "contours", () => {
      const contours = new cv.MatVector();
      const hierarchy = new cv.Mat();
      const retrieval = settings.contours.retrieval === "external" ? cv.RETR_EXTERNAL : cv.RETR_LIST;
      cv.findContours(finalMask, contours, hierarchy, retrieval, cv.CHAIN_APPROX_SIMPLE);
      const frameArea = finalMask.rows * finalMask.cols;
      let largestArea = 0;

      const requireQuad = settings.contours.onlyQuads !== false;
      const minAreaRatio = clamp(settings.contours.minArea ?? 0.12, 0.01, 0.9);
      const maxAreaRatio = clamp(settings.contours.maxArea ?? 0.95, minAreaRatio, 0.99);
      const epsilonPercent = typeof settings.contours.epsilon === "number" ? settings.contours.epsilon / 100 : 0.02;
      const epsilonRatio = clamp(settings.contours.epsilonRatio ?? epsilonPercent || 0.02, 0.015, 0.025);

      for (let i = 0; i < contours.size(); i += 1) {
        const contour = contours.get(i);
        try {
          if (settings.overlays.showContours) {
            const contourPoints = [];
            for (let r = 0; r < contour.rows; r += 1) {
              const ptr = contour.intPtr(r, 0);
              contourPoints.push({ x: ptr[0], y: ptr[1] });
            }
            overlays.contours.push(contourPoints);
          }

          const area = cv.contourArea(contour);
          const areaRatio = area / frameArea;
          if (areaRatio < minAreaRatio || areaRatio > maxAreaRatio) {
            diag.rejections.push({ reason: "area", value: areaRatio.toFixed(3) });
            continue;
          }

          const perimeter = cv.arcLength(contour, true);
          const epsilon = perimeter * epsilonRatio;
          const approx = new cv.Mat();
          cv.approxPolyDP(contour, approx, epsilon, true);
          const approxPointCount = approx.rows;

          const approxPoints = [];
          if (approxPointCount === 4) {
            for (let r = 0; r < 4; r += 1) {
              const x = approx.intPtr(r, 0)[0];
              const y = approx.intPtr(r, 0)[1];
              approxPoints.push({ x, y });
            }
          } else if (!requireQuad) {
            const rotatedRect = cv.minAreaRect(contour);
            const box = cv.Mat.zeros(4, 1, cv.CV_32FC2);
            cv.boxPoints(rotatedRect, box);
            for (let r = 0; r < 4; r += 1) {
              const ptr = box.floatPtr(r, 0);
              approxPoints.push({ x: ptr[0], y: ptr[1] });
            }
            box.delete();
          } else {
            diag.rejections.push({ reason: "sides", value: approxPointCount });
            approx.delete();
            continue;
          }

          const hull = new cv.Mat();
          cv.convexHull(approx, hull, true, true);
          const isConvex = hull.rows === approx.rows;
          hull.delete();
          if (settings.contours.requireConvex && !isConvex) {
            diag.rejections.push({ reason: "convex" });
            approx.delete();
            continue;
          }

          const rect = cv.boundingRect(approx);
          const rectArea = rect.width * rect.height;
          const rectangularity = rectArea ? area / rectArea : 0;
          if (rectangularity < settings.contours.rectangularity) {
            diag.rejections.push({ reason: "rect", value: rectangularity.toFixed(2) });
            approx.delete();
            continue;
          }

          const ratio = rect.height && rect.width ? rect.width / rect.height : 1;
          if (ratio < 0.6 || ratio > 1.8) {
            diag.rejections.push({ reason: "ratio", value: ratio.toFixed(2) });
            approx.delete();
            continue;
          }

          const perspectiveScore = computePerspectiveScore(approx);
          approx.delete();

          const normalizedPoints = sortPointsClockwise(approxPoints);

          const candidate = {
            area,
            areaRatio,
            perimeter,
            rectangularity,
            perspectiveScore,
            isConvex,
            points: normalizedPoints
          };

          const info = {
            area: areaRatio,
            rectangularity,
            perspective: perspectiveScore,
            convex: isConvex
          };
          overlays.candidates.push({
            points: normalizedPoints,
            info,
            title: buildTitle([
              `area: ${(areaRatio * 100).toFixed(1)}%`,
              `rect: ${rectangularity.toFixed(2)}`,
              `perspective: ${perspectiveScore.toFixed(2)}`,
              isConvex ? null : "not convex"
            ])
          });

          if (area > largestArea) {
            largestArea = area;
            cv.drawContours(largestOut, contours, i, new cv.Scalar(255), cv.FILLED);
          }

          const scoreArea = areaRatio;
          const score = settings.contours.choose === "largest"
            ? scoreArea
            : scoreArea * (1 - settings.contours.perspectiveWeight) + perspectiveScore * settings.contours.perspectiveWeight;

          if (!bestCandidate || score > bestCandidate.score) {
            bestCandidate = { score, ...candidate };
          }
        } finally {
          contour.delete();
        }
      }

      cv.drawContours(contourOut, contours, -1, new cv.Scalar(255), 1, cv.LINE_AA);
      contours.delete();
      hierarchy.delete();
    });

    stageMats.contours = contourOut.clone();
    stageMats.largestContour = largestOut.clone();
    contourOut.delete();
    largestOut.delete();

    if (bestCandidate) {
      const orderedPoints = settings.quad.sort === "clockwise" ? sortPointsClockwise(bestCandidate.points) : bestCandidate.points;
      overlays.best = orderedPoints;
    }

    const quad = bestCandidate ? overlays.best : null;

    let warped = null;
    if (quad) {
      warped = timeStage(times, "warp", () => {
        const size = getPerspectiveSize(settings, quad);
        const dst = cv.matFromArray(4, 1, cv.CV_32FC2, [
          0, 0,
          size.width, 0,
          size.width, size.height,
          0, size.height
        ]);
        const srcPts = cv.matFromArray(4, 1, cv.CV_32FC2, quad.flatMap((pt) => [pt.x, pt.y]));
        const transform = cv.getPerspectiveTransform(srcPts, dst);
        const result = new cv.Mat();
        const borderMode = settings.quad.border === "replicate" ? cv.BORDER_REPLICATE : cv.BORDER_CONSTANT;
        cv.warpPerspective(stageMats.original, result, transform, new cv.Size(size.width, size.height), cv.INTER_LINEAR, borderMode, new cv.Scalar());
        srcPts.delete();
        dst.delete();
        transform.delete();
        return result;
      });
      stageMats.quad = warped.clone();
    }

    let enhanced = null;
    if (warped) {
      enhanced = timeStage(times, "enhance", () => this.enhanceWarp(warped, settings));
      stageMats.enhanced = enhanced.clone();
    }

    src.delete();
    gray.delete();
    preprocessed.delete();
    blurred.delete();
    binary.delete();
    edges.delete();
    paperMask.delete();
    finalMask.delete();
    if (warped) warped.delete();
    if (enhanced) enhanced.delete();

    return {
      stageMats,
      overlays,
      times,
      quad,
      diag
    };
  }

  enhanceWarp(warped, settings) {
    const mat = warped.clone();
    const {
      sharpen,
      contrastStretch,
      unsharpRadius,
      unsharpAmount,
      unsharpThreshold,
      clahe,
      paperEnhance
    } = settings.post;

    if (paperEnhance !== false) {
      applyPaperEnhancement(mat);
    }

    if (contrastStretch > 0) {
      const channels = new cv.MatVector();
      cv.split(mat, channels);
      for (let i = 0; i < channels.size(); i += 1) {
        const c = channels.get(i);
        const hist = new cv.Mat();
        const histSize = [256];
        const ranges = [0, 256];
        cv.calcHist([c], [0], new cv.Mat(), hist, histSize, ranges);
        const total = mat.rows * mat.cols;
        const clipCount = Math.round((contrastStretch / 100) * total);
        let low = 0;
        let acc = 0;
        while (low < 256 && acc < clipCount) {
          acc += hist.data32F[low];
          low += 1;
        }
        let high = 255;
        acc = 0;
        while (high >= 0 && acc < clipCount) {
          acc += hist.data32F[high];
          high -= 1;
        }
        const alpha = 255 / Math.max(high - low, 1);
        const beta = -low * alpha;
        c.convertTo(c, -1, alpha, beta);
        hist.delete();
      }
      cv.merge(channels, mat);
      channels.delete();
    }

    if (sharpen > 0) {
      const blurred = new cv.Mat();
      cv.GaussianBlur(mat, blurred, new cv.Size(0, 0), 1.5);
      cv.addWeighted(mat, 1 + sharpen, blurred, -sharpen, 0, mat);
      blurred.delete();
    }

    if (unsharpAmount > 0 && unsharpRadius > 0) {
      const radius = Math.max(1, Math.round(unsharpRadius));
      const blur = new cv.Mat();
      cv.GaussianBlur(mat, blur, new cv.Size(radius * 2 + 1, radius * 2 + 1), 0);
      const mask = new cv.Mat();
      cv.absdiff(mat, blur, mask);
      if (unsharpThreshold > 0) {
        const thresholdMat = new cv.Mat();
        cv.threshold(mask, thresholdMat, unsharpThreshold, 255, cv.THRESH_BINARY);
        cv.add(mat, cv.Mat.zeros(mat.rows, mat.cols, mat.type()), mat, thresholdMat);
        thresholdMat.delete();
      }
      cv.addWeighted(mat, 1 + unsharpAmount, blur, -unsharpAmount, 0, mat);
      blur.delete();
      mask.delete();
    }

    if (settings.post.useClahe && typeof cv.createCLAHE === "function") {
      const claheInstance = cv.createCLAHE(clahe.clipLimit, new cv.Size(clahe.tileSize, clahe.tileSize));
      const lab = new cv.Mat();
      cv.cvtColor(mat, lab, cv.COLOR_RGBA2Lab, 0);
      const labChannels = new cv.MatVector();
      cv.split(lab, labChannels);
      const L = labChannels.get(0);
      claheInstance.apply(L, L);
      labChannels.set(0, L);
      cv.merge(labChannels, lab);
      cv.cvtColor(lab, mat, cv.COLOR_Lab2RGBA, 0);
      lab.delete();
      labChannels.delete();
      claheInstance.delete();
    }

    return mat;
  }
}

export { DEBUG_VIEWS };
