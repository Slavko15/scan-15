# Edit Dots Fix Proposal

**Issue:** Edit dots appear on live camera feed instead of captured image  
**Status:** Critical UX Issue  
**Date:** 2025-10-14

---

## Problem Confirmed ✅

### Current Behavior (BROKEN):
1. User captures document at position A
2. `originalQuad` is saved in video coordinates
3. User moves camera to position B
4. User clicks "Edit"
5. `editQuad = videoToOverlayPoints(originalQuad, currentCamera, overlay)`
6. Dots appear at position A coordinates, but camera shows position B
7. **Result:** Dots don't align with any visible document ❌

### Root Cause:
- Overlay is drawn over **LIVE camera feed** (line 631: `drawOverlay(els.overlay, editQuad, ...)`)
- Camera has continued running since capture
- `originalQuad` coordinates are from capture time, not current camera view
- No frozen frame is stored or displayed

---

## Solution: Store and Display Original Captured Frame

### Implementation Plan

#### Step 1: Save Original Frame at Capture Time

**File:** `js/main.js`  
**Function:** `captureWithQuad()`  
**Location:** After line 324

```javascript
// Current code (line 322-324):
const vw = els.cam.videoWidth, vh = els.cam.videoHeight;
const srcCanvas = document.createElement('canvas'); 
srcCanvas.width = vw; srcCanvas.height = vh;
const sctx = srcCanvas.getContext('2d', { willReadFrequently:true });
sctx.drawImage(els.cam, 0, 0, vw, vh);

// ADD AFTER LINE 324:
// Save original uncropped frame for edit mode
const originalFrameCanvas = document.createElement('canvas');
originalFrameCanvas.width = vw;
originalFrameCanvas.height = vh;
const origCtx = originalFrameCanvas.getContext('2d');
origCtx.drawImage(srcCanvas, 0, 0);
window.originalFrameForEdit = originalFrameCanvas; // Store globally for edit mode
```

**Why this works:**
- Captures the exact frame that was used for cropping
- Stores it as a canvas for later display
- No additional camera read needed

#### Step 2: Create Edit Frame Display Element

**File:** `index.html`  
**Location:** Inside `.cam-wrap` section (after overlay, around line 40)

```html
<!-- Overlay for guidance -->
<canvas id="overlay"></canvas>

<!-- ADD THIS: Frozen frame for edit mode -->
<canvas id="editFrame" style="
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: none;
  background: #000;
  z-index: 17;
"></canvas>
```

**Why this works:**
- Positioned same as camera video (absolute, full size, object-fit: contain)
- Hidden by default
- z-index: 17 (above camera z-index: 0, below overlay z-index: 18)
- Shows frozen frame during edit mode

#### Step 3: Update enterEditMode() to Show Frozen Frame

**File:** `js/main.js`  
**Function:** `enterEditMode()`  
**Changes:**

```javascript
function enterEditMode() {
  if (!originalQuad) return;
  
  editMode = true;
  detectorRunning = false; // Pause detection while editing
  
  // Convert original quad to overlay coordinates for editing
  editQuad = videoToOverlayPoints(originalQuad, els.cam, els.overlay);
  
  // ADD: Display frozen original frame
  const editFrameCanvas = document.getElementById('editFrame');
  if (editFrameCanvas && window.originalFrameForEdit) {
    // Copy original frame to editFrame canvas
    const vw = window.originalFrameForEdit.width;
    const vh = window.originalFrameForEdit.height;
    editFrameCanvas.width = vw;
    editFrameCanvas.height = vh;
    const ctx = editFrameCanvas.getContext('2d');
    ctx.drawImage(window.originalFrameForEdit, 0, 0);
    editFrameCanvas.style.display = 'block'; // Show frozen frame
  }
  
  // MODIFY: Hide live camera feed during edit
  if (els.cam) {
    els.cam.style.opacity = '0'; // Hide live feed
  }
  
  // Update UI
  els.overlay.style.pointerEvents = 'auto';
  els.overlay.classList.add('edit-mode');
  document.querySelector('.cam-wrap')?.classList.add('editing');
  els.sheet?.classList.add('editing');
  // ... rest of function unchanged
}
```

#### Step 4: Update exitEditMode() to Hide Frozen Frame

**File:** `js/main.js`  
**Function:** `exitEditMode()`  
**Changes:**

```javascript
function exitEditMode(apply = false) {
  editMode = false;
  isDragging = false;
  activeCorner = -1;
  
  // ADD: Hide frozen frame and restore camera
  const editFrameCanvas = document.getElementById('editFrame');
  if (editFrameCanvas) {
    editFrameCanvas.style.display = 'none';
  }
  if (els.cam) {
    els.cam.style.opacity = ''; // Restore live feed
  }
  
  // Update UI
  els.overlay.style.pointerEvents = 'none';
  els.overlay.classList.remove('edit-mode');
  // ... rest of function unchanged
}
```

#### Step 5: Add editFrame to Elements

**File:** `js/main.js`  
**Location:** Elements definition (around line 22-61)

```javascript
const els = {
  cam: document.getElementById('cam'),
  overlay: document.getElementById('overlay'),
  editFrame: document.getElementById('editFrame'), // ADD THIS
  status: document.getElementById('status'),
  // ... rest unchanged
};
```

#### Step 6: Update CSS Z-Index

**File:** `styles.css`  
**Location:** After overlay styles

```css
/* Frozen frame display for edit mode */
#editFrame {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #000;
  display: none;
  z-index: 17; /* Above camera, below overlay */
}
```

---

## Updated Z-Index Stack (After Fix)

```
Edit Mode Active:
┌─────────────────────────────┐
│ 19 - Action Buttons         │ ← Apply/Cancel clickable
├─────────────────────────────┤
│ 18 - Overlay (edit dots)    │ ← Green corner handles
├─────────────────────────────┤
│ 17 - Edit Frame Canvas ✅   │ ← FROZEN CAPTURED FRAME
├─────────────────────────────┤
│  0 - Camera (hidden) ✅     │ ← Live feed hidden during edit
└─────────────────────────────┘
```

---

## Visual Flow After Fix

### Before Fix (BROKEN):
```
User captures → Camera keeps running → Edit mode shows:
┌──────────────────────────┐
│  📹 LIVE CAMERA          │ ← Camera moved
│                          │
│     ◉──────?            │ ← Dots from old position
│     │                   │    Don't align!
│     ?                   │
│              📄 Doc     │ ← Different position
│     ◉──────?            │
└──────────────────────────┘
```

### After Fix (CORRECT):
```
User captures → Frame frozen → Edit mode shows:
┌──────────────────────────┐
│  📸 FROZEN FRAME         │ ← Exact frame from capture
│  ┌────────────────────┐  │
│  │ ◉──────────────◉  │  │ ← Dots perfectly aligned
│  │ │   📄 Document │  │  │    with frozen image
│  │ │              │  │  │
│  │ ◉──────────────◉  │  │
│  └────────────────────┘  │
└──────────────────────────┘
```

---

## Benefits of This Approach

1. ✅ **Perfect Alignment:** Dots align exactly with captured document
2. ✅ **No Confusion:** User sees what they captured, frozen in time
3. ✅ **Coordinate Consistency:** originalQuad coordinates match displayed frame
4. ✅ **Camera Independent:** Works even if camera moves/rotates
5. ✅ **Memory Efficient:** Only one canvas stored temporarily
6. ✅ **Clean UX:** Clear visual feedback of what's being edited

---

## Edge Cases Handled

### 1. Camera Moved After Capture
- ✅ Shows frozen frame, not live camera
- ✅ Dots align with frozen document position

### 2. Device Rotated
- ✅ Frozen frame maintains original orientation
- ✅ Overlay dimensions recalculated on rotation
- ✅ editQuad repositioned correctly (existing logic handles this)

### 3. No Quad Detected
- ✅ originalQuad is null
- ✅ Edit button stays hidden
- ✅ No edit mode available (existing logic)

### 4. Memory Management
- ✅ originalFrameForEdit stored temporarily
- ✅ Cleared on Retake (add cleanup)
- ✅ Canvas reused, not duplicated

---

## Additional Cleanup Needed

### In Retake Function (line 815-845):
```javascript
els.btnRetake.addEventListener('click', ()=>{
  // Exit edit mode first if active
  if(editMode) {
    exitEditMode(false);
  }
  
  // ADD: Clear stored original frame
  if (window.originalFrameForEdit) {
    window.originalFrameForEdit = null;
  }
  
  // Clear the cropped canvas
  croppedCanvas = null;
  originalQuad = null;
  // ... rest unchanged
});
```

---

## Testing Checklist

After implementing fix:

1. ✅ Capture document at position A
2. ✅ Move camera to position B (completely different view)
3. ✅ Click Edit button
4. ✅ **VERIFY:** Frozen frame from capture time is displayed
5. ✅ **VERIFY:** Live camera is hidden
6. ✅ **VERIFY:** Green dots align perfectly with document in frozen frame
7. ✅ Drag each corner (TL, TR, BR, BL)
8. ✅ **VERIFY:** Dots move smoothly and stay within bounds
9. ✅ Click Apply
10. ✅ **VERIFY:** Image re-crops with adjusted corners
11. ✅ **VERIFY:** Result matches visual expectations
12. ✅ Click Retake
13. ✅ **VERIFY:** Frozen frame is cleared
14. ✅ **VERIFY:** Live camera resumes

### Test Scenarios:
- ✅ Portrait mode
- ✅ Landscape mode  
- ✅ Device rotation during edit
- ✅ Window resize during edit
- ✅ Various screen sizes (320px - 2560px)
- ✅ iOS Safari
- ✅ Android Chrome
- ✅ Touch interaction (mobile)
- ✅ Mouse interaction (desktop)

---

## Implementation Summary

### Files to Modify:
1. ✅ `index.html` - Add editFrame canvas element
2. ✅ `js/main.js` - Store original frame, show/hide logic
3. ✅ `styles.css` - Add editFrame styles
4. ✅ `js/main.js` - Add cleanup in retake

### Lines of Code: ~40 lines
### Complexity: Low-Medium
### Testing Effort: Medium
### Impact: 🔴 Critical UX improvement

---

## Alternative: Quick Partial Fix

If full implementation is not immediately possible:

**Option A: Keep Preview Canvas Visible**
```javascript
// In enterEditMode(), instead of hiding preview:
if (els.preview) {
  els.preview.style.opacity = '0.5'; // Semi-transparent
}
```
- Pros: Shows captured result
- Cons: Dots won't align (different coordinate space)

**Option B: Add Warning Message**
```javascript
// In enterEditMode():
els.calloutText.textContent = '⚠️ Keep camera still - editing on live feed';
```
- Pros: Easy to implement
- Cons: Doesn't fix core issue, just warns user

**Recommendation:** Implement full fix. It's cleaner and resolves the issue properly.

---

## Conclusion

**Current State:** ❌ Edit dots show on live camera, not captured image  
**Proposed Fix:** ✅ Display frozen frame from capture time during edit mode  
**Complexity:** Medium (40 lines of code)  
**Impact:** Critical UX improvement  
**Recommended:** Implement immediately  

This fix ensures edit dots always appear on the exact frame that was captured, providing clear visual feedback and accurate corner adjustment.
