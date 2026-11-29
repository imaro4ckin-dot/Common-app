import { clearAuthError, login, logout } from '../auth.js';
import { api, connectEvents, disconnectEvents } from '../api.js';
import {
  byId,
  fmt,
  isFriend,
  isOnWaitlist,
  isPaused,
  mergeState,
  nextSession,
  person,
  personalCalUrls,
  state,
  ui
} from '../state.js';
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
} from '../sheets.js';

export function bindClickEvents({ main, render, renderTopUtils, resetLastKey }) {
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
          resetLastKey();
          connectEvents(render);
          render();
          toast('Demo data reset.');
          break;
      }
    } catch (err) {
      toast(err.message);
    }
  });
}
