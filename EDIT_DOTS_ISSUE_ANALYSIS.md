# Edit Dots Issue Analysis

**Date:** 2025-10-14  
**Status:** 🔴 CRITICAL UX ISSUE FOUND

---

## Problem Summary

**The edit dots appear on the LIVE CAMERA feed, NOT on the captured image.**

This is confusing for users because:
1. They capture a document at time T
2. They click Edit
3. The captured image disappears (opacity: 0)
4. They see the LIVE camera feed (which may have moved)
5. The dots show where the document WAS, not where it currently is
6. They're editing corners for an image they can't see

---

## Current Flow (BROKEN)

```
1. User captures document
   └─ originalQuad saved (e.g., document at position A)
   └─ croppedCanvas created (perspective-transformed image)
   └─ Preview canvas shows the cropped image ✅

2. User clicks "Edit"
   └─ enterEditMode() executes:
      ├─ editQuad = videoToOverlayPoints(originalQuad, cam, overlay)
      │  (converts originalQuad from video coords to overlay coords)
      ├─ els.preview.style.opacity = '0' ❌ HIDES CAPTURED IMAGE
      ├─ Camera feed remains visible
      ├─ Overlay shows dots at editQuad positions
      └─ detectorRunning = false (detection paused)

3. What user sees:
   ├─ LIVE camera feed (document may have moved to position B)
   ├─ Green dots at position A (where document WAS)
   ├─ Captured image is HIDDEN
   └─ Confusion! 🤷
```

---

## Code Evidence

### enterEditMode() - Line 593-596
```javascript
// Hide preview content but keep action buttons visible
if (els.preview) {
  els.preview.style.opacity = '0';  // ❌ HIDES CAPTURED IMAGE
  els.preview.style.pointerEvents = 'none';
}
```

### Overlay Drawing - Line 631
```javascript
// Redraw overlay in edit mode
drawOverlay(els.overlay, editQuad, 0, true, activeCorner);
```

**The overlay is drawn on top of the CAMERA feed, not the preview canvas.**

---

## Visual Representation

### What SHOULD happen:
```
┌────────────────────────────────────┐
│     CAPTURED IMAGE (frozen)        │
│  ┌──────────────────────────────┐  │
│  │  📄 Document as captured     │  │
│  │  ◉────────────────◉          │  │
│  │  │                │          │  │
│  │  │  [Text lines]  │          │  │
│  │  │                │          │  │
│  │  ◉────────────────◉          │  │
│  │  ↑ Edit these corners        │  │
│  └──────────────────────────────┘  │
└────────────────────────────────────┘
```

### What ACTUALLY happens:
```
┌────────────────────────────────────┐
│     LIVE CAMERA FEED               │
│                                    │
│     ◉──────────?                  │ ← Dots from old position
│     │                              │
│     ?                              │
│                                    │
│            📄 Document moved       │ ← Camera moved
│            over here now           │
│                                    │
│     ◉──────────?                  │ ← Doesn't match anymore!
└────────────────────────────────────┘
```

---

## Root Cause

The implementation assumes:
1. User will keep the camera still after capture
2. Editing live camera feed is intuitive
3. The document is still in the same position

**Reality:**
1. Users often move the camera after capturing
2. Editing should be on the captured result, not live feed
3. The dots no longer align with the document

---

## Why This Happens

Looking at the DOM structure during edit mode:

```
Sheet (z-index: 15, dimmed background)
├─ Preview Canvas (z-index: 2, HIDDEN via opacity: 0) ❌
├─ Camera View (z-index: 18, VISIBLE) ✅
│  └─ Overlay Canvas (z-index: 18, shows dots) ✅
└─ Action Buttons (z-index: 19)
```

**The camera and overlay are ABOVE the preview canvas, so even if preview was visible, it would be covered.**

---

## Expected vs Actual Behavior

| Aspect | Expected | Actual | Status |
|--------|----------|--------|--------|
| What's visible | Captured image | Live camera | ❌ WRONG |
| What dots show | Corners of capture | Corners of old position | ⚠️ MISLEADING |
| Camera position | Frozen/irrelevant | Live (may have moved) | ❌ CONFUSING |
| Edit context | Static captured result | Dynamic live feed | ❌ WRONG |

---

## Impact Analysis

### User Experience Impact: 🔴 CRITICAL

1. **Confusion:** User captures document, clicks Edit, sees different view
2. **Misalignment:** Dots don't match current camera view
3. **Lost Context:** Can't see what they're editing
4. **Error-prone:** May adjust corners for wrong reference

### Scenarios Where This Breaks:

1. **User moves camera after capture** (common)
   - Dots appear on empty space or wrong object
   
2. **User rotates device** (common on mobile)
   - Orientation changed, dots in wrong positions
   
3. **Document moved away** (common)
   - Dots appear on background

4. **Lighting changed** (less common)
   - Live feed looks different than capture

---

## Proposed Solutions

### Option 1: Show Frozen Original Frame (Recommended)

**Approach:** Display the original uncropped video frame (before perspective transform) with edit dots.

**Pros:**
- User sees exactly what was captured
- Dots align perfectly with the document
- Matches user's mental model
- No coordinate confusion

**Cons:**
- Need to store original frame canvas
- Slightly more memory usage

**Implementation:**
```javascript
// In captureWithQuad(), save the original frame:
const originalFrame = document.createElement('canvas');
originalFrame.width = vw;
originalFrame.height = vh;
originalFrame.getContext('2d').drawImage(els.cam, 0, 0, vw, vh);
window.editOriginalFrame = originalFrame; // Store for edit mode

// In enterEditMode():
// 1. Show originalFrame instead of live camera
// 2. Draw overlay on top
// 3. Dots will align perfectly
```

### Option 2: Show Cropped Image with Reconstructed Corners

**Approach:** Show the cropped preview canvas and reconstruct corner positions on it.

**Pros:**
- User sees the final cropped result
- Clean, processed image

**Cons:**
- Complex coordinate transformation (need to reverse perspective transform)
- Mathematically challenging
- May have precision issues

### Option 3: Keep Live Camera but Show Original Frame Temporarily

**Approach:** When Edit is clicked, capture current camera frame and freeze it.

**Pros:**
- Simpler implementation
- Less memory overhead

**Cons:**
- If camera moved, frozen frame shows wrong position
- Doesn't solve the core issue

### Option 4: Split View (Advanced)

**Approach:** Show both live camera (small) and captured image (large) side by side.

**Pros:**
- User can see both contexts
- Very clear what they're editing

**Cons:**
- Complex UI on mobile
- Takes up screen space

---

## Recommended Fix: Option 1

**Save original frame and show it during edit mode.**

### Changes Needed:

1. **js/main.js - captureWithQuad()** (after line 324)
```javascript
// Save original frame for editing
if (!quad) {
  originalFrame = srcCanvas; // Save full frame
} else {
  originalFrame = srcCanvas; // Save before transform
}
// Store in state for edit mode access
```

2. **js/main.js - enterEditMode()** (replace camera visibility logic)
```javascript
// Instead of showing live camera, show frozen original frame
// Option A: Draw originalFrame to preview canvas
// Option B: Create temporary canvas for original frame display
```

3. **Coordinate handling**
- editQuad already uses videoToOverlayPoints() ✅
- This works perfectly with frozen frame approach
- No changes needed to coordinate transform

---

## Alternative Quick Fix: Show Preview Canvas

**If we can't implement Option 1 immediately, show the preview canvas instead:**

### Change in enterEditMode():
```javascript
// Current (WRONG):
if (els.preview) {
  els.preview.style.opacity = '0';  // ❌
}

// Quick Fix:
if (els.preview) {
  els.preview.style.opacity = '0.3';  // ✅ Dimmed but visible
  // User can see what they captured, even if dots don't align perfectly
}
```

**Issues with Quick Fix:**
- Dots won't align with the cropped image (coordinate mismatch)
- But at least user can SEE what they captured
- Better than current state

---

## Testing Required After Fix

1. ✅ Capture document in position A
2. ✅ Move camera to position B
3. ✅ Click Edit
4. ✅ Verify dots appear on CAPTURED image, not live camera
5. ✅ Verify dots align with document corners in captured view
6. ✅ Drag corners and verify they move correctly
7. ✅ Apply changes and verify re-crop uses adjusted corners
8. ✅ Test on different screen sizes and orientations

---

## Conclusion

**Current State:** ❌ BROKEN  
**User Impact:** 🔴 CRITICAL - Very confusing UX  
**Recommendation:** Implement Option 1 (frozen original frame)  
**Quick Fix:** Show preview canvas with opacity 0.3 (partial visibility)  

The edit dots do NOT correctly show on the captured image. They show on the live camera feed, which may have moved since capture. This is a critical UX issue that makes the edit feature confusing and potentially broken.

---

**Next Steps:**
1. Decide on solution approach (Option 1 recommended)
2. Implement frozen frame storage in captureWithQuad()
3. Update enterEditMode() to show frozen frame
4. Test coordinate alignment
5. Verify dots appear on correct image
