# Afterglow

A collection of original video projects. Each folder owns its art, timing, soundtrack and render command. Finished movies stay outside Git.

Already uploaded in YouTube Studio? [Connect the listening report](INSIGHTS.md) to compare retention, schedule daily collection on macOS and assemble a private one-hour mix.

| Project | Format | Sound |
| --- | --- | --- |
| [Last Train to Lantern Vale](projects/last_train) | 80 seconds, 1080p widescreen, pixel art | Original 72 BPM instrumental |
| [Rain on the Bay](projects/rain) | 45 seconds, 720 × 1280 portrait | Synthesized stereo rain |

## Run on macOS

Use Python 3.11+ and FFmpeg with libx264. If needed, install them with Homebrew using `brew install python ffmpeg`. From the repo root run

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python projects/last_train/render.py
open LastTrain.mp4
python projects/rain/render.py --output Bay.mp4
open Bay.mp4
```

For a short preview add `--seconds 5 --output preview.mp4` to either script. Use a new filename each time. Rain also accepts `--palette blue --seed 17`. Run `python -m unittest discover -s tests` for a local smoke test with FFmpeg and ffprobe.

## Last Train to Lantern Vale

Watch the same window from dusk into night. Windmills pass around 0:09, birds cross at 0:14–0:27, a hilltop castle comes into view around 0:35, lanterns drift by from 0:46 and meteors appear after 1:01. The cat and the tea anchor the moving landscape.

Edit frame(t) in render.py for the animation and music.py for the 24-bar score. The opening leaves space for the drums to enter after two bars. The lead drops an octave at bar 13, then leaves the keys to close the piece. The pilot accepts 1–80 seconds. A longer journey will need additional music and scenery.

## Add a video

Create projects/<name>/render.py with --seconds and --output options, add an entry above and include a short test. Keep project-specific assets and credits together. Both current projects generate everything locally without media downloads or accounts.

## Publish to your YouTube channel

[Set up the TypeScript publisher](PUBLISHING.md) to connect your own Google account, import the 20-video kit, and review private uploads before making them public, unlisted or scheduled. The server runs on your computer. It needs Node.js 24.12+ and no third-party publishing service.

```sh
npm ci
npm run check
npm test
node src/main.ts help
```

The tests use simulated YouTube requests. The Python renderers still work independently.
