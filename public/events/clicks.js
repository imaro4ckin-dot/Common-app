import { clearAuthError, login, logout } from '../auth.js';
import { api, connectEvents, disconnectEvents } from '../api.js';
import { CATS } from '../icons.js';
import { geocodePlace } from '../map.js';
import {
  byId,
  cost,
  fmt,
  formatLocation,
  isBlocked,
  isFriend,
  isOnWaitlist,
  isPaused,
  mergeState,
  nextSession,
  person,
  personalCalUrls,
  state,
  ui,
  when
} from '../state.js';
import {
  browserAlertsEnabled,
  obDialog,
  openActivitySheet,
  openCohostSheet,
  openDmSheet,
  openIntroSheet,
  openNotificationsSheet,
  openProfileSheet,
  openReportSheet,
  openTransferSheet,
  renderActivitySheet,
  renderOnboarding,
  sheet,
  toast
} from '../sheets.js';

function groupShareUrl(g) {
  return g.friendsOnly && g.inviteToken
    ? `${location.origin}/g/${encodeURIComponent(g.id)}?invite=${encodeURIComponent(g.inviteToken)}`
    : `${location.origin}/g/${encodeURIComponent(g.id)}`;
}

const ASYNC_ACTS = new Set([
  'join', 'join-invite', 'rsvp', 'leave-confirm', 'plan-in',
  'arrive', 'arrive-note', 'welcome-buddy', 'waitlist', 'rate',
  'pause', 'cohost-confirm', 'transfer-confirm', 'kick-confirm',
  'delete-confirm', 'toggle-friend', 'toggle-block', 'wish',
  'msg-react', 'msg-pin', 'msg-delete', 'rotate-invite', 'rotate-cal',
  'ob-next', 'delete-account-confirm', 'reset'
]);

export function bindClickEvents({ main, render, renderTopUtils, resetLastKey, toggleTheme, onLiveUpdate }) {
  document.addEventListener('click', async e => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act;
    if (ASYNC_ACTS.has(act)) {
      if (t.dataset.busy === '1') return;
      t.dataset.busy = '1';
      t.setAttribute('aria-busy', 'true');
      if (t.tagName === 'BUTTON') t.disabled = true;
    }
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
        case 'toggle-filters': ui.filtersOpen = !ui.filtersOpen; render(); break;
        case 'clear':
          ui.cat = 'all';
          ui.lang = 'any';
          ui.country = state.authenticated && state.me?.country ? state.me.country : 'any';
          ui.countryPicked = false;
          ui.city = 'any';
          ui.dist = 'any';
          ui.search = '';
          ui.friendsOnly = false;
          ui.newHereOnly = false;
          ui.filtersOpen = false;
          render();
          break;
        case 'all-countries': ui.country = 'any'; ui.countryPicked = true; ui.city = 'any'; ui.pin = null; render(); break;
        case 'ai-prompt': {
          const prompt = t.dataset.prompt || '';
          ui.aiQuery = prompt;
          const form = document.getElementById('ai-concierge-form');
          const input = document.getElementById('ai-query');
          if (input) input.value = prompt;
          if (form) form.requestSubmit();
          break;
        }
        case 'ai-clear':
          ui.aiQuery = '';
          ui.aiResult = null;
          ui.aiError = '';
          render();
          break;
        case 'ai-start-draft':
          ui.aiDraft = ui.aiResult?.suggestedGroup ? { ...ui.aiResult.suggestedGroup } : null;
          if (!state.authenticated) {
            await login({ returnTo: '#start-group' });
          } else {
            location.hash = 'start-group';
          }
          break;
        case 'start-with': ui.startCat = ui.cat !== 'all' ? ui.cat : null; break;
        case 'open-chat': ui.toChat = true; break;
        case 'profile': openProfileSheet(t.dataset.uid); break;
        case 'notifications': await openNotificationsSheet({ onRead: renderTopUtils }); break;
        case 'toggle-theme':
          toggleTheme?.();
          renderTopUtils();
          break;
        case 'toggle-alerts': {
          if (typeof Notification === 'undefined') {
            toast('Browser alerts are not supported here.');
            break;
          }
          if (browserAlertsEnabled()) {
            localStorage.setItem('common-browser-alerts', 'off');
            toast('Browser alerts paused.');
          } else {
            const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
            if (perm === 'granted') {
              localStorage.setItem('common-browser-alerts', 'on');
              toast('Browser alerts enabled.');
            } else {
              toast('Notification permission was denied in your browser.');
            }
          }
          await openNotificationsSheet({ onRead: renderTopUtils });
          break;
        }
        case 'copy-invite': {
          if (!g) break;
          await navigator.clipboard?.writeText(groupShareUrl(g)).catch(() => {});
          toast(g.friendsOnly ? 'Private invite link copied.' : 'Share link copied.');
          break;
        }
        case 'copy-invite-msg': {
          if (!g) break;
          const link = groupShareUrl(g);
          const spotsLeft = Math.max(0, g.size - g.members.length);
          const spotsLine = spotsLeft > 0
            ? `${spotsLeft} ${spotsLeft === 1 ? 'spot' : 'spots'} left`
            : 'Waitlist open';
          const nextDate = fmt(nextSession(g), { weekday: 'short', day: 'numeric', month: 'short' });
          const msg = [
            `${g.name} (${CATS[g.cat]?.label || 'Meetup'})`,
            `When: ${nextDate} · ${g.time} (${when(g)})`,
            `Where: ${formatLocation(g.place, g.area, g.city)}`,
            `Group: ${g.members.length}/${g.size} (${spotsLine}) · ${cost(g)}`,
            `Join / RSVP: ${link}`
          ].join('\n');
          await navigator.clipboard?.writeText(msg).catch(() => {});
          toast('Invite message copied for WhatsApp / Telegram.');
          break;
        }
        case 'rotate-invite': {
          if (!g) break;
          mergeState(await api(`/api/groups/${encodeURIComponent(g.id)}/invite/rotate`, { method: 'POST' }));
          render();
          toast('Invite link reset. Previous invite links no longer work.');
          break;
        }
        case 'join-invite': {
          const gid = t.dataset.id;
          const inviteToken = t.dataset.token;
          const res = await api(`/api/groups/${encodeURIComponent(gid)}/join`, {
            method: 'POST',
            body: JSON.stringify({ inviteToken })
          });
          const showIntro = res.showIntro;
          ui.pendingInvite = null;
          mergeState(res);
          location.hash = `group-${gid}`;
          render();
          const joined = byId(gid);
          if (showIntro && joined) openIntroSheet(joined);
          else toast('Invite accepted — welcome to the group!');
          break;
        }
        case 'avatar-pick':
          document.getElementById('p-avatar-file')?.click();
          break;
        case 'avatar-clear': {
          const hidden = document.getElementById('p-avatar-url');
          const preview = document.getElementById('p-avatar-preview');
          if (hidden) hidden.value = '';
          if (preview) preview.innerHTML = '<span class="av me lg" aria-hidden="true">You</span>';
          toast('Photo cleared — click Save profile to apply.');
          break;
        }
        case 'open-dm': {
          const uid = t.dataset.uid;
          if (!uid) break;
          await openDmSheet(uid, { onRead: render });
          break;
        }
        case 'msg-react': {
          if (!g) break;
          mergeState(await api(`/api/groups/${encodeURIComponent(g.id)}/messages/${encodeURIComponent(t.dataset.mid)}/react`, {
            method: 'POST',
            body: JSON.stringify({ emoji: t.dataset.emoji })
          }));
          render();
          break;
        }
        case 'msg-pin': {
          if (!g) break;
          const mid = Number(t.dataset.mid);
          const wasPinned = g.pinnedMessageId === mid;
          mergeState(await api(`/api/groups/${encodeURIComponent(g.id)}/messages/${mid}/pin`, { method: 'POST' }));
          render();
          toast(wasPinned ? 'Message unpinned.' : 'Message pinned to the top of chat.');
          break;
        }
        case 'msg-edit':
          ui.editingMsgId = Number(t.dataset.mid);
          render();
          document.getElementById('msg-edit-input')?.focus();
          break;
        case 'msg-edit-cancel':
          ui.editingMsgId = null;
          render();
          break;
        case 'msg-delete': {
          if (!g) break;
          const mid = Number(t.dataset.mid);
          const deletedMsg = g.chat?.find(m => m.id === mid);
          const canUndo = Boolean(deletedMsg && !deletedMsg.sys && !deletedMsg.plan && deletedMsg.text && deletedMsg.from === state.me?.id);
          mergeState(await api(`/api/groups/${encodeURIComponent(g.id)}/messages/${encodeURIComponent(t.dataset.mid)}`, { method: 'DELETE' }));
          if (ui.editingMsgId === mid) ui.editingMsgId = null;
          render();
          if (canUndo) {
            const gid = g.id;
            const restoredText = deletedMsg.text;
            toast('Message deleted.', {
              actionLabel: 'Undo',
              duration: 5500,
              onAction: async () => {
                try {
                  mergeState(await api(`/api/groups/${encodeURIComponent(gid)}/messages`, {
                    method: 'POST',
                    body: JSON.stringify({ text: restoredText })
                  }));
                  render();
                  toast('Message restored.');
                } catch (err) {
                  toast(err.message);
                }
              }
            });
          } else {
            toast('Message deleted.');
          }
          break;
        }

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
            patch.country = ob?.querySelector('#ob-country')?.value;
            patch.city = ob?.querySelector('#ob-city')?.value;
            patch.area = ob?.querySelector('#ob-area')?.value;
            const geo = await geocodePlace({ country: patch.country, city: patch.city, area: patch.area });
            if (geo) {
              patch.homeLat = geo.lat;
              patch.homeLng = geo.lng;
            }
          } else if (step === 2) {
            patch.interests = [...(ob?.querySelectorAll('input[name="interests"]:checked') || [])].map(el => el.value);
          } else if (step === 3) {
            patch.availability = [...(ob?.querySelectorAll('input[name="availability"]:checked') || [])].map(el => Number(el.value));
            patch.onboardingCompleted = true;
            mergeState(await api('/api/me', { method: 'PATCH', body: JSON.stringify(patch) }));
            ui.onboarding = null;
            obDialog?.close();
            render();
            toast('Welcome! Here are groups near you.');
            break;
          }
          mergeState(await api('/api/me', { method: 'PATCH', body: JSON.stringify(patch) }));
          if (step === 1) {
            ui.country = state.me?.country || ui.country;
            ui.countryPicked = false;
            ui.city = 'any';
          }
          ui.onboarding = step + 1;
          renderOnboarding();
          break;
        }
        case 'ob-skip':
          if (state.me) state.me.onboardingCompleted = true;
          try {
            mergeState(await api('/api/me', { method: 'PATCH', body: JSON.stringify({ onboardingCompleted: true }) }));
          } catch {}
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
          const uid = t.dataset.uid;
          if (!uid) break;
          const target = person(uid);
          await openDmSheet(uid, {
            prefill: `Hey ${target?.name || ''}! Great meeting you — want to grab coffee sometime?`,
            onRead: render
          });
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
        case 'leave-confirm': {
          if (!g) break;
          const leftGroup = g;
          mergeState(await api(`/api/groups/${encodeURIComponent(leftGroup.id)}/leave`, { method: 'POST' }));
          ui.leave = false; render();
          toast(`You left ${leftGroup.name}.`, {
            actionLabel: 'Undo',
            duration: 5500,
            onAction: async () => {
              try {
                mergeState(await api(`/api/groups/${encodeURIComponent(leftGroup.id)}/join`, { method: 'POST' }));
                render();
                toast(`Rejoined ${leftGroup.name}.`);
              } catch (err) {
                toast(err.message);
              }
            }
          });
          break;
        }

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

        case 'kick-ask':
          ui.kickConfirm = t.dataset.uid;
          render();
          break;
        case 'kick-cancel':
          ui.kickConfirm = null;
          render();
          break;
        case 'kick-confirm': {
          if (!g) break;
          const uid = t.dataset.uid;
          const target = person(uid);
          mergeState(await api(`/api/groups/${encodeURIComponent(g.id)}/kick`, { method: 'POST', body: JSON.stringify({ userId: uid }) }));
          ui.kickConfirm = null;
          render();
          toast(`Removed ${target?.name || 'member'} from the group.`);
          break;
        }

        case 'delete-ask':
          ui.deleteConfirm = true;
          render();
          main.querySelector('[data-key="del-yes"]')?.focus();
          break;
        case 'delete-cancel':
          ui.deleteConfirm = false;
          render();
          main.querySelector('[data-key="del-ask"]')?.focus();
          break;
        case 'delete-confirm': {
          if (!g) break;
          const name = g.name;
          mergeState(await api(`/api/groups/${encodeURIComponent(g.id)}/delete`, { method: 'POST' }));
          ui.deleteConfirm = false;
          location.hash = 'discover';
          render();
          toast(`Deleted ${name}.`);
          break;
        }

        case 'toggle-block': {
          const uid = t.dataset.uid;
          const target = person(uid);
          mergeState(await api(`/api/blocks/${encodeURIComponent(uid)}/toggle`, { method: 'POST' }));
          if (sheet.open && document.getElementById('sheet-title')?.textContent === 'Member profile') openProfileSheet(uid);
          render();
          toast(isBlocked(uid) ? `Blocked ${target?.name || 'user'}. Their chat messages are now hidden.` : `Unblocked ${target?.name || 'user'}.`);
          break;
        }

        case 'report-user': {
          const uid = t.dataset.uid;
          const target = person(uid);
          if (!target) break;
          openReportSheet({ targetType: 'user', targetId: uid, targetLabel: target.name });
          break;
        }

        case 'report-group': {
          if (!g) break;
          openReportSheet({ targetType: 'group', targetId: g.id, targetLabel: g.name });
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

        case 'delete-account-prompt':
          ui.deleteAccountConfirm = true;
          render();
          break;
        case 'delete-account-cancel':
          ui.deleteAccountConfirm = false;
          render();
          break;
        case 'delete-account-confirm':
          await api('/api/me', { method: 'DELETE' });
          ui.deleteAccountConfirm = false;
          disconnectEvents();
          logout();
          mergeState(await api('/api/state'));
          ui.country = 'any';
          ui.countryPicked = false;
          ui.city = 'any';
          location.hash = 'discover';
          render();
          toast('Your account and data have been deleted.');
          break;

        case 'reset':
          mergeState(await api('/api/reset', { method: 'POST' }));
          Object.assign(ui, { cat: 'all', lang: 'any', city: 'any', dist: 'any', sort: 'suggested', friendsOnly: false, newHereOnly: false, view: 'list', pin: null, leave: false, plan: false, editHostNotes: false, deleteAccountConfirm: false });
          resetLastKey();
          connectEvents(onLiveUpdate || render);
          render();
          toast('Demo data reset.');
          break;
      }
    } catch (err) {
      toast(err.message);
    } finally {
      if (ASYNC_ACTS.has(act) && t.isConnected) {
        delete t.dataset.busy;
        t.removeAttribute('aria-busy');
        if (t.tagName === 'BUTTON') t.disabled = false;
      }
    }
  });
}
