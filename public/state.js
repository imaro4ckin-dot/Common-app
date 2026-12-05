import { COUNTRIES, CURRENCIES, TIMEZONES, formatMoney } from './countries.js';
import { nextSessionDate, pad, ymd } from './schedule.js';

export const FAV = ['running', 'games', 'creative', 'cooking'];
export const LANGS = [
  'English', 'German', 'Spanish', 'French', 'Portuguese', 'Italian',
  'Dutch', 'Polish', 'Turkish', 'Arabic', 'Japanese', 'Korean', 'Mandarin', 'Hindi'
];
export const LANG_LEVELS = {
  all: 'All levels welcome',
  beginner: 'Beginner-friendly (A2+)',
  conversational: 'Conversational (B1+)',
  fluent: 'Fluent / Native'
};
export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const AV_HUES = ['#2F80ED', '#E8590C', '#0CA678', '#D6336C', '#F08C00', '#1098AD', '#2B8A3E', '#9C6B3F'];

export const state = {
  authenticated: false,
  allowDemoReset: false,
  auth: { configured: false },
  ai: { configured: false },
  me: null,
  people: {},
  friends: [],
  blocked: [],
  groups: [],
  dms: {},
  wishes: [],
  wishCounts: {},
  notifications: []
};

export const ui = {
  cat: 'all',
  lang: 'any',
  country: 'any',
  countryPicked: false,
  city: 'any',
  dist: 'any',
  search: '',
  sort: 'suggested',
  friendsOnly: false,
  newHereOnly: false,
  filtersOpen: false,
  view: 'list',
  pin: null,
  leave: false,
  plan: false,
  editHostNotes: false,
  deleteConfirm: false,
  deleteAccountConfirm: false,
  kickConfirm: null,
  editingMsgId: null,
  activeDmUid: null,
  pendingInvite: null,
  toChat: false,
  startCat: null,
  spinoffFrom: null,
  sheetQuery: '',
  startLat: null,
  startLng: null,
  editLat: null,
  editLng: null,
  profileLat: null,
  profileLng: null,
  profileCoordsKey: '',
  onboarding: null,
  aiQuery: '',
  aiLoading: false,
  aiResult: null,
  aiError: '',
  aiDraft: null
};

export function mergeState(res) {
  Object.assign(state, {
    authenticated: Boolean(res.authenticated && res.me),
    allowDemoReset: Boolean(res.allowDemoReset),
    auth: res.auth || { configured: false },
    ai: res.ai || { configured: false },
    me: res.me || null,
    people: res.people || {},
    friends: res.friends || [],
    blocked: res.blocked || [],
    groups: res.groups || [],
    dms: res.dms || {},
    wishes: res.wishes || [],
    wishCounts: res.wishCounts || {},
    notifications: res.notifications || []
  });
}

/* Shared helpers */
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const fmt = (d, o) => d.toLocaleDateString('en-GB', o);
export const nextSession = g => nextSessionDate(g);
export const weekdayOf = g => fmt(new Date(`${g.date}T12:00:00`), { weekday: 'long' });
export const when = g => (g.weekly ? `Every ${weekdayOf(g)}` : fmt(new Date(`${g.date}T12:00:00`), { weekday: 'short', day: 'numeric', month: 'short' })) + ` · ${g.time}`;
export const byId = id => state.groups.find(g => g.id === id);
export const person = id => state.people[id] || state.me;
export const isMember = g => Boolean(state.me && g.members.includes(state.me.id));
export const isHostOrCoHost = g => Boolean(state.me && (g.host === state.me.id || g.coHost === state.me.id));
export const isFriend = id => state.friends.includes(id);
export const isBlocked = id => state.blocked.includes(id);
export const langs = g => (g.lang.length > 1 ? g.lang.slice(0, -1).join(', ') + ' & ' + g.lang[g.lang.length - 1] : g.lang[0] || 'English');
export const cost = g => (g.cost ? `${formatMoney(g.cost, g.currency || 'EUR')} per meetup` : 'Free');
export const newCount = g => g.members.filter(id => id !== state.me?.id && person(id)?.newHere).length;
export const friendCount = g => g.members.filter(id => isFriend(id)).length;
export const countRsvp = (g, v) => Object.entries(g.rsvp || {}).filter(([id, r]) => r === v && g.members.includes(id)).length;
export const joinedGroups = () => state.groups.filter(isMember).sort((a, b) => nextSession(a) - nextSession(b));
export const isPaused = g => g.pausedUntil && new Date(g.pausedUntil) > new Date();
export const isOnWaitlist = g => Array.isArray(g.waitlist) && g.waitlist.includes(state.me?.id);
export const getMemberMeta = (g, uid) => (g.membersMeta || []).find(m => m.userId === uid) || { weeksIn: 0, attendedCount: 0, inactive: false, mutualFriends: 0 };

export function relTime(ts) {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return 'Yesterday';
  if (diffDay < 7) return `${diffDay}d ago`;
  return fmt(new Date(ts), { day: 'numeric', month: 'short' });
}

export function formatLocation(...parts) {
  const out = [];
  for (const raw of parts) {
    const p = String(raw || '').trim();
    if (!p) continue;
    if (out.some(prev => prev.toLowerCase() === p.toLowerCase())) continue;
    out.push(p);
  }
  return out.join(', ');
}

export function profileLocationKey(country, city, area) {
  const c = String(country || '').trim().toLowerCase();
  const ci = String(city || '').trim().toLowerCase();
  const a = String(area || '').trim().toLowerCase();
  return `${c}|${ci}|${a === ci ? '' : a}`;
}

export function countryOptionsHTML(selected = 'Germany') {
  const cur = String(selected || 'Germany').trim();
  const hasCur = COUNTRIES.some(c => c.name === cur);
  const items = hasCur ? COUNTRIES : [{ code: '', name: cur }, ...COUNTRIES];
  return items.map(c => `<option value="${esc(c.name)}"${c.name === cur ? ' selected' : ''}>${esc(c.name)}</option>`).join('');
}

export function currencyOptionsHTML(selected = 'EUR') {
  const cur = String(selected || 'EUR').toUpperCase();
  return CURRENCIES.map(c => `<option value="${c.code}"${c.code === cur ? ' selected' : ''}>${esc(c.label)}</option>`).join('');
}

export function browserTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Berlin';
  } catch {
    return 'Europe/Berlin';
  }
}

export function timezoneOptionsHTML(selected = 'Europe/Berlin') {
  const cur = String(selected || 'Europe/Berlin').trim();
  const list = TIMEZONES.includes(cur) ? TIMEZONES : [cur, ...TIMEZONES];
  return list.map(tz => `<option value="${esc(tz)}"${tz === cur ? ' selected' : ''}>${esc(tz.replace(/_/g, ' '))}</option>`).join('');
}

export function getUnreadDmsFrom(uid) {
  return state.dms?.[uid]?.unread || 0;
}

export function getTotalUnreadDms() {
  if (!state.authenticated || !state.me) return 0;
  return Object.values(state.dms || {}).reduce((sum, t) => sum + (t.unread || 0), 0);
}

/* Unread chat tracking (UI read cursor only, per authenticated user) */
function readCursorKey() {
  return state.me ? `common-read-${state.me.id}` : null;
}

function loadReadCursors() {
  const k = readCursorKey();
  if (!k) return {};
  try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch { return {}; }
}

function saveReadCursors(map) {
  const k = readCursorKey();
  if (!k) return;
  try { localStorage.setItem(k, JSON.stringify(map)); } catch {}
}

export function markGroupRead(g) {
  if (!g || !state.me || !Array.isArray(g.chat) || !g.chat.length) return;
  const maxId = g.chat[g.chat.length - 1].id || 0;
  const cursors = loadReadCursors();
  if ((cursors[g.id] || 0) < maxId) {
    cursors[g.id] = maxId;
    saveReadCursors(cursors);
  }
}

export function getUnreadCount(g) {
  if (!g || !state.me || !isMember(g) || !Array.isArray(g.chat)) return 0;
  const lastSeen = loadReadCursors()[g.id] || 0;
  return g.chat.filter(m => !m.sys && m.from !== state.me.id && (m.id || 0) > lastSeen).length;
}

export function getTotalUnread() {
  if (!state.authenticated || !state.me) return 0;
  return joinedGroups().reduce((sum, g) => sum + getUnreadCount(g), 0);
}

export function avatar(id, cls = '') {
  const p = person(id);
  if (!p) return '';
  if (p.avatarUrl) {
    return `<img class="av av-img ${cls}" src="${esc(p.avatarUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer">`;
  }
  if (state.me && id === state.me.id) return `<span class="av me ${cls}" aria-hidden="true">You</span>`;
  const hue = AV_HUES[[...id].reduce((a, c) => a + c.charCodeAt(0), 0) % AV_HUES.length];
  return `<span class="av ${cls}" style="--av:${hue}" aria-hidden="true">${esc(p.name[0])}</span>`;
}

export function dateBlock(d) {
  return `<span class="date-block" aria-hidden="true"><span>${fmt(d, { weekday: 'short' })}</span><strong>${d.getDate()}</strong><span>${fmt(d, { month: 'short' })}</span></span>`;
}

export function calLinks(g) {
  const s = nextSession(g);
  const e = new Date(s.getTime() + g.duration * 60000);
  const f = d => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
  const iso = d => `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:00`;
  const loc = formatLocation(g.place, g.area, g.city || 'Heidelberg', g.country);
  const details = `${g.desc}\nMeeting spot: ${g.spot}`;
  const gp = new URLSearchParams({ action: 'TEMPLATE', text: g.name, dates: `${f(s)}/${f(e)}`, ctz: g.timezone || 'Europe/Berlin', details, location: loc });
  if (g.weekly) gp.set('recur', 'RRULE:FREQ=WEEKLY');
  const op = new URLSearchParams({ subject: g.name, startdt: iso(s), enddt: iso(e), location: loc, body: details });
  return {
    ics: state.me?.calendarToken
      ? `/api/groups/${encodeURIComponent(g.id)}/calendar.ics?token=${encodeURIComponent(state.me.calendarToken)}`
      : `/api/groups/${encodeURIComponent(g.id)}/calendar.ics`,
    google: 'https://calendar.google.com/calendar/render?' + gp,
    outlook: 'https://outlook.live.com/calendar/0/deeplink/compose?' + op
  };
}

export function personalCalUrls() {
  const token = state.me?.calendarToken ? encodeURIComponent(state.me.calendarToken) : '';
  const httpPath = token ? `/api/calendar/${token}.ics` : '';
  const fullHttp = httpPath ? `${location.origin}${httpPath}` : '';
  const webcalUrl = fullHttp ? fullHttp.replace(/^https?:/, 'webcal:') : '';
  return { httpPath, fullHttp, webcalUrl };
}
