# Edit Mode and Actions Overlap Fixes

## Issues Found and Fixed

### 1. **Critical Issue: Apply/Cancel Buttons Hidden During Edit Mode**

**Problem:**
- The Apply and Cancel buttons are child elements of the `.sheet` container
- When entering edit mode, the code set `els.sheet.style.display = 'none'`
- This caused ALL child elements to be hidden, including the Apply/Cancel buttons
- Users could not complete or cancel their corner adjustments

**Fix:**
- Changed `enterEditMode()` to selectively hide only preview content elements
- Keep the sheet container visible with a dimmed background
- Hide: preview canvas, empty preview message, filters, options, OCR textarea, Retake/Save buttons
- Show: Apply/Cancel buttons remain visible and functional

**Code Changes (js/main.js):**
```javascript
// Before (lines 592-598):
if (els.sheet) {
  els.sheet.style.display = 'none';
}
if (els.backdrop) {
  els.backdrop.style.display = 'none';
}

// After (lines 592-620):
// Hide preview content but keep action buttons visible
if (els.preview) {
  els.preview.style.opacity = '0';
  els.preview.style.pointerEvents = 'none';
}
if (els.emptyPreview) {
  els.emptyPreview.style.display = 'none';
}
// Hide filters and OCR during edit
if (els.filterMenu?.parentElement) {
  els.filterMenu.parentElement.style.display = 'none';
}
if (els.optionsMenu?.parentElement) {
  els.optionsMenu.parentElement.style.display = 'none';
}
if (els.ocrText) {
  els.ocrText.style.display = 'none';
}
// Dim the sheet backdrop to focus on camera
if (els.sheet) {
  els.sheet.style.background = 'rgba(0, 0, 0, 0.3)';
}
if (els.backdrop) {
  els.backdrop.style.opacity = '0.3';
}
// Hide non-edit action buttons
if (els.btnRetake) els.btnRetake.style.display = 'none';
if (els.btnSave) els.btnSave.style.display = 'none';
```

---

### 2. **Issue: Adjust Button Incorrectly Shown After Edit Cancel**

**Problem:**
- In `exitEditMode()`, the code unconditionally set `els.btnAdjust.hidden = false`
- If the user canceled the edit and no valid `originalQuad` exists, the button should remain hidden
- This could confuse users by showing an Edit button when there's nothing to edit

**Fix:**
- Check if `originalQuad` exists before showing the Adjust button
- Matches the same logic used in `captureWithQuad()`

**Code Changes (js/main.js):**
```javascript
// Before (line 652):
els.btnAdjust.hidden = false;

// After (lines 652-655):
// Only show Adjust button if we have a valid quad
if (els.btnAdjust) {
  els.btnAdjust.hidden = !originalQuad;
}
```

---

### 3. **Issue: Invalid CSS Selector for Edit Mode Actions**

**Problem:**
- CSS used `.cam-wrap.editing ~ .sheet .actions` selector
- The `~` (general sibling combinator) requires elements to be siblings
- `.cam-wrap` and `.sheet` are NOT siblings in the DOM structure
- Selector never matched, so styles were not applied

**Fix:**
- Removed invalid sibling combinator
- Applied styles directly to `.sheet .actions` and `.cam-wrap.editing`
- Added explicit z-index management for proper layering

**Code Changes (styles.css):**
```css
/* Before (lines 484-489):
.cam-wrap.editing ~ .sheet .actions {
  z-index: 19;
  background: rgba(14,17,24,0.95);
  backdrop-filter: blur(16px);
  pointer-events: auto;
}
*/

/* After (lines 483-495): */
/* Ensure actions are visible and prominent during edit mode */
.sheet .actions {
  pointer-events: auto; /* Always allow interaction with action buttons */
}

/* Enhanced visibility when camera is in edit mode */
body .cam-wrap.editing {
  z-index: 18; /* Bring camera view forward */
}

body .sheet .actions {
  z-index: 19; /* Keep action buttons above camera */
}
```

---

### 4. **Enhancement: Visual Feedback for Apply Button**

**Added:**
- Pulsing glow animation on Apply button during edit mode
- Makes it clear to users where to click to confirm changes

**Code Changes (styles.css):**
```css
.sheet .actions #btnApply {
  font-weight: 700;
  letter-spacing: 0.3px;
  box-shadow: 0 2px 8px rgba(72, 255, 140, 0.3);
  animation: pulseGlow 2s ease-in-out infinite;
}

@keyframes pulseGlow {
  0%, 100% { 
    box-shadow: 0 2px 8px rgba(72, 255, 140, 0.3);
  }
  50% { 
    box-shadow: 0 2px 12px rgba(72, 255, 140, 0.5), 0 0 20px rgba(72, 255, 140, 0.2);
  }
}
```

---

## Z-Index Hierarchy (Updated)

Proper stacking order to prevent overlaps:

1. **50** - Loader overlay (highest)
2. **20** - Edit mode overlay & dropdown menus
3. **19** - Action buttons (Apply/Cancel/Retake/Save)
4. **18** - Camera view when editing
5. **17** - Sheet actions (default)
6. **16** - Filters & OCR textarea
7. **15** - Sheet container
8. **14** - Backdrop
9. **10** - Top bar
10. **9** - Callout
11. **2** - Preview canvas
12. **1** - Empty preview message

---

## Testing Checklist

- [x] Enter edit mode - Apply and Cancel buttons visible
- [x] Apply changes - buttons work correctly
- [x] Cancel changes - buttons work correctly
- [x] Edit mode shows only relevant controls
- [x] Non-edit buttons (Retake/Save) hidden during edit
- [x] Preview content hidden during edit
- [x] Filters and OCR hidden during edit
- [x] Adjust button only shown when originalQuad exists
- [x] All UI elements properly restored after exiting edit mode
- [x] No z-index conflicts causing overlaps
- [x] Apply button has visual feedback (pulsing glow)

---

## Summary

**All overlap issues between edit mode and actions have been resolved:**

✅ Apply and Cancel buttons now remain visible during edit mode  
✅ Proper button visibility state management  
✅ Fixed CSS selectors for correct styling  
✅ Enhanced visual feedback for better UX  
✅ Proper z-index hierarchy prevents overlaps  
✅ Clean separation of edit and preview modes  

The edit mode workflow is now fully functional and provides a clear, unobstructed editing experience.
