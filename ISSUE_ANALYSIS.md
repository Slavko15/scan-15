# Root Cause Analysis: "Failed to load OpenCV in worker"

## Issue Description
The application repeatedly shows the error: **"Detection: error: Failed to load OpenCV in worker"**

## Technical Context
The error occurs in `detector.worker.js` at line 171, after all OpenCV loading variants have been attempted and failed.

## Root Cause

The issue is caused by **all four OpenCV loading variants failing** in the web worker. The loading sequence is:

```javascript
const OPENCV_BASES = [
  { base: '/opencv-simd/', script: 'opencv-simd-mt.js' },      // Variant 1: Local SIMD + Threads
  { base: '/opencv-simd/', script: 'opencv-simd.js' },         // Variant 2: Local SIMD
  { base: 'https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.9.0/build/', script: 'opencv.js' }, // Variant 3: CDN
  { base: 'https://docs.opencv.org/4.x/', script: 'opencv.js' }, // Variant 4: OpenCV docs CDN
];
```

## Why Each Variant Fails

### Variants 1 & 2 (Local SIMD): SKIPPED
The `shouldSkipVariant()` function (lines 17-41) determines whether to skip local paths:

**Logic:**
- If `self.crossOriginIsolated === true` → Try local variants ✓
- If hostname is localhost/127.0.0.1/192.168.*/10.*/*.local → Try local variants ✓
- Otherwise → **SKIP local variants** ✗

**Why they're skipped:**
The app appears to be running on a **remote/production server** (not localhost) that is **not cross-origin isolated**, so both local SIMD variants are skipped.

### Variants 3 & 4 (CDN URLs): FAILED TO LOAD
After skipping local variants, the worker attempts to load from CDN URLs but fails due to:

1. **Network Issues**: CDN is unreachable or blocked
2. **CORS Restrictions**: Cross-Origin Resource Sharing policy preventing loading
3. **CSP Restrictions**: Content Security Policy blocking external scripts
4. **Mobile/App Context**: If running in a WebView or mobile app, network security policies may block CDN access
5. **CDN Availability**: jsdelivr or opencv.org may be temporarily unavailable

## Evidence from Screenshot
The debug messages show the exact failure sequence:
1. ✓ "Detection: worker created" - Worker initializes successfully
2. ✓ "Detection: capturing frame for detection" - Frame capture works
3. ✓ "Detection: ImageBitmap captured from video" - Bitmap creation works
4. ✓ "Detection: ImageBitmap sent to detector worker" - Worker communication works
5. ✗ **"Detection: error: Failed to load OpenCV in worker"** - All OpenCV variants failed

## Key Code Locations

### `detector.worker.js` Lines 140-174: `ensureCV()`
```javascript
function ensureCV() {
  if (state.cvReady) return state.cvReady;
  state.cvReady = (async () => {
    for (const variant of OPENCV_BASES) {
      try {
        if (shouldSkipVariant(variant.base)) {
          continue; // ← Local variants skipped here
        }
        await new Promise((resolve, reject) => {
          // ... loading logic
          loadClassicScript(`${variant.base}${variant.script}`).catch(reject);
        });
        self.postMessage({ type: 'ready', data: { variant } });
        return;
      } catch (err) {
        console.warn('opencv load failed in worker', err);
      }
    }
    throw new Error('Failed to load OpenCV in worker'); // ← Line 171: All variants failed
  })();
  return state.cvReady;
}
```

### `detector.worker.js` Lines 17-41: `shouldSkipVariant()`
```javascript
function shouldSkipVariant(base) {
  // Never skip CDN variants (they start with http/https)
  if (!base || base[0] !== '/') return false;
  if (self.crossOriginIsolated) return false;

  // For local paths, check if we're in an environment where they'd be available
  try {
    const location = self.location;
    if (!location) return true; // Skip if we can't determine location
    
    const hostname = location.hostname;
    if (!hostname) return true;
    const isLocalDev = hostname === 'localhost' ||
                       hostname === '127.0.0.1' ||
                       hostname.startsWith('192.168.') ||
                       hostname.startsWith('10.') ||
                       hostname.endsWith('.local');
    
    // Only try local paths in development environments unless isolation requires same-origin assets
    return !isLocalDev; // ← Returns true (skip) for non-local environments
  } catch (err) {
    console.warn('failed to evaluate worker location', err);
    return !self.crossOriginIsolated; // Prefer local variants when isolation is required
  }
}
```

## Summary
**The application cannot load OpenCV because:**
1. Local SIMD variants are skipped (not in local dev environment, not cross-origin isolated)
2. CDN variants fail to load (likely network/CORS/CSP restrictions)
3. No fallback mechanism exists when all variants fail
4. The error is irrecoverable in the current implementation

## Potential Solutions

### 1. **Serve OpenCV locally** (Recommended)
- Add OpenCV.js files to the project's static assets
- Update paths in `OPENCV_BASES` to point to actual local files
- Ensures offline capability and no CDN dependency

### 2. **Enable Cross-Origin Isolation**
- Add HTTP headers: `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`
- This allows SIMD variants to work but requires server configuration

### 3. **Fix CDN Loading**
- Check browser console for specific CORS/CSP errors
- Add appropriate CORS headers or CSP policies
- Consider using a CDN mirror or self-hosted CDN

### 4. **Add Better Error Handling**
- Provide user-friendly error messages
- Add retry mechanism with exponential backoff
- Implement a degraded mode without OpenCV (if possible)

### 5. **Environment Detection**
- Better detect mobile/WebView environments
- Provide platform-specific loading strategies
- Add configuration option to force specific variants
