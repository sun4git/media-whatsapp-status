import { checkConnection, getVersionInfo } from './whatsappClient.js'

// Early warning for WhatsApp-side breakage (e.g. the 2026-12-01 version
// retirement that broke logins with 405). This service speaks the same
// linked-device protocol as the WhatsPlaying Android app, so when it can't
// log in, the app's users almost certainly can't either. A periodic login
// check plus an alert on state change gets that news here first, instead of
// via a Play Store review.
//
// Both real status pushes (queue.js) and the periodic check report into the
// same state, so a failure is noticed by whichever happens first.

const STARTUP_DELAY_MS = 60 * 1000
const CHECK_TIMEOUT_MS = 90 * 1000
const REMIND_EVERY_MS = 24 * 60 * 60 * 1000

let alertUrl = ''
let healthy = null // null = unknown yet, true/false after the first result
let lastFailureAlertAt = 0
let versionFallbackAlerted = false

async function sendAlert(title, message) {
  console.log(`[health] ALERT: ${title} - ${message}`)
  if (!alertUrl) return
  try {
    // Plain-text POST: works as-is with ntfy (https://ntfy.sh/<topic>, which
    // also reads the Title header) and with most generic webhook receivers.
    const res = await fetch(alertUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain; charset=utf-8', Title: title, Tags: 'warning' },
      body: message,
      signal: AbortSignal.timeout(10000),
    })
    if (!res.ok) console.error(`[health] Alert POST returned HTTP ${res.status}`)
  } catch (err) {
    console.error(`[health] Couldn't send alert: ${err.message}`)
  }
}

function describeError(err) {
  const status = err?.output?.statusCode
  const base = err?.message || String(err)
  if (status === 405) return `${base} (405: WhatsApp rejected the client version)`
  return status ? `${base} (code ${status})` : base
}

// ok: whether a WhatsApp login (and update, for real pushes) succeeded.
// source: 'check' | 'push', for the log/alert text only.
export function recordResult(ok, { source, error } = {}) {
  const now = Date.now()
  if (ok) {
    if (healthy === false) {
      sendAlert('WhatsApp connection recovered', `Logins are working again (detected by ${source}).`)
    }
    healthy = true
    lastFailureAlertAt = 0
  } else {
    const firstFailure = healthy !== false
    healthy = false
    if (firstFailure || now - lastFailureAlertAt >= REMIND_EVERY_MS) {
      lastFailureAlertAt = now
      sendAlert(
        firstFailure ? 'WhatsApp connection failing' : 'WhatsApp connection still failing',
        `${describeError(error)} (detected by ${source}). WhatsPlaying app users are likely affected too.`,
      )
    }
  }

  // Not a failure yet, but the next WhatsApp version retirement would break
  // us: the live lookup failing means we're on a fixed fallback version.
  const { source: versionSource, version } = getVersionInfo()
  if (versionSource === 'fallback' && !versionFallbackAlerted) {
    versionFallbackAlerted = true
    sendAlert(
      'WA Web version lookup failing',
      `Couldn't read the live version from web.whatsapp.com/sw.js; using fallback ${version.join('.')}. ` +
        'Works for now, but will break when WhatsApp retires that version.',
    )
  } else if (versionSource === 'live') {
    versionFallbackAlerted = false
  }
}

async function runCheck(opts) {
  try {
    await Promise.race([
      checkConnection(opts),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Health check timed out')), CHECK_TIMEOUT_MS)),
    ])
    console.log('[health] WhatsApp login check OK')
    recordResult(true, { source: 'check' })
  } catch (err) {
    console.error('[health] WhatsApp login check FAILED:', describeError(err))
    recordResult(false, { source: 'check', error: err })
  }
}

// intervalMs <= 0 disables the periodic check (real pushes still report).
export function startHealthChecks({ intervalMs, alertWebhookUrl, authDir, idleDisconnectMs }) {
  alertUrl = alertWebhookUrl
  console.log(`[health] Alerts: ${alertUrl ? 'enabled' : 'disabled (ALERT_WEBHOOK_URL not set, log only)'}`)
  if (intervalMs <= 0) {
    console.log('[health] Periodic login check disabled (HEALTHCHECK_INTERVAL_MS=0)')
    return
  }
  console.log(`[health] Periodic login check every ${Math.round(intervalMs / 60000)} min`)
  const opts = { authDir, idleDisconnectMs }
  setTimeout(() => {
    runCheck(opts)
    setInterval(() => runCheck(opts), intervalMs).unref()
  }, STARTUP_DELAY_MS).unref()
}
