# Publish Afterglow to YouTube

Use this local API from a Mac or Linux machine with Node.js 24.12 or newer. It connects one channel at a time to the official YouTube Data API v3. The CLI and HTTP API share the same upload queue. There are no runtime npm dependencies.

For uploads already on the channel, [set up the listening report](INSIGHTS.md). It reads Studio uploads directly and adds a local, authenticated `GET /v1/insights` snapshot. You can skip the upload steps below.

**Uploading and releasing are separate actions.** A new upload always requests private visibility. You choose whether to release it and when. No folder is watched. No local timer has to stay running once YouTube confirms a schedule.

## 1. Create the channel and authorize the app

1. Sign in to [YouTube's channel list](https://www.youtube.com/channel_switcher) and choose **Create a new channel** if needed. Set your name, picture and handle in YouTube. Use your own account for this step. The public Data API has no channel creation operation.
2. [Verify the channel](https://www.youtube.com/verify) before using custom thumbnails or uploading videos longer than 15 minutes. Check feature eligibility in Studio.
3. In [Google Cloud](https://console.cloud.google.com/projectcreate), create a dedicated project. Enable [YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com) in that project.
4. Configure Google Auth Platform's [branding](https://console.cloud.google.com/auth/branding) and [audience](https://console.cloud.google.com/auth/audience). For a personal Google account, use External and add your Google account as a test user while in Testing. In Data Access, add `https://www.googleapis.com/auth/youtube.force-ssl`. It covers channel lookup, video upload, status updates and thumbnails. This scope gives broad channel access. Only authorize a copy you control.
5. Under [Clients](https://console.cloud.google.com/auth/clients) create a **Desktop app** OAuth client. Download its JSON file and move it outside the checkout, for example to `~/Downloads/afterglow-client.json`. Keep credentials off GitHub and out of chat.

From the repository root, run these commands.

```sh
node --version
npm ci
mkdir -p media
npm run connect -- "$HOME/Downloads/afterglow-client.json"
```

Open the displayed Google link in a browser on this computer. Choose your intended YouTube channel. Compare its name and ID with [YouTube account settings](https://www.youtube.com/account_advanced) and type the ID in the terminal to confirm. The sign-in listener uses a temporary loopback port, OAuth state and PKCE. An API key alone cannot upload to your channel.

## 2. Prepare the videos locally

You can do this part before connecting. Put the eight long MP4s under `media/`. Extract the Shorts and the upload kit into that tree. The importer finds nested folders. Keep only one copy of each named MP4, including 11-Counting-Snowflakes. For example, if the ZIP files are in Downloads, run these once.

```sh
mkdir -p media
unzip -n "$HOME/Downloads/Afterglow-12-Shorts.zip" -d media/Shorts
unzip -n "$HOME/Downloads/Afterglow-Upload-Kit.zip" -d media/Kit
node src/main.ts import
```

The command pairs each numbered sheet in `Upload-copy` with its exact MP4 filename and optional JPEG in `Thumbnails`. It preserves chapters and leaves pinned comments out of descriptions. Missing MP4s are reported. Duplicate names and existing drafts stop the import. To stage another pass, choose a new output folder, for example `node src/main.ts import drafts/second-pass`.

Open `drafts/03.json` for the bookshop. Check the paths, title, description and disclosure. The supplied music kit starts with `containsSyntheticMedia` set to true and category 10 (Music). Replace the audience value `null` with your actual [made-for-kids decision](https://support.google.com/youtube/answer/9528076). Each upload requires an explicit boolean for both choices. For other videos, use your own metadata. See [YouTube's disclosure guidance](https://support.google.com/youtube/answer/14328491).

Example of the input shape for a separate general-audience music video with synthetic music

```json
{
  "file": "evening.mp4",
  "title": "Evening at the Station",
  "description": "Quiet beats for the ride home.",
  "categoryId": "10",
  "thumbnail": "station.jpg",
  "selfDeclaredMadeForKids": false,
  "containsSyntheticMedia": true
}
```

The optional thumbnail can be JPEG or PNG up to 2 MiB, a conservative local limit. Omit the field to use YouTube's default. Paths are relative to `./media`, or to the directory specified by `AFTERGLOW_MEDIA`. Use the same folder in both terminals. The service accepts regular MP4 files, rejects links and hidden paths, and checks basic file headers. Review playback and content before releasing. Choose a unique, stable filename for every new video.

## 3. Upload privately and review

In the first terminal, run the local check and start the server. Validation sends nothing to Google.

```sh
node src/main.ts validate drafts/03.json
npm start
```

In another terminal in the same checkout, verify the channel, then queue the draft you selected.

```sh
node src/main.ts channel
node src/main.ts upload drafts/03.json
node src/main.ts list
```

The upload command returns a local job ID. Set `JOB` to that ID. Once YouTube assigns a video ID, the job includes a Studio review link. Keep the server running through processing.

```sh
JOB='replace-with-the-job-id'
node src/main.ts show "$JOB"
node src/main.ts video "$JOB"
```

When the stage is `ready`, review the video, audience, thumbnail, disclosures and YouTube's checks in Studio. A ready job means the upload finished processing. It gives no copyright or monetization guarantee.

## 4. Choose one release action

Use the exact YouTube video ID displayed for that job. Run only the action you intend. The CLI sends a real visibility change to your channel.

```sh
VIDEO='replace-with-the-YouTube-video-id'
# Make public immediately
node src/main.ts publish "$JOB" "$VIDEO" public
# Or make accessible by link
node src/main.ts publish "$JOB" "$VIDEO" unlisted
# Or schedule public release at a future time with an explicit UTC offset
node src/main.ts schedule "$JOB" "$VIDEO" '2030-01-15T19:00:00-05:00'
```

A schedule keeps the video private until the selected instant. Replace the example date with your intended future date. An exact replay checks YouTube without reissuing a completed change. Use Studio to change an existing release or schedule. After publishing the bookshop, repeat with draft 11 and [link the full session in Studio](https://support.google.com/youtube/answer/14075157). The API does not set related videos or pin comments.

## HTTP API

The API listens only at `http://127.0.0.1:4782`. Use the local API token for all requests. Keep it separate from Google credentials. Browser-origin requests are rejected. Send JSON bodies up to 32 KiB. Keep video bytes in the configured media folder.

```sh
BASE=http://127.0.0.1:4782/v1
AUTH="Authorization: Bearer $(cat "$HOME/.config/afterglow/api-token")"
curl -fsS -H "$AUTH" "$BASE/channel"
curl -fsS -H "$AUTH" -H 'Content-Type: application/json' \
  --data-binary @drafts/03.json "$BASE/uploads"
curl -fsS -H "$AUTH" "$BASE/uploads"
```

| Method | Path under /v1 | Request or result |
| --- | --- | --- |
| GET | `/channel` | Verify the authorized channel ID and return its saved name |
| POST | `/uploads` | Draft JSON. Returns 202 and the new or identical existing job |
| GET | `/uploads` | Local history for the connected channel |
| GET | `/uploads/{id}` | Local progress in bytes, stage, video ID, Studio URL and last verified status |
| GET | `/uploads/{id}/video` | Current state from YouTube, including schedule if present |
| POST | `/uploads/{id}/retry` | Send `{}` to resume, or `{"skipThumbnail":true}` to skip a failed optional thumbnail |
| POST | `/uploads/{id}/publish` | Send `{"videoId":"…","privacyStatus":"public"}` or use `unlisted` |
| POST | `/uploads/{id}/publish` | To schedule, send `{"videoId":"…","privacyStatus":"private","publishAt":"2030-01-16T00:00:00Z"}` |

The local ID is scoped to the channel and relative filename. Reusing the same path with changed media or metadata gives a conflict. Renaming a file creates a separate job. Requests fail with JSON `{"error":"…"}` for invalid input, missing authorization, conflicts and provider errors. After a 202 response, check the job for asynchronous failures. A `released` job records the last confirmed visibility or schedule. Read the live video endpoint to check later changes.

## Recovery and local storage

- Uploads use 8 MiB chunks and notifications are disabled at upload. Keep the source file unchanged. The server records a resumable session before sending bytes. After a restart, the queue waits for an explicit retry. Run `node src/main.ts retry "$JOB"` to probe YouTube and resume. Once the video ID is known, a retry continues processing or thumbnail work without sending the MP4 again.
- If YouTube is still processing after 30 minutes, retry later. If thumbnail access is unavailable, verify the channel or run `node src/main.ts retry "$JOB" --skip-thumbnail`. This keeps the video private for review.
- If a session expired or a release response was lost, inspect Studio before starting a new job. A duplicate upload is possible if you rename media, erase state or start a different client. Check Google Cloud quotas and YouTube channel limits if uploads are refused.
- Keep `~/.config/afterglow` private. It contains a refresh token and client data in `youtube.json`, an API token and per-channel job files with metadata and temporary session URLs. These are private local files, unencrypted at rest. Stop the server before reconnecting, changing accounts or deleting state. Rotate the API key by removing `api-token` while stopped and restarting.
- Run `node src/main.ts disconnect` while stopped to revoke the Google grant and remove the credentials. Jobs and the local API token remain. Review [Google account connections](https://myaccount.google.com/connections) if revocation fails. Reconnect when a testing grant expires. Never expose this personal server through a tunnel or public port.

## Test without Google

```sh
npm run check
npm test
# Optional full rehearsal with all eight sessions, twelve Shorts and the extracted upload kit
AFTERGLOW_TEST_KIT="$PWD/media" npm test
```

The optional test reads every MP4 in chunks, verifies all 20 drafts and 8 thumbnails against a simulated provider, and writes only to a temporary directory. Test values for the audience are confined to the mock. It never connects to your channel.

[Channel creation](https://support.google.com/youtube/answer/1646861) · [Desktop OAuth](https://developers.google.com/identity/protocols/oauth2/native-app) · [Resumable uploads](https://developers.google.com/youtube/data/guides/using_resumable_upload_protocol) · [Video status](https://developers.google.com/youtube/data/reference/rest/v3/videos#status) · [API quota](https://developers.google.com/youtube/data/guides/quota_and_compliance_audits)
