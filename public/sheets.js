import { CATS, svg } from './icons.js';
import { AREAS } from './map.js';
import { login } from './auth.js';
import { api } from './api.js';
import {
  DAYS,
  avatar,
  esc,
  isFriend,
  mergeState,
  person,
  state,
  ui
} from './state.js';

/* Toast */
const toastEl = document.getElementById('toast');
let toastTimer;

export function toast(msg) {
  if (!toastEl) return;
  clearTimeout(toastTimer);
  toastEl.hidden = true;
  toastEl.textContent = msg;
  requestAnimationFrame(() => {
    toastEl.hidden = false;
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 3200);
  });
}

/* Onboarding dialog */
export const obDialog = document.getElementById('onboarding');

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
    titleEl.textContent = 'Welcome to Common';
    bodyEl.innerHTML = `<p class="lead" style="margin:0">Let's personalise your groups. Where are you based?</p>
      <div class="row2">
        <div class="field"><label for="ob-city">City</label><input type="text" id="ob-city" value="${esc(me.city || 'Heidelberg')}"></div>
        <div class="field"><label for="ob-area">Neighbourhood</label><input type="text" id="ob-area" value="${esc(me.area || 'Bergheim')}" list="hd-areas"><datalist id="hd-areas">${Object.keys(AREAS).map(a => `<option value="${a}">`).join('')}</datalist></div>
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
  ui.sheetQuery = '';
  renderActivitySheet();
  sheet.showModal();
}

export function openProfileSheet(uid) {
  const p = person(uid);
  if (!p) return;
  const signedIn = Boolean(state.authenticated && state.me);
  const isMe = signedIn && uid === state.me.id;
  const friended = signedIn && isFriend(uid);
  const mutualCount = p.mutualFriendCount || 0;
  const metCount = p.metCount || 0;
  const mutualLine = signedIn && !isMe && (mutualCount > 0 || metCount > 0)
    ? `<p class="note">${metCount > 0 ? `Met ${metCount}× at meetups` : ''}${metCount > 0 && mutualCount > 0 ? ' · ' : ''}${mutualCount > 0 ? `${mutualCount} mutual familiar ${mutualCount === 1 ? 'face' : 'faces'}` : ''}</p>`
    : '';

  document.getElementById('sheet-title').textContent = 'Member profile';
  document.getElementById('sheet-body').innerHTML = `<div class="profile-modal">
    <div class="pm-head">${avatar(uid, 'lg')}<div><h3>${esc(p.name)} ${p.verified ? `<span class="badge-verified">${svg('shield', 12)}Verified</span>` : ''}</h3><p class="muted">${esc(p.since)} · ${esc(p.area)}, ${esc(p.city || 'Heidelberg')}</p></div></div>
    ${p.intro ? `<p>${esc(p.intro)}</p>` : ''}
    ${mutualLine}
    <div class="tags">${p.languages.map(l => `<span class="tag">${svg('globe', 13)}${esc(l)}</span>`).join('')}${p.interests.map(i => `<span class="tag">${esc(i)}</span>`).join('')}</div>
    ${isMe
      ? `<a class="btn btn-secondary" href="#profile" data-act="close-sheet">Edit your profile</a>`
      : signedIn
        ? `<button type="button" class="btn ${friended ? 'btn-going' : 'btn-primary'}" data-act="toggle-friend" data-uid="${uid}">${svg('heart', 16)}${friended ? 'Familiar face (Friends)' : 'Add as familiar face'}</button>`
        : `<button type="button" class="btn btn-primary" data-act="login">Log in to add as familiar face</button>`}
  </div>`;
  if (!sheet.open) sheet.showModal();
}

export async function openNotificationsSheet({ onRead } = {}) {
  if (!state.authenticated) {
    await login({ returnTo: location.hash || '#discover' });
    return;
  }
  document.getElementById('sheet-title').textContent = 'Notifications';
  const items = state.notifications || [];
  document.getElementById('sheet-body').innerHTML = items.length
    ? `<ul class="notif-list">${items.map(n => `
        <li class="notif-item${n.read ? '' : ' unread'}">
          <div class="notif-item-head"><strong>${esc(n.title)}</strong></div>
          <p class="muted">${esc(n.body)}</p>
          <div class="notif-actions">
            ${n.actionable && n.groupId ? `<button type="button" class="btn btn-going btn-sm" data-act="rsvp" data-id="${n.groupId}" data-val="going">${svg('check', 13)}Going</button><button type="button" class="btn btn-secondary btn-sm" data-act="rsvp" data-id="${n.groupId}" data-val="skip">Skip</button>` : ''}
            ${n.link ? `<a class="btn btn-secondary btn-sm" href="${esc(n.link)}" data-act="close-sheet">Open</a>` : ''}
          </div>
        </li>`).join('')}</ul>`
    : `<div class="profile-modal"><p class="muted">You're all caught up! Reminders and waitlist spots will appear here.</p></div>`;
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
