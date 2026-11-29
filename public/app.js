import { svg } from './icons.js';
import { AREAS, initDiscoverMap, initMiniMap, initLocationPicker } from './map.js';
import { getAuthState, initAuth } from './auth.js';
import { api, connectEvents, disconnectEvents } from './api.js';
import {
  avatar,
  byId,
  esc,
  joinedGroups,
  mergeState,
  state,
  ui,
  when
} from './state.js';
import { renderOnboarding, toast } from './sheets.js';
import { discoverView, filtered } from './views/discover.js';
import { groupView } from './views/group.js';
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
  ['my-groups', 'users', 'My groups', 'My groups'],
  ['people', 'heart', 'People', 'People'],
  ['calendar', 'calendar', 'Calendar', 'Calendar'],
  ['profile', 'user', 'Profile', 'Profile']
];

const main = document.getElementById('main');
let lastKey = '';

function route() {
  const h = decodeURIComponent(location.hash.slice(1));
  if (h.startsWith('group-')) {
    const g = byId(h.slice(6));
    if (g) return { name: 'group', g };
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
  if (state.authenticated && state.me) {
    const unread = (state.notifications || []).filter(n => !n.read).length;
    el.innerHTML = `
      <button type="button" class="notif-btn" data-act="notifications" aria-label="Notifications${unread ? `, ${unread} unread` : ''}">
        ${svg('bell', 18)}${unread ? `<span class="notif-badge">${unread}</span>` : ''}
      </button>
      <a href="#profile" class="account-pill" aria-label="Your profile: ${esc(state.me.name)}">
        ${avatar(state.me.id)}<span>${esc(state.me.name)}</span>
      </a>
      <button type="button" class="btn btn-secondary btn-sm" data-act="logout">Log out</button>`;
  } else {
    el.innerHTML = `
      <button type="button" class="btn btn-secondary btn-sm" data-act="login">Log in</button>
      <button type="button" class="btn btn-primary btn-sm" data-act="signup">Sign up</button>`;
  }
}

function render() {
  const authState = getAuthState();
  const r = route();
  const key = r.name + (r.g ? r.g.id : '') + (state.authenticated ? ':in' : ':out');
  const changed = key !== lastKey;
  if (changed) {
    ui.leave = false;
    ui.plan = false;
    ui.editHostNotes = false;
    ui.deleteConfirm = false;
    ui.kickConfirm = null;
  }

  const active = document.activeElement;
  const focusKey = !changed && active && active.dataset ? active.dataset.key : null;
  const n = state.authenticated ? joinedGroups().length : 0;
  const navTab = r.name === 'group' || r.name === 'edit-group' ? 'discover' : r.name;

  document.getElementById('nav').innerHTML = NAV.map(([id, icon, long, short]) =>
    `<a href="#${id}" class="${id === 'start-group' ? 'nav-start' : ''}"${id === navTab ? ' aria-current="page"' : ''}>${svg(icon, 18)}<span class="lbl-long">${long}</span><span class="lbl-short">${short}</span>${id === 'my-groups' && n ? `<span class="nav-count" aria-label="${n} joined">${n}</span>` : ''}</a>`
  ).join('');
  renderTopUtils();

  const resetBtn = document.querySelector('[data-act="reset"]');
  if (resetBtn) resetBtn.hidden = !state.allowDemoReset;

  const authBanner = authState.error
    ? `<div class="auth-banner" role="alert"><span><strong>Auth0 notice:</strong> ${esc(authState.error)}</span><button type="button" class="btn btn-secondary btn-sm" data-act="dismiss-auth-error">Dismiss</button></div>`
    : '';

  const needsAuth = ['my-groups', 'people', 'calendar', 'profile', 'start-group', 'edit-group'].includes(r.name);
  const viewHtml = needsAuth && (!state.authenticated || !state.me)
    ? signInRequiredView(r.name)
    : r.name === 'group' ? groupView(r.g)
      : r.name === 'edit-group' ? editGroupView(r.g)
      : r.name === 'my-groups' ? myGroupsView()
      : r.name === 'people' ? peopleView()
      : r.name === 'calendar' ? calendarView()
      : r.name === 'profile' ? profileView()
      : r.name === 'start-group' ? startView()
      : discoverView();

  main.innerHTML = authBanner + viewHtml;

  document.title = r.name === 'group' ? `${r.g.name} · Common` : 'Common';
  if (r.name === 'start-group' && state.authenticated && changed) updatePreview();
  if (r.name === 'edit-group' && state.authenticated && changed) updateEditPreview(r.g);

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
  } else if (focusKey) {
    const el = main.querySelector(`[data-key="${CSS.escape(focusKey)}"]`);
    if (el) el.focus({ preventScroll: true });
  }
  lastKey = key;

  const youCoords = [state.me?.homeLat || AREAS.Bergheim[0], state.me?.homeLng || AREAS.Bergheim[1]];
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
  } else if (r.name === 'start-group' && state.authenticated && changed) {
    const src = ui.spinoffFrom ? byId(ui.spinoffFrom) : null;
    ui.startLat = src?.lat || null;
    ui.startLng = src?.lng || null;
    ui.spinoffFrom = null;
    initLocationPicker('s-loc-map', {
      lat: ui.startLat || youCoords[0],
      lng: ui.startLng || youCoords[1],
      globalSearch: true,
      onLocation: (lat, lng, _name, city) => {
        ui.startLat = lat;
        ui.startLng = lng;
        const latEl = document.getElementById('s-lat');
        const lngEl = document.getElementById('s-lng');
        const cityEl = document.getElementById('s-city');
        if (latEl) latEl.value = lat;
        if (lngEl) lngEl.value = lng;
        if (city && cityEl) cityEl.value = city;
      }
    });
  } else if (r.name === 'edit-group' && state.authenticated && changed) {
    ui.editLat = r.g.lat;
    ui.editLng = r.g.lng;
    initLocationPicker('e-loc-map', {
      lat: r.g.lat,
      lng: r.g.lng,
      onLocation: (lat, lng) => {
        ui.editLat = lat;
        ui.editLng = lng;
        const latEl = document.getElementById('e-lat');
        const lngEl = document.getElementById('e-lng');
        if (latEl) latEl.value = lat;
        if (lngEl) lngEl.value = lng;
        updateEditPreview(r.g);
      }
    });
  } else if (r.name === 'profile' && state.authenticated && changed) {
    ui.profileLat = youCoords[0];
    ui.profileLng = youCoords[1];
    initLocationPicker('p-loc-map', {
      lat: youCoords[0],
      lng: youCoords[1],
      globalSearch: true,
      searchInputId: 'p-loc-search',
      searchBtnId: 'p-loc-btn',
      resultsListId: 'p-loc-results',
      onLocation: (lat, lng, name, city) => {
        ui.profileLat = lat;
        ui.profileLng = lng;
        const cityEl = document.getElementById('p-city');
        const areaEl = document.getElementById('p-area');
        if (city && cityEl) cityEl.value = city;
        if (name && areaEl) areaEl.value = name;
      }
    });
  }
}

async function loadState() {
  const res = await api('/api/state');
  mergeState(res);
  if (state.authenticated && state.me) {
    connectEvents(render);
    if (state.me.interests.length === 0 && state.me.availability.length === 0) {
      ui.onboarding = 1;
      renderOnboarding();
    }
  } else {
    disconnectEvents();
  }
  render();
}

bindClickEvents({ main, render, renderTopUtils, resetLastKey: () => { lastKey = ''; } });
bindFormEvents({ route, render });
window.addEventListener('hashchange', render);

async function boot() {
  await initAuth();
  await loadState();
}

boot().catch(err => toast(err.message));
