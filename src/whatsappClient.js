import makeWASocket, { useMultiFileAuthState, DisconnectReason, fetchLatestWaWebVersion } from 'baileys'
import pino from 'pino'
import qrcodeTerminal from 'qrcode-terminal'

// Baileys requires a pino-compatible logger instance. Kept quiet by default so
// this service's own logs stay readable; bump to 'debug' when troubleshooting
// the WhatsApp connection itself.
const baileysLogger = pino({ level: 'warn' })

// WhatsApp closes the socket with "restart required" (515) right after a QR
// pairing completes - that's expected, not a failure, and needs one reconnect
// to finish linking. A couple of retries also covers other transient closes.
const MAX_CONNECT_ATTEMPTS = 3

let sock = null
let connectingPromise = null
let idleTimer = null
let closingIntentionally = false

// WA Web client version to advertise. The pinned fork's bundled default
// (2.3000.1043857760) was retired by WhatsApp around 2026-12-01: every
// login/pairing then closes with 405 ("client too old") right after the
// handshake (WhiskeySockets/Baileys#2943, #2952). So read the live revision
// from web.whatsapp.com/sw.js via the fork's own fetchLatestWaWebVersion().
// On failure that helper falls back to the same dead bundled value, so use
// our own fallback instead: upstream Baileys' baileys-version.json as of
// 2026-12-06. Bump it if the live lookup ever fails for long.
const FALLBACK_WA_VERSION = [2, 3000, 1057620564]
const VERSION_CACHE_MS = 6 * 60 * 60 * 1000
let cachedVersion = null // { version, fetchedAt }
// What the last connect actually advertised, for healthcheck.js.
let lastVersionInfo = { version: FALLBACK_WA_VERSION, source: 'none' }

export function getVersionInfo() {
  return lastVersionInfo
}

async function resolveWaVersion({ forceRefresh = false } = {}) {
  if (!forceRefresh && cachedVersion && Date.now() - cachedVersion.fetchedAt < VERSION_CACHE_MS) {
    lastVersionInfo = { version: cachedVersion.version, source: 'live' }
    return cachedVersion.version
  }
  const { version, isLatest, error } = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(8000) })
  if (isLatest) {
    cachedVersion = { version, fetchedAt: Date.now() }
    console.log(`[whatsapp] Using live WA Web version ${version.join('.')}`)
    lastVersionInfo = { version, source: 'live' }
    return version
  }
  const fallback = cachedVersion?.version ?? FALLBACK_WA_VERSION
  lastVersionInfo = { version: fallback, source: 'fallback' }
  console.warn(
    `[whatsapp] Live WA Web version lookup failed (${error?.message ?? 'unknown error'}), using ${fallback.join('.')}`,
  )
  return fallback
}

async function attemptConnect(authDir, attempt, { forceVersionRefresh = false } = {}) {
  const { state, saveCreds } = await useMultiFileAuthState(authDir)
  const version = await resolveWaVersion({ forceRefresh: forceVersionRefresh })
  const client = makeWASocket({ auth: state, logger: baileysLogger, version })

  client.ev.on('creds.update', saveCreds)

  return new Promise((resolve, reject) => {
    client.ev.on('connection.update', (update) => {
      const { connection, qr, lastDisconnect } = update

      if (qr) {
        console.log('[whatsapp] Scan this QR code from WhatsApp -> Linked Devices -> Link a Device:')
        qrcodeTerminal.generate(qr, { small: true })
      }

      if (connection === 'open') {
        sock = client
        resolve(client)
      }

      if (connection === 'close') {
        // Our own idle-disconnect (scheduleIdleDisconnect) - expected, nothing to do.
        if (closingIntentionally) return

        const statusCode = lastDisconnect?.error?.output?.statusCode
        const loggedOut = statusCode === DisconnectReason.loggedOut

        sock = null

        if (loggedOut) {
          console.error(
            '[whatsapp] Session was logged out from the phone. Delete the AUTH_DIR folder and ' +
              'run "npm run link" again to re-link.',
          )
          reject(lastDisconnect?.error || new Error('WhatsApp session logged out'))
          return
        }

        if (attempt < MAX_CONNECT_ATTEMPTS) {
          // 405 = advertised WA Web version rejected; the 6h cache may hold a
          // revision WhatsApp just retired, so refetch before retrying.
          const versionRejected = statusCode === 405
          const reason =
            statusCode === DisconnectReason.restartRequired
              ? 'restart required after pairing'
              : versionRejected
                ? 'rejected our WA Web version (405), refreshing it'
                : `closed unexpectedly (code ${statusCode ?? 'unknown'})`
          console.log(
            `[whatsapp] Connection ${reason} - reconnecting (attempt ${attempt + 1}/${MAX_CONNECT_ATTEMPTS})...`,
          )
          attemptConnect(authDir, attempt + 1, { forceVersionRefresh: versionRejected }).then(resolve, reject)
        } else {
          reject(lastDisconnect?.error || new Error('WhatsApp connection failed after multiple attempts'))
        }
      }
    })
  })
}

async function connect(authDir) {
  if (sock) return sock
  if (connectingPromise) return connectingPromise

  // Reset at the start of every fresh connect cycle - scheduleIdleDisconnect
  // only ever sets this true immediately before ending a socket we're done
  // with, so a new cycle should never inherit that state.
  closingIntentionally = false
  connectingPromise = attemptConnect(authDir, 1)

  try {
    return await connectingPromise
  } finally {
    connectingPromise = null
  }
}

function scheduleIdleDisconnect(idleDisconnectMs) {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    if (sock) {
      closingIntentionally = true
      sock.end(undefined)
      sock = null
    }
  }, idleDisconnectMs)
}

// NOTE: stable `baileys` currently sends About updates using an old protocol
// path that WhatsApp silently ignores (see WhiskeySockets/Baileys issue #2727
// and unmerged PR #2755). This 3-arg (status, emoji, duration) call matches
// PR #2755's signature as installed from its fork branch - if you're on the
// stable registry package instead, drop back to `updateProfileStatus(text)`.
// Verify this against the actual installed package's source/types if About
// still doesn't update after switching - this is based on a secondhand
// summary of an unmerged diff, not independently verified against source.
export async function pushStatus({ text, emoji = '', durationSec = 0 }, { authDir, idleDisconnectMs }) {
  const client = await connect(authDir)
  await client.updateProfileStatus(text, emoji, durationSec)
  scheduleIdleDisconnect(idleDisconnectMs)
}

// Health check (see healthcheck.js): just log in and let the usual idle
// timer disconnect. Shares connect()'s socket/in-flight promise, so it never
// opens a second session alongside a real status push.
export async function checkConnection({ authDir, idleDisconnectMs }) {
  await connect(authDir)
  scheduleIdleDisconnect(idleDisconnectMs)
}
