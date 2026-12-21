# Spoiler Twitch Chat (`stc`)

Self-hosted signed-in Twitch chat client with an optional spoiler shield. Built to sit in OBS as a Custom Browser Dock.

Example dock URL:

```text
https://stc.galaxystudios.link/<channel>?delay=10
```

## Features

- Twitch sign-in with redirect login or device-code login
- Any signed-in user can open any channel from the home page, `/channels`, or the in-chat channel switcher
- Twitch-like chat client: messages, badges, emotes, replies, pins, composer, chatters, and moderation tools
- Channel and global emotes from Twitch, 7TV, BetterTTV, and FrankerFaceZ, grouped in the emote picker
- Optional spoiler overlay on viewer messages, with a countdown and on/off toggle
- Reply previews stay spoilered while the reply or the original message is still shielded
- Mods and VIPs skip the delay by default, with settings toggles and an optional bypass-name list
- Deleted or timed-out messages stay hidden and become `[message deleted]` / `[timed out]`

## Twitch application setup

1. Create an app at [Twitch Developer Console](https://dev.twitch.tv/console/apps).
2. Set the OAuth Redirect URL to the exact callback for the host you are using:
   - Local: `http://localhost:3000/auth/callback`
   - Production: `https://stc.galaxystudios.link/auth/callback`
   Twitch requires an exact match, including `http` vs `https` and the `/auth/callback` path. You can register both URLs.
3. Copy the client ID and client secret into the environment variables below.

| Variable | Purpose |
| --- | --- |
| `TWITCH_CLIENT_ID` | Twitch application client ID |
| `TWITCH_CLIENT_SECRET` | Twitch application client secret |
| `PUBLIC_URL` | Public origin used to build the OAuth redirect URI |
| `SESSION_SECRET` | Secret used to sign the session cookie |
| `DATA_DIR` | Directory for persisted login sessions |

## Query parameters

| Param | Default | Notes |
| --- | --- | --- |
| `delay` | `10` | Shield duration in seconds, clamped to `0–60`. `0` turns the shield off. |
| `theme` | `dark` | `dark` or `compact` |
| `bypass` | _(empty)_ | Comma-separated Twitch logins or display names that skip the delay |

`GET /health` returns HTTP `200` with body `ok`.

## Run with Docker Compose

```bash
docker compose up -d
```

Set the Twitch credentials in the environment or an `.env` file beside `docker-compose.yml`. Sessions persist in the `stc-data` volume.

To build locally instead of pulling GHCR, uncomment `build: .` in `docker-compose.yml`.

A one-off local container can be started with:

```bash
docker build -t spoiler-twitch-chat:local .
docker run --rm -p 3000:3000 --env-file .env -e DATA_DIR=/data -e HOST=0.0.0.0 spoiler-twitch-chat:local
```

Inside Docker, `HOST` must be `0.0.0.0`. Binding to `127.0.0.1` makes the published port reset connections from the host.

The GitHub Actions workflow publishes `linux/amd64` and `linux/arm64` images to `ghcr.io/<owner>/spoiler-twitch-chat`.

## OBS Custom Browser Dock

1. In OBS, open **Docks → Custom Browser Docks**.
2. Add a dock named `STC`.
3. Set the URL to `https://stc.galaxystudios.link/<channel>?delay=10`.
4. Sign in with Twitch. If the redirect flow is awkward in OBS, use **Use a device code** and finish login at [twitch.tv/activate](https://www.twitch.tv/activate).

OBS CEF stores the session cookie for this origin. If you clear the OBS browser cache, you will need to sign in again.

### Clear the OBS CEF cache after updates

1. Close the custom dock, or restart OBS.
2. If the old UI is still there, delete the OBS browser cache:
   - Windows: `%APPDATA%\obs-studio\plugin_config\obs-browser`
   - macOS: `~/Library/Application Support/obs-studio/plugin_config/obs-browser`
   - Linux: `~/.config/obs-studio/plugin_config/obs-browser`
3. Reload the dock URL and sign in again if needed.

## Nginx Proxy Manager

Create a Proxy Host for `stc.galaxystudios.link` pointing at the container hostname and port `3000`. Enable WebSocket support, then add:

```nginx
proxy_http_version 1.1;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection "upgrade";
proxy_set_header Host $host;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_read_timeout 3600s;
proxy_send_timeout 3600s;
```

## Local development

```bash
cp .env.example .env
npm install
npm test
npm start
```

Requires Node.js 22+ and a Twitch application. For local login, set `PUBLIC_URL=http://localhost:3000`.

## Notes

- Chat is read over anonymous Twitch IRC and fanned out to signed-in docks.
- Sending, pins, emotes, chatters, and moderation use the signed-in user's Helix token. Tokens stay on the server.
- Pinned-message reads and some moderation tools require the signed-in account to be the broadcaster or a moderator.
- Idle channels disconnect after the last dock leaves.
