# Testing Guide: Verify Detection Improvements

## Quick Test (5 minutes)

### Before You Start
1. Open your browser's DevTools (F12)
2. Go to Console tab to see any errors
3. Have a physical document/receipt ready

### Test Steps

```bash
# 1. Start a local server
python -m http.server 8000
# or
npx serve

# 2. Open http://localhost:8000 in your browser
```

### What to Look For

| Test | Expected Behavior | Bad Signs |
|------|------------------|-----------|
| **Load Time** | "Camera ready" appears within 5-15s | Stuck on "Loading..." |
| **Detection** | Green quad appears around document | No detection or wrong area |
| **Stability** | Quad stays stable, turns solid green | Jittery, flickering |
| **Message** | Shows "Hold steady..." when centered | Constantly says "Center document" |
| **Speed** | Smooth, responsive (30+ FPS feel) | Laggy, choppy updates |

---

## Detailed Comparison Test (15 minutes)

### Side-by-Side with opencvjs-document-scanner

**Step 1: Test opencvjs-document-scanner**
```bash
cd /tmp/opencvjs-document-scanner
npm install
npm run dev
# Opens on http://localhost:5173
```

**Step 2: Test scan-15**
```bash
cd /workspace
python -m http.server 8001
# Open http://localhost:8001
```

**Step 3: Use Same Test Image**

Download a test image or use your camera with the **same document** in both apps.

**Compare Results:**

| Aspect | opencvjs-document-scanner | scan-15 (after fix) | Should Match? |
|--------|---------------------------|---------------------|---------------|
| **Detects Document** | ✅ Yes | ✅ Yes | ✅ YES |
| **Corner Accuracy** | Precise on edges | Precise on edges | ✅ YES |
| **Detection Speed** | Instant (<100ms) | Instant (<100ms) | ✅ YES |
| **Stability** | Solid, no flicker | Solid, no flicker | ✅ YES |

---

## Specific Test Cases

### Test Case 1: White Paper on White Background ⚪

**Why This Matters:** This was a common failure case with complex detection routes.

**Expected Result:**
- ✅ Should detect the paper edges
- ✅ Quad should be stable
- ✅ No false "Center document" errors

**How to Test:**
1. Place white printer paper on white desk/table
2. Point camera at it
3. Observe detection

### Test Case 2: Receipt on Dark Surface 🧾

**Why This Matters:** Polarity detection sometimes failed on dark backgrounds.

**Expected Result:**
- ✅ Detects receipt boundaries clearly
- ✅ Works even if receipt is very light colored

**How to Test:**
1. Place a receipt on dark table/surface
2. Tilt at slight angle (realistic scenario)
3. Should detect within 1 second

### Test Case 3: Very Tall Receipt (Narrow) 📏

**Why This Matters:** Previous validation rejected tall receipts (aspect ratio >3).

**Expected Result:**
- ✅ Detects even if aspect ratio is >3:1
- ✅ No "Adjust angle" message for valid documents
- ✅ Center-based validation passes

**How to Test:**
1. Use a long, narrow receipt (like CVS/Walgreens receipts)
2. Fill most of the frame vertically
3. Should show "Hold steady..." not "Center document"

### Test Case 4: Document at Angle 📐

**Expected Result:**
- ✅ Detects corners accurately even when tilted 30-45°
- ✅ Quad follows the document shape

**How to Test:**
1. Tilt document at various angles
2. Corners should track accurately

### Test Case 5: Partial Document (Edge Cut Off) ✂️

**Expected Result:**
- ✅ Detects visible portion
- ✅ May show default box if too little is visible (this is OK)

**How to Test:**
1. Move document partially out of frame
2. Should either detect visible part OR show default box

---

## Performance Verification

### Add Timing Logs

**Edit `js/detector.js` temporarily** to measure performance:

```javascript
export function findDocumentQuad(srcRGBA) {
  const startTime = performance.now(); // ADD THIS
  
  // ... existing code ...
  
  const endTime = performance.now(); // ADD THIS
  console.log(`Detection took: ${(endTime - startTime).toFixed(2)}ms`); // ADD THIS
  
  return [tl, tr, br, bl];
}
```

**Expected Console Output:**
```
Detection took: 45.23ms
Detection took: 38.91ms
Detection took: 52.17ms
Detection took: 41.05ms
```

**Benchmarks:**
- ✅ **Good:** 30-100ms per frame
- ⚠️ **Acceptable:** 100-150ms per frame
- ❌ **Bad:** >200ms per frame (means optimization didn't work)

### Frame Rate Check

Open DevTools and run in Console:
```javascript
let frameCount = 0;
let lastTime = performance.now();

setInterval(() => {
  const now = performance.now();
  const fps = frameCount / ((now - lastTime) / 1000);
  console.log(`FPS: ${fps.toFixed(1)}`);
  frameCount = 0;
  lastTime = now;
}, 1000);

// Increment on each detection (add to your loop)
frameCount++;
```

**Expected FPS:**
- ✅ **Excellent:** 25-30 FPS
- ✅ **Good:** 15-25 FPS
- ⚠️ **Acceptable:** 10-15 FPS
- ❌ **Bad:** <10 FPS

---

## Debug If Issues Persist

### Issue 1: Still No Detection

**Check Console for Errors:**
```javascript
// Look for:
"Simple detection failed: ..."
"OpenCV not loaded"
```

**Verify OpenCV Loaded:**
Open Console and type:
```javascript
cv.getBuildInformation()
```
Should return OpenCV version info.

**Verify Function Is Called:**
Add a log at the start of `detectSimple()`:
```javascript
function detectSimple(srcRGBA) {
  console.log('detectSimple called, image size:', srcRGBA.cols, 'x', srcRGBA.rows);
  // ... rest of code
}
```

### Issue 2: Detection Works But Inaccurate

**Check Corner Extraction:**
Add logging to `getCornerPointsFromContour()`:
```javascript
function getCornerPointsFromContour(contour) {
  const rect = cv.minAreaRect(contour);
  const center = rect.center;
  console.log('Contour center:', center.x, center.y);
  
  // ... after finding all corners ...
  
  const points = [topLeftPoint, topRightPoint, bottomRightPoint, bottomLeftPoint];
  console.log('Corners found:', points);
  return points;
}
```

**Expected:** All 4 corners should be non-null with reasonable coordinates.

### Issue 3: Validation Rejecting Valid Documents

**Check Validation Logic:**
Add logging to `isDocCandidate()`:
```javascript
export function isDocCandidate(quad, imgW, imgH) {
  const area = polyArea(quad);
  const areaRatio = area / (imgW * imgH);
  
  console.log('Validation:', {
    areaRatio: areaRatio.toFixed(3),
    aspectRatio: ar.toFixed(2),
    centered: centered,
    reason: /* will show below */
  });
  
  // ... rest of code
}
```

**Common Issues:**
- **areaRatio too small:** Document might be too far from camera
- **aspectRatio out of range:** Validation might be too strict
- **centered = false:** Document might not be centered (this is OK for static images)

---

## Visual Debugging (Advanced)

### Show What OpenCV Sees

Add this to `js/detector.js` in `detectSimple()`:

```javascript
function detectSimple(srcRGBA) {
  let gray, blur, thresh, contours, hierarchy;
  
  try {
    gray = new cv.Mat();
    cv.cvtColor(srcRGBA, gray, cv.COLOR_RGBA2GRAY);
    
    blur = new cv.Mat();
    cv.GaussianBlur(gray, blur, new cv.Size(3, 3), 0, 0, cv.BORDER_DEFAULT);
    
    thresh = new cv.Mat();
    cv.threshold(blur, thresh, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
    
    // DEBUG: Show threshold result
    if (window.__showDebug) {
      const debugCanvas = document.getElementById('debugCanvas');
      if (debugCanvas) {
        cv.imshow(debugCanvas, thresh);
      }
    }
    
    // ... rest of code
  }
}
```

Add to `index.html`:
```html
<canvas id="debugCanvas" style="position: fixed; top: 10px; right: 10px; width: 200px; border: 2px solid red;"></canvas>
```

In Console, enable debug:
```javascript
window.__showDebug = true;
```

**What You'll See:**
- Black and white threshold image
- Document should be clear white (or black) blob
- Edges should be distinct

---

## Comparison Checklist

Use this checklist to verify the fix worked:

### ✅ Detection Success Rate

Test with **10 different documents**:

| Document Type | Before (expected) | After (target) |
|---------------|-------------------|----------------|
| Plain paper | 6/10 ❌ | 9-10/10 ✅ |
| Receipt | 5/10 ❌ | 9-10/10 ✅ |
| Business card | 7/10 ❌ | 9-10/10 ✅ |
| Photo | 6/10 ❌ | 9-10/10 ✅ |

**How to Test:**
- Try to detect each document 10 times
- Count successful detections (green quad around correct area)
- After fix: should get ≥90% success rate

### ✅ Speed Improvement

**Before:** 200-500ms per frame (estimated)  
**After:** 50-100ms per frame ✅

**How to Test:**
- Add timing logs (see above)
- Average 10 measurements
- Should see 3-5x improvement

### ✅ Validation False Negatives

**Before:** "Center document" appears too often  
**After:** Only when document is actually off-center ✅

**How to Test:**
- Center document in frame
- Should immediately show "Hold steady..."
- Move document to edge → should show "Center document"

### ✅ Visual Stability

**Before:** Jittery, flickering quad  
**After:** Smooth, stable quad ✅

**How to Test:**
- Hold document steady
- Quad should lock into place and show solid green
- No constant re-detection or jumping

---

## Success Criteria

### ✅ The Fix Worked If:

1. **Detection Success Rate ≥ 90%** on standard documents
2. **Processing Time < 100ms** per frame (check console logs)
3. **"Center document" false positives reduced** by >80%
4. **Visual stability improved** - quad locks and stays green
5. **Matches opencvjs-document-scanner behavior** in side-by-side test

### ⚠️ Needs Adjustment If:

1. **Still detecting wrong areas** → May need to adjust Otsu thresholding
2. **Missing small documents** → May need to remove/reduce minArea filter in detectSimple()
3. **Validation too strict** → Adjust thresholds in isDocCandidate()
4. **Performance still slow** → Check if OpenCV is using WASM properly

### ❌ Rollback If:

1. **Detection worse than before** (success rate <60%)
2. **App crashes or freezes**
3. **No detection at all**

**To rollback:** See "Rollback Instructions" in `CHANGES_SUMMARY.md`

---

## Quick Smoke Test (1 minute)

**Absolute minimum test to confirm it's working:**

```bash
# 1. Start server
python -m http.server 8000

# 2. Open http://localhost:8000

# 3. Point camera at ANY document

# 4. Check:
✅ Green quad appears within 1 second
✅ Quad follows document shape accurately
✅ Shows "Hold steady..." when centered

# If all 3 ✅ → Fix worked!
# If any ❌ → See debugging section above
```

---

## Report Results

After testing, note:

**Detection Success Rate:** ___/10 successful detections  
**Average Processing Time:** ___ ms  
**Visual Stability:** Excellent / Good / Poor  
**Validation Accuracy:** Excellent / Good / Poor  

**Overall Assessment:**
- [ ] ✅ Fix successful - detection greatly improved
- [ ] ⚠️ Partial improvement - needs minor adjustments
- [ ] ❌ No improvement - investigate further

---

## Next Steps Based on Results

### If Successful ✅
1. Remove debug logging code
2. Test with real users
3. Consider deploying to production

### If Needs Adjustment ⚠️
1. See "Debug If Issues Persist" section
2. Adjust validation thresholds in `isDocCandidate()`
3. Re-test with adjustments

### If Failed ❌
1. Check console for errors
2. Verify OpenCV loaded correctly
3. Consider uncommenting one fallback route (Route D) as backup
4. Report issue with debug logs

---

**Good luck with testing!** 🚀

If you find issues, check the debug sections above or let me know what you're seeing.
