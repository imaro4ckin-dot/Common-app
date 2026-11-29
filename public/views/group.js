import { CATS, svg } from '../icons.js';
import { isNearMeetup } from '../schedule.js';
import {
  LANG_LEVELS,
  avatar,
  calLinks,
  cost,
  countRsvp,
  esc,
  fmt,
  getMemberMeta,
  isFriend,
  isHostOrCoHost,
  isMember,
  isOnWaitlist,
  isPaused,
  langs,
  newCount,
  nextSession,
  person,
  state,
  ui,
  when
} from '../state.js';

export function msgHTML(m, g) {
  if (m.sys) return `<li class="msg-sys">${esc(m.text)}</li>`;
  const p = person(m.from);
  if (!p) return '';
  const me = m.from === state.me.id;
  const roleLabel = m.from === g.host ? ' · host' : m.from === g.coHost ? ' · co-host' : '';
  const who = me ? '' : `<div class="msg-name">${esc(p.name)}${roleLabel}</div>`;
  if (m.plan) {
    const ins = Array.isArray(m.ins) ? m.ins.filter(id => g.members.includes(id)) : [];
    const mine = ins.includes(state.me.id);
    return `<li class="msg${me ? ' msg-me' : ''}">${me ? '' : avatar(m.from)}<div>${who}<div class="plan"><span class="plan-k">${svg('spark', 14)}Extra plan</span><strong>${esc(m.plan.what)}</strong><span class="muted">${esc(m.plan.when)}</span>
      <div class="plan-foot"><span class="stack">${ins.map(id => avatar(id)).join('')}</span><span class="muted">${ins.length} in</span><button type="button" class="btn btn-sm ${mine ? 'btn-going' : 'btn-secondary'}" data-act="plan-in" data-id="${g.id}" data-mid="${m.id}" data-key="plan-${m.id}" aria-pressed="${mine}">${mine ? svg('check', 14) : ''}I'm in</button></div></div></div></li>`;
  }
  return `<li class="msg${me ? ' msg-me' : ''}">${me ? '' : avatar(m.from)}<div>${who}<div class="bubble">${esc(m.text)}</div></div></li>`;
}

export function rsvpSeg(g, small) {
  const my = g.rsvp[state.me.id];
  return `<div class="seg seg-rsvp${small ? ' seg-sm' : ''}" role="group" aria-label="Are you coming to ${esc(g.name)}?"><button type="button" data-act="rsvp" data-id="${g.id}" data-val="going" data-key="h-${g.id}-going" aria-pressed="${my === 'going'}">${svg('check', 14)}Going</button><button type="button" data-act="rsvp" data-id="${g.id}" data-val="skip" data-key="h-${g.id}-skip" aria-pressed="${my === 'skip'}">Skip this week</button></div>`;
}

export function groupView(g) {
  const c = CATS[g.cat];
  const signedIn = Boolean(state.authenticated && state.me);
  const myId = state.me?.id || null;
  const member = isMember(g);
  const host = person(g.host);
  const coHost = g.coHost ? person(g.coHost) : null;
  const full = g.members.length >= g.size;
  const nn = newCount(g);
  const s = nextSession(g);
  const my = myId ? g.rsvp[myId] : null;
  const going = countRsvp(g, 'going');
  const skip = countRsvp(g, 'skip');
  const onWl = isOnWaitlist(g);
  const wlCount = Number.isFinite(g.waitlistCount) ? g.waitlistCount : (g.waitlist?.length || 0);
  const buddies = (g.welcomeBuddies || []).filter(id => g.members.includes(id));
  const iAmBuddy = Boolean(myId && buddies.includes(myId));

  const pauseBanner = isPaused(g)
    ? `<div class="pause-banner" role="alert"><strong>Group on pause until ${esc(fmt(new Date(g.pausedUntil), { weekday: 'long', day: 'numeric', month: 'long' }))}</strong><span class="muted">The host has paused this group for 2 weeks.</span></div>`
    : '';

  const langBadge = `${langs(g)}${g.langLevel && g.langLevel !== 'all' ? ` · ${LANG_LEVELS[g.langLevel]}` : ''}`;

  const head = `<section class="panel g-head" style="--cat:${c.hue}">
    <div class="g-title"><span class="cat-tile lg">${svg(g.cat, 28)}</span><div><p class="g-kicker">${c.label} · ${g.distKm.toFixed(1)} km from you</p><h1 tabindex="-1">${esc(g.name)}</h1></div></div>
    <p class="g-desc">${esc(g.desc)}</p>
    <div class="tags"><span class="tag">${svg('clock', 14)}${esc(when(g))}</span><span class="tag">${svg('globe', 14)}${esc(langBadge)}</span><span class="tag">${svg('euro', 14)}${esc(cost(g))}</span>${g.friendsOnly ? `<span class="badge-friend">${svg('heart', 12)}Friends only</span>` : ''}${nn ? `<span class="badge-new">${nn} new here</span>` : ''}</div>
  </section>`;

  const links = calLinks(g);
  const nearMeetup = isNearMeetup(g);
  const arrivedIds = Object.keys(g.arrived || {}).filter(id => g.members.includes(id));
  const iAmHere = Boolean(myId && arrivedIds.includes(myId));
  const myArrivalNote = (myId && g.arrivalNotes && g.arrivalNotes[myId]) || '';

  const arrivalBlock = nearMeetup
    ? `<div class="arrival-block" aria-live="polite">
        <div class="h-row" style="margin-bottom:10px"><h3 style="font-size:15px">Who's at the spot?</h3></div>
        <div class="arrival-row">
          <button type="button" class="btn ${iAmHere ? 'btn-going' : 'btn-primary'} btn-sm" data-act="arrive" data-id="${g.id}" data-key="arrive-btn">
            ${svg('pin', 16)}${iAmHere ? "You're here" : "I'm here"}
          </button>
          ${arrivedIds.length > 0
            ? `<span class="arrival-who"><span class="stack">${arrivedIds.map(id => avatar(id)).join('')}</span><span class="muted">${arrivedIds.length === 1 ? person(arrivedIds[0])?.name + ' is here' : arrivedIds.length + ' people are here'}</span></span>`
            : '<span class="muted" style="font-size:14px">No one has checked in yet</span>'}
        </div>
        <div class="arrival-note-row">
          <label class="sr-only" for="arrival-note-input">How to spot you</label>
          <input type="text" id="arrival-note-input" maxlength="80" value="${esc(myArrivalNote)}" placeholder="How to spot you (e.g. Blue jacket, corner table)">
          ${iAmHere ? `<button type="button" class="btn btn-secondary btn-sm" data-act="arrive-note" data-id="${g.id}">Update note</button>` : ''}
        </div>
        ${arrivedIds.length > 0 ? `<ul class="arrival-list">${arrivedIds.map(id => {
          const note = g.arrivalNotes?.[id];
          return `<li>${avatar(id)}<strong>${esc(person(id)?.name)}</strong>${note ? `<span class="arrival-note-pill">${esc(note)}</span>` : '<span class="muted">at the spot</span>'}</li>`;
        }).join('')}</ul>` : ''}
      </div>`
    : `<div class="arrival-block arrival-upcoming">
        <div class="h-row" style="margin-bottom:6px"><h3 style="font-size:15px">Who's at the spot?</h3><span class="muted" style="font-size:13px">Shows on the day</span></div>
        <p class="note">When it's time to meet, tap here and share what you're wearing so strangers can spot you at ${esc(g.spot.split(',')[0])}.</p>
      </div>`;

  // Post-meetup rating + "Who did you click with?" block
  const ratingBlock = (() => {
    if (!member) return '';
    const inWindow = g.inRatingWindow;
    if (!inWindow && g.myRating === null) return '';

    const coAttendees = (g.lastSessionAttendees || []).filter(id => id !== state.me.id && person(id));
    const clickHtml = coAttendees.length > 0
      ? `<div class="click-list">
          <p class="q" style="margin:6px 0 4px">Who did you click with?</p>
          ${coAttendees.map(id => {
            const p = person(id);
            const friended = isFriend(id);
            return `<div class="click-row">
              <span class="click-who">${avatar(id)}<span>${esc(p.name)}</span></span>
              <span class="click-btns">
                <button type="button" class="btn btn-sm ${friended ? 'btn-going' : 'btn-secondary'}" data-act="toggle-friend" data-uid="${id}">${svg('heart', 13)}${friended ? 'Familiar face' : 'Add friend'}</button>
                <button type="button" class="btn btn-sm btn-secondary" data-act="suggest-coffee" data-id="${g.id}" data-uid="${id}">Suggest coffee</button>
              </span>
            </div>`;
          }).join('')}
        </div>`
      : '';

    const rateHtml = g.myRating !== null
      ? `<div class="rating-recorded"><span>You rated this meetup</span><span class="rating-emoji">${g.myRating === 1 ? '👍' : '👎'}</span></div>`
      : `<p class="q" id="rate-q" style="margin-top:0">How was it?</p>
         <div class="rating-btns">
           <button type="button" class="btn btn-secondary" data-act="rate" data-id="${g.id}" data-val="1" data-key="rate-up">${svg('check', 16)} Great</button>
           <button type="button" class="btn btn-secondary" data-act="rate" data-id="${g.id}" data-val="-1" data-key="rate-down">Could be better</button>
         </div>`;

    return `<div class="rating-block" aria-labelledby="rate-q">${rateHtml}${clickHtml}</div>`;
  })();

  const buddyRow = `<div class="buddy-row">
    <span><strong>Welcome buddy this week:</strong> ${buddies.length ? buddies.map(id => esc(person(id)?.name)).join(', ') : 'No one claimed yet'} <span class="muted">(arrives 5 min early for newcomers)</span></span>
    <button type="button" class="btn btn-sm ${iAmBuddy ? 'btn-going' : 'btn-secondary'}" data-act="welcome-buddy" data-id="${g.id}" data-key="buddy-btn">${iAmBuddy ? svg('check', 14) + "I'm greeting newcomers" : 'Volunteer as buddy'}</button>
  </div>`;

  const hostEditForm = isHostOrCoHost(g) && ui.editHostNotes
    ? `<form class="plan-form" id="host-notes-form" data-id="${g.id}" style="margin-top:14px">
        <div class="field" style="grid-column:1/-1"><label for="hn-ice">Weekly icebreaker question</label><input type="text" id="hn-ice" name="icebreaker" maxlength="140" value="${esc(g.icebreaker || '')}" placeholder="e.g. What local spot surprised you most?"></div>
        <div class="field" style="grid-column:1/-1"><label for="hn-tips">Good to know for newcomers</label><input type="text" id="hn-tips" name="tips" maxlength="200" value="${esc(g.tips || '')}" placeholder="e.g. No special gear needed"></div>
        <div class="pf-actions"><button class="btn btn-primary btn-sm" type="submit">Save</button><button class="btn btn-secondary btn-sm" type="button" data-act="toggle-host-notes">Cancel</button></div>
      </form>`
    : '';

  const spinoffBanner = signedIn && !member && full && wlCount >= 2
    ? `<div class="spinoff-banner">
        <strong>${wlCount} people are waiting for a spot</strong>
        <span>Want to start a second small ${esc(c.label.toLowerCase())} table on another day and invite the waitlist?</span>
        <div><button type="button" class="btn btn-primary btn-sm" data-act="spinoff" data-id="${g.id}">${svg('plus', 14)}Start a spin-off group</button></div>
      </div>`
    : '';

  const act = member
    ? `<section class="panel g-act" aria-labelledby="act-h">
        <div class="act-head"><div><h2 id="act-h">Next meetup</h2><p class="big-date">${esc(fmt(s, { weekday: 'long', day: 'numeric', month: 'long' }))} · ${g.time}</p><p class="muted">${g.duration} min · ${esc(g.place)}, ${esc(g.area)}</p></div>${g.host === myId ? "<span class=\"pill pill-going\">You're hosting</span>" : g.coHost === myId ? "<span class=\"pill pill-going\">Co-host</span>" : ''}</div>
        <div class="spot">${svg('pin', 18)}<span><strong>Meeting spot</strong><br>${esc(g.spot)}</span></div>
        <p class="q" id="rsvp-q">Are you coming this week?</p>
        <div class="seg seg-rsvp" role="group" aria-labelledby="rsvp-q"><button type="button" data-act="rsvp" data-id="${g.id}" data-val="going" data-key="rsvp-going" aria-pressed="${my === 'going'}">${svg('check', 16)}Going</button><button type="button" data-act="rsvp" data-id="${g.id}" data-val="skip" data-key="rsvp-skip" aria-pressed="${my === 'skip'}">Skip this week</button></div>
        <p class="note">${going} going${skip ? ` · ${skip} skipping` : ''}. Skipping keeps your place in the group.</p>
        <div class="cal-links"><span>Add recurring invite:</span><a class="btn btn-secondary btn-sm" href="${links.ics}" download>${svg('download', 14)}Download .ics</a><a href="${links.google}" target="_blank" rel="noopener">Google Calendar</a><a href="${links.outlook}" target="_blank" rel="noopener">Outlook</a></div>
        ${buddyRow}
        ${arrivalBlock}
        ${ratingBlock}
        ${isHostOrCoHost(g) ? `<div class="host-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-act="pause" data-id="${g.id}" data-key="pause-btn">${svg('clock', 14)}${isPaused(g) ? 'Resume group' : 'Pause for 2 weeks'}</button>
          <button type="button" class="btn btn-secondary btn-sm" data-act="toggle-host-notes" data-id="${g.id}">Edit icebreaker &amp; tips</button>
          ${g.host === myId ? `<a class="btn btn-secondary btn-sm" href="#edit-group-${g.id}">${svg('edit', 14)}Edit group</a><button type="button" class="btn btn-secondary btn-sm" data-act="cohost" data-id="${g.id}">Set co-host</button><button type="button" class="btn btn-secondary btn-sm" data-act="transfer" data-id="${g.id}" data-key="transfer-btn">${svg('users', 14)}Transfer hosting</button>` : ''}
        </div>${hostEditForm}` : ''}
      </section>`
    : !signedIn
      ? `<section class="panel g-act" aria-labelledby="act-h">
          <h2 id="act-h">${full ? 'This group is full' : 'Join this group'}</h2>
          <div class="places"><span class="stack">${g.members.map(id => avatar(id)).join('')}</span><span><strong>${g.members.length} of ${g.size}</strong> places taken</span>${nn ? `<span class="badge-new">${nn} new here</span>` : ''}</div>
          <div class="join-row">
            <button type="button" class="btn btn-primary" data-act="signup">Sign up to ${full ? 'join waitlist' : 'join group'}</button>
            <button type="button" class="btn btn-secondary" data-act="login">Log in</button>
            <span class="note" style="margin:0">Sign in to claim a spot, RSVP, and view group chat.</span>
          </div>
        </section>`
      : `<section class="panel g-act" aria-labelledby="act-h">
          <h2 id="act-h">${full ? (onWl ? 'On the waitlist' : 'This group is full') : 'Join this group'}</h2>
          <div class="places"><span class="stack">${g.members.map(id => avatar(id)).join('')}</span><span><strong>${g.members.length} of ${g.size}</strong> places taken</span>${nn ? `<span class="badge-new">${nn} new here</span>` : ''}</div>
          ${(() => {
            const goingNewcomers = g.members.filter(id => g.rsvp[id] === 'going' && id !== myId && person(id)?.newHere);
            return goingNewcomers.length > 0
              ? `<p class="note" style="margin-top:10px">${svg('spark', 13)} ${goingNewcomers.length === 1 ? person(goingNewcomers[0]).name + ' is new here too and coming this week.' : goingNewcomers.length + ' people new here are coming this week.'}</p>`
              : '';
          })()}
          ${full
            ? `<div class="join-row"><button type="button" class="btn ${onWl ? 'btn-going' : 'btn-secondary'}" data-act="waitlist" data-id="${g.id}" data-key="waitlist-btn">${onWl ? svg('check', 16) + `On waitlist (position ${g.waitlistPos})` : svg('users', 16) + `Join waitlist${wlCount > 0 ? ` · ${wlCount} waiting` : ''}`}</button><span class="note" style="margin:0">We'll notify you when a spot opens up.</span></div>`
            : `<div class="join-row"><button type="button" class="btn btn-primary" data-act="join" data-id="${g.id}" data-key="join">Join group</button><span class="note" style="margin:0">You can skip any week without leaving.</span></div>`
          }
          ${spinoffBanner}
        </section>`;

  const mini = `<div id="leaflet-mini-${g.id}" style="height:200px;border-radius:var(--r-md);border:1px solid var(--line);overflow:hidden;margin-top:16px;"></div>`;
  const side = `<aside class="g-side">
    <section class="panel" aria-labelledby="det-h"><h2 id="det-h">Details</h2>
      <dl class="facts">
        <dt>${svg('clock', 16)}When</dt><dd>${esc(when(g))}<small>${g.duration} minutes${g.weekly ? ', every week' : ''}</small></dd>
        <dt>${svg('pin', 16)}Where</dt><dd>${esc(g.place)}<small>${esc(g.area)}, ${esc(g.city || 'Heidelberg')} · ${g.distKm.toFixed(1)} km from you</small></dd>
        <dt>${svg('globe', 16)}Language</dt><dd>${esc(langs(g))}<small>${esc(LANG_LEVELS[g.langLevel || 'all'])}</small></dd>
        <dt>${svg('euro', 16)}Cost</dt><dd>${esc(cost(g))}${g.cost ? '<small>Paid to the host on the day</small>' : ''}</dd>
        <dt>${svg('users', 16)}Size</dt><dd>Up to ${g.size} people</dd>
        ${g.tips ? `<dt>${svg('info', 16)}Tips</dt><dd>${esc(g.tips)}</dd>` : ''}
      </dl>${mini}
    </section>
    <section class="panel" aria-labelledby="host-h"><h2 id="host-h">Host${coHost ? ' & Co-host' : ''}</h2>
      <div class="host">${avatar(g.host, 'lg')}<div><p><strong>${esc(host.name)}</strong> ${host.verified ? `<span class="badge-verified">${svg('shield', 12)}Verified</span>` : ''}<br><span class="muted">${esc(host.since)}</span></p>${host.intro ? `<p>${esc(host.intro)}</p>` : ''}</div></div>
      ${coHost ? `<div class="host" style="margin-top:12px;padding-top:12px;border-top:1px solid var(--line)">${avatar(coHost.id, 'lg')}<div><p><strong>${esc(coHost.name)}</strong> <span class="muted" style="font-size:13px">· Co-host</span><br><span class="muted">${esc(coHost.since)}</span></p></div></div>` : ''}
    </section>
    <section class="panel" aria-labelledby="mem-h"><div class="h-row"><h2 id="mem-h">Members</h2><span class="muted">${g.members.length} of ${g.size}</span></div>
      <ul class="members">${g.members.map(id => {
        const p = person(id);
        if (!p) return '';
        const r = g.rsvp[id];
        const meta = getMemberMeta(g, id);
        const streakLabel = meta.weeksIn >= 2 ? `<span class="streak-label">Wk ${meta.weeksIn}</span>` : '';
        const metLabel = signedIn && id !== myId && p.metCount > 0 ? `<span class="met-tag">Met ${p.metCount}×</span>` : '';
        const inactiveLabel = meta.inactive ? `<span class="inactive-tag">Away 3+ wks</span>` : '';
        const isBuddy = buddies.includes(id);
        return `<li class="member"><button type="button" class="member-btn" data-act="profile" data-uid="${id}">${avatar(id)}<span class="member-text"><strong>${esc(p.name)}${p.verified ? `<span class="badge-verified">${svg('shield', 11)}Verified</span>` : ''}${isFriend(id) ? '<span class="badge-friend">Friend</span>' : ''}${id === g.host ? '<span class="muted" style="font-weight:500;font-size:13px">· Host</span>' : id === g.coHost ? '<span class="muted" style="font-weight:500;font-size:13px">· Co-host</span>' : ''}${isBuddy ? '<span class="badge-new">Buddy</span>' : ''}</strong><span>${esc(p.since)}${p.interests.length ? ' · ' + esc(p.interests.join(', ')) : ''}</span></span>${metLabel}${streakLabel}${inactiveLabel}</button>${p.newHere && id !== myId ? '<span class="badge-new">New here</span>' : ''}${member && r === 'going' ? `<span class="pill pill-going">${svg('check', 12)}Going</span>` : ''}</li>`;
      }).join('')}</ul>
    </section>
  </aside>`;

  const previewChatHtml = signedIn && !member && g.previewChat?.length
    ? `<div class="chat-preview-wrap" aria-hidden="true"><div class="chat-preview">${g.previewChat.map(m => {
        const p = person(m.from);
        return `<div class="preview-msg"><span class="pm-name">${esc(p?.name || '...')}</span><span class="pm-text">${esc(m.text)}</span></div>`;
      }).join('')}</div></div>`
    : '';

  const icebreakerHtml = member && g.icebreaker
    ? `<div class="icebreaker-card"><div><strong>This week's icebreaker</strong><span>${esc(g.icebreaker)}</span></div><button type="button" class="btn btn-secondary btn-sm" data-act="answer-icebreaker" data-q="${esc(g.icebreaker)}">Answer in chat</button></div>`
    : '';

  const chat = member
    ? `<section class="panel g-chat" id="chat" aria-labelledby="chat-h">
        <div class="h-row"><h2 id="chat-h">Group chat</h2><span class="muted">Members only · live</span></div>
        ${icebreakerHtml}
        <ol class="chat-list" id="chat-list" aria-label="Messages">${g.chat.map(m => msgHTML(m, g)).join('')}</ol>
        <form class="composer" id="chat-form" data-id="${g.id}" autocomplete="off"><label class="sr-only" for="chat-input">Message</label><input type="text" id="chat-input" name="text" maxlength="400" placeholder="Say hello or ask a question" data-key="chat-input" required><button class="btn btn-primary" type="submit" aria-label="Send message">${svg('send', 18)}</button></form>
        ${ui.plan
          ? `<form class="plan-form" id="plan-form" data-id="${g.id}" autocomplete="off"><div class="field"><label for="plan-what">What do you want to do?</label><input type="text" id="plan-what" name="what" maxlength="80" placeholder="Christmas market after the run" data-key="plan-what" required></div><div class="field"><label for="plan-when">When?</label><input type="text" id="plan-when" name="when" maxlength="40" placeholder="Saturday, 16:00" data-key="plan-when" required></div><div class="pf-actions"><button class="btn btn-primary btn-sm" type="submit">Share plan</button><button class="btn btn-secondary btn-sm" type="button" data-act="plan-toggle">Cancel</button></div></form>`
          : `<div class="chat-tools"><span class="note" style="margin:0">Want to meet outside the weekly slot?</span><button type="button" class="btn btn-secondary btn-sm" data-act="plan-toggle" data-key="plan-open">${svg('spark', 16)}Suggest an extra plan</button></div>`}
      </section>`
    : `<section class="panel g-chat" id="chat" aria-labelledby="chat-h"><h2 id="chat-h">Group chat</h2>${previewChatHtml}<div class="locked">${svg('lock', 20)}<span>${signedIn ? 'Join to read the chat, see the exact meeting spot and say hello before your first meetup.' : 'Log in and join to read the chat, see the exact meeting spot and say hello before your first meetup.'}</span></div></section>`;

  let leave = '';
  if (member && g.host !== myId) {
    leave = ui.leave
      ? `<div class="g-leave"><div class="confirm" role="group" aria-labelledby="leave-q"><p id="leave-q">Leave ${esc(g.name)}? You can join again later if there is a free place.</p><button type="button" class="btn btn-primary btn-sm" data-act="leave-confirm" data-id="${g.id}" data-key="leave-yes">Leave group</button><button type="button" class="btn btn-secondary btn-sm" data-act="leave-cancel" data-key="leave-no">Stay</button></div></div>`
      : `<div class="g-leave"><button type="button" class="btn-link" data-act="leave" data-key="leave">Leave group</button></div>`;
  }

  return `<a class="back" href="#discover">${svg('back', 18)}All groups</a>${pauseBanner}<div class="group-layout">${head}${act}${side}${chat}${leave}</div>`;
}
