# ESRGAN 2x TFJS Model (Drop-in)
Put your converted TFJS model files here:
- model.json
- group1-shard1ofN.bin, group1-shard2ofN.bin, ...

If you push a TF Hub archive (SavedModel) to `models/raw/esrgan-tf2.tar.gz`, the GitHub Action will convert it automatically into this folder on deploy.
