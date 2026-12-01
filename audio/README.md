# audio/ — put the MP3 files here

Nothing else is needed. The page looks for these names:

| File | What it is |
|---|---|
| `001.mp3` … `100.mp3` | One expression per file, in book order. `001.mp3` = expression 001 (안녕하세요). |
| `001_slow.mp3` … (optional) | Slower studio recording of the same track. If it is missing, the page plays the normal file at 0.8× instead. |
| `lesson-01.mp3` … `lesson-12.mp3` | The 받침 sound lessons (L01–L12). |
| `scene-01.mp3` … `scene-10.mp3` | The scene dialogues (S01–S10). |

Upload the files, then commit and push — GitHub Pages serves them within a minute.
A file that is not there yet is not an error: the page falls back to the phone's own
Korean voice and shows a small “sample voice” badge.

Track spec (from `../audio/script_100.json`): one file ≈ 3–8 s,
Korean expression → Korean example sentence (English meanings are shown on the page, not read aloud),
MP3 44.1 kHz, 128 kbps mono, 0.3 s of silence at the head,
odd tracks voiced by Kore (female), even tracks by Puck (male).
