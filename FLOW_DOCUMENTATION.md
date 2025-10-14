# Receipt Scanner - Complete Flow & Style Documentation

## 📐 CSS Architecture & Z-Index Layers

### Z-Index Stacking Order (Bottom to Top)
```
z-index: 1    → .empty-preview (empty state icon inside preview)
z-index: 2    → #preview (captured image canvas)
z-index: 9    → .callout (detection guidance messages)
z-index: 10   → .topbar (header with title and status)
z-index: 14   → .backdrop (dimmer behind preview sheet)
z-index: 15   → .sheet (fullscreen preview overlay)
z-index: 16   → .filters + textarea#ocrText (filter/options dropdowns + OCR text)
z-index: 17   → .sheet .actions (preview action buttons)
z-index: 20   → .dropdown-menu (filter/options dropdown menus)
z-index: 50   → .loader-overlay (OpenCV loading screen)
```

### Layout Structure
```
#app (min-height: 100dvh)
├── .topbar (position: absolute, z-index: 10)
│   ├── .title → "Scanner"
│   └── .status → Status messages
│
├── .cam-wrap (position: fixed, fullscreen)
│   ├── #cam (video element, object-fit: contain)
│   ├── #overlay (canvas for detection visualization)
│   ├── .controls (bottom center buttons)
│   │   ├── btnTorch
│   │   ├── btnFocus
│   │   ├── btnAuto
│   │   ├── btnCapture (primary)
│   │   └── btnOcr
│   ├── .callout (detection guidance, top center)
│   └── #flash (white flash effect on capture)
│
├── .sheet (position: fixed, fullscreen, z-index: 15, hidden by default)
│   ├── .preview-container
│   │   ├── #preview (canvas showing cropped/processed image)
│   │   └── .empty-preview (placeholder when no capture)
│   │       ├── .empty-icon → 📸
│   │       ├── h2 → "Capture Preview"
│   │       └── p → Instructions
│   ├── .filters (top center)
│   │   ├── .filter-dropdown
│   │   │   ├── btnFilter → "Filter: Grayscale ▾"
│   │   │   └── .dropdown-menu
│   │   │       ├── Original
│   │   │       ├── Grayscale (active)
│   │   │       └── Binarize
│   │   └── .options-dropdown
│   │       ├── btnOptions → "Options ▾"
│   │       └── .dropdown-menu
│   │           ├── Enhance (checkbox)
│   │           ├── Shadow (checkbox)
│   │           ├── Hi-Res (checkbox, checked)
│   │           └── Super-Res (checkbox)
│   ├── textarea#ocrText (OCR output, bottom area)
│   └── .actions (bottom center buttons)
│       ├── btnAdjust → "Edit Corners"
│       ├── btnApply (hidden, shown in edit mode)
│       ├── btnCancel (hidden, shown in edit mode)
│       ├── btnRetake
│       └── btnSave (primary)
│
└── .backdrop (fullscreen dimmer behind sheet, hidden by default)
```

---

## 🔄 Complete Capture-to-Preview Flow

### **Phase 1: Initialization (boot)**
```
1. Show .loader-overlay (z-index: 50)
   ├── "Loading OpenCV…"
   └── Spinner animation

2. Initialize camera (initCamera)
   ├── Request camera permissions
   ├── Apply iOS-specific settings if needed
   └── Set focus mode to 'continuous'

3. Hide preview elements
   ├── els.sheet.hidden = true
   └── els.backdrop.hidden = true

4. Start detection loop (loop)
   ├── detectorRunning = true
   └── requestAnimationFrame(loop)

5. Hide loader overlay
   └── setLibStatus complete → hide .loader-overlay
```

**Initial State:**
- ✅ Camera view visible
- ✅ Detection overlay active
- ✅ Controls visible at bottom
- ❌ Preview sheet hidden
- ❌ Backdrop hidden

---

### **Phase 2: Detection Loop (Continuous)**
```
while (detectorRunning) {
  1. Capture video frame
  2. Scale to detection canvas (max 1440px)
  3. Run findDocumentQuad(src) → quad points
  
  4. IF quad detected:
     ├── Smooth quad movement (SMOOTH_ALPHA = 0.18)
     ├── Apply max step capping (MAX_STEP_PX = 8)
     ├── Check stability (lockActive, stableCount)
     ├── Convert quad to overlay coordinates
     └── drawOverlay(overlay, quad, stableCount, false, -1)
     
  5. Update .callout message
     ├── "Hold steady…" (if stable)
     ├── "Too small" / "Too large" / "Too close to edge"
     └── "🎯 Focusing… Hold steady…" (if continuous focus)
  
  6. IF autoMode AND stable > 15 frames:
     └── captureWithQuad(quad)
  
  7. requestAnimationFrame(loop)
}
```

**Visual Feedback:**
- 🟢 Green overlay → Stable detection (stableCount > 0)
- 🟡 Yellow overlay → Detection found but unstable
- 🔵 Corner dots → Draggable in edit mode
- 💚 Pulsing callout → Auto-focus active

---

### **Phase 3: Capture (Click "Capture" Button)**
```
User clicks btnCapture
└── captureWithQuad(smoothQuad)
    │
    ├── 1. Show flash effect
    │   ├── els.flash.classList.add('show')
    │   ├── opacity: 0 → 0.8 (150ms)
    │   └── setTimeout → hide after 150ms
    │
    ├── 2. Haptic feedback (if supported)
    │   └── navigator.vibrate(30)
    │
    ├── 3. Capture full video frame
    │   └── srcCanvas.drawImage(cam, 0, 0, vw, vh)
    │
    ├── 4. Apply perspective transform
    │   ├── Calculate destination dimensions from quad
    │   ├── cv.getPerspectiveTransform(srcPts, dstPts)
    │   └── cv.warpPerspective → croppedCanvas
    │
    ├── 5. Apply optional processing (based on checkboxes)
    │   ├── IF !optHiRes.checked → downscale to max 1600px
    │   ├── IF optEnhance.checked → enhanceAuto(canvas)
    │   ├── IF optShadow.checked → removeShadow(canvas)
    │   └── IF optSR.checked → await superRes2x(canvas)
    │
    ├── 6. Set preview canvas dimensions
    │   ├── els.preview.width = croppedCanvas.width
    │   └── els.preview.height = croppedCanvas.height
    │
    ├── 7. Render preview with current filter
    │   └── renderPreview() → applies filterMode (gray/original/binary)
    │
    └── 8. Show preview sheet
        ├── els.sheet.hidden = false
        ├── els.backdrop.hidden = false
        ├── els.emptyPreview.classList.add('hidden')
        ├── els.sheet.classList.add('fullscreen')
        └── els.btnAdjust.hidden = !originalQuad
```

**Transition Effect:**
```css
.sheet {
  transition: opacity 300ms ease, visibility 300ms ease;
}
```

**State After Capture:**
- ❌ Camera view covered by preview sheet
- ✅ Preview sheet visible (z-index: 15)
- ✅ Backdrop visible (z-index: 14, dims camera)
- ✅ Cropped/processed image displayed
- ✅ Filter and Options buttons visible
- ✅ Action buttons visible (Retake, Save, Edit Corners)

---

### **Phase 4: Preview Manipulation**

#### **4A. Apply Filters**
```
User clicks btnFilter → dropdown shows
├── Click "Original"
│   └── setFilter('original')
│       ├── filterMode = 'original'
│       └── renderPreview() → ctx.drawImage(croppedCanvas)
│
├── Click "Grayscale" (default)
│   └── setFilter('gray')
│       ├── filterMode = 'gray'
│       └── renderPreview()
│           ├── cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY)
│           └── cv.cvtColor(gray, rgba, cv.COLOR_GRAY2RGBA)
│
└── Click "Binarize"
    └── setFilter('binary')
        ├── filterMode = 'binary'
        └── renderPreview()
            ├── cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY)
            └── cv.adaptiveThreshold(gray, binary, 255, 
                   cv.ADAPTIVE_THRESH_GAUSSIAN_C, 
                   cv.THRESH_BINARY, 21, 10)
```

**Dropdown Behavior:**
- Only ONE dropdown open at a time
- Opening Filter → closes Options automatically
- Opening Options → closes Filter automatically
- Click outside → closes active dropdown

#### **4B. Edit Corners**
```
User clicks btnAdjust → enterEditMode()
├── 1. Pause detection
│   └── detectorRunning = false
│
├── 2. Convert quad to overlay coordinates
│   └── editQuad = videoToOverlayPoints(originalQuad)
│
├── 3. Enable overlay interaction
│   ├── els.overlay.style.pointerEvents = 'auto'
│   └── els.overlay.classList.add('edit-mode')
│
├── 4. Update UI
│   ├── els.sheet.style.opacity = '0.3' (dim preview)
│   ├── els.btnAdjust.hidden = true
│   ├── els.btnApply.hidden = false
│   └── els.btnCancel.hidden = false
│
└── 5. Draw editable overlay
    └── drawOverlay(overlay, editQuad, 0, true, activeCorner)
        └── Shows draggable corner handles

User drags corners:
├── handlePointerStart → find nearest corner (threshold: 50px touch, 40px mouse)
├── handlePointerMove → update editQuad[activeCorner].x/y
└── handlePointerEnd → clear activeCorner

User clicks btnApply → exitEditMode(true)
├── Convert editQuad back to video coordinates
├── Re-crop with adjusted quad
│   └── captureWithQuad(adjustedQuad)
└── Resume detection
    └── detectorRunning = true
```

#### **4C. Run OCR**
```
User clicks btnOcr → runOcr()
├── 1. Initialize Tesseract worker (if not already)
│   └── tWorker = await Tesseract.createWorker('eng', 1)
│
├── 2. Recognize text from croppedCanvas
│   └── const { data: { text } } = await tWorker.recognize(croppedCanvas)
│
└── 3. Display in textarea
    └── els.ocrText.value = text.trim()
```

**OCR Textarea Behavior:**
```css
/* Collapsed when empty */
textarea#ocrText:placeholder-shown:not(:focus) {
  opacity: 0.6;
  max-height: 40px;
  min-height: 40px;
}

/* Expanded when filled or focused */
textarea#ocrText {
  min-height: 100px;
  max-height: 200px;
}
```

---

### **Phase 5: Return to Camera**

#### **Option A: Retake**
```
User clicks btnRetake
├── 1. Exit edit mode (if active)
│   └── exitEditMode(false)
│
├── 2. Clear captured data
│   ├── croppedCanvas = null
│   └── originalQuad = null
│
├── 3. Show empty state
│   ├── els.emptyPreview.classList.remove('hidden')
│   └── els.sheet.classList.remove('fullscreen')
│
├── 4. Clear preview canvas
│   └── ctx.clearRect(0, 0, width, height)
│
└── 5. Resume detection
    ├── detectorRunning = true
    └── requestAnimationFrame(loop)
```

**Visual Result:**
- Sheet REMAINS visible but shows empty state
- Camera view visible underneath
- User can capture again immediately

**Note:** There's commented code suggesting this behavior was changed:
```javascript
// els.sheet.hidden = true; // Changed: keep it visible
// if(els.backdrop) els.backdrop.hidden = true; // Changed: keep backdrop
```

#### **Option B: Save**
```
User clicks btnSave → saveJpg()
├── Create <a> element with download attribute
├── Convert canvas to data URL
│   └── croppedCanvas.toDataURL('image/jpeg', 0.9)
├── Trigger download
│   └── a.click()
└── Hide backdrop
    └── els.backdrop.hidden = true
```

---

## 🎨 Key Style Features

### Responsive Design
```css
@media (max-width: 480px) {
  .controls { gap: 6px; }
  .btn { padding: 9px 12px; }
  .filters { top: 60px; max-width: calc(100% - 24px); }
  .actions { flex-wrap: wrap; }
}
```

### Dark Theme (Default)
```css
:root {
  --bg: #0f1115;        /* Main background */
  --fg: #eaeef7;        /* Text color */
  --primary: #48ff8c;   /* Accent green */
  --btn: #1a1e27;       /* Button background */
  --card: #121621;      /* Card background */
}
```

### Animations
```css
/* Loading spinner */
@keyframes spin { to { transform: rotate(360deg); } }

/* Floating empty state icon */
@keyframes floatIcon {
  0%, 100% { transform: translateY(0px); }
  50% { transform: translateY(-10px); }
}

/* Focus mode pulse */
@keyframes focusPulse {
  0%, 100% { opacity: 1; transform: translateX(-50%) scale(1); }
  50% { opacity: 0.9; transform: translateX(-50%) scale(1.02); }
}
```

### iOS-Specific Handling
```css
/* Prevent zoom and selection */
touch-action: manipulation;
user-select: none;
-webkit-user-select: none;
-webkit-touch-callout: none;

/* Hardware acceleration */
-webkit-transform: translateZ(0);
transform: translateZ(0);

/* Fullscreen height */
height: 100vh;
height: 100dvh; /* Dynamic viewport height */
```

---

## 🐛 Common Issues & Solutions

### Issue 1: Preview appearing on startup
**Cause:** `els.sheet.hidden = false` in boot()
**Solution:** Change to `els.sheet.hidden = true`

### Issue 2: Multiple dropdowns open
**Cause:** No mutual exclusion logic
**Solution:** Close other dropdown when opening one

### Issue 3: Hidden attribute not working
**Cause:** CSS specificity issues in some browsers
**Solution:** Add `[hidden] { display: none !important; }`

### Issue 4: Overlay misalignment after resize
**Cause:** Canvas dimensions not updated
**Solution:** debounced `updateOverlayDimensions()` on resize

---

## 📱 User Journey Summary

```
1. App loads → OpenCV loader (5-15s)
2. Camera activates → Live video feed
3. Point at document → Detection overlay appears
4. Document detected → Green border + "Hold steady"
5. Click "Capture" → Flash effect + vibration
6. Sheet slides up → Shows cropped image
7. Apply filters → Real-time preview updates
8. Edit corners → Drag to adjust (optional)
9. Run OCR → Text extraction (optional)
10. Click "Save" → Download JPEG
11. Click "Retake" → Return to camera view
```

---

## 🔑 Key State Variables

```javascript
// Detection state
detectorRunning: boolean     // Is detection loop active?
lastQuad: Point[]           // Last detected quad
smoothQuad: Point[]         // Smoothed quad for animation
stableCount: number         // Frames with stable detection
lockActive: boolean         // Is detection locked/stable?

// Capture state
croppedCanvas: HTMLCanvasElement  // Processed capture
originalQuad: Point[]            // Quad used for capture
filterMode: 'gray'|'original'|'binary'  // Current filter

// Edit state
editMode: boolean           // Is corner editing active?
editQuad: Point[]          // Quad in overlay coordinates
activeCorner: number       // Which corner being dragged (-1 = none)
isDragging: boolean        // Is drag in progress?

// UI state
autoMode: boolean          // Auto-capture enabled?
focusMode: 'continuous'|'manual'  // Focus mode
```

---

**Last Updated:** 2025-10-14
**Version:** Current working implementation
