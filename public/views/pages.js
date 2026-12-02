import { CATS, svg } from '../icons.js';
import { getAuthState } from '../auth.js';
import { isDatePaused, ymd } from '../schedule.js';
import {
  DAYS,
  LANGS,
  avatar,
  calLinks,
  countryOptionsHTML,
  dateBlock,
  esc,
  fmt,
  formatLocation,
  getUnreadCount,
  getUnreadDmsFrom,
  isBlocked,
  isMember,
  isOnWaitlist,
  joinedGroups,
  nextSession,
  person,
  personalCalUrls,
  state,
  ui,
  when
} from '../state.js';
import { rsvpSeg } from './group.js';

const emptyMine = `<div class="panel empty" style="margin-top:24px"><h2>You haven't joined a group yet</h2><p class="muted">Join one that fits your week. Your meetups and who's coming will show up here.</p><div class="actions"><a class="btn btn-primary" href="#discover">Find a group</a><a class="btn btn-secondary" href="#start-group">Start a group</a></div></div>`;

export function myGroupsView() {
  const mine = joinedGroups();
  const cards = mine.map(g => {
    const s = nextSession(g);
    const goers = g.members.filter(id => g.rsvp[id] === 'going');
    const host = person(g.host);
    const unread = getUnreadCount(g);
    return `<article class="panel hub-card" style="--cat:${CATS[g.cat].hue}">
      ${dateBlock(s)}
      <div class="hub-main">
        <h2><a href="#group-${g.id}">${esc(g.name)}</a></h2>
        <p class="muted">${fmt(s, { weekday: 'long' })} · ${g.time} · ${esc(formatLocation(g.place, g.area))}</p>
        <div class="spot">${svg('pin', 18)}<span>${esc(g.spot)}<br><span class="muted">${g.host === state.me.id ? 'Your note for members' : esc(host.name) + ', host'}</span></span></div>
        <div class="hub-row">${rsvpSeg(g, true)}<span class="going-line"><span class="stack">${goers.slice(0, 5).map(id => avatar(id)).join('')}</span>${goers.length} going</span></div>
      </div>
      <div class="hub-actions"><a class="btn btn-secondary btn-sm" href="#group-${g.id}" data-act="open-chat">${svg('chat', 16)}Open chat${unread ? `<span class="unread-badge" aria-label="${unread} unread">${unread}</span>` : ''}</a><a class="btn btn-secondary btn-sm" href="#group-${g.id}">Group page</a></div>
    </article>`;
  }).join('');

  const waitlisted = state.groups.filter(g => !isMember(g) && isOnWaitlist(g));
  const waitlistSection = waitlisted.length
    ? `<section class="panel waitlist-section" aria-labelledby="wl-h">
        <div class="h-row"><h2 id="wl-h">On the waitlist</h2><span class="muted">${waitlisted.length} group${waitlisted.length > 1 ? 's' : ''}</span></div>
        <ul class="members">${waitlisted.map(g => {
          const pos = g.waitlistPos;
          return `<li class="member"><a href="#group-${g.id}" class="member-btn" style="--cat:${CATS[g.cat].hue}"><span class="cat-tile">${svg(g.cat, 20)}</span><span class="member-text"><strong>${esc(g.name)}</strong><span class="muted waitlist-pos">${esc(when(g))} · Position ${pos} of ${g.waitlist.length}</span></span></a><button type="button" class="btn btn-secondary btn-sm" data-act="waitlist" data-id="${g.id}">Leave</button></li>`;
        }).join('')}</ul>
      </section>`
    : '';

  const startBtn = mine.length
    ? `<a class="btn btn-secondary btn-sm" href="#start-group">${svg('plus', 16)}Start a group</a>`
    : '';
  return `<div class="page-head-row"><div class="page-head"><h1 tabindex="-1">Your week</h1><p class="lead">Who's coming to your next meetups, and where to find them.</p></div>${startBtn}</div>${mine.length ? `<div class="hub">${cards}</div>` : emptyMine}${waitlistSection}`;
}

export function calendarView() {
  const mine = joinedGroups();
  const horizon = Date.now() + 21 * 864e5;
  const rows = [];
  mine.forEach(g => {
    const d = nextSession(g);
    let i = 0;
    do {
      if (!isDatePaused(g.pausedUntil, d)) {
        rows.push({ g, d: new Date(d), first: i === 0, occYmd: ymd(d) });
      }
      d.setDate(d.getDate() + 7);
      i++;
    } while (g.weekly && d.getTime() < horizon);
  });
  rows.sort((a, b) => a.d - b.d);

  const status = (g, first, occYmd) => {
    if (g.skippedDates?.includes(occYmd)) return '<span class="pill pill-skip">Skipping</span>';
    if (!first) return '';
    const r = g.rsvp[state.me.id];
    return r === 'going' ? `<span class="pill pill-going">${svg('check', 12)}Going</span>` : r === 'skip' ? '<span class="pill pill-skip">Skipping</span>' : '<span class="pill pill-open">Not answered</span>';
  };

  const calUrls = personalCalUrls();
  const subCard = mine.length && calUrls.httpPath
    ? `<section class="panel cal-sub-card">
        <div><h2 style="font-size:17px">Live calendar subscription</h2><p class="muted" style="font-size:14px">Syncs all your groups automatically via a private feed URL and excludes skipped or paused weeks.</p></div>
        <div class="cal-sub-actions">
          <a class="btn btn-primary btn-sm" href="${calUrls.webcalUrl}">${svg('calendar', 15)}Subscribe (webcal)</a>
          <a class="btn btn-secondary btn-sm" href="${calUrls.httpPath}" download>${svg('download', 15)}Download all .ics</a>
          <button type="button" class="btn btn-secondary btn-sm" data-act="copy-cal">${svg('copy', 15)}Copy feed URL</button>
          <button type="button" class="btn btn-secondary btn-sm" data-act="rotate-cal">Reset link</button>
        </div>
      </section>`
    : '';

  const list = rows.map(({ g, d, first, occYmd }) => {
    const links = calLinks(g);
    return `<div class="agenda-row">${dateBlock(d)}<span class="agenda-text"><a href="#group-${g.id}">${esc(g.name)}</a>${g.time} · ${g.duration} min · ${esc(g.place)}</span><span class="agenda-end">${status(g, first, occYmd)}${first ? `<span class="cal-links" style="margin-top:0"><a href="${links.ics}" download>Download .ics</a><a href="${links.google}" target="_blank" rel="noopener">Google</a></span>` : ''}</span></div>`;
  }).join('');

  return `<div class="page-head"><h1 tabindex="-1">Calendar</h1><p class="lead">The next three weeks with your groups. Paused and skipped sessions are automatically excluded.</p></div>${subCard}${mine.length ? `<div class="panel agenda">${list}</div>` : emptyMine}`;
}

export function profileView() {
  const me = state.me;
  const authUser = getAuthState().user;
  const allInterestLabels = Object.values(CATS).map(c => c.label);
  const friendList = state.friends.map(id => person(id)).filter(Boolean);
  const blockedList = (state.blocked || []).map(id => person(id)).filter(Boolean);
  const areaVal = me.area && me.area.toLowerCase() !== (me.city || '').toLowerCase() ? me.area : '';

  return `<div class="page-head"><h1 tabindex="-1">Your profile</h1><p class="lead">Used to personalise group suggestions and help others get to know you before you meet.</p></div>
  <div class="profile-layout">
    <form id="profile-form">
      <fieldset><legend>About you</legend>
        <div class="field">
          <span class="label">Profile photo</span>
          <div class="avatar-editor">
            <span id="p-avatar-preview">${avatar(me.id, 'lg')}</span>
            <input type="file" id="p-avatar-file" accept="image/png,image/jpeg,image/webp" hidden>
            <input type="hidden" id="p-avatar-url" name="avatarUrl" value="${esc(me.avatarUrl || '')}">
            <button type="button" class="btn btn-secondary btn-sm" data-act="avatar-pick">${svg('camera', 15)}Upload photo</button>
            ${me.avatarUrl ? `<button type="button" class="btn btn-secondary btn-sm" data-act="avatar-clear">Remove</button>` : ''}
            <span class="hint">JPG, PNG or WebP (auto-resized). Auth0 photo is imported automatically.</span>
          </div>
        </div>
        <div class="row2">
          <div class="field"><label for="p-name">Display name</label><input type="text" id="p-name" name="name" maxlength="40" value="${esc(me.name)}" required></div>
          <div class="field"><label for="p-since">When did you arrive?</label><input type="text" id="p-since" name="since" maxlength="60" value="${esc(me.since)}" required></div>
        </div>
        <div class="row2">
          <div class="field"><label for="p-country">Country</label><select class="input" id="p-country" name="country">${countryOptionsHTML(me.country || 'Germany')}</select></div>
          <div class="field"><label for="p-city">City</label><input type="text" id="p-city" name="city" maxlength="60" value="${esc(me.city || 'Heidelberg')}" required></div>
        </div>
        <div class="field"><label for="p-area">Neighbourhood <span class="hint">(optional)</span></label><input type="text" id="p-area" name="area" maxlength="60" value="${esc(areaVal)}" placeholder="e.g. Downtown, Soho, Arbat, Shibuya"></div>
        <div class="field"><span class="label">Pin your home neighbourhood (any country or city)</span>
          <div class="loc-search-row"><input type="text" id="p-loc-search" class="input" placeholder="Search city or neighbourhood anywhere…" autocomplete="off"><button type="button" id="p-loc-btn" class="btn btn-secondary">Search</button><button type="button" id="p-loc-geo" class="btn btn-secondary" title="Use my current location">${svg('locate', 16)}Near me</button></div>
          <ul id="p-loc-results" class="loc-results" hidden></ul>
          <div id="p-loc-map" style="height:200px;border-radius:var(--r-md);border:1px solid var(--line);overflow:hidden;"></div>
        </div>
        <div class="field"><span class="label">Verification</span><div class="verified-status">${me.verified ? `<span class="badge-verified">${svg('shield', 12)}Verified</span><span class="muted">Email verified via Auth0</span>` : '<span class="muted">Verify your email in Auth0 to earn the Verified badge.</span>'}</div></div>
        <div class="field"><label for="p-intro">Short intro</label><textarea id="p-intro" name="intro" maxlength="200">${esc(me.intro)}</textarea></div>
      </fieldset>
      <fieldset><legend>Interests, languages &amp; availability</legend>
        <div class="field"><span class="label">Interests</span><div class="toggles">${allInterestLabels.map(lbl => `<label class="toggle"><input type="checkbox" name="interests" value="${esc(lbl)}"${me.interests.includes(lbl) ? ' checked' : ''}><span>${esc(lbl)}</span></label>`).join('')}</div></div>
        <div class="field"><span class="label">Languages</span><div class="toggles">${LANGS.map(l => `<label class="toggle"><input type="checkbox" name="languages" value="${l}"${me.languages.includes(l) ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div></div>
        <div class="field"><span class="label">Days you're usually free</span><div class="toggles">${DAYS.map((d, idx) => `<label class="toggle"><input type="checkbox" name="availability" value="${idx}"${me.availability.includes(idx) ? ' checked' : ''}><span>${d}</span></label>`).join('')}</div></div>
      </fieldset>
      <div class="form-actions profile-save-bar"><button class="btn btn-primary" type="submit">Save profile</button><span class="hint">Updates your location, map pin &amp; suggestions</span></div>
    </form>
    <aside class="profile-side">
      <section class="panel">
        <div class="h-row"><h2>Account</h2><span class="muted">Signed in with Auth0</span></div>
        ${authUser?.email ? `<p class="muted" style="margin:8px 0 0">${esc(authUser.email)}</p>` : ''}
        <div class="form-actions" style="margin-top:12px">
          <button type="button" class="btn btn-secondary btn-sm" data-act="logout">Log out</button>
          ${!ui.deleteAccountConfirm ? `<button type="button" class="btn btn-secondary btn-sm danger-link" data-act="delete-account-prompt">${svg('trash', 14)}Delete account</button>` : ''}
        </div>
        ${ui.deleteAccountConfirm ? `<div class="auth-banner" role="alert" style="margin:12px 0 0;flex-direction:column;align-items:flex-start">
          <span><strong>Delete your account?</strong> This permanently removes your profile, memberships, DMs, and solo-hosted groups (co-hosted groups transfer to your co-host).</span>
          <div class="form-actions">
            <button type="button" class="btn btn-sm danger-btn" data-act="delete-account-confirm">Yes, delete my account</button>
            <button type="button" class="btn btn-secondary btn-sm" data-act="delete-account-cancel">Cancel</button>
          </div>
        </div>` : ''}
      </section>
      <section class="panel"><div class="h-row"><h2>Familiar faces (${friendList.length})</h2><span class="muted">${me.meetupsAttended || 0} meetups attended</span></div>
        ${friendList.length
          ? `<ul class="members">${friendList.map(f => {
              const dmUnread = getUnreadDmsFrom(f.id);
              return `<li class="member"><button type="button" class="member-btn" data-act="profile" data-uid="${f.id}">${avatar(f.id)}<span class="member-text"><strong>${esc(f.name)}${f.verified ? `<span class="badge-verified">${svg('shield', 11)}Verified</span>` : ''}</strong><span>${esc(f.since)} · ${esc(f.area)}${f.metCount ? ` · Met ${f.metCount}×` : ''}</span></span></button><span class="member-btns"><button type="button" class="btn btn-secondary btn-sm" data-act="open-dm" data-uid="${f.id}">${svg('chat', 14)}Message${dmUnread ? `<span class="unread-badge">${dmUnread}</span>` : ''}</button><button type="button" class="btn btn-secondary btn-sm" data-act="toggle-friend" data-uid="${f.id}">Remove</button></span></li>`;
            }).join('')}</ul>`
          : '<p class="note">Click any member or host on a group page to add them as a familiar face.</p>'}
      </section>
      ${blockedList.length ? `<section class="panel">
        <div class="h-row"><h2>Blocked users (${blockedList.length})</h2><span class="muted">Their chat messages are hidden from you</span></div>
        <ul class="members">${blockedList.map(b => `<li class="member"><span class="member-btn">${avatar(b.id)}<span class="member-text"><strong>${esc(b.name)}</strong><span>${esc(b.city || 'Heidelberg')}, ${esc(b.country || 'Germany')}</span></span></span><button type="button" class="btn btn-secondary btn-sm" data-act="toggle-block" data-uid="${b.id}">Unblock</button></li>`).join('')}</ul>
      </section>` : ''}
    </aside>
  </div>`;
}

export function peopleView() {
  const me = state.me;
  const friendSet = new Set(state.friends);
  const myGroupIds = new Set(joinedGroups().map(g => g.id));

  const others = Object.values(state.people).filter(p => {
    if (p.id === me.id || isBlocked(p.id)) return false;
    const sameCountry = (p.country || 'Germany') === (me.country || 'Germany');
    const isFriend = friendSet.has(p.id);
    const sharesGroup = state.groups.some(g => myGroupIds.has(g.id) && g.members.includes(p.id));
    return sameCountry || isFriend || sharesGroup;
  });
  const scored = others.map(p => {
    const sharedGroups = state.groups.filter(g => myGroupIds.has(g.id) && g.members.includes(p.id));
    const sharedInterests = me.interests.filter(i => p.interests.includes(i));
    const isFriend = friendSet.has(p.id);
    let score = 0;
    if (isFriend) score += 100;
    score += sharedGroups.length * 30;
    score += sharedInterests.length * 10;
    if (p.newHere) score += 5;
    if (p.area === me.area) score += 8;
    if (p.country === me.country) score += 6;
    return { p, sharedGroups, sharedInterests, isFriend, score };
  });
  scored.sort((a, b) => b.score - a.score);

  const inMyGroups = scored.filter(x => x.sharedGroups.length > 0);
  const newHereMatch = scored.filter(x => !x.sharedGroups.length && (x.p.newHere || x.sharedInterests.length > 0));
  const rest = scored.filter(x => !x.sharedGroups.length && !x.p.newHere && !x.sharedInterests.length);

  function personCard({ p, sharedGroups, sharedInterests, isFriend }) {
    const canDm = isFriend || sharedGroups.length > 0;
    const dmUnread = getUnreadDmsFrom(p.id);
    const friendBtn = `<button type="button" class="btn btn-sm ${isFriend ? 'btn-going' : 'btn-secondary'}" data-act="toggle-friend" data-uid="${p.id}">${svg('heart', 14)}${isFriend ? 'Familiar face' : 'Add'}</button>`;
    const dmBtn = canDm
      ? `<button type="button" class="btn btn-sm btn-secondary" data-act="open-dm" data-uid="${p.id}">${svg('chat', 14)}Message${dmUnread ? `<span class="unread-badge">${dmUnread}</span>` : ''}</button>`
      : '';
    const groupLine = sharedGroups.length ? `<span class="muted" style="font-size:13px">${sharedGroups.map(g => esc(g.name)).join(' · ')}</span>` : '';
    const interestLine = sharedInterests.length ? `<div class="tags" style="margin-top:4px">${sharedInterests.slice(0, 3).map(i => `<span class="tag" style="font-size:12px">${esc(i)}</span>`).join('')}</div>` : '';
    const loc = p.country && p.country !== me.country ? `${p.city || p.area}, ${p.country}` : p.area;
    return `<li class="member people-card">
      <button type="button" class="member-btn" data-act="profile" data-uid="${p.id}">
        ${avatar(p.id)}<span class="member-text"><strong>${esc(p.name)}${p.verified ? `<span class="badge-verified">${svg('shield', 11)}Verified</span>` : ''}${p.newHere ? '<span class="badge-new">New here</span>' : ''}</strong><span>${esc(p.since)} · ${esc(loc)}</span>${groupLine}</span>
      </button>${interestLine}<div class="people-actions">${friendBtn}${dmBtn}</div></li>`;
  }

  function section(title, subtitle, items) {
    if (!items.length) return '';
    const slug = title.replace(/\W/g, '');
    return `<section class="panel" aria-labelledby="ph-${slug}"><div class="h-row"><h2 id="ph-${slug}">${title}</h2><span class="muted">${subtitle}</span></div><ul class="members">${items.map(personCard).join('')}</ul></section>`;
  }

  const emptyPeople = `<div class="panel empty"><h2>No one else in ${esc(me.country || 'your country')} yet</h2><p class="muted">Start a group or share an invite link to bring your local crew onto Common.</p><div class="actions"><a class="btn btn-primary" href="#start-group">Start a group</a></div></div>`;

  return `<div class="page-head"><h1 tabindex="-1">People</h1><p class="lead">Others in ${esc(me.city || 'Heidelberg')}, ${esc(me.country || 'Germany')} — in your groups, new here, or sharing your interests.</p></div>
  <div class="people-layout">
    ${scored.length ? `
    ${section('In your groups', `${inMyGroups.length} people`, inMyGroups)}
    ${section('New here & matching interests', `${newHereMatch.length} people`, newHereMatch)}
    ${rest.length ? section('Everyone else', `${rest.length} people`, rest) : ''}
    ` : emptyPeople}
  </div>`;
}

export function signInRequiredView(routeName) {
  const copy = {
    'my-groups': {
      title: 'Your week',
      lead: 'Sign in to see the groups you joined, RSVP for this week, and open group chat.'
    },
    people: {
      title: 'People',
      lead: 'Sign in to see members in your groups, newcomers nearby, and people who share your interests.'
    },
    calendar: {
      title: 'Calendar',
      lead: 'Sign in to view your upcoming sessions and subscribe with your private webcal link.'
    },
    profile: {
      title: 'Your profile',
      lead: 'Sign in to set your country, city, interests, and availability for personalised suggestions.'
    },
    'start-group': {
      title: 'Start a group',
      lead: 'Sign in to host a small weekly meetup in your neighbourhood.'
    }
  }[routeName] || {
    title: 'Sign in to continue',
    lead: 'Log in or create an account with Auth0 to join meetups and connect with others.'
  };

  return `<section class="panel auth-gate">
    <h1 tabindex="-1">${esc(copy.title)}</h1>
    <p class="muted">${esc(copy.lead)}</p>
    <div class="auth-actions">
      <button type="button" class="btn btn-primary" data-act="signup">Sign up</button>
      <button type="button" class="btn btn-secondary" data-act="login">Log in</button>
      <a class="btn btn-secondary" href="#discover">Back to Discover</a>
    </div>
  </section>`;
}
