# Afterglow listening report

Run the collector on the Mac that owns your channel connection. It reads the channel’s uploads playlist, including videos uploaded in Studio. You do not need the original MP4s, a running publisher, or vidIQ to get a report.

## Connect once

1. In the project that issued your Desktop OAuth client, enable [YouTube Analytics API](https://console.cloud.google.com/apis/library/youtubeanalytics.googleapis.com) and [YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com). In [Google Auth Platform → Data Access](https://console.cloud.google.com/auth/scopes), add `https://www.googleapis.com/auth/youtube.readonly` and `https://www.googleapis.com/auth/yt-analytics.readonly` alongside the publisher’s `https://www.googleapis.com/auth/youtube.force-ssl`. Keep your Google account on the test user list while the app is in Testing.
2. From the checkout with Node.js 24.12 or newer, run the following. Omit `--daily` for a one-time sync. Stop any active publisher before reconnecting.

```sh
npm ci
npm run insights:setup -- "$HOME/Downloads/afterglow-client.json" --daily
open "$HOME/.config/afterglow/retention.html"
```

3. In the browser, choose **Afterglow Studios** and approve the requested scopes. Compare the terminal’s channel ID against [YouTube advanced settings](https://www.youtube.com/account_advanced) for that channel. Type the ID in Terminal to confirm. Press Enter to cancel if the personal channel appears. If you know the ID beforehand, set `AFTERGLOW_CHANNEL_ID` for the setup command to reject a different choice automatically.

The setup updates the existing publisher connection and performs the first sync. It never uploads, publishes or starts a stream. The two added scopes are read-only. The shared publisher scope still grants write access. Keep the Desktop JSON, authorization URL, codes, tokens and reports private. The original `npm run connect` remains available for publishing alone. Use `insights:setup` to restore analytics access afterward.

## Daily use

- Run `npm run insights` anytime. The HTML report and underlying `retention.json` live in `~/.config/afterglow/`. Open the HTML locally and refresh it to see the latest sync. The timestamp is in UTC. A failed request for inventory or totals leaves the last successful report in place. Curve failures are labeled separately.
- On macOS, `npm run daily -- install` adds the 8 a.m. local-time login agent. Setup with `--daily` does this after a successful sync with uploads. The agent uses absolute paths to Node and the checkout. It runs in your signed-in session and discards its console output. Use `npm run daily -- status` to check installation and the report timestamp to check freshness. Use `npm run daily -- remove` to stop. Remove and reinstall after moving Node or the checkout.
- If the report stops updating, run `npm run insights` in Terminal for the error. Check Google Cloud API enablement, quota and consent. Google can expire testing grants. Repeat setup for a new grant. Check the selected channel before confirming.
- With `npm start` running, authenticated `GET /v1/insights` reads the current channel’s saved JSON without refreshing it. It returns 404 if the snapshot is unavailable. Use the same localhost bearer token described in [Publishing](PUBLISHING.md#http-api).
- To disconnect, remove the daily job first, then run `node src/main.ts disconnect`. This clears both generated reports and removes local credentials. Manually maintained mapping files remain yours. Reconnecting clears old reports before the first new sync.

## Read the results

**Recent activity** requests the last 28 completed Pacific calendar days. Public on-demand uploads show views, engaged views, minutes watched, average view duration, average percentage viewed and a watch-ratio curve when available. YouTube can return fewer days while metrics are processing. Missing values stay blank. Replays can push a ratio above 100%. Private, unlisted, live and processing entries stay in the inventory.

**First week** uses seven complete Pacific dates starting the day after each release. The collector waits two additional full days for processing. These are editorial defaults and do not guarantee complete data. YouTube may revise earlier numbers. Sessions need 50 views and rank by average seconds watched. Shorts need 50 engaged views and rank by average percentage viewed. The thresholds reduce noise and do not establish statistical significance. Use both time and percentage to spot duration effects.

**Music, setting and character** compares median per-video results separately by format. A single scene cannot establish an effect. All 20 original releases feature Pip. Comparing the Bongo carols with Pip also changes the music and season. For a useful follow-up, keep the scene, track and length similar while varying the featured character.

**Unmatched uploads** still show recent activity. We compare titles and original filenames against [the catalog](src/catalog.ts) and check duration. Conflicting matches stay unassigned. For renamed videos, create the optional file `~/.config/afterglow/map-CHANNEL_ID.json` using the actual channel ID. Map exact YouTube video IDs to quoted kit codes. For example, replace the sample ID below with the bookshop video ID.

```json
{ "abcdefghijk": "03" }
```

Codes 01–08 cover the long sessions, 09–20 the original Shorts, and 21–23 Bongo’s Jingle Bells, Silent Night and O Christmas Tree. Duplicate public matches stay out of rankings. A future hour-long edit should have its own catalog entry.

## Make an hour and rehearse locally

Use FFmpeg and ffprobe with the original 1080p24 H.264 and stereo 44.1 kHz AAC session masters. Put one copy of each under `media/` or set `AFTERGLOW_MEDIA`. The first command refreshes the report and requires at least two eligible long sessions and a clear first place by average duration. It combines the top two or three sessions in order, repeats the sequence if short and trims at the hour. The command prints the chapter offsets.

```sh
npm run hour -- Reading-Hour.mp4
npm run live:check -- Reading-Hour.mp4
```

To audition a particular order without any account or report, supply paths after the output. These three full recordings run 25, 15 and 20 minutes with no repeats.

```sh
npm run hour -- Pilot.mp4 media/01-Last-Train-to-Lantern-Vale.mp4 \
  media/03-Snowfall-at-the-Bookshop.mp4 media/07-A-Page-by-the-Fire.mp4
```

The renderer copies compressed streams, checks both durations and refuses existing destinations. It makes direct cuts. Check the sound and ending before any release. A rendered compilation reuses recordings and creates no new music.

The offline live check verifies the master and exercises four seconds of H.264/AAC encoding with two-second keyframes into a null sink. It never reads a stream key or sends a frame. Before continuous operation, confirm channel live access and rights, prepare a longer rotation, test sustained encoding and upload bandwidth, and rehearse recovery from a dropped connection. A live event and its visibility require a separate decision.

## Verify locally

```sh
npm run check
npm test
AFTERGLOW_TEST_KIT=./media AFTERGLOW_TEST_HOUR=./media/01-Last-Train-to-Lantern-Vale.mp4 npm test
```

Tests use mock Google responses and a simulated launch agent. The optional final command exercises all twenty local files and an FFmpeg render in a temporary folder. Allow about 500 MB of spare space.

[YouTube Analytics queries](https://developers.google.com/youtube/analytics/reference/reports/query) · [Channel reports](https://developers.google.com/youtube/analytics/channel_reports) · [Video metadata](https://developers.google.com/youtube/v3/docs/videos) · [Live encoder settings](https://support.google.com/youtube/answer/2853702)
