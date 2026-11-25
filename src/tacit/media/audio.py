"""Local signal computation, not an LLM or a claim to have verified a performance."""
import contextlib
import hashlib
import importlib.metadata
import json
import pathlib
import sys

import librosa
import numpy as np
import basic_pitch
from basic_pitch.inference import predict

path, output = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
model = pathlib.Path(basic_pitch.__file__).parent / 'saved_models/icassp_2022/nmp.onnx'
with contextlib.redirect_stdout(sys.stderr):
    waveform, sample_rate = librosa.load(path, sr=22050, mono=True)
    tempo, beats = librosa.beat.beat_track(y=waveform, sr=sample_rate)
    _, _, notes = predict(path, model, onset_threshold=0.55, frame_threshold=0.30,
                          minimum_note_length=60, minimum_frequency=70, maximum_frequency=1600)
events = []
for start, end, pitch, amplitude, bends in sorted(notes):
    if not np.isfinite([start, end, amplitude]).all() or end <= start:
        continue
    events.append({'index': len(events), 'start': round(float(start), 4), 'end': round(float(end), 4),
                   'midi': int(pitch), 'name': librosa.midi_to_note(pitch),
                   'activation': round(float(amplitude), 4),
                   'pitchBendCandidates': [int(b) for b in bends] if bends else []})
if len(events) > 20000:
    raise ValueError('Too many pitch candidates; use a smaller media interval')
result = {'schema': 'deeptacit.audio-notes.v1', 'audioHash': hashlib.sha256(path.read_bytes()).hexdigest(),
          'durationSeconds': round(len(waveform) / sample_rate, 4),
          'method': 'spotify-basic-pitch-onnx', 'methodVersion': importlib.metadata.version('basic-pitch'),
          'modelHash': hashlib.sha256(model.read_bytes()).hexdigest(),
          'tempoCandidateBpm': round(float(np.asarray(tempo).reshape(-1)[0]), 3),
          'beatCandidatesSeconds': np.round(librosa.frames_to_time(beats, sr=sample_rate), 4).tolist(),
          'events': events,
          'limitations': ['音高、起止、节拍及弯音均为算法候选，尚未经听验；activation不是正确率。',
                          '混音中的伴奏、泛音、鼓声及重复起音可能误识；未分离主奏音轨。',
                          '同一音高不能唯一确定弦品、手指、拨弦方向或技法；必须结合画面。']}
output.write_text(json.dumps(result, ensure_ascii=False), encoding='utf8')
