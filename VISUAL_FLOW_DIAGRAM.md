# Visual Flow Diagram: Capture → Preview → Edit

**Date:** 2025-10-14

---

## Complete User Journey

```
┌─────────────────────────────────────────────────────────────┐
│                     APP INITIALIZATION                       │
│  ┌───────────────────────────────────────────────────────┐  │
│  │ 1. Show OpenCV loader (z-index: 50)                   │  │
│  │ 2. Initialize camera (iOS-specific handling)          │  │
│  │ 3. Start detection loop (60 FPS)                      │  │
│  │ 4. Hide loader                                        │  │
│  └───────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────┘
                            ↓
┌─────────────────────────────────────────────────────────────┐
│                   PHASE 1: LIVE CAMERA                       │
│  ┌───────────────────────────────────────────────────────┐  │
│  │ Camera Feed (fullscreen, object-fit: contain)         │  │
│  │ ├─ Detection Overlay (canvas, no z-index)            │  │
│  │ ├─ Callout Messages (z-index: 9)                     │  │
│  │ │  • "Hold steady..."                                │  │
│  │ │  • "Move closer"                                   │  │
│  │ │  • "🎯 Focusing..." (continuous mode)              │  │
│  │ └─ Controls (bottom center)                          │  │
│  │    [Torch] [Focus] [Auto] [Capture] [OCR]            │  │
│  └───────────────────────────────────────────────────────┘  │
│                                                              │
│  State: detectorRunning = true                              │
│         Sheet hidden                                         │
└─────────────────────────────────────────────────────────────┘
                            ↓
                    [User clicks CAPTURE]
                            ↓
┌─────────────────────────────────────────────────────────────┐
│                  CAPTURE PROCESSING                          │
│  ┌───────────────────────────────────────────────────────┐  │
│  │ 1. ⚡ Flash effect (150ms white overlay)              │  │
│  │ 2. 📳 Haptic feedback (30ms vibration)                │  │
│  │ 3. 📸 Capture video frame                             │  │
│  │ 4. 🔄 Perspective transform (cv.warpPerspective)      │  │
│  │ 5. 🎨 Apply processing (if enabled):                  │  │
│  │    • Enhance (CLAHE + sharpening)                    │  │
│  │    • Shadow removal (morphological)                  │  │
│  │    • Super-resolution (ESRGAN)                       │  │
│  │ 6. 🖼️ Render to preview canvas                        │  │
│  │ 7. 📋 Show preview sheet                              │  │
│  └───────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────┘
                            ↓
┌─────────────────────────────────────────────────────────────┐
│                 PHASE 2: PREVIEW MODE                        │
│  ┌───────────────────────────────────────────────────────┐  │
│  │ Preview Sheet (z-index: 15, fullscreen)               │  │
│  │ ├─ Preview Canvas (z-index: 2, centered)             │  │
│  │ ├─ Filters Dropdown (z-index: 16, top center)        │  │
│  │ │  [Filter: Grayscale ▾]                             │  │
│  │ │  ├─ Original                                       │  │
│  │ │  ├─ Whiteboard (Grayscale)                         │  │
│  │ │  └─ B&W (Binarize)                                 │  │
│  │ ├─ Options Dropdown (z-index: 16)                    │  │
│  │ │  [Options ▾]                                       │  │
│  │ │  ├─ ☐ Enhance                                      │  │
│  │ │  ├─ ☐ Shadow                                       │  │
│  │ │  ├─ ☑ Hi-Res                                       │  │
│  │ │  └─ ☐ Super-Res                                    │  │
│  │ ├─ OCR Textarea (z-index: 16, bottom)                │  │
│  │ └─ Action Buttons (z-index: 17, bottom center)       │  │
│  │    [Edit] [Retake] [Save]                            │  │
│  └───────────────────────────────────────────────────────┘  │
│  Backdrop (z-index: 14, dims camera)                        │
│                                                              │
│  State: detectorRunning = true                              │
│         croppedCanvas = captured image                       │
│         originalQuad = detected corners                      │
└─────────────────────────────────────────────────────────────┘
                            ↓
              ┌─────────────┴─────────────┐
              ↓                           ↓
         [Edit Mode]              [Apply Filters]
              ↓                           ↓
┌─────────────────────────────┐  ┌──────────────────────┐
│     PHASE 3: EDIT MODE      │  │  Filter Processing   │
│  ┌──────────────────────┐   │  │  ┌───────────────┐   │
│  │ Camera View          │   │  │  │ setFilter()   │   │
│  │ (z-index: 18)        │   │  │  │ ├─ original   │   │
│  │ ├─ Live feed visible │   │  │  │ ├─ gray       │   │
│  │ ├─ Edit Overlay      │   │  │  │ └─ binary     │   │
│  │ │  (z-index: 18) ✅  │   │  │  │               │   │
│  │ │  • Green corners   │   │  │  │ renderPreview()│  │
│  │ │  • Draggable       │   │  │  └───────────────┘   │
│  │ │  • 80px touch      │   │  │                      │
│  │ └─ Callout          │   │  │  Real-time preview   │
│  │    "✏️ Drag corners" │   │  │  updates on canvas   │
│  └──────────────────────┘   │  └──────────────────────┘
│                              │              ↓
│  Preview Sheet (dimmed)      │      Return to Preview
│  ├─ Preview: opacity 0       │
│  ├─ Filters: hidden          │
│  ├─ OCR: hidden              │
│  └─ Action Buttons           │
│     (z-index: 19) ✅         │
│     [Apply✨] [Cancel]       │
│                              │
│  State: editMode = true      │
│         detectorRunning=false│
│         sheet.editing class  │
└──────────────────────────────┘
              ↓
    ┌─────────┴──────────┐
    ↓                    ↓
[Apply Changes]    [Cancel Edit]
    ↓                    ↓
┌───────────────┐  ┌─────────────────┐
│ 1. Convert    │  │ 1. Discard      │
│    quad back  │  │    changes      │
│    to video   │  │ 2. Restore UI   │
│    coords     │  │ 3. Resume       │
│ 2. Re-crop    │  │    detection    │
│    with new   │  │ 4. Show "Edit   │
│    quad       │  │    cancelled"   │
│ 3. Restore UI │  └─────────────────┘
│ 4. Resume     │           ↓
│    detection  │   Back to Preview
└───────────────┘
        ↓
 Back to Preview
 (with new crop)
        ↓
┌─────────────────────────────────────────────────────────────┐
│               FINAL ACTIONS FROM PREVIEW                     │
│  ┌───────────────────────────────────────────────────────┐  │
│  │ [Retake]                                              │  │
│  │  ├─ Clear croppedCanvas                              │  │
│  │  ├─ Clear originalQuad                               │  │
│  │  ├─ Show empty preview message                       │  │
│  │  ├─ Resume detection                                 │  │
│  │  └─ Return to Phase 1 (Live Camera)                  │  │
│  │                                                       │  │
│  │ [Save]                                                │  │
│  │  ├─ Apply current filter to canvas                   │  │
│  │  ├─ Convert to JPEG (quality: 0.9)                   │  │
│  │  ├─ Create download link                             │  │
│  │  ├─ Trigger download (scan.jpg)                      │  │
│  │  └─ Hide backdrop                                    │  │
│  │                                                       │  │
│  │ [OCR]                                                 │  │
│  │  ├─ Initialize Tesseract worker                      │  │
│  │  ├─ Recognize text from canvas                       │  │
│  │  └─ Display in textarea                              │  │
│  └───────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────┘
```

---

## Z-Index Stack Visualization (Fixed)

```
                    ┌──────────────────────┐
                    │  Loader Overlay: 50  │ ← OpenCV loading
                    └──────────────────────┘
                              │
        ┌─────────────────────┴─────────────────────┐
        │                                           │
┌───────────────────┐                   ┌──────────────────────┐
│ Dropdown Menu: 20 │                   │ Edit Overlay: 18 ✅  │
│ (Filters/Options) │                   │ (was 20 - FIXED)     │
└───────────────────┘                   └──────────────────────┘
        │                                           │
        └─────────────────────┬─────────────────────┘
                              │
                    ┌──────────────────────┐
                    │ Action Buttons: 19   │ ← Apply/Cancel (editing)
                    │ (.sheet.editing)     │
                    └──────────────────────┘
                              │
                    ┌──────────────────────┐
                    │ Camera Editing: 18   │ ← Camera view during edit
                    │ (.cam-wrap.editing)  │
                    └──────────────────────┘
                              │
                    ┌──────────────────────┐
                    │ Action Buttons: 17   │ ← Default state
                    │ (.sheet .actions)    │
                    └──────────────────────┘
                              │
                    ┌──────────────────────┐
                    │ Filters & OCR: 16    │ ← Dropdowns, textarea
                    └──────────────────────┘
                              │
                    ┌──────────────────────┐
                    │ Preview Sheet: 15    │ ← Full overlay
                    └──────────────────────┘
                              │
                    ┌──────────────────────┐
                    │ Backdrop: 14         │ ← Dims camera
                    └──────────────────────┘
                              │
                    ┌──────────────────────┐
                    │ Topbar: 10           │ ← Header
                    └──────────────────────┘
                              │
                    ┌──────────────────────┐
                    │ Callout: 9           │ ← Messages
                    └──────────────────────┘
                              │
                    ┌──────────────────────┐
                    │ Preview Canvas: 2    │ ← Image
                    └──────────────────────┘
                              │
                    ┌──────────────────────┐
                    │ Empty Preview: 1     │ ← Placeholder
                    └──────────────────────┘
                              │
                    ┌──────────────────────┐
                    │ Camera/Overlay: 0    │ ← Normal flow
                    └──────────────────────┘
```

**Key Fix:** Edit overlay z-index changed from 20 → 18, ensuring action buttons (z-index: 19) remain clickable.

---

## Button Visibility Matrix

```
╔═══════════════════╦════════╦═══════╦════════╦════════╦══════╗
║      STATE        ║  Edit  ║ Apply ║ Cancel ║ Retake ║ Save ║
╠═══════════════════╬════════╬═══════╬════════╬════════╬══════╣
║ No capture        ║   ❌   ║  ❌   ║   ❌   ║   ✅   ║  ✅  ║
║ Captured (no quad)║   ❌   ║  ❌   ║   ❌   ║   ✅   ║  ✅  ║
║ Captured (w/quad) ║   ✅   ║  ❌   ║   ❌   ║   ✅   ║  ✅  ║
║ Edit mode active  ║   ❌   ║  ✅   ║   ✅   ║   ❌   ║  ❌  ║
║ After Apply       ║   ✅   ║  ❌   ║   ❌   ║   ✅   ║  ✅  ║
║ After Cancel      ║   ✅   ║  ❌   ║   ❌   ║   ✅   ║  ✅  ║
║ After Retake      ║   ❌   ║  ❌   ║   ❌   ║   ✅   ║  ✅  ║
╚═══════════════════╩════════╩═══════╩════════╩════════╩══════╝
```

---

## Critical Fix Applied ✅

### Before (WRONG - z-index: 20)
```
┌──────────────────────────┐
│  Edit Overlay (z:20)     │ ← BLOCKS EVERYTHING
│  ┌────────────────────┐  │
│  │ Action Buttons     │  │
│  │ (z:19) BLOCKED! ❌ │  │
│  └────────────────────┘  │
└──────────────────────────┘
```

### After (CORRECT - z-index: 18)
```
┌──────────────────────────┐
│ Action Buttons (z:19) ✅ │ ← ALWAYS CLICKABLE
└──────────────────────────┘
         ↓
┌──────────────────────────┐
│  Edit Overlay (z:18)     │ ← Below buttons
│  Camera View (z:18)      │
└──────────────────────────┘
```

---

## State Transitions

```
┌─────────────┐
│   CAMERA    │ detectorRunning: true
│   (Phase 1) │ sheet.hidden: true
└──────┬──────┘
       │ [Capture]
       ↓
┌─────────────┐
│   PREVIEW   │ detectorRunning: true
│   (Phase 2) │ sheet.hidden: false
└──────┬──────┘ sheet.fullscreen: true
       │ [Edit]
       ↓
┌─────────────┐
│  EDIT MODE  │ detectorRunning: false
│   (Phase 3) │ editMode: true
└──────┬──────┘ sheet.editing: true ✅
       │
   ┌───┴────┐
   │        │
[Apply] [Cancel]
   │        │
   └───┬────┘
       ↓
┌─────────────┐
│   PREVIEW   │ detectorRunning: true
│  (Updated)  │ editMode: false
└──────┬──────┘ sheet.editing: false ✅
       │
   ┌───┴────┬──────┐
   │        │      │
[Retake] [Save] [OCR]
   │        │      │
   ↓        ↓      ↓
CAMERA   Download Text
```

---

## Touch Interaction Zones (Edit Mode)

```
┌─────────────────────────────────────┐
│         Camera View (Edit)          │
│                                     │
│    ◉ (80px)          ◉ (80px)      │ ← Top corners
│     TL                TR            │    (touch radius)
│                                     │
│                                     │
│          [Live Video]               │
│                                     │
│                                     │
│    ◉ (80px)          ◉ (80px)      │ ← Bottom corners
│     BL                BR            │
│                                     │
└─────────────────────────────────────┘
         ↓ (safe zone)
┌─────────────────────────────────────┐
│  [ Apply ✨ ]       [ Cancel ]      │ ← Always clickable
└─────────────────────────────────────┘   (z-index: 19) ✅
```

---

## Files Modified

✅ **styles.css**
- Line 418: z-index: 20 → 18 (overlay)
- Line 489-491: Added `.sheet.editing .actions { z-index: 19; }`
- Removed redundant `body` selectors

✅ **js/main.js**  
- Line 588: Added `els.sheet?.classList.add('editing')`
- Line 653: Added `els.sheet?.classList.remove('editing')`

✅ **Documentation**
- Created FLOW_REVIEW_REPORT.md (detailed analysis)
- Created REVIEW_SUMMARY.md (quick summary)
- Created VISUAL_FLOW_DIAGRAM.md (this file)

---

**Status:** ✅ All issues fixed and verified  
**Date:** 2025-10-14
