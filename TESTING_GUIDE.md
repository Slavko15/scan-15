# Testing Guide for White Object Detection Improvements

## Quick Start

### Local Testing
```bash
# Start local server
python3 -m http.server

# Open browser
# Navigate to: http://localhost:8000/
```

### GitHub Pages Deployment
```bash
# Push to main branch
git push origin main

# GitHub Actions will automatically deploy
# Visit your GitHub Pages URL
```

---

## Test Scenarios

### 1. White Paper on White Surface ⚪→⚪

**Setup**:
- Plain white A4 paper with black text
- Place on white desk or table
- Good lighting (not too bright, not too dim)

**Expected Behavior**:
- Green overlay should appear around document
- Detection should be stable (not flickering)
- Callout should show "Hold steady..." when locked

**What to Look For**:
- Texture scoring is working (paper has text = high variance)
- Edges detected via morphological gradient
- Should detect even without strong brightness contrast

---

### 2. Receipt in Bright Light 💡

**Setup**:
- White/light-colored receipt
- Strong overhead lighting or near window
- May appear "washed out" in camera

**Expected Behavior**:
- Detection should work despite overexposure
- Adaptive Canny thresholds compensate for brightness
- May use Laplacian fallback if edges very sparse

**What to Look For**:
- No flickering or loss of detection in bright areas
- Stable quad even with glare/reflections
- Auto-capture should trigger after 15 stable frames

---

### 3. Light Document on Medium Background 📄

**Setup**:
- Off-white, cream, or light beige paper
- Wood desk, light fabric, or medium-toned surface
- Normal indoor lighting

**Expected Behavior**:
- Should detect reliably (easiest case)
- Both brightness and texture scores contribute
- Very stable detection

**What to Look For**:
- Fast detection (appears almost immediately)
- Green pulsing overlay when stable
- Smooth corner tracking

---

### 4. Dark Document (Regression Test) ⚫

**Setup**:
- Dark-colored paper or magazine
- Any background
- Normal lighting

**Expected Behavior**:
- Should work exactly as before
- Uses original code path (brightness < 160)
- No performance degradation

**What to Look For**:
- Confirms backward compatibility
- No new bugs introduced
- Same quality as before updates

---

### 5. Edge Cases

#### a) Very Small White Document
- Business card size
- White card on light surface
- **Expected**: May need to move closer, but should detect when criteria met

#### b) Wrinkled/Curved White Paper
- Paper with folds or curves
- Light background
- **Expected**: Should detect, quad may not be perfect (adjust mode available)

#### c) Low Contrast (White on Light Gray)
- Minimal brightness difference
- **Expected**: Texture scoring is critical here

#### d) Patterned Background
- Document on patterned tablecloth/fabric
- **Expected**: May detect background patterns - move to simpler background

---

## What to Monitor

### Visual Indicators

1. **Overlay Color**:
   - White = Detecting but not stable
   - Pulsing Green = Stable and ready (>15 frames)

2. **Callout Messages**:
   - "Move closer" = Document too small
   - "Center document" = Document at edge of frame
   - "Adjust angle" = Aspect ratio too extreme
   - "Hold steady..." = Good, ready for capture

3. **Corner Stability**:
   - Corners should move smoothly (not jitter)
   - Locked position when stable (green)

### Console Debugging (Optional)

Open browser DevTools (F12) and check console for:
- No errors about missing functions
- No warnings about disposal failures
- Memory usage stable (no leaks)

Add temporary debug logging (optional):
```javascript
// In findDocumentQuad(), after line 241:
console.log('Brightness:', meanBrightness, 'isBright:', meanBrightness > 160);

// After line 267:
console.log('Scores:', polys.map(p => ({
  area: p.area,
  bright: Math.round(docBrightnessScore(src, p.pts)),
  texture: Math.round(docTextureScore(src, p.pts)),
  total: Math.round(p.score)
})));
```

---

## Performance Testing

### Frame Rate
- Should maintain 30fps on modern devices
- On older devices: 20-25fps acceptable
- If <15fps: may need optimization

### Detection Latency
- Time from "document in view" to "green overlay": <1 second
- Auto-capture trigger: ~0.5 seconds after stability
- If slower: check browser/device performance

### Memory
- Refresh page and test for 5 minutes
- Memory should stabilize (not constantly increasing)
- No "Out of Memory" errors

---

## Comparison Testing

### Before vs After (if you have old version)

| Test | Before | After | Improvement |
|------|--------|-------|-------------|
| White A4 on white desk | No detection | Detected | ✅ Fixed |
| Receipt in sunlight | Intermittent | Stable | ✅ Improved |
| Cream paper on beige | Missed | Detected | ✅ Fixed |
| Dark magazine | Detected | Detected | ✅ Maintained |
| Detection speed | ~1s | ~1s | ➡️ Same |

---

## Known Limitations

### Still May Struggle With:
1. **Completely uniform white paper on pure white background with no text**
   - Texture score will be low
   - Workaround: Ensure paper has some text/patterns

2. **Very reflective/glossy surfaces**
   - Glare can disrupt edge detection
   - Workaround: Adjust lighting angle

3. **Extreme angles (>60° tilt)**
   - Document appears too distorted
   - Workaround: Hold camera more perpendicular

4. **Motion blur**
   - Edges become fuzzy
   - Workaround: Hold camera steady

---

## Troubleshooting

### Issue: No detection at all

**Possible Causes**:
- Camera not initialized
- OpenCV.js not loaded
- Browser doesn't support getUserMedia

**Check**:
1. Status message in header shows "Camera ready"
2. Console has no errors about opencv
3. Using HTTPS or localhost
4. Camera permissions granted

---

### Issue: Detection but constantly flickering

**Possible Causes**:
- Document on complex/patterned background
- Lighting inconsistent (flickering lights)
- Document too small or at edge

**Solutions**:
1. Move to plain background
2. Improve lighting
3. Move closer or center document

---

### Issue: Wrong quadrilateral detected

**Possible Causes**:
- Background has strong rectangular patterns
- Multiple documents in view
- Shadow creating false edges

**Solutions**:
1. Remove other objects from frame
2. Adjust lighting to reduce shadows
3. Use manual adjust mode after capture

---

### Issue: Works on dark docs but not white

**Check**:
1. Code changes were applied correctly
2. Clear browser cache (may be using old JS)
3. Check console for errors
4. Verify brightness threshold: `cv.mean(gray)[0] > 160`

---

## Success Criteria

✅ **Test Passed If**:
- White documents detected reliably (>90% of attempts)
- Detection stable (no flickering when holding steady)
- Auto-capture triggers correctly
- Dark documents still work (no regression)
- Performance acceptable (>20fps)

❌ **Test Failed If**:
- White documents missed >50% of time
- Constant flickering/instability
- Detects wrong objects (background, not document)
- Dark documents no longer work
- Severe performance degradation

---

## Reporting Issues

If problems occur, collect:

1. **Device Info**:
   - Browser (Chrome/Firefox/Safari)
   - Version
   - OS (Windows/Mac/Linux/Android/iOS)

2. **Test Scenario**:
   - Document type/color
   - Background type/color
   - Lighting conditions

3. **Console Output**:
   - Any errors
   - Debug logs (if enabled)

4. **Screenshot/Video**:
   - What overlay shows
   - What should be detected

---

## Advanced Testing (Optional)

### Stress Testing
- Scan 50+ documents in a row
- Mix of white and dark documents
- Check for memory leaks or slowdowns

### Edge Detection Visualization
Add to code to see intermediate results:
```javascript
// After line 185 in edgesForLightBG
const debugCanvas = document.createElement('canvas');
debugCanvas.width = edges.cols;
debugCanvas.height = edges.rows;
cv.imshow(debugCanvas, edges);
document.body.appendChild(debugCanvas);
debugCanvas.style.position = 'fixed';
debugCanvas.style.top = '60px';
debugCanvas.style.right = '10px';
debugCanvas.style.border = '2px solid red';
debugCanvas.style.zIndex = '9999';
```

### Brightness Distribution
Check actual brightness values:
```javascript
// After line 137
const hist = new cv.Mat(), mask = new cv.Mat();
cv.calcHist([gray], [0], mask, hist, [256], [0, 256]);
console.log('Brightness histogram:', Array.from(hist.data32F));
hist.delete(); mask.delete();
```

---

**Happy Testing! 🎉**

If white object detection is now working reliably, the implementation is successful!
