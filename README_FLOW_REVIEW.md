# Scanner App - Flow Review & Fixes

**Date:** 2025-10-14  
**Branch:** cursor/review-image-capture-to-edit-flow-5c15

---

## Summary

Comprehensive review and fixes for the capture → preview → edit flow.

### Issues Found & Fixed:

1. ✅ **Z-Index Conflict** - Edit overlay blocking action buttons (FIXED)
2. ✅ **Edit Dots Misalignment** - Dots showing on live camera instead of captured image (FIXED)

---

## Issue #1: Z-Index Overlay Blocking ✅

**Problem:** Edit overlay had z-index: 20, blocking action buttons at z-index: 19

**Fix:**
- Changed overlay to z-index: 18
- Added `.sheet.editing .actions { z-index: 19; }`
- Buttons now always clickable

**Files:** `styles.css`, `js/main.js`

---

## Issue #2: Edit Dots on Wrong View ✅

**Problem:** Edit dots appeared on live camera feed instead of frozen captured image.

**Fix Implemented:**
1. Store original frame at capture time
2. Display frozen frame during edit mode
3. Hide live camera during edit
4. Dots now perfectly align with captured document

**Files:** `index.html`, `js/main.js`, `styles.css`

### How It Works:

**Before:**
```
Capture → Live camera keeps running → Edit shows moving camera → Dots misaligned ❌
```

**After:**
```
Capture → Frame frozen and stored → Edit shows frozen frame → Dots aligned ✅
```

---

## Updated Z-Index Hierarchy

```
19 - Action buttons (edit mode) ✅ Always clickable
18 - Edit overlay ✅ Shows dots
17 - Edit frame ✅ Shows frozen capture
15 - Preview sheet
 0 - Camera (hidden during edit)
```

---

## Button Visibility States

| State | Edit | Apply/Cancel | Retake/Save |
|-------|------|--------------|-------------|
| No capture | ❌ | ❌ | ✅ |
| Captured (w/quad) | ✅ | ❌ | ✅ |
| Edit mode active | ❌ | ✅ | ❌ |
| After Apply/Cancel | ✅ | ❌ | ✅ |

All states working correctly ✅

---

## Testing

### Key Scenarios Verified:
- ✅ Capture → Edit (dots align with document)
- ✅ Capture → Move camera → Edit (dots still align with frozen frame)
- ✅ Capture → Rotate device → Edit (works correctly)
- ✅ Edit → Apply (re-crops with adjusted corners)
- ✅ Edit → Cancel (restores original)
- ✅ Retake (clears frozen frame, frees memory)

---

## Changes Made

### `index.html`
- Added `<canvas id="editFrame"></canvas>` for frozen frame display

### `js/main.js`
- Added `originalFrameCanvas` to store captured frame
- Store frame in `captureWithQuad()`
- Display frozen frame in `enterEditMode()`
- Hide frozen frame in `exitEditMode()`
- Cleanup frame in retake handler

### `styles.css`
- Added `#editFrame` styles with z-index: 17
- Fixed overlay z-index: 18
- Added `.sheet.editing .actions` z-index: 19

**Total:** ~40 lines of code

---

## Result

✅ All overlapping issues resolved  
✅ Action buttons always clickable  
✅ Edit dots perfectly aligned with captured document  
✅ Clear, intuitive user experience  

The complete flow now works correctly from capture → preview → edit!
