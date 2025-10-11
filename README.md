# Document Scanner Tuning UI

This project exposes every document-detection knob used by the OpenCV.js pipeline so that engineers can tune behaviour live while watching the camera feed. The interface supports mobile devices (bottom sheet) and desktop (right-hand dock), offers real-time overlays, and lets you capture/export presets.

## Getting Started

1. Install a local HTTPS dev server (Chrome requires secure origins for `getUserMedia`). Popular choices:
   - [`serve`](https://www.npmjs.com/package/serve): `npx serve --ssl-cert cert.pem --ssl-key key.pem .`
   - [`http-server`](https://www.npmjs.com/package/http-server): `npx http-server -S -C cert.pem -K key.pem .`
   - Any other HTTPS-capable static server.
2. Navigate to `https://localhost:<port>/index.html` on a camera-capable device.
3. Grant camera access when prompted. The UI will automatically start the rear camera (environment-facing where available).

> **Note:** OpenCV.js (`opencv.js` + `opencv.wasm`) streams from the official CDN. Keep an eye on network tooling if you need to pin to a different version.

## Supported Browsers

| Browser | Version | Notes |
| --- | --- | --- |
| Chrome / Edge (desktop) | Latest | Full functionality, including torch toggle when supported by the camera track. |
| Chrome (Android) | Latest | Works in mobile bottom-sheet layout. Torch toggle appears on devices that expose `MediaTrackCapabilities.torch`. |
| Safari (iOS/iPadOS) | 16+ | Works when served over HTTPS with `playsinline` and muted attributes. Torch toggle is shown when supported. |

## Controls Reference

Each control belongs to the stage in which it is applied inside `pipeline.js`.

| Group | Control | Stage |
| --- | --- | --- |
| Preprocessing | Blur type, Kernel size, Denoise strength | Applied before grayscale conversion on the RGBA frame (`preprocess` stage). |
| Preprocessing | Brightness, Contrast, Gamma | Scalar adjustment of the RGBA frame prior to grayscale. |
| Preprocessing | Morphology, Kernel, Iterations | Optional open/close pass on the grayscale mat. |
| Preprocessing | Grayscale method | Chooses between `cv.COLOR_RGBA2GRAY` and manual averaging. |
| Thresholding | Mode, Adaptive block size, C, Manual threshold, Invert | Controls the binary threshold pipeline feeding Canny (`threshold` stage). |
| Edge Detection | Canny low/high, Aperture | Configures the Canny edge detector. |
| Edge Detection | Edge dilation kernel/iterations | Dilates the edge map before contour search. |
| Contours | Retrieval mode | Chooses OpenCV retrieval (`RETR_LIST`/`RETR_EXTERNAL`). |
| Contours | Approx epsilon % | Epsilon parameter for `cv.approxPolyDP`. |
| Contours | Min contour area % | Screen-space area filter (ratio of frame). |
| Contours | Quad convexity check | Requires convex approximations. |
| Contours | Aspect ratio tolerance | Tightness of bounding rectangle ratio filtering. |
| Contours | Rectangularity min | Minimum (area / bounding-rect area). |
| Contours | Perspective score weight | Blends area score with `minAreaRect` perspective score. |
| Contours | Choose candidate | Selects `largest` or weighted best score. |
| Quad & Warp | Sort corners | Sorts 4-point polygon before warping. |
| Quad & Warp | Warp width/height | Output warp size (pixels). |
| Quad & Warp | Border mode | Warp border handling (`constant` or `replicate`). |
| Quad & Warp | Auto scale to A4 | Fits warp dimensions to approximate A4 ratio. |
| Post-Enhance | Paper enhance | Adaptive whitening + smoothing for a cleaner grayscale document base. |
| Post-Enhance | Sharpen amount | Strength for `addWeighted` sharpening. |
| Post-Enhance | Contrast stretch % | Histogram clipping before remap. |
| Post-Enhance | Unsharp radius/amount/threshold | Unsharp mask parameters. |
| Post-Enhance | CLAHE toggle + clip limit + tile grid | Local contrast enhancement (when available in the OpenCV build). |
| Overlays & Debug | Show edges/contours/candidates/best quad/diagnostics | Controls overlay rendering on top of the video, plus hover diagnostics. |

## Presets

The UI ships with presets in `presets.json`:

- Default
- High Contrast
- Low Light
- Crumpled
- Glossy
- Strict Quad
- Loose Quad

Selecting a preset updates all controls and applies immediately (with feedback in < 200 ms on mid-range hardware). Use “Save Preset” to download the current configuration as JSON, or “Load Preset” to import a JSON preset.

## Live Debugging Tools

- **Dual debug canvases:** Choose any two stages (Original → Enhanced) to monitor side-by-side. Rendering pauses automatically if FPS drops below 12.
- **Overlays:** Best quadrilateral (yellow), candidate quads (blue), all contours (white), and edge map overlay. Hovering candidates reveals diagnostics (area %, rectangularity, perspective, convexity).
- **Performance telemetry:** FPS, processing times, frame dimensions, and camera constraints/torch support are displayed alongside the preview.
- **Auto performance protection:** When FPS dips below 15, overlays pause first; if it continues under 12, debug canvases pause to recover throughput.

## Exporting

- **Export Current Frame:** Downloads the latest enhanced (or warped/original fallback) frame as PNG.
- **Export Settings:** Saves the current pipeline configuration (JSON) for sharing or versioning.
- **Local Persistence:** The most recent settings are cached in `localStorage` and restored on reload.

## Code Layout

| File | Purpose |
| --- | --- |
| `index.html` | Markup for camera preview, debug views, and responsive control sheet. |
| `styles.css` | Visual styling, responsive behaviour, and overlay treatments. |
| `pipeline.js` | OpenCV.js pipeline that generates intermediate mats, overlays, and metrics. |
| `controls.js` | Control creation, preset handling, state persistence, and UI bindings. |
| `app.js` | Application entry point: OpenCV loader, camera management, render loop, overlays, exports. |
| `presets.json` | Default tuning presets bundled with the app. |

## Development Tips

- Use Chrome DevTools’ “Sensors” panel to emulate different camera resolutions while tuning.
- If you need to point OpenCV.js to a self-hosted build, update `OPENCV_CDN` in `app.js`.
- To add new debug stages, register them in `DEBUG_VIEWS` (`pipeline.js`) and expose the corresponding mat in the `stageMats` object.
- Keep an eye on memory: every `cv.Mat` created inside the loop is deleted immediately after rendering.

Happy scanning!
