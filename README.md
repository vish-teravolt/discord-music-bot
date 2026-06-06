# Discord Music Bot

A Discord bot with moderation commands and music playback from YouTube, SoundCloud, and Spotify.

## Setup

1. Install dependencies:

```bash
npm install
python3 -m venv .venv
.venv/bin/pip install yt-dlp
```

2. Copy the example env file and fill in your values:

```bash
cp .env.example .env
```

3. Start the bot:

```bash
node index.js
```

## Spotify setup

Spotify links are resolved through the Spotify Web API, then played via YouTube search. You need a Spotify Developer app:

1. Go to [Spotify Developer Dashboard](https://developer.spotify.com/dashboard).
2. Create an app.
3. Open the app settings and copy the **Client ID** and **Client Secret**.
4. Add them to `.env`:

```
SPOTIFY_CLIENT_ID=your_client_id
SPOTIFY_CLIENT_SECRET=your_client_secret
```

5. Restart the bot.

### Supported Spotify links

- Track: `https://open.spotify.com/track/...`
- Album: `https://open.spotify.com/album/...`
- Playlist: `https://open.spotify.com/playlist/...`

## Commands

| Command | Description |
|---------|-------------|
| `!play <song or URL>` | Play a song, YouTube/SoundCloud URL, or Spotify link |
| `!stop` | Stop playback and clear the queue |
| `!kick`, `!ban`, `!mute`, `!unmute`, `!purge`, `!lock`, `!unlock`, `!say` | Moderation commands |
