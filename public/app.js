import { svg } from './icons.js';
import { AREAS, cleanupAllMaps, initDiscoverMap, initMiniMap, initLocationPicker, isDefaultHeidelbergCoords } from './map.js';
import { getAuthState, initAuth } from './auth.js';
import { api, connectEvents, disconnectEvents } from './api.js';
import {
  avatar,
  byId,
  esc,
  getTotalUnread,
  getTotalUnreadDms,
  isMember,
  joinedGroups,
  markGroupRead,
  mergeState,
  profileLocationKey,
  state,
  ui,
  when
} from './state.js';
import { browserAlertsEnabled, renderDmSheet, renderOnboarding, sheet, toast } from './sheets.js';
import { discoverView, filtered } from './views/discover.js';
import { groupView, invitePreviewView } from './views/group.js';
import { editGroupView, startView, updateEditPreview, updatePreview } from './views/forms.js';
import {
  calendarView,
  myGroupsView,
  peopleView,
  profileView,
  signInRequiredView
} from './views/pages.js';
import { bindClickEvents } from './events/clicks.js';
import { bindFormEvents } from './events/forms.js';

const NAV = [
  ['discover', 'compass', 'Discover', 'Discover'],
  ['my-groups', 'users', 'My groups', 'Groups'],
  ['people', 'heart', 'People', 'People'],
  ['calendar', 'calendar', 'Calendar', 'Cal'],
  ['start-group', 'plus', 'Start a group', 'Start']
];

const main = document.getElementById('main');
let lastKey = '';
let inviteFetchKey = '';

function isDarkTheme() {
  const explicit = document.documentElement.dataset.theme;
  if (explicit === 'dark') return true;
  if (explicit === 'light') return false;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches || false;
}

function toggleTheme() {
  const next = isDarkTheme() ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('common-theme', next); } catch {}
}

function route() {
  const raw = location.hash.slice(1);
  const [pathPart, queryPart = ''] = raw.split('?');
  let h = pathPart;
  try { h = decodeURIComponent(pathPart); } catch {}
  const params = new URLSearchParams(queryPart);
  if (h.startsWith('group-')) {
    const gid = h.slice(6);
    const g = byId(gid);
    if (g) return { name: 'group', g };
    const inviteToken = params.get('invite') || '';
    if (inviteToken) return { name: 'invite', gid, inviteToken };
  }
  if (h.startsWith('edit-group-')) {
    const g = byId(h.slice(11));
    if (g && g.host === state.me?.id) return { name: 'edit-group', g };
    return { name: 'discover' };
  }
  return { name: ['my-groups', 'people', 'calendar', 'profile', 'start-group'].includes(h) ? h : 'discover' };
}

function renderTopUtils() {
  const el = document.getElementById('top-utils');
  if (!el) return;
  const dark = isDarkTheme();
  const themeBtn = `<button type="button" class="notif-btn" data-act="toggle-theme" aria-label="Switch to ${dark ? 'light' : 'dark'} mode" title="Switch to ${dark ? 'light' : 'dark'} mode">${svg(dark ? 'sun' : 'moon', 18)}</button>`;
  if (state.authenticated && state.me) {
    const unread = (state.notifications || []).filter(n => !n.read).length;
    const onProfile = route().name === 'profile';
    el.innerHTML = `
      ${themeBtn}
      <button type="button" class="notif-btn" data-act="notifications" aria-label="Notifications${unread ? `, ${unread} unread` : ''}">
        ${svg('bell', 18)}${unread ? `<span class="notif-badge">${unread}</span>` : ''}
      </button>
      <a href="#profile" class="account-pill"${onProfile ? ' aria-current="page"' : ''} aria-label="Your profile: ${esc(state.me.name)}">
        ${avatar(state.me.id)}<span class="account-name">${esc(state.me.name)}</span>
      </a>
      <button type="button" class="btn btn-secondary btn-sm" data-act="logout">Log out</button>`;
  } else {
    el.innerHTML = `
      ${themeBtn}
      <button type="button" class="btn btn-secondary btn-sm" data-act="login">Log in</button>
      <button type="button" class="btn btn-primary btn-sm" data-act="signup">Sign up</button>`;
  }
}

function render() {
  const authState = getAuthState();
  const r = route();
  if (r.name === 'invite') {
    const reqKey = `${r.gid}:${r.inviteToken}`;
    if (ui.pendingInvite?.key !== reqKey && inviteFetchKey !== reqKey) {
      inviteFetchKey = reqKey;
      api(`/api/groups/${encodeURIComponent(r.gid)}/invite?token=${encodeURIComponent(r.inviteToken)}`)
        .then(res => {
          ui.pendingInvite = { key: reqKey, token: r.inviteToken, group: res.group };
          render();
        })
        .catch(() => {
          ui.pendingInvite = { key: reqKey, error: 'This invite link is invalid or has been reset.' };
          render();
        });
    }
  }
  const key = r.name + (r.g ? r.g.id : r.gid || '') + (state.authenticated ? ':in' : ':out');
  const changed = key !== lastKey;
  if (changed) {
    ui.leave = false;
    ui.plan = false;
    ui.editHostNotes = false;
    ui.deleteConfirm = false;
    ui.deleteAccountConfirm = false;
    ui.kickConfirm = null;
    ui.editingMsgId = null;
  }

  if (r.name === 'group' && r.g && state.authenticated && isMember(r.g)) {
    markGroupRead(r.g);
  }

  const active = document.activeElement;
  const focusKey = !changed && active && active.dataset ? active.dataset.key : null;
  const savedSelStart = focusKey === 'f-search' && active ? active.selectionStart : null;
  const n = state.authenticated ? joinedGroups().length : 0;
  const totalUnread = state.authenticated ? getTotalUnread() : 0;
  const totalUnreadDms = state.authenticated ? getTotalUnreadDms() : 0;
  const navTab = r.name === 'group' || r.name === 'edit-group' || r.name === 'invite' ? 'discover' : r.name;

  document.getElementById('nav').innerHTML = NAV.map(([id, icon, long, short]) => {
    const countBadge = id === 'my-groups' && n ? `<span class="nav-count" aria-label="${n} joined">${n}</span>` : '';
    const unreadBadge = id === 'my-groups' && totalUnread
      ? `<span class="unread-badge nav-unread" aria-label="${totalUnread} unread messages">${totalUnread}</span>`
      : id === 'people' && totalUnreadDms
        ? `<span class="unread-badge nav-unread" aria-label="${totalUnreadDms} unread direct messages">${totalUnreadDms}</span>`
        : '';
    return `<a href="#${id}" class="${id === 'start-group' ? 'nav-start' : ''}"${id === navTab ? ' aria-current="page"' : ''}>${svg(icon, 18)}<span class="lbl-long">${long}</span><span class="lbl-short">${short}</span>${countBadge}${unreadBadge}</a>`;
  }).join('');
  renderTopUtils();

  const resetBtn = document.querySelector('[data-act="reset"]');
  if (resetBtn) resetBtn.hidden = !state.allowDemoReset;

  const authBanner = authState.error
    ? `<div class="auth-banner" role="alert"><span><strong>Auth0 notice:</strong> ${esc(authState.error)}</span><button type="button" class="btn btn-secondary btn-sm" data-act="dismiss-auth-error">Dismiss</button></div>`
    : '';

  const needsAuth = ['my-groups', 'people', 'calendar', 'profile', 'start-group', 'edit-group'].includes(r.name);
  const viewHtml = r.name === 'invite'
    ? (ui.pendingInvite?.group
        ? invitePreviewView(ui.pendingInvite)
        : ui.pendingInvite?.error
          ? `<section class="panel auth-gate"><h1>Invite unavailable</h1><p class="muted">${esc(ui.pendingInvite.error)}</p><a class="btn btn-primary" href="#discover">Back to Discover</a></section>`
          : '<section class="panel auth-gate"><p class="muted">Checking invite…</p></section>')
    : needsAuth && (!state.authenticated || !state.me)
      ? signInRequiredView(r.name)
      : r.name === 'group' ? groupView(r.g)
        : r.name === 'edit-group' ? editGroupView(r.g)
        : r.name === 'my-groups' ? myGroupsView()
        : r.name === 'people' ? peopleView()
        : r.name === 'calendar' ? calendarView()
        : r.name === 'profile' ? profileView()
        : r.name === 'start-group' ? startView()
        : discoverView();

  const savedChatDraft = !changed ? (document.getElementById('chat-input')?.value || '') : '';
  cleanupAllMaps();
  main.innerHTML = authBanner + viewHtml;
  if (savedChatDraft) {
    const ci = document.getElementById('chat-input');
    if (ci) ci.value = savedChatDraft;
  }

  document.title = r.name === 'group' ? `${r.g.name} · Common` : 'Common';
  if (r.name === 'start-group' && state.authenticated) updatePreview();
  if (r.name === 'edit-group' && state.authenticated) updateEditPreview(r.g);

  const chatList = document.getElementById('chat-list');
  if (chatList) chatList.scrollTop = chatList.scrollHeight;

  if (changed) {
    main.classList.remove('view-enter');
    void main.offsetWidth;
    main.classList.add('view-enter');
    if (ui.toChat && document.getElementById('chat')) document.getElementById('chat').scrollIntoView({ block: 'start' });
    else window.scrollTo(0, 0);
    const h1 = main.querySelector('h1');
    if (h1 && lastKey) h1.focus({ preventScroll: true });
    ui.toChat = false;
  } else {
    main.classList.remove('view-enter');
    if (focusKey) {
      const el = main.querySelector(`[data-key="${CSS.escape(focusKey)}"]`);
      if (el) {
        el.focus({ preventScroll: true });
        if (savedSelStart !== null && typeof el.setSelectionRange === 'function') {
          el.setSelectionRange(savedSelStart, savedSelStart);
        }
      }
    }
  }
  lastKey = key;

  const youCoords = [
    Number.isFinite(state.me?.homeLat) ? state.me.homeLat : AREAS.Bergheim[0],
    Number.isFinite(state.me?.homeLng) ? state.me.homeLng : AREAS.Bergheim[1]
  ];
  const setCountrySelect = (selectEl, country) => {
    if (!selectEl || !country) return;
    if ([...selectEl.options].some(o => o.value === country)) {
      selectEl.value = country;
    }
  };
  if (r.name === 'discover' && ui.view === 'map') {
    initDiscoverMap(filtered(), {
      sel: ui.pin,
      ring: ui.dist === 'any' ? 0 : Number(ui.dist),
      youCoords,
      esc,
      when,
      onSelect: id => { ui.pin = id; render(); }
    });
  } else if (r.name === 'group' && r.g) {
    initMiniMap(r.g, youCoords);
  } else if (r.name === 'start-group' && state.authenticated) {
    if (changed) {
      const src = ui.spinoffFrom ? byId(ui.spinoffFrom) : null;
      ui.startLat = src?.lat || null;
      ui.startLng = src?.lng || null;
      ui.spinoffFrom = null;
    }
    initLocationPicker('s-loc-map', {
      lat: ui.startLat || youCoords[0],
      lng: ui.startLng || youCoords[1],
      globalSearch: true,
      countrySelectId: 's-country',
      cityInputId: 's-city',
      geoBtnId: 's-loc-geo',
      onGeoError: toast,
      onLocation: (lat, lng, _name, city, country, meta) => {
        ui.startLat = lat;
        ui.startLng = lng;
        const latEl = document.getElementById('s-lat');
        const lngEl = document.getElementById('s-lng');
        const cityEl = document.getElementById('s-city');
        const countryEl = document.getElementById('s-country');
        if (latEl) latEl.value = lat;
        if (lngEl) lngEl.value = lng;
        if (meta?.source === 'search' || meta?.source === 'reverse') {
          if (city && cityEl) cityEl.value = city;
          setCountrySelect(countryEl, country);
        }
        updatePreview();
      }
    });
  } else if (r.name === 'edit-group' && state.authenticated) {
    if (changed) {
      ui.editLat = r.g.lat;
      ui.editLng = r.g.lng;
    }
    initLocationPicker('e-loc-map', {
      lat: ui.editLat || r.g.lat,
      lng: ui.editLng || r.g.lng,
      globalSearch: true,
      searchInputId: 'e-loc-search',
      searchBtnId: 'e-loc-btn',
      resultsListId: 'e-loc-results',
      countrySelectId: 'e-country',
      cityInputId: 'e-city',
      onLocation: (lat, lng, _name, city, country, meta) => {
        ui.editLat = lat;
        ui.editLng = lng;
        const latEl = document.getElementById('e-lat');
        const lngEl = document.getElementById('e-lng');
        const cityEl = document.getElementById('e-city');
        const countryEl = document.getElementById('e-country');
        if (latEl) latEl.value = lat;
        if (lngEl) lngEl.value = lng;
        if (meta?.source === 'search' || meta?.source === 'reverse') {
          if (city && cityEl) cityEl.value = city;
          setCountrySelect(countryEl, country);
        }
        updateEditPreview(r.g);
      }
    });
  } else if (r.name === 'profile' && state.authenticated) {
    ui.profileLat = youCoords[0];
    ui.profileLng = youCoords[1];
    const needsAutoSync = isDefaultHeidelbergCoords(youCoords[0], youCoords[1])
      && ((state.me.country || 'Germany') !== 'Germany' || (state.me.city || 'Heidelberg').toLowerCase() !== 'heidelberg');
    ui.profileCoordsKey = needsAutoSync ? '' : profileLocationKey(state.me.country, state.me.city, state.me.area);
    initLocationPicker('p-loc-map', {
      lat: youCoords[0],
      lng: youCoords[1],
      globalSearch: true,
      searchInputId: 'p-loc-search',
      searchBtnId: 'p-loc-btn',
      geoBtnId: 'p-loc-geo',
      onGeoError: toast,
      resultsListId: 'p-loc-results',
      countrySelectId: 'p-country',
      cityInputId: 'p-city',
      areaInputId: 'p-area',
      autoSyncOnMount: needsAutoSync,
      onLocation: (lat, lng, name, city, country, meta) => {
        ui.profileLat = lat;
        ui.profileLng = lng;
        const countryEl = document.getElementById('p-country');
        const cityEl = document.getElementById('p-city');
        const areaEl = document.getElementById('p-area');
        if (meta?.source === 'search' || meta?.source === 'reverse') {
          setCountrySelect(countryEl, country);
          if (city && cityEl) cityEl.value = city;
          if (areaEl && (name || city)) areaEl.value = name;
        }
        if (meta?.source && meta.source !== 'init') {
          ui.profileCoordsKey = profileLocationKey(countryEl?.value, cityEl?.value, areaEl?.value);
        }
      }
    });
  }
}

function handleLiveUpdate(res) {
  const prevChatUnread = getTotalUnread();
  const prevDmUnread = getTotalUnreadDms();
  const prevNotifUnread = (state.notifications || []).filter(n => !n.read).length;
  mergeState(res);
  if (document.hidden && browserAlertsEnabled()) {
    const nextChatUnread = getTotalUnread();
    const nextDmUnread = getTotalUnreadDms();
    const nextNotifUnread = (state.notifications || []).filter(n => !n.read).length;
    let body = '';
    if (nextDmUnread > prevDmUnread) body = 'You received a new private message.';
    else if (nextChatUnread > prevChatUnread) body = 'New message in one of your meetup groups.';
    else if (nextNotifUnread > prevNotifUnread) body = state.notifications.find(n => !n.read)?.title || 'New update on Common.';
    if (body) {
      try {
        const n = new Notification('Common', { body, icon: '/icon.svg' });
        n.onclick = () => { window.focus(); n.close(); };
      } catch {}
    }
  }
  if (sheet.open && ui.activeDmUid) {
    const activeUid = ui.activeDmUid;
    renderDmSheet(activeUid);
    if (!document.hidden && (state.dms?.[activeUid]?.unread || 0) > 0) {
      api(`/api/dms/${encodeURIComponent(activeUid)}/read`, { method: 'POST' })
        .then(updated => { mergeState(updated); render(); })
        .catch(() => {});
    }
  }
  if (
    ui.aiLoading
    || document.activeElement?.id === 'ai-query'
    || document.querySelector('#start-form, #edit-form, #profile-form, #msg-edit-form, #plan-form, #host-notes-form')
    || document.getElementById('chat-input')?.value?.trim()
  ) {
    renderTopUtils();
    return;
  }
  render();
}

async function loadState() {
  const res = await api('/api/state');
  mergeState(res);
  if (state.authenticated && state.me) {
    if (!ui.countryPicked) ui.country = state.me.country || 'Germany';
    connectEvents(handleLiveUpdate);
    if (!state.me.onboardingCompleted) {
      ui.onboarding = 1;
      renderOnboarding();
    }
  } else {
    if (!ui.countryPicked) {
      ui.country = 'any';
      ui.city = 'any';
    }
    disconnectEvents();
  }
  render();
}

bindClickEvents({ main, render, renderTopUtils, resetLastKey: () => { lastKey = ''; }, toggleTheme, onLiveUpdate: handleLiveUpdate });
bindFormEvents({ route, render });
window.addEventListener('hashchange', render);

function renderBootSkeleton() {
  if (!main) return;
  const cards = Array.from({ length: 4 }, () => `
    <div class="panel skel-card" aria-hidden="true">
      <div class="skel-line w-40"></div>
      <div class="skel-line w-75 lg"></div>
      <div class="skel-line w-60"></div>
      <div class="skel-line w-50"></div>
    </div>`).join('');
  main.innerHTML = `<div class="skel-head" aria-busy="true" aria-label="Loading groups">
    <div class="skel-line w-60 lg"></div>
    <div class="skel-line w-40"></div>
  </div><div class="results">${cards}</div>`;
}

async function boot() {
  renderBootSkeleton();
  await initAuth();
  await loadState();
}

boot().catch(err => toast(err.message));
