import { currencyForCountry } from '../countries.js';
import { CATS, svg } from '../icons.js';
import { AREAS } from '../map.js';
import { ymd } from '../schedule.js';
import {
  LANGS,
  LANG_LEVELS,
  browserTimezone,
  byId,
  countryOptionsHTML,
  currencyOptionsHTML,
  esc,
  state,
  timezoneOptionsHTML,
  ui
} from '../state.js';
import { cardHTML } from './discover.js';

export function startView() {
  const t = new Date();
  t.setDate(t.getDate() + 1);
  const src = ui.spinoffFrom ? byId(ui.spinoffFrom) : null;
  const draft = !src && ui.aiDraft ? ui.aiDraft : null;
  ui.aiDraft = null;
  const cat = src ? src.cat : (draft?.cat || ui.startCat || 'coffee');
  ui.startCat = null;
  const defaultName = src ? `${src.name} (Table 2)` : (draft?.name || '');
  const defaultDesc = src ? src.desc : (draft?.desc || '');
  const defaultTips = src ? src.tips || '' : (draft?.tips || '');
  const defaultIce = src ? src.icebreaker || '' : (draft?.icebreaker || '');
  const defaultPlace = src ? src.place : '';
  const defaultCity = src ? (src.city || state.me.city) : (state.me.city || 'Heidelberg');
  const defaultCountry = src ? (src.country || state.me.country) : (state.me.country || 'Germany');
  const defaultCurrency = src ? (src.currency || currencyForCountry(defaultCountry)) : currencyForCountry(defaultCountry);
  const defaultTz = src ? (src.timezone || browserTimezone()) : browserTimezone();

  return `<div class="page-head"><h1 tabindex="-1">${src ? 'Start a spin-off group' : 'Start a group'}</h1><p class="lead">${src ? `Starting a second table for ${esc(src.name)} — waitlisted peers will be invited.` : "Pick something you'd enjoy every week. Keep it small so names stick."}</p></div>
  <div class="form-layout">
    <form id="start-form" novalidate>
      <input type="hidden" id="s-spinoff" name="spinoffFrom" value="${esc(src?.id || '')}">
      <fieldset><legend>What you'll do</legend>
        <div class="field"><label for="s-name">Group name</label><input type="text" id="s-name" name="name" maxlength="60" value="${esc(defaultName)}" placeholder="Friday coffee and a walk" required></div>
        <div class="field"><label for="s-cat">Activity</label><select class="input" id="s-cat" name="cat">${Object.entries(CATS).map(([k, c]) => `<option value="${k}"${k === cat ? ' selected' : ''}>${c.label}</option>`).join('')}</select></div>
        <div class="field"><label for="s-desc">A line about it <span class="hint">(optional)</span></label><textarea id="s-desc" name="desc" maxlength="200" placeholder="What will you do together? Help a newcomer picture it.">${esc(defaultDesc)}</textarea></div>
        <div class="field"><label for="s-tips">Good to know before your first time <span class="hint">(optional)</span></label><input type="text" id="s-tips" name="tips" maxlength="200" value="${esc(defaultTips)}" placeholder="e.g. No special gear needed; slow conversational pace"></div>
        <div class="field"><label for="s-ice">Weekly icebreaker question <span class="hint">(optional)</span></label><input type="text" id="s-ice" name="icebreaker" maxlength="140" value="${esc(defaultIce)}" placeholder="e.g. What local spot surprised you most?"></div>
      </fieldset>
      <fieldset><legend>When</legend>
        <div class="row2"><div class="field"><label for="s-date">First meetup</label><input type="date" id="s-date" name="date" min="${ymd(new Date())}" value="${ymd(t)}" required></div><div class="field"><label for="s-time">Start time</label><input type="time" id="s-time" name="time" value="18:00" required></div></div>
        <div class="row2"><div class="field"><label for="s-dur">How long</label><select class="input" id="s-dur" name="duration">${[30, 45, 60, 90, 120].map(m => `<option value="${m}"${m === 60 ? ' selected' : ''}>${m} minutes</option>`).join('')}</select></div>
        <div class="field"><label for="s-tz">Timezone</label><select class="input" id="s-tz" name="timezone">${timezoneOptionsHTML(defaultTz)}</select></div></div>
        <div class="field"><label class="check-row" for="s-weekly"><input type="checkbox" id="s-weekly" name="weekly" checked>Repeat every week at the same time</label></div>
      </fieldset>
      <fieldset><legend>Where</legend>
        <div class="row2">
          <div class="field"><label for="s-country">Country</label><select class="input" id="s-country" name="country">${countryOptionsHTML(defaultCountry)}</select></div>
          <div class="field"><label for="s-city">City</label><input type="text" id="s-city" name="city" maxlength="60" value="${esc(defaultCity)}"></div>
        </div>
        <div class="field"><label for="s-place">Meeting place name</label><input type="text" id="s-place" name="place" maxlength="60" value="${esc(defaultPlace)}" placeholder="Café Central" required autocomplete="off"></div>
        <div class="loc-search-row"><input type="text" id="s-loc-search" class="input" placeholder="Search address or venue anywhere in the world…" autocomplete="off"><button type="button" id="s-loc-btn" class="btn btn-secondary">Search</button><button type="button" id="s-loc-geo" class="btn btn-secondary" title="Use my current location">${svg('locate', 16)}Near me</button></div>
        <ul id="s-loc-results" class="loc-results" hidden></ul>
        <div id="s-loc-map" style="height:240px;border-radius:var(--r-md);border:1px solid var(--line);overflow:hidden;margin:8px 0 4px;"></div>
        <p class="hint">Pick any country, search an address, use your current location, or click the map to pin the exact spot.</p>
        <input type="hidden" id="s-lat" name="lat" value="${src?.lat || ''}">
        <input type="hidden" id="s-lng" name="lng" value="${src?.lng || ''}">
        <div class="field"><label for="s-spot">How will people find you? <span class="hint">(optional)</span></label><input type="text" id="s-spot" name="spot" maxlength="90" placeholder="At the wooden table by the entrance"><span class="hint">Members see this after they join.</span></div>
      </fieldset>
      <fieldset><legend>Who it's for</legend>
        <div class="row2">
          <div class="field"><span class="label" id="lang-l">Languages spoken</span><div class="toggles" role="group" aria-labelledby="lang-l">${LANGS.map(l => `<label class="toggle"><input type="checkbox" name="lang" value="${l}"${(src ? src.lang.includes(l) : l === 'English') ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div></div>
          <div class="field"><label for="s-lang-lvl">Language comfort level</label><select class="input" id="s-lang-lvl" name="langLevel">${Object.entries(LANG_LEVELS).map(([k, v]) => `<option value="${k}"${(src?.langLevel || 'all') === k ? ' selected' : ''}>${v}</option>`).join('')}</select></div>
        </div>
        <div class="row2"><div class="field"><span class="label" id="cost-l">Cost</span><div class="toggles" role="radiogroup" aria-labelledby="cost-l"><label class="toggle"><input type="radio" name="cost" value="free" checked><span>Free</span></label><label class="toggle"><input type="radio" name="cost" value="paid"><span>Small cost</span></label></div></div>
        <div class="field" id="amount-wrap" hidden><label for="s-amount">Amount per meetup</label><div class="amount-row"><select class="input" id="s-currency" name="currency" aria-label="Currency">${currencyOptionsHTML(defaultCurrency)}</select><input type="number" id="s-amount" name="amount" min="1" max="100000" step="1" value="5"></div></div></div>
        <div class="field"><label for="s-size">Group size, including you</label><select class="input" id="s-size" name="size">${[3, 4, 5, 6, 7, 8].map(n => `<option value="${n}"${n === 6 ? ' selected' : ''}>${n} people</option>`).join('')}</select><span class="hint">Enough for a conversation, small enough to remember names.</span></div>
        <div class="field"><label class="check-row" for="s-friends-only"><input type="checkbox" id="s-friends-only" name="friendsOnly">Friends-only (only visible to people you've connected with)</label></div>
      </fieldset>
      <div class="form-actions"><button class="btn btn-primary" type="submit">${svg('plus', 16)}Start group</button><a class="btn btn-secondary" href="#discover">Cancel</a></div>
    </form>
    <div class="preview-col"><span class="label">Preview</span><div id="preview"></div><p class="hint">This is how your group shows up in Discover.</p></div>
  </div>`;
}

export function formGroup() {
  const f = document.getElementById('start-form');
  if (!f) return null;
  const fd = new FormData(f);
  const paid = fd.get('cost') === 'paid';
  const date = fd.get('date') || ymd(new Date());
  const langsPicked = fd.getAll('lang');
  const lat = ui.startLat || Number(fd.get('lat')) || null;
  const lng = ui.startLng || Number(fd.get('lng')) || null;
  const city = String(fd.get('city') || '').trim() || state.me?.city || 'Heidelberg';
  const country = String(fd.get('country') || '').trim() || state.me?.country || 'Germany';
  let area = city === (state.me?.city || 'Heidelberg') ? (state.me?.area || 'Altstadt') : city;
  if (lat && lng) {
    let best = Infinity;
    for (const [name, [aLat, aLng]] of Object.entries(AREAS)) {
      const d = (lat - aLat) ** 2 + (lng - aLng) ** 2;
      if (d < best) { best = d; if (d < 0.01) area = name; }
    }
  }
  return {
    id: 'preview',
    name: String(fd.get('name') || '').trim() || 'Your new weekly group',
    cat: fd.get('cat'),
    desc: String(fd.get('desc') || '').trim() || 'A small group, a shared interest and a reason to meet again.',
    tips: String(fd.get('tips') || '').trim(),
    icebreaker: String(fd.get('icebreaker') || '').trim(),
    date,
    time: fd.get('time') || '18:00',
    duration: Number(fd.get('duration')),
    timezone: String(fd.get('timezone') || '').trim() || browserTimezone(),
    weekly: fd.get('weekly') === 'on',
    place: String(fd.get('place') || '').trim() || 'Your meeting place',
    city,
    country,
    area,
    lat,
    lng,
    spot: String(fd.get('spot') || '').trim() || "I'll wave when you arrive",
    lang: langsPicked.length ? langsPicked : ['English'],
    langLevel: fd.get('langLevel') || 'all',
    currency: String(fd.get('currency') || '').trim() || currencyForCountry(country),
    cost: paid ? Math.max(1, Math.min(100000, Number(fd.get('amount')) || 5)) : 0,
    size: Number(fd.get('size')),
    friendsOnly: fd.get('friendsOnly') === 'on',
    spinoffFrom: String(fd.get('spinoffFrom') || '').trim() || null,
    host: state.me.id,
    members: [state.me.id],
    rsvp: { [state.me.id]: 'going' },
    distKm: 0.4,
    matchedInterestCount: 0,
    chat: []
  };
}

export function updatePreview() {
  const p = document.getElementById('preview');
  const g = formGroup();
  if (p && g) p.innerHTML = cardHTML(g, true);
}

export function formEditGroup(g) {
  const f = document.getElementById('edit-form');
  if (!f || !g) return null;
  const fd = new FormData(f);
  const paid = fd.get('cost') === 'paid';
  const langsPicked = fd.getAll('lang');
  const lat = ui.editLat || g.lat;
  const lng = ui.editLng || g.lng;
  const city = String(fd.get('city') || '').trim() || g.city || 'Heidelberg';
  const country = String(fd.get('country') || '').trim() || g.country || 'Germany';
  let area = city === (g.city || 'Heidelberg') ? g.area : city;
  if (lat && lng) {
    let bestD = Infinity;
    for (const [name, [aLat, aLng]] of Object.entries(AREAS)) {
      const d = (lat - aLat) ** 2 + (lng - aLng) ** 2;
      if (d < bestD) { bestD = d; if (d < 0.01) area = name; }
    }
  }
  return {
    id: 'preview',
    name: String(fd.get('name') || '').trim() || g.name,
    cat: g.cat,
    desc: String(fd.get('desc') || '').trim() || g.desc,
    date: fd.get('date') || g.date,
    time: fd.get('time') || g.time,
    duration: Number(fd.get('duration')) || g.duration,
    timezone: String(fd.get('timezone') || '').trim() || g.timezone || 'Europe/Berlin',
    weekly: fd.get('weekly') === 'on',
    place: String(fd.get('place') || '').trim() || g.place,
    city,
    country,
    area,
    lat,
    lng,
    spot: String(fd.get('spot') || '').trim() || g.spot,
    lang: langsPicked.length ? langsPicked : g.lang,
    currency: String(fd.get('currency') || '').trim() || g.currency || currencyForCountry(country),
    cost: paid ? Math.max(1, Math.min(100000, Number(fd.get('amount')) || 5)) : 0,
    size: Number(fd.get('size')) || g.size,
    friendsOnly: fd.get('friendsOnly') === 'on',
    host: state.me.id,
    members: g.members,
    rsvp: g.rsvp,
    distKm: g.distKm,
    matchedInterestCount: g.matchedInterestCount,
    chat: g.chat
  };
}

export function updateEditPreview(group) {
  const p = document.getElementById('e-preview');
  if (!group) return;
  const g = formEditGroup(group);
  if (p && g) p.innerHTML = cardHTML(g, true);
}

export function editGroupView(g) {
  return `<a class="back" href="#group-${g.id}">${svg('back', 18)}Back to group</a>
  <div class="page-head"><h1 tabindex="-1">Edit group</h1><p class="lead">Changes are visible to all members immediately.</p></div>
  <div class="form-layout">
    <form id="edit-form" data-id="${g.id}" novalidate>
      <fieldset><legend>What you'll do</legend>
        <div class="field"><label for="e-name">Group name</label><input type="text" id="e-name" name="name" maxlength="60" value="${esc(g.name)}" required></div>
        <div class="field"><label for="e-desc">A line about it <span class="hint">(optional)</span></label><textarea id="e-desc" name="desc" maxlength="200">${esc(g.desc)}</textarea></div>
      </fieldset>
      <fieldset><legend>When</legend>
        <div class="row2">
          <div class="field"><label for="e-date">Next meetup date</label><input type="date" id="e-date" name="date" min="${ymd(new Date())}" value="${g.date}" required></div>
          <div class="field"><label for="e-time">Start time</label><input type="time" id="e-time" name="time" value="${g.time}" required></div>
        </div>
        <div class="row2">
          <div class="field"><label for="e-dur">Duration</label><select class="input" id="e-dur" name="duration">${[30, 45, 60, 90, 120].map(m => `<option value="${m}"${m === g.duration ? ' selected' : ''}>${m} minutes</option>`).join('')}</select></div>
          <div class="field"><label for="e-tz">Timezone</label><select class="input" id="e-tz" name="timezone">${timezoneOptionsHTML(g.timezone || 'Europe/Berlin')}</select></div>
        </div>
        <div class="field"><label class="check-row" for="e-weekly"><input type="checkbox" id="e-weekly" name="weekly"${g.weekly ? ' checked' : ''}>Repeat every week at the same time</label></div>
      </fieldset>
      <fieldset><legend>Where</legend>
        <div class="row2">
          <div class="field"><label for="e-country">Country</label><select class="input" id="e-country" name="country">${countryOptionsHTML(g.country || 'Germany')}</select></div>
          <div class="field"><label for="e-city">City</label><input type="text" id="e-city" name="city" maxlength="60" value="${esc(g.city || 'Heidelberg')}"></div>
        </div>
        <div class="field"><label for="e-place">Meeting place name</label><input type="text" id="e-place" name="place" maxlength="60" value="${esc(g.place)}" required autocomplete="off"></div>
        <div class="loc-search-row"><input type="text" id="e-loc-search" class="input" placeholder="Search for the address or place anywhere…" autocomplete="off"><button type="button" id="e-loc-btn" class="btn btn-secondary">Search</button></div>
        <ul id="e-loc-results" class="loc-results" hidden></ul>
        <div id="e-loc-map" style="height:240px;border-radius:var(--r-md);border:1px solid var(--line);overflow:hidden;margin:8px 0 4px;"></div>
        <input type="hidden" id="e-lat" name="lat" value="${g.lat}"><input type="hidden" id="e-lng" name="lng" value="${g.lng}">
        <div class="field"><label for="e-spot">How will people find you? <span class="hint">(optional)</span></label><input type="text" id="e-spot" name="spot" maxlength="90" value="${esc(g.spot)}"><span class="hint">Members see this after they join.</span></div>
      </fieldset>
      <fieldset><legend>Who it's for</legend>
        <div class="field"><span class="label" id="e-lang-l">Languages spoken</span><div class="toggles" role="group" aria-labelledby="e-lang-l">${LANGS.map(l => `<label class="toggle"><input type="checkbox" name="lang" value="${l}"${g.lang.includes(l) ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div></div>
        <div class="row2">
          <div class="field"><span class="label" id="e-cost-l">Cost</span><div class="toggles" role="radiogroup" aria-labelledby="e-cost-l"><label class="toggle"><input type="radio" name="cost" value="free"${g.cost === 0 ? ' checked' : ''}><span>Free</span></label><label class="toggle"><input type="radio" name="cost" value="paid"${g.cost > 0 ? ' checked' : ''}><span>Small cost</span></label></div></div>
          <div class="field" id="e-amount-wrap"${g.cost === 0 ? ' hidden' : ''}><label for="e-amount">Amount per meetup</label><div class="amount-row"><select class="input" id="e-currency" name="currency" aria-label="Currency">${currencyOptionsHTML(g.currency || currencyForCountry(g.country || 'Germany'))}</select><input type="number" id="e-amount" name="amount" min="1" max="100000" step="1" value="${g.cost > 0 ? g.cost : 5}"></div></div>
        </div>
        <div class="field"><label for="e-size">Group size</label><select class="input" id="e-size" name="size">${[3, 4, 5, 6, 7, 8, 10, 12].map(n => `<option value="${n}"${n === g.size ? ' selected' : ''}>${n} people</option>`).join('')}</select><span class="hint">Can't go below current member count (${g.members.length}).</span></div>
        <div class="field"><label class="check-row" for="e-friends-only"><input type="checkbox" id="e-friends-only" name="friendsOnly"${g.friendsOnly ? ' checked' : ''}>Friends-only</label></div>
      </fieldset>
      <div class="form-actions"><button class="btn btn-primary" type="submit">${svg('check', 16)}Save changes</button><a class="btn btn-secondary" href="#group-${g.id}">Cancel</a></div>
    </form>
    <div class="preview-col"><span class="label">Preview</span><div id="e-preview"></div><p class="hint">How your group appears in Discover.</p></div>
  </div>`;
}
