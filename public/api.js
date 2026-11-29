import { getAccessToken, getAuthState } from './auth.js';
import { mergeState, state } from './state.js';

export async function api(url, opts = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(opts.headers || {})
  };
  if (getAuthState().authenticated) {
    const token = await getAccessToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }
  const res = await fetch(url, { ...opts, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || 'Request failed');
    err.status = res.status;
    throw err;
  }
  return data;
}

/* Live SSE */
let eventSource = null;
let sseRefreshTimer = null;
let sseReconnectTimer = null;
let sseRetryMs = 1500;

export function disconnectEvents() {
  clearTimeout(sseReconnectTimer);
  sseReconnectTimer = null;
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }
}

export async function connectEvents(onStateUpdated) {
  disconnectEvents();
  if (typeof EventSource === 'undefined' || !state.authenticated || !state.me) return;

  try {
    const { ticket } = await api('/api/events/ticket', { method: 'POST' });
    if (!ticket || !state.authenticated) return;
    eventSource = new EventSource(`/api/events?ticket=${encodeURIComponent(ticket)}`);
    eventSource.onopen = () => { sseRetryMs = 1500; };
    eventSource.onmessage = e => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === 'state_changed') {
          clearTimeout(sseRefreshTimer);
          sseRefreshTimer = setTimeout(async () => {
            const active = document.activeElement;
            // Don't interrupt user typing in multi-field forms
            if (active && active.closest && (active.closest('#start-form') || active.closest('#edit-form') || active.closest('#profile-form') || active.closest('#msg-edit-form'))) return;
            const savedVal = active && (active.id === 'chat-input' || active.id === 'arrival-note-input' || active.id === 'dm-input') ? active.value : null;
            const savedId = active?.id || null;
            try {
              const res = await api('/api/state');
              if (onStateUpdated) {
                onStateUpdated(res, msg);
              } else {
                mergeState(res);
              }
              if (savedId && savedVal !== null) {
                const el = document.getElementById(savedId);
                if (el) {
                  el.value = savedVal;
                  el.focus({ preventScroll: true });
                }
              }
            } catch {}
          }, 180);
        }
      } catch {}
    };
    eventSource.onerror = () => {
      disconnectEvents();
      if (!state.authenticated) return;
      const delay = sseRetryMs;
      sseRetryMs = Math.min(sseRetryMs * 2, 15000);
      sseReconnectTimer = setTimeout(() => { connectEvents(onStateUpdated); }, delay);
    };
  } catch {}
}
