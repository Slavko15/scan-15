#!/usr/bin/env bash
set -euo pipefail
RAW_DIR="models/raw"
OUT_DIR="models/esrgan2x"
ARCHIVE="${RAW_DIR}/esrgan-tf2.tar.gz"

if [[ ! -f "${ARCHIVE}" ]]; then
  echo "Archive not found: ${ARCHIVE}"
  echo "Place TF Hub ESRGAN archive as ${ARCHIVE}"
  exit 0
fi

echo "Extracting TF Hub ESRGAN archive..."
TMPDIR="$(mktemp -d)"
tar -xzf "${ARCHIVE}" -C "${TMPDIR}"
SM_DIR="$(find "${TMPDIR}" -type f -name 'saved_model.pb' -print0 | xargs -0 -n1 dirname | head -n1)"
if [[ -z "${SM_DIR}" ]]; then
  echo "Could not find saved_model.pb in archive"; exit 1
fi
echo "Found SavedModel at: ${SM_DIR}"

echo "Converting to TFJS GraphModel -> ${OUT_DIR}"
mkdir -p "${OUT_DIR}"
python3 -m pip install --quiet --upgrade tensorflow tensorflowjs
tensorflowjs_converter       --input_format=tf_saved_model       --output_format=tfjs_graph_model       --signature_name=serving_default       --saved_model_tags=serve       "${SM_DIR}"       "${OUT_DIR}"

echo "Done. model.json is in ${OUT_DIR}"
