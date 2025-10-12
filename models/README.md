# Document segmentation model

Place a corner- or segmentation-based ONNX model named `document-segmentation.onnx` in this folder to enable the WebGPU-accelerated pre-filter used by the detector worker. The reference implementation expects a `[1, 3, 256, 256]` input tensor and produces a single-channel mask at `[1, 1, H, W]`. Adjust the configuration in `app.js` if you are using a different architecture.
