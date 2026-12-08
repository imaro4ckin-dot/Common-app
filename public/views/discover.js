import { COUNTRIES } from '../countries.js';
import { CATS, svg } from '../icons.js';
import {
  FAV,
  LANGS,
  LANG_LEVELS,
  avatar,
  byId,
  cost,
  esc,
  fmt,
  formatLocation,
  friendCount,
  isMember,
  joinedGroups,
  langs,
  newCount,
  nextSession,
  state,
  ui,
  when
} from '../state.js';

export function cardHTML(g, preview = false) {
  const c = CATS[g.cat];
  const nn = newCount(g);
  const fc = friendCount(g);
  const tag = preview ? 'div' : 'a';
  const spotsLeft = Math.max(0, (Number(g.size) || 6) - (g.members?.length || 0));
  const spotBadge = spotsLeft > 0
    ? `<span class="badge-spots">${spotsLeft} ${spotsLeft === 1 ? 'spot' : 'spots'} left</span>`
    : '<span class="badge-full">Full</span>';
  const status = isMember(g) ? `<span class="joined">${svg('check', 14)}${g.host === state.me?.id ? 'Hosting' : g.coHost === state.me?.id ? 'Co-host' : 'Joined'}</span>` : '';
  const topBadge = g.friendsOnly
    ? `<span class="badge-friend">${svg('heart', 12)}Friends only</span>`
    : fc > 0
      ? `<span class="badge-friend">${fc} ${fc === 1 ? 'friend' : 'friends'}</span>`
      : nn ? `<span class="badge-new">${nn} new here</span>` : '';

  let matchLabel = '';
  if (g.matchedInterestCount > 1) {
    matchLabel = `${g.matchedInterestCount} interests match`;
  } else if (g.matchReasons?.length) {
    matchLabel = g.matchReasons[0];
  }
  const reasonLine = !preview && matchLabel
    ? `<div class="tags"><span class="match-tag">${svg('spark', 12)}${esc(matchLabel)}</span></div>`
    : '';

  const langTag = `${langs(g)}${g.langLevel && g.langLevel !== 'all' ? ` · ${LANG_LEVELS[g.langLevel].split(' ')[0]}` : ''}`;
  const locationLine = g.country && g.country !== (state.me?.country || 'Germany')
    ? formatLocation(g.place, g.city || g.area, g.country)
    : formatLocation(g.place, g.area);

  return `<${tag} class="card"${preview ? '' : ` href="#group-${g.id}"`} style="--cat:${c.hue}">
    <div class="gc-top"><span class="cat-tile">${svg(g.cat, 20)}</span><span class="gc-cat"><span>${c.label}</span><span class="muted">${g.distKm.toFixed(1)} km away</span></span><span class="gc-badges">${spotBadge}${topBadge}</span></div>
    <div class="gc-body">
      <h3>${esc(g.name)}</h3>
      ${reasonLine}
      <ul class="facts-mini"><li>${svg('clock', 16)}${esc(when(g))}</li><li>${svg('pin', 16)}${esc(locationLine)}</li></ul>
      <div class="tags"><span class="tag">${svg('globe', 14)}${esc(langTag)}</span><span class="tag">${esc(cost(g))}</span></div>
      <div class="gc-foot"><span class="stack">${g.members.slice(0, 4).map(id => avatar(id)).join('')}</span><span class="muted">${g.members.length}/${g.size} members</span>${status}</div>
    </div>
  </${tag}>`;
}

export function filtered() {
  const q = (ui.search || '').trim().toLowerCase();
  const list = state.groups.filter(g => {
    if (ui.cat !== 'all' && g.cat !== ui.cat) return false;
    if (ui.lang !== 'any' && !g.lang.includes(ui.lang)) return false;
    if (ui.country !== 'any' && (g.country || 'Germany') !== ui.country) return false;
    if (ui.city !== 'any' && (g.city || 'Heidelberg').toLowerCase() !== ui.city.toLowerCase()) return false;
    if (ui.dist !== 'any' && g.distKm > Number(ui.dist)) return false;
    if (ui.friendsOnly && !g.friendsOnly && friendCount(g) === 0) return false;
    if (ui.newHereOnly && newCount(g) === 0) return false;
    if (q) {
      const hay = `${g.name} ${g.place} ${g.area} ${g.city || ''} ${g.country || ''} ${g.desc || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  if (ui.sort === 'suggested' && state.authenticated) {
    return list.sort((a, b) => (b.matchScore - a.matchScore) || (a.distKm - b.distKm));
  }
  return list.sort((a, b) => a.distKm - b.distKm);
}

function chip(val, label, icon) {
  return `<button type="button" class="chip" data-act="cat" data-val="${val}" data-key="cat-${val}" aria-pressed="${ui.cat === val}">${icon ? svg(icon, 16) : ''}${label}</button>`;
}

function countryFilterOptions() {
  const activeSet = new Set(state.groups.map(g => g.country || 'Germany'));
  const activeList = [...activeSet].sort();
  const allOthers = COUNTRIES.map(c => c.name).filter(name => !activeSet.has(name));
  return `<option value="any"${ui.country === 'any' ? ' selected' : ''}>All countries</option>
    ${activeList.length ? `<optgroup label="With active groups">${activeList.map(c => `<option value="${esc(c)}"${ui.country === c ? ' selected' : ''}>${esc(c)}</option>`).join('')}</optgroup>` : ''}
    <optgroup label="All countries">${allOthers.map(c => `<option value="${esc(c)}"${ui.country === c ? ' selected' : ''}>${esc(c)}</option>`).join('')}</optgroup>`;
}

function cityFilterOptions() {
  const pool = ui.country === 'any'
    ? state.groups
    : state.groups.filter(g => (g.country || 'Germany') === ui.country);
  const cities = [...new Set(pool.map(g => (g.city || 'Heidelberg').trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));
  if (ui.city !== 'any' && !cities.some(c => c.toLowerCase() === ui.city.toLowerCase())) {
    ui.city = 'any';
  }
  return `<option value="any"${ui.city === 'any' ? ' selected' : ''}>All cities</option>`
    + cities.map(c => `<option value="${esc(c)}"${ui.city.toLowerCase() === c.toLowerCase() ? ' selected' : ''}>${esc(c)}</option>`).join('');
}

const AI_PROMPTS = [
  'Free chill meetup this week',
  'Beginner-friendly running or outdoors',
  'Evening board games or coffee'
];

function aiConciergeCard() {
  const badge = state.ai?.configured ? 'Groq AI' : 'Smart match';
  const result = ui.aiResult;
  const recs = (result?.recommendations || [])
    .map(r => {
      const g = byId(r.id);
      return g ? { g, reason: r.reason } : null;
    })
    .filter(Boolean);

  let outputHtml = '';
  if (ui.aiError) {
    outputHtml = `<p class="ai-error" role="alert">${esc(ui.aiError)}</p>`;
  } else if (result) {
    const recCards = recs.length
      ? `<div class="ai-recs">${recs.map(({ g, reason }) => `
          <a class="ai-rec-card" href="#group-${g.id}" style="--cat:${CATS[g.cat]?.hue || '#2B44D9'}">
            <div class="ai-rec-top">
              <span class="cat-tile">${svg(g.cat, 18)}</span>
              <div>
                <strong>${esc(g.name)}</strong>
                <span class="muted">${esc(when(g))} · ${esc(formatLocation(g.place, g.city || g.area, g.country))}</span>
              </div>
            </div>
            <p class="ai-reason">${svg('spark', 13)}${esc(reason)}</p>
          </a>`).join('')}</div>`
      : '';
    const draft = result.suggestedGroup;
    const draftHtml = draft
      ? `<div class="ai-draft-card">
          <div>
            <strong>${esc(draft.name)}</strong>
            ${draft.desc ? `<p class="muted">${esc(draft.desc)}</p>` : ''}
          </div>
          <button type="button" class="btn btn-secondary btn-sm" data-act="ai-start-draft">${svg('plus', 15)}Start this group</button>
        </div>`
      : '';
    outputHtml = `<div class="ai-result">
      <p class="ai-reply">${esc(result.reply)}</p>
      ${recCards}
      ${draftHtml}
    </div>`;
  }

  const expanded = Boolean(ui.aiQuery || ui.aiResult || ui.aiError || ui.aiLoading);

  return `<section class="panel ai-concierge" data-expanded="${expanded}" aria-labelledby="ai-h">
    <div class="ai-head">
      <div class="ai-title">${svg('spark', 18)}<h2 id="ai-h">Ask Common AI</h2></div>
      <span class="ai-badge">${esc(badge)}</span>
    </div>
    <form id="ai-concierge-form" class="ai-form">
      <label class="sr-only" for="ai-query">Describe the meetup you want</label>
      <input type="text" id="ai-query" name="query" data-key="ai-query" maxlength="240" value="${esc(ui.aiQuery)}" placeholder="Describe what you're looking for — e.g. chill weekday run or free coffee chat…">
      <div class="ai-form-btns">
        <button type="submit" class="btn btn-primary btn-sm"${ui.aiLoading ? ' disabled aria-busy="true"' : ''}>${svg('spark', 15)}${ui.aiLoading ? 'Thinking…' : 'Ask AI'}</button>
        ${(ui.aiResult || ui.aiError) ? '<button type="button" class="btn btn-secondary btn-sm" data-act="ai-clear">Clear</button>' : ''}
      </div>
    </form>
    <div class="ai-prompts">${AI_PROMPTS.map(p => `<button type="button" class="chip" data-act="ai-prompt" data-prompt="${esc(p)}">${esc(p)}</button>`).join('')}</div>
    ${ui.aiLoading ? '<div class="ai-loading-bar" role="status" aria-label="Searching for matching groups"></div>' : ''}
    ${outputHtml}
  </section>`;
}

export function discoverView() {
  const list = filtered();
  const mine = joinedGroups();
  const extra = ui.cat !== 'all' && !FAV.includes(ui.cat) ? chip(ui.cat, CATS[ui.cat].label, ui.cat) : '';
  const opts = (arr, cur) => arr.map(([v, l]) => `<option value="${v}"${v === cur ? ' selected' : ''}>${l}</option>`).join('');

  const extraFilterCount = (ui.lang !== 'any' ? 1 : 0) + (ui.dist !== 'any' ? 1 : 0) + (state.authenticated && ui.sort !== 'suggested' ? 1 : 0);

  const toolbar = `<div class="toolbar">
    <div class="chips" role="group" aria-label="Activity">
      ${chip('all', 'All')}
      ${FAV.map(k => chip(k, CATS[k].label, k)).join('')}
      ${extra}
      <button type="button" class="chip" data-act="more" data-key="more" aria-haspopup="dialog">${svg('grid', 16)}More activities</button>
      ${state.authenticated ? `<button type="button" class="chip" data-act="toggle-friends" data-key="f-friends" aria-pressed="${ui.friendsOnly}">${svg('heart', 15)}Friends</button>` : ''}
      <button type="button" class="chip" data-act="toggle-new-here" data-key="f-new-here" aria-pressed="${ui.newHereOnly}">${svg('spark', 15)}New here</button>
    </div>
    <div class="tools">
      <label class="discover-search">
        <span class="sr-only">Search groups</span>
        ${svg('search', 15)}
        <input type="search" id="discover-search" data-key="f-search" placeholder="Search name, place, city, country…" value="${esc(ui.search || '')}">
      </label>
      <label class="select"><span class="sr-only">Country</span><select id="f-country" data-filter="country" data-key="f-country">${countryFilterOptions()}</select></label>
      <label class="select"><span class="sr-only">City</span><select id="f-city" data-filter="city" data-key="f-city">${cityFilterOptions()}</select></label>
      <div class="seg" role="group" aria-label="Show as"><button type="button" data-act="view" data-val="list" data-key="v-list" aria-pressed="${ui.view === 'list'}">${svg('list', 16)}List</button><button type="button" data-act="view" data-val="map" data-key="v-map" aria-pressed="${ui.view === 'map'}">${svg('map', 16)}Map</button></div>
      <button type="button" class="chip filters-toggle" data-act="toggle-filters" aria-expanded="${Boolean(ui.filtersOpen)}">${svg('grid', 15)}Filters${extraFilterCount ? `<span class="nav-count">${extraFilterCount}</span>` : ''}</button>
      <div class="tools-extra" data-open="${Boolean(ui.filtersOpen)}">
        <label class="select"><span class="sr-only">Sort</span><select id="f-sort" data-filter="sort" data-key="f-sort">${opts(state.authenticated ? [['suggested', 'Suggested for you'], ['closest', 'Closest first']] : [['closest', 'Closest first']], state.authenticated ? ui.sort : 'closest')}</select></label>
        <label class="select"><span class="sr-only">Language</span><select id="f-lang" data-filter="lang" data-key="f-lang">${opts([['any', 'Any language'], ...LANGS.map(l => [l, l])], ui.lang)}</select></label>
        <label class="select"><span class="sr-only">Distance</span><select id="f-dist" data-filter="dist" data-key="f-dist">${opts([['any', 'Any distance'], ['1', 'Within 1 km'], ['2', 'Within 2 km'], ['3', 'Within 3 km'], ['10', 'Within 10 km'], ['50', 'Within 50 km']], ui.dist)}</select></label>
      </div>
    </div>
  </div>`;

  const sortSummary = state.authenticated && ui.sort === 'suggested'
    ? 'ranked by your interests & availability'
    : 'closest to ' + esc(state.me?.area || 'Heidelberg');
  const locationTag = ui.city !== 'any'
    ? ` in ${esc(ui.city)}${ui.country !== 'any' ? `, ${esc(ui.country)}` : ''}`
    : (ui.country !== 'any' ? ` in ${esc(ui.country)}` : '');
  const line = `<div class="result-line" aria-live="polite"><span>${list.length} ${list.length === 1 ? 'group' : 'groups'}${ui.cat !== 'all' ? ' for ' + CATS[ui.cat].label.toLowerCase() : ''}${locationTag} · ${sortSummary}</span></div>`;

  const wishKey = ui.cat;
  const wishCount = ui.cat !== 'all' ? (state.wishCounts?.[wishKey] || 0) : 0;
  const myWish = ui.cat !== 'all' && state.wishes?.some(w => w.cat === wishKey && w.area === 'any');
  const wishBtn = ui.cat !== 'all'
    ? `<button type="button" class="btn ${myWish ? 'btn-going' : 'btn-secondary'}" data-act="wish" data-cat="${ui.cat}" data-area="any">${svg('heart', 16)}${myWish ? 'Wished for' : 'Wish for this'}${wishCount > 0 ? ` · ${wishCount}` : ''}</button>`
    : '';

  const hasNarrowFilter = Boolean(ui.search || ui.cat !== 'all' || ui.lang !== 'any' || ui.city !== 'any' || ui.dist !== 'any' || ui.friendsOnly || ui.newHereOnly);
  const emptyHeading = !hasNarrowFilter && ui.country !== 'any'
    ? `No groups in ${esc(ui.country)} yet`
    : 'No groups match yet';
  const allCountriesBtn = ui.country !== 'any'
    ? '<button type="button" class="btn btn-secondary" data-act="all-countries">Show all countries</button>'
    : '';
  const empty = `<div class="panel empty"><h2>${emptyHeading}</h2><p class="muted">Try another search, switch country, or widen the distance. Or start the first group in your city.</p><div class="actions"><button type="button" class="btn btn-secondary" data-act="clear">Clear filters</button>${allCountriesBtn}<a class="btn btn-primary" href="#start-group" data-act="start-with">${svg('plus', 16)}Start a group</a>${wishBtn}</div></div>`;

  let body;
  if (ui.view === 'map') {
    if (!list.some(g => g.id === ui.pin)) ui.pin = list[0] ? list[0].id : null;
    body = `${line}<div class="map-layout">
      <div id="leaflet-map" class="leaflet-container-wrap" style="height:480px;border-radius:var(--r-lg);border:1px solid var(--line);overflow:hidden;"></div>
      <div class="map-list">${list.length ? list.map(g => `<button type="button" class="row-btn" data-act="pin" data-id="${g.id}" data-key="row-${g.id}" aria-pressed="${g.id === ui.pin}" style="--cat:${CATS[g.cat].hue}"><span class="cat-tile">${svg(g.cat, 20)}</span><span class="rb-text"><strong>${esc(g.name)}</strong><span class="muted">${esc(when(g))} · ${esc(formatLocation(g.city || g.area, g.country))} · ${g.distKm.toFixed(1)} km</span></span></button>`).join('') : empty}</div></div>`;
  } else {
    const next = mine[0];
    const nextRsvp = next && state.me ? next.rsvp?.[state.me.id] : null;
    const nextPill = nextRsvp === 'going'
      ? '<span class="pill pill-going">Going</span>'
      : nextRsvp === 'skip'
        ? '<span class="pill pill-skip">Skipping</span>'
        : '<span class="pill pill-open">RSVP</span>';
    const side = next
      ? `<section class="panel next-card" aria-labelledby="next-h">
          <div class="h-row"><h2 id="next-h">Coming up</h2>${nextPill}</div>
          <div class="next-event">
            <p class="next-time">${esc(fmt(nextSession(next), { weekday: 'short', day: 'numeric', month: 'short' }))} · ${next.time}</p>
            <p class="next-title">${esc(next.name)}</p>
            <p class="muted">${esc(formatLocation(next.place, next.area))}</p>
          </div>
          <div class="h-row"><span class="muted">${next.members.length} members</span><a class="btn-link" href="#my-groups">See your week →</a></div>
        </section>`
      : `<section class="panel" aria-labelledby="how-h"><h2 id="how-h">How it works</h2><ol class="steps"><li>Find a small group near you anywhere in the world.</li><li>Join and say hello in the group chat.</li><li>Each week, tap Going or Skip. Skipping keeps your place.</li><li>Add familiar faces as friends and keep showing up.</li></ol></section>`;
    const profileCard = state.authenticated && state.me
      ? `<section class="panel next-card" aria-labelledby="prof-h"><h2 id="prof-h">Your suggestions</h2><p class="muted">Tailored for <strong>${esc(state.me.name)}</strong> in ${esc(formatLocation(state.me.area, state.me.city || 'Heidelberg', state.me.country || 'Germany'))} (${state.me.interests.slice(0, 3).map(esc).join(', ') || 'all interests'}).</p><a class="btn btn-secondary btn-sm" href="#profile">Edit location &amp; interests</a></section>`
      : `<section class="panel next-card" aria-labelledby="join-h"><h2 id="join-h">Join a group</h2><p class="muted">Sign in to get personalised suggestions, join meetups, chat with members, and sync your calendar.</p><div class="form-actions"><button type="button" class="btn btn-primary btn-sm" data-act="signup">Sign up</button><button type="button" class="btn btn-secondary btn-sm" data-act="login">Log in</button></div></section>`;
    body = `<div class="discover"><div>${line}${list.length ? `<div class="results">${list.map(g => cardHTML(g)).join('')}</div>` : empty}</div><aside class="side">${side}${profileCard}</aside></div>`;
  }

  const headLoc = state.me
    ? `${esc(state.me.city || 'Heidelberg')}, ${esc(state.me.country || 'Germany')}`
    : (ui.country !== 'any' ? esc(ui.country) : 'your city');
  return `<div class="page-head"><h1 tabindex="-1">Find your people in ${headLoc}</h1><p class="lead">Small groups that meet every week, so new faces become familiar ones.</p></div>${aiConciergeCard()}${toolbar}${body}`;
}
