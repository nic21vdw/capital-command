# Service pivot long form kit

Private working kit for the Day 107 service pivot long form. Not for merge: this is a
transfer of rendered B-roll graphics to the edit machine. Nothing here uploads,
schedules or publishes.

- `edl.json`: 25 segments in order. `src_in`/`src_out` are seconds in the Day 107 source.
  `pics` are picture parts in segment-local seconds: `cam` = the bite's own camera,
  `gfx` = `clips/g<seg>_<part>.mp4` (rendered with a 1 s tail hold).
- `audio/`: TEMP scratch AI voice for the three pickup gaps (segments 14, 18, 25).
- `compose.py <base folder> <version>`: needs ffmpeg and ffprobe on PATH and
  `<base>/bites/<bite>.mp4` plus `<base>/bites/words.json`. Snaps cuts to word edges,
  15 ms fades, matches the TEMP voice to Nic's level, two-pass loudnorm to -14 LUFS,
  CRF 18. Writes the MP4, a small MP4, `timeline <version>.md` and `review <version>/`.
