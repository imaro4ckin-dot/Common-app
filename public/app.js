import { svg } from './icons.js';
import { AREAS, initDiscoverMap, initMiniMap, initLocationPicker } from './map.js';
import { clearAuthError, getAuthState, initAuth, login, logout } from './auth.js';
import { api, connectEvents, disconnectEvents } from './api.js';
import {
  avatar,
  byId,
  esc,
  fmt,
  isFriend,
  isOnWaitlist,
  isPaused,
  joinedGroups,
  mergeState,
  nextSession,
  person,
  personalCalUrls,
  state,
  ui,
  when
} from './state.js';
import {
  obDialog,
  openActivitySheet,
  openCohostSheet,
  openIntroSheet,
  openNotificationsSheet,
  openProfileSheet,
  openTransferSheet,
  renderActivitySheet,
  renderOnboarding,
  sheet,
  toast
} from './sheets.js';
import { discoverView, filtered } from './views/discover.js';
import { groupView } from './views/group.js';
import {
  editGroupView,
  formEditGroup,
  formGroup,
  startView,
  updateEditPreview,
  updatePreview
} from './views/forms.js';
import {
  calendarView,
  myGroupsView,
  peopleView,
  profileView,
  signInRequiredView
} from './views/pages.js';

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

/* Delegated events */
document.addEventListener('click', async e => {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const act = t.dataset.act;
  const g = t.dataset.id ? byId(t.dataset.id) : null;

  try {
    switch (act) {
      case 'skip': e.preventDefault(); main.focus(); break;
      case 'login':
        sheet.close();
        await login({ signup: false, returnTo: location.hash || '#discover' });
        break;
      case 'signup':
        sheet.close();
        await login({ signup: true, returnTo: location.hash || '#discover' });
        break;
      case 'logout':
        disconnectEvents();
        logout();
        break;
      case 'dismiss-auth-error': clearAuthError(); render(); break;
      case 'cat': ui.cat = t.dataset.val; ui.pin = null; render(); break;
      case 'more': openActivitySheet(); break;
      case 'cat-sheet': ui.cat = t.dataset.val; ui.pin = null; sheet.close(); render(); break;
      case 'close-sheet': sheet.close(); break;
      case 'view': ui.view = t.dataset.val; render(); break;
      case 'pin': ui.pin = t.dataset.id; render(); break;
      case 'toggle-friends': ui.friendsOnly = !ui.friendsOnly; ui.pin = null; render(); break;
      case 'toggle-new-here': ui.newHereOnly = !ui.newHereOnly; ui.pin = null; render(); break;
      case 'clear': ui.cat = 'all'; ui.lang = 'any'; ui.dist = 'any'; ui.friendsOnly = false; ui.newHereOnly = false; render(); break;
      case 'start-with': ui.startCat = ui.cat !== 'all' ? ui.cat : null; break;
      case 'open-chat': ui.toChat = true; break;
      case 'profile': openProfileSheet(t.dataset.uid); break;
      case 'notifications': await openNotificationsSheet({ onRead: renderTopUtils }); break;

      case 'copy-cal': {
        const { fullHttp } = personalCalUrls();
        if (!fullHttp) break;
        await navigator.clipboard?.writeText(fullHttp).catch(() => {});
        toast('Calendar feed URL copied.');
        break;
      }

      case 'rotate-cal': {
        mergeState(await api('/api/me/calendar-token/rotate', { method: 'POST' }));
        render();
        toast('Calendar feed link reset. Re-subscribe with the new URL.');
        break;
      }

      case 'spinoff': {
        if (!state.authenticated) {
          await login({ returnTo: '#start-group' });
          break;
        }
        ui.spinoffFrom = t.dataset.id;
        location.hash = 'start-group';
        break;
      }

      case 'ob-next': {
        const step = Number(t.dataset.step);
        const ob = document.getElementById('onboarding');
        const patch = {};
        if (step === 1) {
          patch.city = ob?.querySelector('#ob-city')?.value;
          patch.area = ob?.querySelector('#ob-area')?.value;
        } else if (step === 2) {
          patch.interests = [...(ob?.querySelectorAll('input[name="interests"]:checked') || [])].map(el => el.value);
        } else if (step === 3) {
          patch.availability = [...(ob?.querySelectorAll('input[name="availability"]:checked') || [])].map(el => Number(el.value));
          mergeState(await api('/api/me', { method: 'PATCH', body: JSON.stringify(patch) }));
          ui.onboarding = null;
          obDialog?.close();
          render();
          toast('Welcome! Here are groups near you.');
          break;
        }
        mergeState(await api('/api/me', { method: 'PATCH', body: JSON.stringify(patch) }));
        ui.onboarding = step + 1;
        renderOnboarding();
        break;
      }
      case 'ob-skip':
        ui.onboarding = null;
        obDialog?.close();
        break;

      case 'toggle-friend': {
        const uid = t.dataset.uid;
        mergeState(await api(`/api/friends/${encodeURIComponent(uid)}/toggle`, { method: 'POST' }));
        if (sheet.open && document.getElementById('sheet-title')?.textContent === 'Member profile') openProfileSheet(uid);
        render();
        toast(isFriend(uid) ? `Added ${person(uid).name} as a familiar face.` : `Removed ${person(uid).name} from friends.`);
        break;
      }

      case 'suggest-coffee': {
        if (!g) break;
        const target = person(t.dataset.uid);
        ui.plan = true;
        render();
        const whatEl = document.getElementById('plan-what');
        const whenEl = document.getElementById('plan-when');
        if (whatEl) { whatEl.value = `Coffee catch-up with ${target?.name || 'group'}`; whatEl.focus(); }
        if (whenEl) whenEl.value = 'This weekend';
        break;
      }

      case 'answer-icebreaker': {
        const inp = document.getElementById('chat-input');
        if (inp) {
          inp.placeholder = `Answer: ${t.dataset.q}`;
          inp.focus();
        }
        break;
      }

      case 'join':
        if (!g) break; {
          const res = await api(`/api/groups/${encodeURIComponent(g.id)}/join`, { method: 'POST' });
          const showIntro = res.showIntro;
          mergeState(res);
          render();
          if (showIntro) openIntroSheet(g);
          else toast(`You joined ${g.name}. Say hello in the chat.`);
          break;
        }

      case 'rsvp':
        if (!g) break; {
          const res = await api(`/api/groups/${encodeURIComponent(g.id)}/rsvp`, { method: 'POST', body: JSON.stringify({ status: t.dataset.val }) });
          const milestone = res.milestone;
          mergeState(res);
          if (sheet.open && document.getElementById('sheet-title')?.textContent === 'Notifications') {
            await openNotificationsSheet({ onRead: renderTopUtils });
          }
          render();
          if (milestone) {
            toast(`${milestone} meetup${milestone > 1 ? 's' : ''} attended — you're becoming a regular!`);
          } else {
            toast(t.dataset.val === 'going' ? `See you ${fmt(nextSession(g), { weekday: 'long' })}.` : "Skipping this week. You're still in the group.");
          }
          break;
        }

      case 'leave':
        ui.leave = true; render();
        main.querySelector('[data-key="leave-yes"]')?.focus();
        break;
      case 'leave-cancel':
        ui.leave = false; render();
        main.querySelector('[data-key="leave"]')?.focus();
        break;
      case 'leave-confirm':
        if (!g) break;
        mergeState(await api(`/api/groups/${encodeURIComponent(g.id)}/leave`, { method: 'POST' }));
        ui.leave = false; render();
        toast(`You left ${g.name}.`);
        break;

      case 'plan-toggle':
        ui.plan = !ui.plan; render();
        main.querySelector(ui.plan ? '#plan-what' : '[data-key="plan-open"]')?.focus();
        break;
      case 'plan-in':
        if (!g) break;
        mergeState(await api(`/api/groups/${encodeURIComponent(g.id)}/plans/${encodeURIComponent(t.dataset.mid)}/toggle`, { method: 'POST' }));
        render();
        break;

      case 'arrive': {
        if (!g) break;
        const note = document.getElementById('arrival-note-input')?.value || '';
        mergeState(await api(`/api/groups/${encodeURIComponent(g.id)}/arrive`, { method: 'POST', body: JSON.stringify({ note }) }));
        render();
        toast(state.groups.find(x => x.id === g.id)?.arrived[state.me.id] ? "Checked in — others can see you're here." : 'Check-in removed.');
        break;
      }

      case 'arrive-note': {
        if (!g) break;
        const note = document.getElementById('arrival-note-input')?.value || '';
        mergeState(await api(`/api/groups/${encodeURIComponent(g.id)}/arrive`, { method: 'POST', body: JSON.stringify({ noteOnly: true, note }) }));
        render();
        toast('Arrival note updated.');
        break;
      }

      case 'welcome-buddy': {
        if (!g) break;
        mergeState(await api(`/api/groups/${encodeURIComponent(g.id)}/welcome-buddy`, { method: 'POST' }));
        render();
        const updated = byId(g.id);
        toast(updated?.welcomeBuddies?.includes(state.me.id) ? "You're this week's Welcome buddy!" : 'Welcome buddy status removed.');
        break;
      }

      case 'toggle-host-notes':
        ui.editHostNotes = !ui.editHostNotes;
        render();
        break;

      case 'waitlist':
        if (!g) break; {
          mergeState(await api(`/api/groups/${encodeURIComponent(g.id)}/waitlist`, { method: 'POST' }));
          render();
          const updated = byId(g.id);
          toast(isOnWaitlist(updated) ? `On the waitlist — you're position ${updated?.waitlistPos}.` : 'Removed from the waitlist.');
          break;
        }

      case 'rate':
        if (!g) break; {
          const rating = Number(t.dataset.val);
          mergeState(await api(`/api/groups/${encodeURIComponent(g.id)}/rate`, { method: 'POST', body: JSON.stringify({ rating }) }));
          render();
          toast(rating === 1 ? 'Thanks — glad you enjoyed it!' : 'Thanks for the feedback.');
          break;
        }

      case 'pause':
        if (!g) break; {
          mergeState(await api(`/api/groups/${encodeURIComponent(g.id)}/pause`, { method: 'POST' }));
          render();
          const updatedG = byId(g.id);
          toast(isPaused(updatedG) ? 'Group paused for 2 weeks.' : 'Group resumed.');
          break;
        }

      case 'cohost':
        if (g) openCohostSheet(g);
        break;

      case 'cohost-confirm': {
        const gid = t.dataset.id;
        const uid = t.dataset.uid || null;
        sheet.close();
        mergeState(await api(`/api/groups/${encodeURIComponent(gid)}`, { method: 'PATCH', body: JSON.stringify({ coHost: uid }) }));
        render();
        toast(uid ? `${person(uid)?.name} is now co-host.` : 'Co-host removed.');
        break;
      }

      case 'transfer':
        if (g) openTransferSheet(g);
        break;

      case 'transfer-confirm': {
        const gid = t.dataset.id;
        const uid = t.dataset.uid;
        const target = person(uid);
        sheet.close();
        mergeState(await api(`/api/groups/${encodeURIComponent(gid)}/transfer`, { method: 'POST', body: JSON.stringify({ newHost: uid }) }));
        render();
        toast(`${target?.name} is now hosting the group.`);
        break;
      }

      case 'wish': {
        if (!state.authenticated) {
          sheet.close();
          await login({ returnTo: location.hash || '#discover' });
          break;
        }
        const cat = t.dataset.cat;
        const area = t.dataset.area;
        mergeState(await api('/api/wishlist', { method: 'POST', body: JSON.stringify({ cat, area }) }));
        if (sheet.open) renderActivitySheet();
        else render();
        const isWished = state.wishes?.some(w => w.cat === cat && w.area === area);
        toast(isWished ? 'Wish added — others can see demand is here.' : 'Wish removed.');
        break;
      }

      case 'reset':
        mergeState(await api('/api/reset', { method: 'POST' }));
        Object.assign(ui, { cat: 'all', lang: 'any', dist: 'any', sort: 'suggested', friendsOnly: false, newHereOnly: false, view: 'list', pin: null, leave: false, plan: false, editHostNotes: false });
        lastKey = '';
        connectEvents(render);
        render();
        toast('Demo data reset.');
        break;
    }
  } catch (err) {
    toast(err.message);
  }
});

document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset?.filter) {
    ui[t.dataset.filter] = t.value;
    ui.pin = null;
    render();
    return;
  }
  if (t.closest('#start-form')) {
    if (t.name === 'cost') document.getElementById('amount-wrap').hidden = t.value !== 'paid';
    updatePreview();
  }
  if (t.closest('#edit-form')) {
    if (t.name === 'cost') document.getElementById('e-amount-wrap').hidden = t.value !== 'paid';
    updateEditPreview(route().g);
  }
});

document.addEventListener('input', e => {
  if (e.target.closest('#start-form')) {
    if (e.target.setCustomValidity) e.target.setCustomValidity('');
    updatePreview();
  }
  if (e.target.closest('#edit-form')) {
    if (e.target.setCustomValidity) e.target.setCustomValidity('');
    updateEditPreview(route().g);
  }
});

document.addEventListener('submit', async e => {
  const f = e.target;
  e.preventDefault();
  try {
    if (f.id === 'chat-form') {
      const text = f.elements.text.value.trim();
      if (!text) return;
      mergeState(await api(`/api/groups/${encodeURIComponent(f.dataset.id)}/messages`, { method: 'POST', body: JSON.stringify({ text }) }));
      render();
      document.getElementById('chat-input')?.focus({ preventScroll: true });
    } else if (f.id === 'intro-form') {
      const textEl = document.getElementById('intro-text');
      const text = textEl?.value.trim();
      if (!text) return;
      mergeState(await api(`/api/groups/${encodeURIComponent(f.dataset.id)}/messages`, { method: 'POST', body: JSON.stringify({ text }) }));
      sheet.close();
      render();
      toast('Said hello to the group!');
    } else if (f.id === 'plan-form') {
      const what = f.elements.what.value.trim();
      const whenTxt = f.elements.when.value.trim();
      if (!what) { f.elements.what.reportValidity(); return; }
      if (!whenTxt) { f.elements.when.reportValidity(); return; }
      mergeState(await api(`/api/groups/${encodeURIComponent(f.dataset.id)}/messages`, { method: 'POST', body: JSON.stringify({ plan: { what, when: whenTxt } }) }));
      ui.plan = false;
      render();
      toast('Plan shared with the group.');
    } else if (f.id === 'host-notes-form') {
      const icebreaker = f.elements.icebreaker.value.trim();
      const tips = f.elements.tips.value.trim();
      mergeState(await api(`/api/groups/${encodeURIComponent(f.dataset.id)}`, { method: 'PATCH', body: JSON.stringify({ icebreaker, tips }) }));
      ui.editHostNotes = false;
      render();
      toast('Group tips & icebreaker updated.');
    } else if (f.id === 'start-form') {
      for (const id of ['s-name', 's-place']) {
        const el = document.getElementById(id);
        if (!el.value.trim()) { el.setCustomValidity('Please fill this in.'); el.reportValidity(); return; }
      }
      const g = formGroup();
      const start = new Date(`${g.date}T${g.time}:00`);
      if (!(start > new Date())) {
        const d = document.getElementById('s-date');
        d.setCustomValidity('Pick a date and time in the future.');
        d.reportValidity();
        return;
      }
      const res = await api('/api/groups', { method: 'POST', body: JSON.stringify(g) });
      mergeState(res.state);
      location.hash = 'group-' + res.id;
      toast("Group started. You're the host.");
    } else if (f.id === 'edit-form') {
      for (const id of ['e-name', 'e-place']) {
        const el = document.getElementById(id);
        if (el && !el.value.trim()) { el.setCustomValidity('Please fill this in.'); el.reportValidity(); return; }
      }
      const g = formEditGroup(route().g);
      mergeState(await api(`/api/groups/${encodeURIComponent(f.dataset.id)}`, { method: 'PATCH', body: JSON.stringify(g) }));
      location.hash = 'group-' + f.dataset.id;
      toast('Group updated.');
    } else if (f.id === 'profile-form') {
      const fd = new FormData(f);
      mergeState(await api('/api/me', {
        method: 'PATCH',
        body: JSON.stringify({
          name: fd.get('name'),
          since: fd.get('since'),
          city: fd.get('city'),
          area: fd.get('area'),
          homeLat: ui.profileLat,
          homeLng: ui.profileLng,
          intro: fd.get('intro'),
          interests: fd.getAll('interests'),
          languages: fd.getAll('languages'),
          availability: fd.getAll('availability').map(Number)
        })
      }));
      render();
      toast('Profile updated. Suggestions refreshed.');
    }
  } catch (err) {
    toast(err.message);
  }
});

window.addEventListener('hashchange', render);

async function boot() {
  await initAuth();
  await loadState();
}

boot().catch(err => toast(err.message));
