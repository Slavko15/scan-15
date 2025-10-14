# Detection Viewport Malfunction - Investigation Report

## Issue Summary
The document detection viewport was failing to recognize centered receipts, continuously showing the "Center document" message even when receipts were properly positioned in the frame.

## Root Cause Analysis

### The Problem
The centering detection logic in `isDocCandidate()` function was using a **corner-based check** that was too restrictive for tall/narrow documents like receipts:

```javascript
// PROBLEMATIC CODE (before fix)
const inner = {x0: imgW*0.08, y0: imgH*0.08, x1: imgW*0.92, y1: imgH*0.92};
const centered = quad.some(p => p.x >= inner.x0 && p.x <= inner.x1 && p.y >= inner.y0 && p.y <= inner.y1);
if (!centered) return {ok: false, reason: 'Center document'};
```

This logic:
1. Creates an "inner box" with 8% margins from all edges (92% - 8% = 84% of frame)
2. Checks if **at least ONE corner** of the detected quad is inside this box
3. Fails if **ALL corners** are outside the inner box

### Why It Failed
For tall receipts that extend close to the top and bottom edges of the camera viewport:
- The receipt's center could be perfectly aligned
- But ALL FOUR corners would fall in the outer 8% margin areas
- This caused the check to fail with "Center document" message

### Test Case Example
```
Image: 1080×1440px
Inner box Y range: 115.2 to 1324.8 (1209.6px usable height)

Receipt quad:
- Top corners: y=50 (outside inner box, <115.2)
- Bottom corners: y=1390 (outside inner box, >1324.8)
- Center: x=540, y=720 (INSIDE inner box ✓)

Old logic: FAIL ✗ (no corners in box)
New logic: PASS ✓ (center in box)
```

## The Solution

Changed the centering check to use **center-based validation** instead of corner-based:

```javascript
// FIXED CODE
// Check if the quad's center is within the inner viewport area
// This is more robust than checking corners, especially for tall/narrow receipts
const inner = {x0: imgW*0.08, y0: imgH*0.08, x1: imgW*0.92, y1: imgH*0.92};
const centerX = quad.reduce((sum, p) => sum + p.x, 0) / quad.length;
const centerY = quad.reduce((sum, p) => sum + p.y, 0) / quad.length;
const centered = centerX >= inner.x0 && centerX <= inner.x1 && centerY >= inner.y0 && centerY <= inner.y1;
if (!centered) return {ok: false, reason: 'Center document'};
```

### Why This Works Better
1. **Calculates the geometric center** of the detected quad (average of all corner coordinates)
2. **Checks if the center** is within the inner viewport box
3. **More intuitive**: If the document's center is in the frame, it's centered
4. **Handles tall receipts**: Even if corners extend to edges, center-based check passes

## Files Modified
- `js/detector.js` (lines 251-257) - Main detection module
- `app.js` (lines 167-173) - Standalone version

## Testing Results
✓ Very tall receipts (edge-to-edge) now pass centering check  
✓ Normal documents continue to work as expected  
✓ Tilted documents properly validated  
✓ Syntax validation passed on all modified files  

## Impact
- **User Experience**: Eliminates false "Center document" errors for tall receipts
- **Accuracy**: More semantically correct validation (center vs corners)
- **Compatibility**: No breaking changes, purely improves existing logic
- **Performance**: Negligible change (same O(n) complexity)

## Recommendations
1. ✅ Deploy the fix immediately - it only improves the current behavior
2. Consider reducing inner box margins from 8% to 5% if users still report issues
3. Add visual debugging mode to show the inner box outline on overlay (for development)
4. Monitor analytics for "Center document" message frequency after deployment

---
**Investigation Date**: 2025-10-14  
**Status**: ✅ RESOLVED  
**Fix Verified**: Yes
