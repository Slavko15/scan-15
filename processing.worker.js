const OPENCV_BASES = [
  { base: '/opencv-simd/', script: 'opencv-simd-mt.js' },
  { base: '/opencv-simd/', script: 'opencv-simd.js' },
  { base: 'https://docs.opencv.org/4.5.2/', script: 'opencv.js' },
  { base: 'https://cdn.jsdelivr.net/npm/opencv.js@1.2.1/dist/', script: 'opencv.js' },
  { base: 'https://cdn.jsdelivr.net/npm/@techstark/opencv-js@1.2.5/dist/', script: 'opencv.js' },
  { base: 'https://unpkg.com/opencv.js@1.2.1/dist/', script: 'opencv.js' },
];

function shouldSkipVariant(base) {
  // Never skip CDN variants (they start with http/https)
  if (!base || base[0] !== '/') return false;
  
  // Always try cross-origin isolated environments
  if (self.crossOriginIsolated) return false;

  // For local paths, be more permissive in trying them
  try {
    const location = self.location;
    // If we can't determine location, try the variant anyway (more permissive)
    if (!location || !location.hostname) return false;

    const hostname = location.hostname;
    const isLocalDev = hostname === 'localhost' ||
                       hostname === '127.0.0.1' ||
                       hostname.startsWith('192.168.') ||
                       hostname.startsWith('10.') ||
                       hostname.endsWith('.local');

    // Skip local paths only in clearly remote environments
    // But be more permissive - try them unless we're clearly on a remote domain
    if (isLocalDev) return false; // Always try in local dev
    
    // For remote environments, skip local paths (they won't exist)
    return true;
  } catch (err) {
    console.warn('failed to evaluate worker location', err);
    // On error, try the variant (more permissive)
    return false;
  }
}

async function loadClassicScript(url, retries = 3, delay = 1000) {
  let lastError;
  
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      if (typeof importScripts === 'function') {
        try {
          importScripts(url);
          return;
        } catch (err) {
          console.warn(`importScripts failed for ${url} (attempt ${attempt + 1}/${retries}), falling back to fetch`, err);
          lastError = err;
        }
      }
      
      const response = await fetch(url, {
        mode: 'cors',
        cache: 'default',
      });
      
      if (!response.ok) {
        throw new Error(`Failed to fetch ${url}: ${response.status} ${response.statusText}`);
      }
      
      const source = await response.text();
      const loader = new Function('Module', 'self', `${source}\n//# sourceURL=${url}`);
      loader(self.Module || {}, self);
      return; // Success!
    } catch (err) {
      lastError = err;
      console.warn(`Load attempt ${attempt + 1}/${retries} failed for ${url}:`, err?.message || err);
      
      if (attempt < retries - 1) {
        // Wait before retrying (exponential backoff)
        await new Promise(resolve => setTimeout(resolve, delay * Math.pow(2, attempt)));
      }
    }
  }
  
  throw lastError || new Error(`Failed to load ${url} after ${retries} attempts`);
}

const state = {
  cvReady: null,
  frameCanvas: null,
  frameCtx: null,
  cache: {
    white: null,
    outRGBA: null,
  },
};

self.addEventListener('message', async (event) => {
  const { type, bitmap, quad, previewSize, options } = event.data || {};
  if (type === 'process') {
    try {
      await ensureCV();
      const { imageBitmap, width, height, meta } = await processCapture(bitmap, quad, previewSize, options);
      self.postMessage({ type: 'processed', data: { imageBitmap, width, height, meta } }, [imageBitmap]);
    } catch (error) {
      console.error('processing worker error', error);
      self.postMessage({ type: 'error', data: { error: error?.message || error } });
    }
  }
});

function ensureCV() {
  if (state.cvReady) return state.cvReady;
  state.cvReady = (async () => {
    const errors = [];
    
    for (let i = 0; i < OPENCV_BASES.length; i++) {
      const variant = OPENCV_BASES[i];
      const variantLabel = `${variant.base}${variant.script}`;
      
      try {
        if (shouldSkipVariant(variant.base)) {
          console.log(`[Processing] Skipping variant ${i + 1}/${OPENCV_BASES.length}: ${variantLabel} (environment check)`);
          continue;
        }
        
        console.log(`[Processing] Trying variant ${i + 1}/${OPENCV_BASES.length}: ${variantLabel}`);
        
        await new Promise((resolve, reject) => {
          // Check if OpenCV is already loaded
          if (self.cv && cv.getBuildInformation) {
            console.log('[Processing] OpenCV already loaded');
            resolve();
            return;
          }
          
          // Set up Module configuration
          self.Module = {
            locateFile: (path) => `${variant.base}${path}`,
            onRuntimeInitialized() { 
              console.log(`[Processing] OpenCV initialized successfully from ${variantLabel}`);
              resolve(); 
            },
          };
          
          // Load the script with retries
          loadClassicScript(`${variant.base}${variant.script}`, 2, 500).catch(reject);
        });
        
        // Success!
        console.log(`[Processing] OpenCV loaded successfully from variant ${i + 1}/${OPENCV_BASES.length}`);
        return;
      } catch (err) {
        const errorMsg = err?.message || String(err);
        errors.push({ variant: variantLabel, error: errorMsg });
        
        // Clean up failed module
        try {
          delete self.Module;
          delete self.cv;
        } catch (cleanupErr) {
          console.warn('[Processing] failed to reset Module after opencv load failure', cleanupErr);
        }
        
        console.error(`[Processing] Variant ${i + 1}/${OPENCV_BASES.length} failed: ${variantLabel}`, errorMsg);
      }
    }
    
    // All variants failed - provide detailed error
    console.error('[Processing] All OpenCV variants failed:', errors);
    const errorDetails = errors.map((e, i) => `\n  ${i + 1}. ${e.variant}: ${e.error}`).join('');
    throw new Error(`Failed to load OpenCV in processing worker. Attempted ${errors.length} variant(s):${errorDetails}`);
  })();
  return state.cvReady;
}

async function processCapture(bitmap, quad, previewSize, options) {
  const width = bitmap.width;
  const height = bitmap.height;
  if (!state.frameCanvas || state.frameCanvas.width !== width || state.frameCanvas.height !== height) {
    state.frameCanvas = new OffscreenCanvas(width, height);
    state.frameCtx = state.frameCanvas.getContext('2d');
  }
  state.frameCtx.drawImage(bitmap, 0, 0, width, height);
  const imageData = state.frameCtx.getImageData(0, 0, width, height);
  bitmap.close();

  const src = cv.matFromImageData(imageData);
  const srcRGB = new cv.Mat();
  cv.cvtColor(src, srcRGB, cv.COLOR_RGBA2RGB);

  const scaleX = width / previewSize.width;
  const scaleY = height / previewSize.height;
  const quadHi = quad.map((p) => ({ x: p.x * scaleX, y: p.y * scaleY }));

  const { targetW, targetH } = computeTargetSize(quadHi, options);

  const srcPts = cv.matFromArray(4, 1, cv.CV_32FC2, new Float32Array([
    quadHi[0].x, quadHi[0].y,
    quadHi[1].x, quadHi[1].y,
    quadHi[2].x, quadHi[2].y,
    quadHi[3].x, quadHi[3].y,
  ]));
  const dstPts = cv.matFromArray(4, 1, cv.CV_32FC2, new Float32Array([
    0, 0, targetW - 1, 0, targetW - 1, targetH - 1, 0, targetH - 1,
  ]));

  const M = cv.getPerspectiveTransform(srcPts, dstPts);
  const warped = new cv.Mat();
  cv.warpPerspective(srcRGB, warped, M, new cv.Size(targetW, targetH), cv.INTER_CUBIC, cv.BORDER_REPLICATE);

  const enhanced = enhanceAndFormat(warped, options);

  let outputMat = enhanced.mat;
  if (options.receiptMode && outputMat.cols > outputMat.rows) {
    const rotated = new cv.Mat();
    cv.rotate(outputMat, rotated, cv.ROTATE_90_COUNTERCLOCKWISE);
    outputMat.delete();
    outputMat = rotated;
  }

  const padded = padOutput(outputMat, options.padding);
  outputMat.delete();

  const bitmapResult = await matToBitmap(padded.mat);
  const meta = {
    width: padded.width,
    height: padded.height,
    mode: enhanced.mode,
    preset: options.preset,
  };

  src.delete();
  srcRGB.delete();
  warped.delete();
  srcPts.delete();
  dstPts.delete();
  M.delete();
  padded.mat.delete();

  return { imageBitmap: bitmapResult, width: padded.width, height: padded.height, meta };
}

function computeTargetSize(quad, options) {
  if (options.receiptMode) {
    const widthTop = Math.hypot(quad[1].x - quad[0].x, quad[1].y - quad[0].y);
    const widthBot = Math.hypot(quad[2].x - quad[3].x, quad[2].y - quad[3].y);
    const heightL = Math.hypot(quad[3].x - quad[0].x, quad[3].y - quad[0].y);
    const heightR = Math.hypot(quad[2].x - quad[1].x, quad[2].y - quad[1].y);
    const estW = Math.max(widthTop, widthBot);
    const estH = Math.max(heightL, heightR);
    const aspect = Math.max(1, estH / Math.max(estW, 1));
    return {
      targetW: options.outputWidth,
      targetH: Math.min(Math.round(options.outputWidth * aspect), options.maxOutputHeight),
    };
  }
  const widthTop = Math.hypot(quad[1].x - quad[0].x, quad[1].y - quad[0].y);
  const widthBot = Math.hypot(quad[2].x - quad[3].x, quad[2].y - quad[3].y);
  const heightL = Math.hypot(quad[3].x - quad[0].x, quad[3].y - quad[0].y);
  const heightR = Math.hypot(quad[2].x - quad[1].x, quad[2].y - quad[1].y);
  const baseW = Math.max(widthTop, widthBot);
  const baseH = Math.max(heightL, heightR);
  let long = Math.max(baseW, baseH) * options.autoScale;
  if (long > options.maxLongSide) long = options.maxLongSide;
  const aspect = baseW / baseH;
  if (aspect >= 1) {
    return { targetW: Math.round(long), targetH: Math.round(long / Math.max(aspect, 1e-3)) };
  }
  return { targetH: Math.round(long), targetW: Math.round(long * aspect) };
}

function enhanceAndFormat(src, options) {
  const ycrcb = new cv.Mat();
  cv.cvtColor(src, ycrcb, cv.COLOR_RGB2YCrCb);
  const channels = new cv.MatVector();
  cv.split(ycrcb, channels);
  const clahe = new cv.CLAHE(2.0, new cv.Size(8, 8));
  clahe.apply(channels.get(0), channels.get(0));
  clahe.delete();
  const merged = new cv.Mat();
  cv.merge(channels, merged);
  const enhancedRGB = new cv.Mat();
  cv.cvtColor(merged, enhancedRGB, cv.COLOR_YCrCb2RGB);
  ycrcb.delete();
  channels.delete();
  merged.delete();

  if (options.blackWhite) {
    const gray = new cv.Mat();
    cv.cvtColor(enhancedRGB, gray, cv.COLOR_RGB2GRAY);
    const bw = sauvola(gray, 31, 0.5, 128);
    gray.delete();
    const cleaned = new cv.Mat();
    cv.medianBlur(bw, cleaned, 3);
    bw.delete();
    const rgba = new cv.Mat();
    cv.cvtColor(cleaned, rgba, cv.COLOR_GRAY2RGBA);
    enhancedRGB.delete();
    cleaned.delete();
    return { mat: rgba, mode: 'bw' };
  }

  const rgba = new cv.Mat();
  cv.cvtColor(enhancedRGB, rgba, cv.COLOR_RGB2RGBA);
  enhancedRGB.delete();
  return { mat: rgba, mode: 'color' };
}

function sauvola(gray, windowSize = 25, k = 0.5, r = 128) {
  const size = new cv.Size(windowSize, windowSize);
  const grayF = new cv.Mat();
  gray.convertTo(grayF, cv.CV_32F);
  const mean = new cv.Mat();
  const sqMean = new cv.Mat();
  cv.boxFilter(grayF, mean, cv.CV_32F, size);
  const squared = new cv.Mat();
  cv.multiply(grayF, grayF, squared);
  cv.boxFilter(squared, sqMean, cv.CV_32F, size);
  squared.delete();
  const dst = new cv.Mat(gray.rows, gray.cols, cv.CV_8UC1);
  const srcData = grayF.data32F;
  const meanData = mean.data32F;
  const sqData = sqMean.data32F;
  const dstData = dst.data;
  for (let i = 0; i < srcData.length; i += 1) {
    const mu = meanData[i];
    const sigma = Math.sqrt(Math.max(sqData[i] - mu * mu, 0));
    const threshold = mu * (1 + k * ((sigma / r) - 1));
    dstData[i] = srcData[i] > threshold ? 255 : 0;
  }
  grayF.delete();
  mean.delete();
  sqMean.delete();
  return dst;
}

function padOutput(mat, padding) {
  const canvasW = mat.cols + padding * 2;
  const canvasH = mat.rows + padding * 2;
  const white = acquireMat('white', canvasH, canvasW, cv.CV_8UC4, new cv.Scalar(255, 255, 255, 255));
  const roi = white.roi(new cv.Rect(padding, padding, mat.cols, mat.rows));
  mat.copyTo(roi);
  roi.delete();
  return { mat: white.clone(), width: canvasW, height: canvasH };
}

function acquireMat(key, rows, cols, type, fill) {
  let mat = state.cache[key];
  if (!mat || mat.rows !== rows || mat.cols !== cols || mat.type() !== type) {
    if (mat) mat.delete();
    mat = new cv.Mat(rows, cols, type);
    state.cache[key] = mat;
  }
  if (fill instanceof cv.Scalar) {
    mat.setTo(fill);
  }
  return mat;
}

async function matToBitmap(mat) {
  const imageData = new ImageData(new Uint8ClampedArray(mat.data), mat.cols, mat.rows);
  return createImageBitmap(imageData);
}
