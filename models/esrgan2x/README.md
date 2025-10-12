# ESRGAN 2x TFJS Model (Drop-in)

Place your TensorFlow.js GraphModel files here so the app can run REAL super‑resolution.

Expected files in this folder:
- model.json
- group1-shard1ofN.bin
- group1-shard2ofN.bin
- ... (the exact number of shards depends on your model)

How to get a model:
1) Convert an ESRGAN-lite 2x model to TFJS (GraphModel). Example toolchain:
   - PyTorch -> ONNX -> TF -> TFJS GraphModel (or use a ready TFJS ESRGAN-lite 2x model).
2) Copy the resulting `model.json` and all `.bin` shards into this folder.
3) Make sure `index.html` points here (it already sets `window.ESRGAN_MODEL_URL = "./models/esrgan2x/model.json"`).
4) Reload the page, enable **Super-res** after a capture.

Notes:
- Model should accept NHWC input in the 0..1 range and output NHWC with 2x spatial size.
- The app runs tiled inference (default 256px tiles with 16px overlap) to avoid OOM on mobile.
- If the model can't be loaded, the app falls back to a high-quality upscaler automatically.
