# scan-15

Web-based receipt scanner prototype powered by OpenCV.js.

## Features

- Real-time document/receipt detection using OpenCV.js
- Automatic perspective correction and cropping
- Black & white or color output modes
- Manual corner adjustment for fine-tuning
- Torch/flashlight support for mobile devices
- Export as JPEG or PNG

## Development

1. Serve the static files in this directory (e.g. with `npx serve .`) and open `index.html` in a modern browser.
2. Ensure camera permissions are granted to allow live capture.

## Usage

1. Click "Start camera" to begin
2. Point your camera at a receipt or document
3. The app will automatically detect the document boundaries (shown in yellow)
4. Click "Capture & crop" when ready
5. Download the processed image

## Technical Details

- Uses OpenCV.js for image processing and contour detection
- Runs detection in a Web Worker for better performance
- Supports SIMD-accelerated OpenCV builds when available
- Falls back to CDN-hosted OpenCV if local builds are unavailable
