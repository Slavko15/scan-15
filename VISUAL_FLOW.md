# Visual Flow Diagram - Receipt Scanner

## 🔄 Complete User Flow

```
┌─────────────────────────────────────────────────────────────────┐
│                         APP STARTUP                              │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │  LOADER OVERLAY (z-index: 50)                            │  │
│  │  ┌────────────────────────────────────────────────────┐  │  │
│  │  │  [Spinner] Loading OpenCV…                         │  │  │
│  │  │  First load can take 5–15s on mobile.             │  │  │
│  │  └────────────────────────────────────────────────────┘  │  │
│  └──────────────────────────────────────────────────────────┘  │
│                           ↓                                      │
│              [Camera Permission Request]                         │
│                           ↓                                      │
│              [Initialize Detection Loop]                         │
│                           ↓                                      │
│                    [Hide Loader]                                 │
└──────────────────────────────────────────────────────────────────┘
                             ↓
┌─────────────────────────────────────────────────────────────────┐
│                    PHASE 1: CAMERA VIEW                          │
│  ┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓  │
│  ┃ Topbar (z-index: 10)                                    ┃  │
│  ┃ [Scanner]                         [Status: Camera ready]┃  │
│  ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛  │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │ Camera View (fullscreen)                                 │  │
│  │                                                           │  │
│  │  [Live video feed from back camera]                      │  │
│  │                                                           │  │
│  │  Overlay Canvas (transparent)                            │  │
│  │  • Detection quad drawn in real-time                     │  │
│  │  • Green when stable, yellow when unstable               │  │
│  │                                                           │  │
│  │  ┌──────────────────────────────┐                        │  │
│  │  │ 🎯 Focusing… Hold steady…   │ ← Callout (z-index: 9) │  │
│  │  └──────────────────────────────┘                        │  │
│  │                                                           │  │
│  │                                                           │  │
│  │  ┌────────────────────────────────────────────────┐      │  │
│  │  │[Torch][Focus][Auto][Capture][OCR]              │      │  │
│  │  └────────────────────────────────────────────────┘      │  │
│  │                    Controls (bottom)                      │  │
│  └──────────────────────────────────────────────────────────┘  │
│                                                                  │
│  sheet.hidden = true ✓                                          │
│  backdrop.hidden = true ✓                                       │
└──────────────────────────────────────────────────────────────────┘
                             ↓
                    [User clicks CAPTURE]
                             ↓
┌─────────────────────────────────────────────────────────────────┐
│                  TRANSITION: CAPTURE MOMENT                      │
│                                                                  │
│  1. Flash effect: white overlay fades in/out (150ms)           │
│  2. Vibration feedback (30ms)                                   │
│  3. Capture video frame                                         │
│  4. Apply perspective transform                                 │
│  5. Process image (enhance, shadow removal, super-res)          │
│  6. Render to preview canvas                                    │
│  7. Show preview sheet                                          │
│                                                                  │
│  Duration: ~500ms (without super-res)                           │
└──────────────────────────────────────────────────────────────────┘
                             ↓
┌─────────────────────────────────────────────────────────────────┐
│                  PHASE 2: PREVIEW MODE                           │
│  ┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓  │
│  ┃ Backdrop (z-index: 14) - dims camera underneath         ┃  │
│  ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛  │
│  ┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓  │
│  ┃ Sheet (z-index: 15, position: fixed, fullscreen)        ┃  │
│  ┃                                                          ┃  │
│  ┃  ┌────────────────────────────────────────┐             ┃  │
│  ┃  │ [Filter: Grayscale ▾] [Options ▾]     │ (z:16)      ┃  │
│  ┃  └────────────────────────────────────────┘             ┃  │
│  ┃                                                          ┃  │
│  ┃            ┌────────────────────┐                       ┃  │
│  ┃            │                    │                       ┃  │
│  ┃            │  [Cropped Image]   │ (z:2)                ┃  │
│  ┃            │   Grayscale Filter │                       ┃  │
│  ┃            │                    │                       ┃  │
│  ┃            └────────────────────┘                       ┃  │
│  ┃                                                          ┃  │
│  ┃  ┌────────────────────────────────────────┐             ┃  │
│  ┃  │ OCR output…                           │ (z:16)      ┃  │
│  ┃  └────────────────────────────────────────┘             ┃  │
│  ┃                                                          ┃  │
│  ┃  ┌────────────────────────────────────────┐             ┃  │
│  ┃  │[Edit Corners][Retake][Save]            │ (z:17)      ┃  │
│  ┃  └────────────────────────────────────────┘             ┃  │
│  ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛  │
│                                                                  │
│  sheet.hidden = false ✓                                         │
│  backdrop.hidden = false ✓                                      │
│  emptyPreview.classList = 'hidden' ✓                            │
└──────────────────────────────────────────────────────────────────┘
                             ↓
                     ┌───────┴───────┐
                     ↓               ↓
        ┌────────────────┐  ┌────────────────┐
        │ FILTER OPTIONS │  │  EDIT CORNERS  │
        └────────────────┘  └────────────────┘
                ↓                     ↓
┌───────────────────────────┐  ┌──────────────────────────────┐
│ Click [Filter: ... ▾]     │  │ Click [Edit Corners]         │
│                           │  │                              │
│ ┌───────────────────────┐│  │ ┌──────────────────────────┐│
│ │ [Original]           ││  │ │ 1. Pause detection       ││
│ │ [Grayscale] ✓        ││  │ │ 2. Overlay becomes       ││
│ │ [Binarize]           ││  │ │    interactive           ││
│ └───────────────────────┘│  │ │ 3. Show corner handles   ││
│  Dropdown (z-index: 20)   │  │ │ 4. Dim preview (0.3)     ││
│                           │  │ │ 5. Show [Apply][Cancel]  ││
│ Effect: Real-time render  │  │ └──────────────────────────┘│
└───────────────────────────┘  │                              │
                               │ User drags corners:          │
┌───────────────────────────┐  │ • Touch threshold: 50px      │
│ Click [Options ▾]         │  │ • Mouse threshold: 40px      │
│                           │  │                              │
│ ┌───────────────────────┐│  │ Click [Apply]:               │
│ │ [✓] Enhance          ││  │ • Re-crop with new quad      │
│ │ [✓] Shadow           ││  │ • Resume detection           │
│ │ [✓] Hi-Res           ││  │                              │
│ │ [ ] Super-Res        ││  │ Click [Cancel]:              │
│ └───────────────────────┘│  │ • Discard changes            │
│  Dropdown (z-index: 20)   │  │ • Resume detection           │
│                           │  └──────────────────────────────┘
│ Applied at capture time   │
└───────────────────────────┘

                             ↓
                    ┌────────┴────────┐
                    ↓                 ↓
          ┌──────────────┐   ┌───────────────┐
          │  RUN OCR     │   │  SAVE / RETAKE│
          └──────────────┘   └───────────────┘
                  ↓                   ↓
    ┌────────────────────────┐  ┌──────────────────────────┐
    │ Click [OCR]            │  │ Click [Save]             │
    │                        │  │ • Download as JPEG (90%) │
    │ 1. Load Tesseract      │  │ • File: scan.jpg         │
    │ 2. Recognize text      │  └──────────────────────────┘
    │ 3. Display in textarea │           ↓
    │                        │  ┌──────────────────────────┐
    │ Textarea expands:      │  │ Click [Retake]           │
    │ • Min: 100px          │  │                          │
    │ • Max: 200px          │  │ 1. Clear cropped canvas  │
    │ • Resizable           │  │ 2. Show empty state      │
    └────────────────────────┘  │ 3. Resume detection loop │
                                │ 4. Sheet stays visible   │
                                └──────────────────────────┘
                                           ↓
                              ┌─────────────────────────┐
                              │  BACK TO CAMERA VIEW    │
                              │  (Ready for next scan)  │
                              └─────────────────────────┘
```

---

## 🎬 State Transitions Matrix

```
┌──────────────┬────────────────┬──────────────┬─────────────┐
│ Current State│ Action         │ Next State   │ UI Changes  │
├──────────────┼────────────────┼──────────────┼─────────────┤
│ INIT         │ boot()         │ CAMERA       │ Show camera │
│              │                │              │ Start loop  │
├──────────────┼────────────────┼──────────────┼─────────────┤
│ CAMERA       │ btnCapture     │ PREVIEW      │ Show sheet  │
│              │                │              │ Show backdrop│
├──────────────┼────────────────┼──────────────┼─────────────┤
│ CAMERA       │ btnAuto toggle │ CAMERA_AUTO  │ btn.primary │
├──────────────┼────────────────┼──────────────┼─────────────┤
│ CAMERA_AUTO  │ stable>15      │ PREVIEW      │ Auto capture│
├──────────────┼────────────────┼──────────────┼─────────────┤
│ PREVIEW      │ btnFilter      │ PREVIEW      │ Render w/   │
│              │                │              │ new filter  │
├──────────────┼────────────────┼──────────────┼─────────────┤
│ PREVIEW      │ btnAdjust      │ EDIT         │ Pause detect│
│              │                │              │ Enable drag │
├──────────────┼────────────────┼──────────────┼─────────────┤
│ EDIT         │ btnApply       │ PREVIEW      │ Re-crop     │
│              │                │              │ Resume loop │
├──────────────┼────────────────┼──────────────┼─────────────┤
│ EDIT         │ btnCancel      │ PREVIEW      │ Discard edit│
│              │                │              │ Resume loop │
├──────────────┼────────────────┼──────────────┼─────────────┤
│ PREVIEW      │ btnOcr         │ PREVIEW      │ Show OCR    │
│              │                │              │ in textarea │
├──────────────┼────────────────┼──────────────┼─────────────┤
│ PREVIEW      │ btnSave        │ PREVIEW      │ Download    │
├──────────────┼────────────────┼──────────────┼─────────────┤
│ PREVIEW      │ btnRetake      │ CAMERA       │ Show empty  │
│              │                │              │ Resume loop │
└──────────────┴────────────────┴──────────────┴─────────────┘
```

---

## 📊 Z-Index Visual Stack

```
         ┌─────────────────────────────────────────┐
         │  LOADER (z:50)                          │ ← Topmost
         │  [Spinner] Loading OpenCV…              │
         └─────────────────────────────────────────┘
                          ↓ (hides after load)
         
         ┌─────────────────────────────────────────┐
         │  DROPDOWN MENUS (z:20)                  │
         │  • Filter dropdown                      │
         │  • Options dropdown                     │
         └─────────────────────────────────────────┘
                          ↓
         
         ┌─────────────────────────────────────────┐
         │  ACTION BUTTONS (z:17)                  │
         │  [Edit][Apply][Cancel][Retake][Save]    │
         └─────────────────────────────────────────┘
                          ↓
         
         ┌─────────────────────────────────────────┐
         │  FILTERS & OCR (z:16)                   │
         │  • Filter/Options buttons               │
         │  • OCR textarea                         │
         └─────────────────────────────────────────┘
                          ↓
         
         ┌─────────────────────────────────────────┐
         │  PREVIEW SHEET (z:15)                   │
         │  • Fullscreen overlay                   │
         │  • Contains preview canvas              │
         └─────────────────────────────────────────┘
                          ↓
         
         ┌─────────────────────────────────────────┐
         │  BACKDROP (z:14)                        │
         │  • Dims camera view                     │
         │  • Semi-transparent black               │
         └─────────────────────────────────────────┘
                          ↓
         
         ┌─────────────────────────────────────────┐
         │  TOPBAR (z:10)                          │
         │  [Scanner]          [Status: ...]       │
         └─────────────────────────────────────────┘
                          ↓
         
         ┌─────────────────────────────────────────┐
         │  CALLOUT (z:9)                          │
         │  "Hold steady…"                         │
         └─────────────────────────────────────────┘
                          ↓
         
         ┌─────────────────────────────────────────┐
         │  PREVIEW CANVAS (z:2)                   │
         │  • Inside sheet                         │
         └─────────────────────────────────────────┘
                          ↓
         
         ┌─────────────────────────────────────────┐
         │  EMPTY PREVIEW (z:1)                    │
         │  📸 Capture Preview                     │
         └─────────────────────────────────────────┘
                          ↓
         
         ┌─────────────────────────────────────────┐
         │  CAMERA VIEW (z:0, implicit)            │ ← Base layer
         │  • Video element                        │
         │  • Overlay canvas                       │
         │  • Control buttons                      │
         └─────────────────────────────────────────┘
```

---

## 🔄 Dropdown Mutual Exclusion Logic

```
┌──────────────────────────────────────────────────────────────┐
│                   DROPDOWN BEHAVIOR                           │
└──────────────────────────────────────────────────────────────┘

User clicks [Filter: Grayscale ▾]:
  ├─ Is filterMenu hidden?
  │   ├─ YES:
  │   │   ├─ Close optionsMenu
  │   │   ├─ Set btnOptions text → "Options ▾"
  │   │   └─ Show filterMenu
  │   └─ NO:
  │       └─ Hide filterMenu
  └─ Update btnFilter text with arrow direction

User clicks [Options ▾]:
  ├─ Is optionsMenu hidden?
  │   ├─ YES:
  │   │   ├─ Close filterMenu
  │   │   ├─ Set btnFilter text → "Filter: [mode] ▾"
  │   │   └─ Show optionsMenu
  │   └─ NO:
  │       └─ Hide optionsMenu
  └─ Update btnOptions text with arrow direction

Click outside dropdown:
  └─ Close all open dropdowns
      ├─ Hide filterMenu
      └─ Hide optionsMenu

Result: Only ONE dropdown can be visible at any time ✓
```

---

**This visual documentation complements FLOW_DOCUMENTATION.md**
