# Web Scanner (OpenCV.js + Tesseract.js + ESRGAN 2×)

## Deploy to GitHub Pages
1. Create a repo and push this folder (branch `main`).
2. (Optional) Put TF Hub ESRGAN archive at `models/raw/esrgan-tf2.tar.gz`.
3. Enable GitHub Pages for the repo: Settings → Pages → Build and deployment = GitHub Actions.
4. Push to `main`. The workflow converts (if model present) and deploys.
5. Open the Pages URL. Capture → toggle Super-res.

## Local run
- `python3 -m http.server` then open http://localhost:8000/
