// Interaction logging for study sessions. Events are sent to POST /api/log, which appends
// them to one file per participant (see LOG_DIR in .env.example).
//
// Start each session at /?pid=P01. The ID is kept in localStorage because tabs opened from
// the app do not carry the pid parameter.

const PID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/; // the server applies the same rule
const UNASSIGNED = 'unassigned';

function resolvePid() {
  const fromUrl = new URLSearchParams(window.location.search).get('pid');
  // A mistyped ID becomes "unassigned", never the previous participant's stored ID.
  const requested = fromUrl === null || PID_PATTERN.test(fromUrl) ? fromUrl : UNASSIGNED;
  try {
    if (requested !== null) window.localStorage.setItem('study-pid', requested);
    const stored = window.localStorage.getItem('study-pid');
    return requested ?? (PID_PATTERN.test(stored ?? '') ? stored : UNASSIGNED);
  } catch {
    return requested ?? UNASSIGNED;
  }
}

const pid = resolvePid();
export const PARTICIPANT_ID = pid; // "unassigned" when there is none
// One per page load. crypto.randomUUID is not used: it is missing on plain-http LAN addresses.
const tabId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
let seq = 0;

// "navigate", "reload" or "back_forward": tells a repeated URL search from a new one.
export const NAVIGATION_TYPE = window.performance.getEntriesByType('navigation')[0]?.type ?? 'unknown';

export function logEvent(event, data = {}) {
  seq += 1;
  fetch('/api/log', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pid, tabId, seq, clientTime: new Date().toISOString(), event, data }),
    keepalive: true,
  })
    .then((response) => {
      if (!response.ok) console.error(`Log entry "${event}" was rejected (${response.status}).`);
    })
    .catch((error) => console.error(`Log entry "${event}" could not be sent:`, error));
}

// Link handlers for left click, Ctrl/Shift click, Enter and middle click.
// The browser does not report "Open in new tab" from the right-click menu.
export function linkLogging(log) {
  return {
    onClick: () => log(),
    onAuxClick: (event) => {
      if (event.button === 1) log();
    },
  };
}
