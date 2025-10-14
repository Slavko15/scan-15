# Edit Dots Review Summary

**Date:** 2025-10-14  
**Review Request:** Check if edit dots show captured image and if all dots are correct

---

## Quick Answer

❌ **NO** - The edit dots do NOT show on the captured image  
❌ **NO** - The dots are NOT always correct  

### What's Actually Happening:

```
┌─────────────────────────────────────────────────┐
│  YOU CAPTURE:          YOU SEE IN EDIT MODE:   │
│                                                 │
│  📄 Document at        📹 LIVE camera feed     │
│     position A         (may have moved to B)   │
│                                                 │
│  ◉────◉                     ◉────?             │
│  │ DOC│                     ?                  │
│  ◉────◉                Document moved here     │
│                                  ↓             │
│                             ◉────?             │
│                         Dots don't align! ❌   │
└─────────────────────────────────────────────────┘
```

---

## Issue Details

### What SHOULD Happen:
1. User captures document 📸
2. Clicks "Edit" button ✏️
3. Sees the **CAPTURED IMAGE** (frozen frame)
4. Dots appear **perfectly aligned** with document corners
5. User drags dots to adjust
6. Applies changes ✅

### What ACTUALLY Happens:
1. User captures document 📸
2. Clicks "Edit" button ✏️
3. Sees the **LIVE CAMERA FEED** (still running!) 📹
4. Dots appear at **old position** from capture time
5. If camera moved, dots don't align with anything ❌
6. Very confusing experience! 🤷

---

## Technical Details

### Code Analysis:

**During Edit Mode (line 593-596 in `js/main.js`):**
```javascript
// The captured image is HIDDEN:
if (els.preview) {
  els.preview.style.opacity = '0';  // ❌ Hidden!
  els.preview.style.pointerEvents = 'none';
}
```

**What's Visible:**
- ✅ Live camera feed (still running)
- ✅ Overlay canvas with green dots
- ❌ Captured image (hidden)

**Coordinate Issue:**
- `originalQuad` = corners at **capture time** in video coordinates
- `editQuad` = converted to overlay coordinates using **current camera**
- If camera moved → dots positioned based on stale data
- Result: Dots don't align with visible content

---

## Visual Proof

### DOM Stack During Edit Mode:
```
Sheet (z-index: 15) - dimmed background
├─ Preview Canvas (z-index: 2) - OPACITY: 0 ❌ HIDDEN
├─ Camera Feed (z-index: 18) - ✅ VISIBLE (live, may have moved)
└─ Overlay (z-index: 18) - ✅ VISIBLE (dots at old positions)
```

### What User Sees:
```
┌────────────────────────────────────┐
│         LIVE CAMERA VIEW           │
│                                    │
│  ◉ (dot from capture time)        │
│                                    │
│          📱 Phone moved            │
│          here after capture        │
│                                    │
│                            ◉       │
│   Document is somewhere else now   │
│   but dots show old position!      │
└────────────────────────────────────┘
        ↑                    ↑
    Old position      Where doc is now
    (dots here)      (no dots here!)
```

---

## Scenarios Where This Breaks

### Scenario 1: User Moves Camera (COMMON)
```
Capture: Document at center
Edit:    Camera panned right
Result:  Dots on left, document on right ❌
```

### Scenario 2: User Rotates Device (COMMON ON MOBILE)
```
Capture: Portrait mode
Edit:    Rotated to landscape
Result:  Dots in wrong orientation ❌
```

### Scenario 3: Document Removed (COMMON)
```
Capture: Document on table
Edit:    Document picked up/moved
Result:  Dots on empty table ❌
```

### Scenario 4: User Accidentally Bumps Phone
```
Capture: Stable shot
Edit:    Phone shifted slightly
Result:  Dots misaligned ❌
```

---

## User Impact

### Confusion Level: 🔴 CRITICAL

**User thinks:** "I'll adjust the corners on my captured image"  
**User sees:** Live camera with dots in wrong places  
**User reaction:** "Why are the dots not on my document?!"  

### Usability: ❌ BROKEN

- Can't see what they're editing
- Dots don't match visible content
- No visual feedback of adjustments
- May give up on feature entirely

---

## The Fix (Proposed)

### Solution: Display Frozen Frame During Edit

**Store original frame at capture:**
```javascript
// In captureWithQuad() - save the frame
window.originalFrameForEdit = srcCanvas.cloneNode();
```

**Show frozen frame during edit:**
```javascript
// In enterEditMode() - display frozen frame
editFrameCanvas.drawImage(originalFrameForEdit, 0, 0);
editFrameCanvas.style.display = 'block';
els.cam.style.opacity = '0'; // Hide live camera
```

**Result:**
```
┌────────────────────────────────────┐
│      FROZEN CAPTURED FRAME         │
│  ┌──────────────────────────────┐  │
│  │ ◉──────────────────────────◉ │  │
│  │ │                          │ │  │
│  │ │    📄 DOCUMENT           │ │  │
│  │ │    (exactly as captured) │ │  │
│  │ │                          │ │  │
│  │ ◉──────────────────────────◉ │  │
│  └──────────────────────────────┘  │
│         ↑ Dots perfectly aligned!   │
└────────────────────────────────────┘
```

### Benefits:
✅ Dots align perfectly with document  
✅ User sees exactly what they captured  
✅ No confusion about what's being edited  
✅ Works even if camera moves  
✅ Matches user's mental model  

---

## Files Analysis

### Documents Created:
1. ✅ `EDIT_DOTS_ISSUE_ANALYSIS.md` - Detailed technical analysis
2. ✅ `EDIT_DOTS_FIX_PROPOSAL.md` - Complete implementation guide
3. ✅ `EDIT_DOTS_REVIEW_SUMMARY.md` - This summary (for you!)

### Key Code Locations:

**Problem Code:**
- `js/main.js` line 593-596: Hides preview canvas ❌
- `js/main.js` line 631: Draws overlay on live camera ❌
- `js/main.js` line 582: Uses current camera for coordinates ❌

**Fix Needed:**
- `js/main.js` line 324: Store original frame ✅
- `js/main.js` line 593+: Show frozen frame instead ✅
- `index.html`: Add editFrame canvas element ✅
- `styles.css`: Style editFrame canvas ✅

---

## Answers to Your Questions

### Q1: Do edit dots show the captured image?
**A: ❌ NO**

The dots show on the **live camera feed**, not the captured image.  
The captured image is hidden (`opacity: 0`) during edit mode.

### Q2: Are all dots correct?
**A: ❌ NO**

The dots show positions from **capture time**, but displayed on the **current camera view**.  
If the camera has moved even slightly, the dots won't align with any visible document.

---

## Recommendation

🔴 **Critical Issue - Should be fixed immediately**

**Priority:** HIGH  
**Complexity:** Medium (~40 lines of code)  
**Impact:** Fixes broken UX for edit feature  

**Next Steps:**
1. Review the detailed fix proposal in `EDIT_DOTS_FIX_PROPOSAL.md`
2. Implement frozen frame storage and display
3. Test with camera movement scenarios
4. Verify dots align perfectly with captured document

---

## Summary

The edit mode currently shows dots on a **live camera feed** that may have moved since capture, not on the **frozen captured image**. This creates a confusing UX where dots don't align with any visible content.

**The fix:** Store and display the original captured frame (frozen) during edit mode, ensuring dots always align perfectly with the document being edited.

See `EDIT_DOTS_FIX_PROPOSAL.md` for complete implementation details.

---

**Reviewed by:** AI Code Reviewer  
**Date:** 2025-10-14  
**Status:** 🔴 Critical issue identified - fix recommended
