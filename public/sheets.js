import { CATS, svg } from './icons.js';
import { login } from './auth.js';
import { api } from './api.js';
import {
  DAYS,
  avatar,
  countryOptionsHTML,
  esc,
  formatLocation,
  getUnreadDmsFrom,
  isBlocked,
  isFriend,
  joinedGroups,
  mergeState,
  person,
  relTime,
  state,
  ui
} from './state.js';

/* Toast */
const toastEl = document.getElementById('toast');
let toastTimer;
let toastHideTimer;
let toastRemaining = 0;
let toastStartedAt = 0;

function closeToast() {
  if (!toastEl) return;
  clearTimeout(toastTimer);
  toastRemaining = 0;
  toastEl.dataset.open = 'false';
  clearTimeout(toastHideTimer);
  toastHideTimer = setTimeout(() => { toastEl.hidden = true; }, 260);
}

function scheduleToastClose(ms) {
  clearTimeout(toastTimer);
  toastRemaining = ms;
  toastStartedAt = Date.now();
  toastTimer = setTimeout(closeToast, ms);
}

function pauseToastTimer() {
  if (!toastEl || toastEl.hidden || toastEl.dataset.open !== 'true' || toastRemaining <= 0) return;
  clearTimeout(toastTimer);
  toastRemaining = Math.max(400, toastRemaining - (Date.now() - toastStartedAt));
}

function resumeToastTimer() {
  if (!toastEl || toastEl.hidden || toastEl.dataset.open !== 'true' || toastRemaining <= 0) return;
  scheduleToastClose(toastRemaining);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) pauseToastTimer();
  else resumeToastTimer();
});

if (toastEl) {
  toastEl.addEventListener('mouseenter', pauseToastTimer);
  toastEl.addEventListener('mouseleave', resumeToastTimer);
}

export function toast(msg, opts = {}) {
  if (!toastEl) return;
  clearTimeout(toastTimer);
  clearTimeout(toastHideTimer);
  const textSpan = document.createElement('span');
  textSpan.className = 'toast-msg';
  textSpan.textContent = msg;
  const nodes = [textSpan];
  if (opts.actionLabel && typeof opts.onAction === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-act';
    btn.textContent = opts.actionLabel;
    btn.addEventListener('click', () => {
      closeToast();
      opts.onAction();
    });
    nodes.push(btn);
  }
  toastEl.replaceChildren(...nodes);
  toastEl.hidden = false;
  const duration = opts.duration || (opts.actionLabel ? 5000 : 3200);
  requestAnimationFrame(() => {
    toastEl.dataset.open = 'true';
    scheduleToastClose(duration);
  });
}

/* Onboarding dialog */
export const obDialog = document.getElementById('onboarding');
if (obDialog) {
  obDialog.addEventListener('cancel', () => {
    ui.onboarding = null;
    if (state.authenticated && state.me && !state.me.onboardingCompleted) {
      state.me.onboardingCompleted = true;
      api('/api/me', { method: 'PATCH', body: JSON.stringify({ onboardingCompleted: true }) })
        .then(mergeState)
        .catch(() => {});
    }
  });
}

export function renderOnboarding() {
  if (!ui.onboarding || !obDialog) return;
  const step = ui.onboarding;
  const me = state.me;
  const allInterestLabels = Object.values(CATS).map(c => c.label);

  const dotsEl = document.getElementById('ob-dots');
  if (dotsEl) {
    dotsEl.innerHTML = [1, 2, 3].map(i => `<span class="ob-step${i <= step ? ' done' : ''}"></span>`).join('');
  }

  const titleEl = document.getElementById('ob-title');
  const bodyEl = document.getElementById('ob-body');
  const footerEl = document.getElementById('ob-footer');
  if (!titleEl || !bodyEl || !footerEl) return;

  if (step === 1) {
    const obArea = me.area && me.area.toLowerCase() !== (me.city || '').toLowerCase() ? me.area : '';
    titleEl.textContent = 'Welcome to Common';
    bodyEl.innerHTML = `<p class="lead" style="margin:0">Let's personalise your groups. Where in the world are you based?</p>
      <div class="field"><label for="ob-country">Country</label><select class="input" id="ob-country">${countryOptionsHTML(me.country || 'Germany')}</select></div>
      <div class="row2">
        <div class="field"><label for="ob-city">City</label><input type="text" id="ob-city" value="${esc(me.city || 'Heidelberg')}" placeholder="e.g. Berlin, Tokyo, London"></div>
        <div class="field"><label for="ob-area">Neighbourhood <span class="hint">(optional)</span></label><input type="text" id="ob-area" value="${esc(obArea)}" placeholder="e.g. Downtown, Central"></div>
      </div>`;
    footerEl.innerHTML = `<button type="button" class="btn btn-primary" data-act="ob-next" data-step="1">Next</button>
      <button type="button" class="btn-link" data-act="ob-skip">Skip for now</button>`;
  } else if (step === 2) {
    titleEl.textContent = 'What are you into?';
    bodyEl.innerHTML = `<p class="lead" style="margin:0">Pick anything that appeals. This helps us suggest the right groups.</p>
      <div class="toggles">${allInterestLabels.map(lbl => `<label class="toggle"><input type="checkbox" name="interests" value="${esc(lbl)}"${me.interests.includes(lbl) ? ' checked' : ''}><span>${esc(lbl)}</span></label>`).join('')}</div>`;
    footerEl.innerHTML = `<button type="button" class="btn btn-primary" data-act="ob-next" data-step="2">Next</button>
      <button type="button" class="btn-link" data-act="ob-skip">Skip for now</button>`;
  } else {
    titleEl.textContent = 'When are you free?';
    bodyEl.innerHTML = `<p class="lead" style="margin:0">Which days can you usually make it to a meetup?</p>
      <div class="toggles">${DAYS.map((d, idx) => `<label class="toggle"><input type="checkbox" name="availability" value="${idx}"${me.availability.includes(idx) ? ' checked' : ''}><span>${d}</span></label>`).join('')}</div>`;
    footerEl.innerHTML = `<button type="button" class="btn btn-primary" data-act="ob-next" data-step="3">Show me groups</button>`;
  }

  if (!obDialog.open) obDialog.showModal();
}

/* Modal sheet */
export const sheet = document.getElementById('sheet');
if (sheet) {
  const closeBtn = sheet.querySelector('[data-act="close-sheet"]');
  if (closeBtn) closeBtn.innerHTML = svg('x', 20);
  sheet.addEventListener('click', e => { if (e.target === sheet) sheet.close(); });
  sheet.addEventListener('close', () => { ui.activeDmUid = null; });
}

export function renderActivitySheet() {
  document.getElementById('sheet-title').textContent = 'All activities';
  const q = ui.sheetQuery.trim().toLowerCase();
  const entries = Object.entries(CATS).filter(([, c]) => !q || c.label.toLowerCase().includes(q));
  document.getElementById('sheet-body').innerHTML = `
    <div class="sheet-search"><label class="sr-only" for="act-search">Search activities</label><input type="search" id="act-search" placeholder="Search activities..." value="${esc(ui.sheetQuery)}"></div>
    <div class="sheet-grid">${entries.map(([k, c]) => {
      const n = state.groups.filter(g => g.cat === k).length;
      const wc = state.wishCounts?.[k] || 0;
      const isWished = state.wishes?.some(w => w.cat === k && w.area === 'any');
      return `<div class="sheet-item-wrap">
        <button type="button" class="sheet-item" data-act="cat-sheet" data-val="${k}" aria-pressed="${ui.cat === k}" style="--cat:${c.hue}">
          <span class="cat-tile">${svg(k, 20)}</span>
          <span><strong>${c.label}</strong><span>${n ? `${n} ${n === 1 ? 'group' : 'groups'}` : 'No groups yet'}</span>${wc > 0 ? `<span class="wish-count">${wc} wishing</span>` : ''}</span>
        </button>
        ${n === 0 ? `<button type="button" class="wish-btn${isWished ? ' wished' : ''}" data-act="wish" data-cat="${k}" data-area="any" aria-pressed="${Boolean(isWished)}">${svg('heart', 13)}${isWished ? 'Wished' : 'Wish for this'}</button>` : ''}
      </div>`;
    }).join('')}</div>`;
  const inp = document.getElementById('act-search');
  if (inp) {
    inp.addEventListener('input', e => {
      ui.sheetQuery = e.target.value;
      renderActivitySheet();
      const el = document.getElementById('act-search');
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    });
  }
}

export function openActivitySheet() {
  ui.activeDmUid = null;
  ui.sheetQuery = '';
  renderActivitySheet();
  sheet.showModal();
}

export function openProfileSheet(uid) {
  ui.activeDmUid = null;
  const p = person(uid);
  if (!p) return;
  const signedIn = Boolean(state.authenticated && state.me);
  const isMe = signedIn && uid === state.me.id;
  const friended = signedIn && isFriend(uid);
  const blocked = signedIn && isBlocked(uid);
  const mutualCount = p.mutualFriendCount || 0;
  const metCount = p.metCount || 0;
  const mutualLine = signedIn && !isMe && (mutualCount > 0 || metCount > 0)
    ? `<p class="note">${metCount > 0 ? `Met ${metCount}× at meetups` : ''}${metCount > 0 && mutualCount > 0 ? ' · ' : ''}${mutualCount > 0 ? `${mutualCount} mutual familiar ${mutualCount === 1 ? 'face' : 'faces'}` : ''}</p>`
    : '';

  const sharesGroup = signedIn && !isMe && joinedGroups().some(g => g.members.includes(uid));
  const canDm = signedIn && !isMe && !blocked && (friended || sharesGroup);
  const dmUnread = getUnreadDmsFrom(uid);

  document.getElementById('sheet-title').textContent = 'Member profile';
  document.getElementById('sheet-body').innerHTML = `<div class="profile-modal">
    <div class="pm-head">${avatar(uid, 'lg')}<div><h3>${esc(p.name)} ${p.verified ? `<span class="badge-verified">${svg('shield', 12)}Verified</span>` : ''}</h3><p class="muted">${esc(p.since)} · ${esc(formatLocation(p.area, p.city || 'Heidelberg', p.country || 'Germany'))}</p></div></div>
    ${p.intro ? `<p>${esc(p.intro)}</p>` : ''}
    ${mutualLine}
    <div class="tags">${p.languages.map(l => `<span class="tag">${svg('globe', 13)}${esc(l)}</span>`).join('')}${p.interests.map(i => `<span class="tag">${esc(i)}</span>`).join('')}</div>
    ${isMe
      ? `<a class="btn btn-secondary" href="#profile" data-act="close-sheet">Edit your profile</a>`
      : signedIn
        ? `<div class="safety-actions">
            ${blocked ? '' : `<div class="safety-row">
              <button type="button" class="btn ${friended ? 'btn-going' : 'btn-primary'}" data-act="toggle-friend" data-uid="${uid}">${svg('heart', 16)}${friended ? 'Familiar face' : 'Add familiar face'}</button>
              ${canDm ? `<button type="button" class="btn btn-secondary" data-act="open-dm" data-uid="${uid}">${svg('chat', 16)}Message${dmUnread ? `<span class="unread-badge">${dmUnread}</span>` : ''}</button>` : ''}
            </div>`}
            <div class="safety-row">
              <button type="button" class="btn btn-secondary btn-sm" data-act="toggle-block" data-uid="${uid}">${svg('ban', 14)}${blocked ? 'Unblock user' : 'Block user'}</button>
              <button type="button" class="btn btn-secondary btn-sm" data-act="report-user" data-uid="${uid}">${svg('flag', 14)}Report</button>
            </div>
          </div>`
        : `<button type="button" class="btn btn-primary" data-act="login">Log in to add as familiar face</button>`}
  </div>`;
  if (!sheet.open) sheet.showModal();
}

export function renderDmSheet(uid, prefill = '') {
  const p = person(uid);
  if (!p || !state.me) return;
  const thread = state.dms?.[uid]?.messages || [];
  const itemsHtml = thread.length
    ? thread.map(m => {
        const mine = m.from === state.me.id;
        return `<li class="msg${mine ? ' msg-me' : ''}">${mine ? '' : avatar(m.from)}<div><div class="msg-head">${mine ? '' : `<span class="msg-name">${esc(p.name)}</span>`}<span class="msg-time">${esc(relTime(m.ts))}</span></div><div class="bubble">${esc(m.text)}</div></div></li>`;
      }).join('')
    : `<li class="msg-sys">Say hello to ${esc(p.name)}! Messages here are private between you two.</li>`;

  const existingForm = document.getElementById('dm-form');
  const existingList = document.getElementById('dm-list');
  if (!prefill && existingForm?.dataset?.uid === uid && existingList) {
    existingList.innerHTML = itemsHtml;
    existingList.scrollTop = existingList.scrollHeight;
    return;
  }

  const prevInput = document.getElementById('dm-input')?.value;
  const draft = prefill || prevInput || '';
  document.getElementById('sheet-title').textContent = `Message ${p.name}`;
  document.getElementById('sheet-body').innerHTML = `<div class="dm-modal">
    <div class="dm-head-bar">
      <button type="button" class="member-btn" data-act="profile" data-uid="${uid}">
        ${avatar(uid)}<span class="member-text"><strong>${esc(p.name)}</strong><span>${esc(formatLocation(p.area, p.city || 'Heidelberg', p.country || 'Germany'))}</span></span>
      </button>
    </div>
    <ol class="chat-list dm-list" id="dm-list" aria-label="Direct messages">
      ${itemsHtml}
    </ol>
    <form class="composer" id="dm-form" data-uid="${esc(uid)}" autocomplete="off">
      <label class="sr-only" for="dm-input">Direct message</label>
      <input type="text" id="dm-input" name="text" maxlength="500" value="${esc(draft)}" placeholder="Write a private message…" required>
      <button class="btn btn-primary" type="submit" aria-label="Send message">${svg('send', 18)}</button>
    </form>
  </div>`;
  const list = document.getElementById('dm-list');
  if (list) list.scrollTop = list.scrollHeight;
}

export async function openDmSheet(uid, { prefill = '', onRead } = {}) {
  if (!state.authenticated) {
    await login({ returnTo: location.hash || '#people' });
    return;
  }
  ui.activeDmUid = uid;
  renderDmSheet(uid, prefill);
  if (!sheet.open) sheet.showModal();
  const inp = document.getElementById('dm-input');
  if (inp) {
    inp.focus();
    inp.setSelectionRange(inp.value.length, inp.value.length);
  }
  if (getUnreadDmsFrom(uid) > 0) {
    try {
      const res = await api(`/api/dms/${encodeURIComponent(uid)}/read`, { method: 'POST' });
      mergeState(res);
      onRead?.();
    } catch {}
  }
}

const REPORT_REASONS = [
  'Harassment or disrespectful behaviour',
  'Spam, ads, or solicitation',
  'Repeated no-show or disruptive conduct',
  'In-person safety concern',
  'Other'
];

export function openReportSheet({ targetType, targetId, targetLabel }) {
  ui.activeDmUid = null;
  document.getElementById('sheet-title').textContent = targetType === 'group' ? 'Report group' : 'Report member';
  document.getElementById('sheet-body').innerHTML = `<div class="profile-modal">
    <p class="muted">Reporting <strong>${esc(targetLabel)}</strong>. Reports are private and help keep Common safe.</p>
    <form id="report-form" style="display:flex;flex-direction:column;gap:12px">
      <input type="hidden" name="targetType" value="${esc(targetType)}">
      <input type="hidden" name="targetId" value="${esc(targetId)}">
      <div class="field">
        <label for="rep-reason">Reason</label>
        <select class="input" id="rep-reason" name="reason" required>
          ${REPORT_REASONS.map(r => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label for="rep-details">Details <span class="hint">(optional)</span></label>
        <textarea id="rep-details" name="details" maxlength="400" placeholder="Share any helpful context…"></textarea>
      </div>
      <div class="form-actions">
        <button type="submit" class="btn btn-sm danger-btn">${svg('flag', 14)}Submit report</button>
        <button type="button" class="btn btn-secondary btn-sm" data-act="close-sheet">Cancel</button>
      </div>
    </form>
  </div>`;
  if (!sheet.open) sheet.showModal();
}

export function browserAlertsEnabled() {
  return typeof Notification !== 'undefined'
    && Notification.permission === 'granted'
    && localStorage.getItem('common-browser-alerts') === 'on';
}

export async function openNotificationsSheet({ onRead } = {}) {
  ui.activeDmUid = null;
  if (!state.authenticated) {
    await login({ returnTo: location.hash || '#discover' });
    return;
  }
  document.getElementById('sheet-title').textContent = 'Notifications';
  const items = state.notifications || [];
  const alertsSupported = typeof Notification !== 'undefined';
  const alertsOn = browserAlertsEnabled();
  const alertsBar = alertsSupported
    ? `<div class="alerts-bar">
        <span><strong>Browser alerts</strong><br><span class="muted">Notify me about new messages &amp; spots when this tab is in the background.</span></span>
        <button type="button" class="btn btn-sm ${alertsOn ? 'btn-going' : 'btn-secondary'}" data-act="toggle-alerts">${svg('bell', 14)}${alertsOn ? 'Alerts on' : 'Enable alerts'}</button>
      </div>`
    : '';
  document.getElementById('sheet-body').innerHTML = alertsBar + (items.length
    ? `<ul class="notif-list">${items.map(n => `
        <li class="notif-item${n.read ? '' : ' unread'}">
          <div class="notif-item-head"><strong>${esc(n.title)}</strong></div>
          <p class="muted">${esc(n.body)}</p>
          <div class="notif-actions">
            ${n.actionable && n.groupId ? `<button type="button" class="btn btn-going btn-sm" data-act="rsvp" data-id="${n.groupId}" data-val="going">${svg('check', 13)}Going</button><button type="button" class="btn btn-secondary btn-sm" data-act="rsvp" data-id="${n.groupId}" data-val="skip">Skip</button>` : ''}
            ${n.link ? `<a class="btn btn-secondary btn-sm" href="${esc(n.link)}" data-act="close-sheet">Open</a>` : ''}
          </div>
        </li>`).join('')}</ul>`
    : `<div class="profile-modal"><p class="muted">You're all caught up! Reminders and waitlist spots will appear here.</p></div>`);
  sheet.showModal();
  try {
    const res = await api('/api/notifications/read', { method: 'POST' });
    mergeState(res);
    onRead?.();
  } catch {}
}

export function openIntroSheet(g) {
  document.getElementById('sheet-title').textContent = 'Say hello 👋';
  document.getElementById('sheet-body').innerHTML = `<div class="intro-form-wrap">
    <p>Introduce yourself to the group. Others will see this in the chat.</p>
    <form id="intro-form" data-id="${g.id}">
      <div class="intro-row">
        <input type="text" id="intro-text" maxlength="200" placeholder="Hi, I'm ${esc(state.me.name)} — just moved here from…" required>
        <button class="btn btn-primary btn-sm" type="submit">Post</button>
      </div>
    </form>
    <button type="button" class="btn-link" data-act="close-sheet">Skip for now</button>
  </div>`;
  sheet.showModal();
  document.getElementById('intro-text')?.focus();
}

export function openCohostSheet(g) {
  const others = g.members.filter(id => id !== g.host);
  document.getElementById('sheet-title').textContent = 'Set co-host';
  document.getElementById('sheet-body').innerHTML = `<div class="profile-modal">
    <p class="muted" style="margin-bottom:12px">Choose a member to help manage the group and post icebreakers.</p>
    ${others.length ? `<ul class="members">${others.map(id => {
      const p = person(id);
      return `<li class="member"><button type="button" class="member-btn" data-act="cohost-confirm" data-id="${g.id}" data-uid="${id}">${avatar(id)}<span class="member-text"><strong>${esc(p?.name)}${id === g.coHost ? ' (current)' : ''}</strong><span>${esc(p?.since)}</span></span></button></li>`;
    }).join('')}</ul>` : '<p class="muted">No other members in the group yet.</p>'}
    ${g.coHost ? `<button type="button" class="btn btn-secondary btn-sm" data-act="cohost-confirm" data-id="${g.id}" data-uid="">Remove co-host</button>` : ''}
  </div>`;
  sheet.showModal();
}

export function openTransferSheet(g) {
  const nonHostMembers = g.members.filter(id => id !== state.me.id);
  document.getElementById('sheet-title').textContent = 'Transfer hosting';
  document.getElementById('sheet-body').innerHTML = `<div class="profile-modal">
    <p class="muted" style="margin-bottom:16px">Pick a member to become the new host. This cannot be undone.</p>
    <ul class="members">${nonHostMembers.map(id => {
      const p = person(id);
      return `<li class="member"><button type="button" class="member-btn" data-act="transfer-confirm" data-id="${g.id}" data-uid="${id}">${avatar(id)}<span class="member-text"><strong>${esc(p?.name)}</strong><span>${esc(p?.since)}</span></span></button></li>`;
    }).join('')}</ul>
  </div>`;
  sheet.showModal();
}
