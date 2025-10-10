/**
 * Black & White Output Module
 * Priority: P1 - Quick win for scanner-like output
 * 
 * Provides multiple binarization methods optimized for document scanning:
 * - Otsu: Fast global threshold (uniform lighting)
 * - Sauvola: Adaptive local threshold (varying lighting, best for receipts)
 * - Adaptive: OpenCV's adaptive threshold
 * - Hybrid: Combines multiple methods for robustness
 */

export const BinarizationMethod = {
  OTSU: 'otsu',
  SAUVOLA: 'sauvola',
  ADAPTIVE: 'adaptive',
  HYBRID: 'hybrid'
};

/**
 * Main binarization function
 * @param {cv.Mat} srcRGB - Input RGB image
 * @param {string} method - Binarization method
 * @returns {cv.Mat} Binary RGB image
 */
export function binarizeDocument(srcRGB, method = BinarizationMethod.SAUVOLA) {
  const gray = new cv.Mat();
  cv.cvtColor(srcRGB, gray, cv.COLOR_RGB2GRAY);
  
  let binary;
  
  switch (method) {
    case BinarizationMethod.OTSU:
      binary = binarizeOtsu(gray);
      break;
      
    case BinarizationMethod.SAUVOLA:
      binary = binarizeSauvola(gray);
      break;
      
    case BinarizationMethod.ADAPTIVE:
      binary = binarizeAdaptive(gray);
      break;
      
    case BinarizationMethod.HYBRID:
      binary = binarizeHybrid(gray);
      break;
      
    default:
      throw new Error(`Unknown binarization method: ${method}`);
  }
  
  // Clean up noise
  const cleaned = cleanBinaryNoise(binary);
  binary.delete();
  
  // Enhance contrast
  const enhanced = enhanceBinaryContrast(cleaned);
  cleaned.delete();
  
  // Convert back to RGB for consistency
  const binaryRGB = new cv.Mat();
  cv.cvtColor(enhanced, binaryRGB, cv.COLOR_GRAY2RGB);
  
  gray.delete();
  enhanced.delete();
  
  return binaryRGB;
}

/**
 * Otsu's method - Fast global threshold
 * Best for: Uniform lighting, high contrast documents
 */
function binarizeOtsu(gray) {
  const binary = new cv.Mat();
  cv.threshold(gray, binary, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
  return binary;
}

/**
 * Sauvola's method - Local adaptive threshold
 * Best for: Varying lighting, shadows, thermal receipts
 * 
 * Paper: "Adaptive document image binarization" (2000)
 * Formula: T(x,y) = m(x,y) * [1 + k * (s(x,y)/R - 1)]
 * where m = local mean, s = local std dev, R = max std dev (128)
 */
function binarizeSauvola(gray, windowSize = 25, k = 0.2, R = 128) {
  const rows = gray.rows;
  const cols = gray.cols;
  const output = new cv.Mat(rows, cols, cv.CV_8UC1);
  
  // Compute integral images for fast local statistics
  const integral = new cv.Mat();
  const integralSq = new cv.Mat();
  cv.integral2(gray, integral, integralSq, cv.CV_64F, cv.CV_64F);
  
  const halfWindow = Math.floor(windowSize / 2);
  
  // Process each pixel
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      // Define local window
      const x1 = Math.max(0, x - halfWindow);
      const y1 = Math.max(0, y - halfWindow);
      const x2 = Math.min(cols - 1, x + halfWindow);
      const y2 = Math.min(rows - 1, y + halfWindow);
      
      const area = (x2 - x1 + 1) * (y2 - y1 + 1);
      
      // Compute local mean and std dev using integral images
      const sum = getIntegralValue(integral, x1, y1, x2, y2);
      const sqSum = getIntegralValue(integralSq, x1, y1, x2, y2);
      
      const mean = sum / area;
      const variance = (sqSum / area) - (mean * mean);
      const stdDev = Math.sqrt(Math.max(variance, 0));
      
      // Sauvola threshold
      const threshold = mean * (1 + k * ((stdDev / R) - 1));
      
      // Apply threshold
      const pixel = gray.ucharAt(y, x);
      output.ucharPtr(y, x)[0] = pixel >= threshold ? 255 : 0;
    }
  }
  
  integral.delete();
  integralSq.delete();
  
  return output;
}

/**
 * OpenCV adaptive threshold
 * Best for: General documents, moderate lighting variation
 */
function binarizeAdaptive(gray, blockSize = 15, C = 10) {
  const binary = new cv.Mat();
  cv.adaptiveThreshold(
    gray,
    binary,
    255,
    cv.ADAPTIVE_THRESH_GAUSSIAN_C,
    cv.THRESH_BINARY,
    blockSize,
    C
  );
  return binary;
}

/**
 * Hybrid method - Combines multiple approaches
 * Best for: Unknown lighting conditions, maximum robustness
 * 
 * Strategy:
 * 1. Compute Sauvola and Otsu independently
 * 2. Analyze local contrast to decide which to use per region
 * 3. Blend results with confidence weighting
 */
function binarizeHybrid(gray) {
  const sauvola = binarizeSauvola(gray);
  const otsu = binarizeOtsu(gray);
  const output = new cv.Mat(gray.rows, gray.cols, cv.CV_8UC1);
  
  // Compute local contrast map
  const contrast = computeLocalContrast(gray, 31);
  
  // Blend based on contrast
  for (let y = 0; y < gray.rows; y++) {
    for (let x = 0; x < gray.cols; x++) {
      const c = contrast.floatAt(y, x);
      
      if (c > 0.3) {
        // High contrast: prefer Otsu (faster, cleaner)
        output.ucharPtr(y, x)[0] = otsu.ucharAt(y, x);
      } else {
        // Low contrast: prefer Sauvola (more adaptive)
        output.ucharPtr(y, x)[0] = sauvola.ucharAt(y, x);
      }
    }
  }
  
  sauvola.delete();
  otsu.delete();
  contrast.delete();
  
  return output;
}

/**
 * Clean binary noise using morphological operations
 */
function cleanBinaryNoise(binary) {
  const cleaned = new cv.Mat();
  
  // Remove small noise (opening)
  const kernel1 = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(2, 2));
  cv.morphologyEx(binary, cleaned, cv.MORPH_OPEN, kernel1);
  kernel1.delete();
  
  // Fill small holes (closing)
  const kernel2 = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
  cv.morphologyEx(cleaned, cleaned, cv.MORPH_CLOSE, kernel2);
  kernel2.delete();
  
  return cleaned;
}

/**
 * Enhance binary contrast (make blacks blacker, whites whiter)
 */
function enhanceBinaryContrast(binary) {
  const enhanced = new cv.Mat();
  
  // Compute histogram
  const hist = computeHistogram(binary);
  
  // Find 5th and 95th percentiles
  const low = findPercentile(hist, 0.05);
  const high = findPercentile(hist, 0.95);
  
  // Contrast stretch
  const alpha = 255 / Math.max(high - low, 1);
  const beta = -low * alpha;
  
  cv.convertScaleAbs(binary, enhanced, alpha, beta);
  
  return enhanced;
}

/**
 * Compute local contrast map
 */
function computeLocalContrast(gray, windowSize) {
  const rows = gray.rows;
  const cols = gray.cols;
  const contrast = new cv.Mat(rows, cols, cv.CV_32F);
  
  const halfWindow = Math.floor(windowSize / 2);
  
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const x1 = Math.max(0, x - halfWindow);
      const y1 = Math.max(0, y - halfWindow);
      const x2 = Math.min(cols - 1, x + halfWindow);
      const y2 = Math.min(rows - 1, y + halfWindow);
      
      // Find min/max in window
      let minVal = 255;
      let maxVal = 0;
      
      for (let wy = y1; wy <= y2; wy++) {
        for (let wx = x1; wx <= x2; wx++) {
          const val = gray.ucharAt(wy, wx);
          minVal = Math.min(minVal, val);
          maxVal = Math.max(maxVal, val);
        }
      }
      
      // Contrast = (max - min) / (max + min)
      const c = (maxVal - minVal) / Math.max(maxVal + minVal, 1);
      contrast.floatPtr(y, x)[0] = c;
    }
  }
  
  return contrast;
}

/**
 * Utility: Get value from integral image
 */
function getIntegralValue(integral, x1, y1, x2, y2) {
  const A = (x1 > 0 && y1 > 0) ? integral.doubleAt(y1 - 1, x1 - 1) : 0;
  const B = (y1 > 0) ? integral.doubleAt(y1 - 1, x2) : 0;
  const C = (x1 > 0) ? integral.doubleAt(y2, x1 - 1) : 0;
  const D = integral.doubleAt(y2, x2);
  
  return D - B - C + A;
}

/**
 * Utility: Compute histogram
 */
function computeHistogram(gray) {
  const hist = new Uint32Array(256);
  const data = gray.data;
  
  for (let i = 0; i < data.length; i++) {
    hist[data[i]]++;
  }
  
  return hist;
}

/**
 * Utility: Find percentile in histogram
 */
function findPercentile(hist, percentile) {
  const total = hist.reduce((a, b) => a + b, 0);
  const threshold = total * percentile;
  
  let accum = 0;
  for (let i = 0; i < 256; i++) {
    accum += hist[i];
    if (accum >= threshold) {
      return i;
    }
  }
  
  return 255;
}

/**
 * Auto-detect best binarization method based on image characteristics
 */
export function detectBestMethod(gray) {
  // Compute global statistics
  const mean = computeMean(gray);
  const stdDev = computeStdDev(gray, mean);
  const contrast = computeGlobalContrast(gray);
  
  // Decision logic
  if (contrast > 0.4 && stdDev < 50) {
    // High contrast, low variance: Otsu is sufficient
    return BinarizationMethod.OTSU;
  } else if (stdDev > 80) {
    // High variance: likely uneven lighting, use Sauvola
    return BinarizationMethod.SAUVOLA;
  } else {
    // Moderate conditions: use hybrid for safety
    return BinarizationMethod.HYBRID;
  }
}

function computeMean(gray) {
  const mean = cv.mean(gray);
  return mean[0];
}

function computeStdDev(gray, mean) {
  const meanMat = new cv.Mat(gray.rows, gray.cols, gray.type(), new cv.Scalar(mean));
  const diff = new cv.Mat();
  const diffSq = new cv.Mat();
  
  cv.subtract(gray, meanMat, diff);
  cv.multiply(diff, diff, diffSq);
  
  const variance = cv.mean(diffSq)[0];
  const stdDev = Math.sqrt(variance);
  
  meanMat.delete();
  diff.delete();
  diffSq.delete();
  
  return stdDev;
}

function computeGlobalContrast(gray) {
  const minMax = cv.minMaxLoc(gray);
  return (minMax.maxVal - minMax.minVal) / 255;
}
