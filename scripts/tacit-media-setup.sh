#!/bin/sh
set -eu
# Installs a local deterministic music-analysis runtime. No model API credential is needed.
if [ ! -x .artifacts/guitar-media-runtime/bin/python ]; then
  uv venv --python 3.12 .artifacts/guitar-media-runtime
fi
uv pip install --python .artifacts/guitar-media-runtime/bin/python -r scripts/tacit-media-requirements.txt
# Upstream 0.4.0 declares a macOS TensorFlow extra even when using its shipped ONNX model.
uv pip install --python .artifacts/guitar-media-runtime/bin/python --no-deps basic-pitch==0.4.0
printf '%s\n' 'Media runtime installed. ffmpeg and ffprobe must also be on PATH.'
