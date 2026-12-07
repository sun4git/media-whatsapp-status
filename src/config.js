import 'dotenv/config'

function parseList(value) {
  return (value || '').split(',').map((s) => s.trim()).filter(Boolean)
}

export const config = {
  port: parseInt(process.env.PORT || '8090', 10),
  plexWebhookPath: process.env.PLEX_WEBHOOK_PATH || '/webhook/plex',
  // Intake for the WhatsPlaying Android companion app (NotificationListenerService
  // + MediaController push events) - a JSON POST, unlike Plex's multipart payload.
  whatsPlayingWebhookPath: process.env.WHATSPLAYING_WEBHOOK_PATH || '/webhook/whatsplaying',
  watchedUsers: parseList(process.env.WATCHED_USERS),
  // Optional, unlike watchedUsers above: an empty list means "don't filter by
  // device at all," not "match nobody." Matched case-insensitively against
  // the webhook's Player.title (the device/client name Plex itself assigns,
  // which can contain spaces, e.g. "Suneel's iPhone").
  watchedDevices: parseList(process.env.WATCHED_DEVICES),
  debounceMs: parseInt(process.env.DEBOUNCE_MS || '2500', 10),
  idleDisconnectMs: parseInt(process.env.IDLE_DISCONNECT_MS || '10000', 10),
  clearStatusOnStop: (process.env.CLEAR_STATUS_ON_STOP || 'true').toLowerCase() === 'true',
  idleStatusText: process.env.IDLE_STATUS_TEXT || '',
  // Duration for the pause/stop fallback text specifically. Confirmed by
  // testing: 60s actually takes effect (expires on schedule) - no documented
  // minimum exists, but this value is now known-good, not a guess.
  idleDurationSec: parseInt(process.env.IDLE_DURATION_SEC || '60', 10),
  // Confirmed by testing: an empty emoji field causes WhatsApp to silently
  // ignore the whole update (same as an empty text field does) - always pass
  // a non-empty emoji, even for a generic/idle status with no natural icon.
  idleEmoji: process.env.IDLE_EMOJI || '💤',
  authDir: process.env.AUTH_DIR || './auth',
  // Duration is seconds until WhatsApp auto-expires the About text on its own
  // - a safety net if a stop/pause webhook is ever missed. Requires the
  // Baileys fork with PR #2755's duration support; has no effect on stable
  // Baileys. Split by media kind since a song and a movie/episode run very
  // different lengths.
  trackEmoji: process.env.TRACK_EMOJI || '🎵',
  trackDurationSec: parseInt(process.env.TRACK_DURATION_SEC || '600', 10),
  videoEmoji: process.env.VIDEO_EMOJI || '🎬',
  videoDurationSec: parseInt(process.env.VIDEO_DURATION_SEC || '5400', 10),
  // Added on top of a source's REAL reported duration (Plex's Metadata.duration,
  // Spotify's item.duration_ms, or the WhatsPlaying app's own durationSec) when
  // one is available, so the ephemeral About text outlives the actual
  // track/video by a few seconds instead of expiring right at (or just
  // before) playback ends. Not used at all when a source doesn't report a
  // real duration - trackDurationSec/videoDurationSec above are the fallback
  // in that case, and are themselves already sized as full estimates, not a
  // base to add this buffer onto.
  durationBufferSec: parseInt(process.env.DURATION_BUFFER_SEC || '15', 10),

  // Optional second source. Spotify has no push webhook, so unlike Plex this
  // needs OAuth (npm run link:spotify, see README) plus polling. Leaving
  // SPOTIFY_CLIENT_ID/SECRET empty disables it entirely - server.js never
  // starts the poller in that case.
  spotifyClientId: process.env.SPOTIFY_CLIENT_ID || '',
  spotifyClientSecret: process.env.SPOTIFY_CLIENT_SECRET || '',
  // Only used to complete the one-time OAuth consent redirect - nothing
  // needs to actually be listening on it (see src/link-spotify.js).
  spotifyRedirectUri: process.env.SPOTIFY_REDIRECT_URI || 'http://127.0.0.1:8888/callback',
  spotifyTokenPath: process.env.SPOTIFY_TOKEN_PATH || './spotify-token.json',
  // Spotify's Development Mode quota/rate limits aren't publicly documented
  // (confirmed against their docs - not a gap in our research), so the main
  // lever available is polling fast only while something's actually playing
  // and backing off hard when idle, rather than a single fixed interval.
  spotifyPollIntervalMs: parseInt(process.env.SPOTIFY_POLL_INTERVAL_MS || '10000', 10),
  spotifyIdlePollIntervalMs: parseInt(process.env.SPOTIFY_IDLE_POLL_INTERVAL_MS || '60000', 10),

  // Early warning for WhatsApp-side breakage (see healthcheck.js). 0 turns
  // the periodic login check off; real pushes still report failures.
  healthcheckIntervalMs: parseInt(process.env.HEALTHCHECK_INTERVAL_MS || String(6 * 60 * 60 * 1000), 10),
  // Optional. Plain-text POST target for alerts, e.g. https://ntfy.sh/<topic>.
  // Empty = alerts only go to the log.
  alertWebhookUrl: process.env.ALERT_WEBHOOK_URL || '',
}

if (config.watchedUsers.length === 0) {
  console.warn('[config] WATCHED_USERS is empty in .env — no playback events will match anyone.')
}
