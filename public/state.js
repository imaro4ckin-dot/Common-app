import { nextSessionDate, pad, ymd } from './schedule.js';

export const FAV = ['running', 'games', 'creative', 'cooking'];
export const LANGS = ['English', 'German', 'Spanish', 'French', 'Turkish', 'Arabic'];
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
  me: null,
  people: {},
  friends: [],
  groups: [],
  wishes: [],
  wishCounts: {},
  notifications: []
};

export const ui = {
  cat: 'all',
  lang: 'any',
  dist: 'any',
  sort: 'suggested',
  friendsOnly: false,
  newHereOnly: false,
  view: 'list',
  pin: null,
  leave: false,
  plan: false,
  editHostNotes: false,
  deleteConfirm: false,
  kickConfirm: null,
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
  onboarding: null
};

export function mergeState(res) {
  Object.assign(state, {
    authenticated: Boolean(res.authenticated && res.me),
    allowDemoReset: Boolean(res.allowDemoReset),
    auth: res.auth || { configured: false },
    me: res.me || null,
    people: res.people || {},
    friends: res.friends || [],
    groups: res.groups || [],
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
export const langs = g => (g.lang.length > 1 ? g.lang.slice(0, -1).join(', ') + ' & ' + g.lang[g.lang.length - 1] : g.lang[0] || 'English');
export const cost = g => (g.cost ? `€${g.cost} per meetup` : 'Free');
export const newCount = g => g.members.filter(id => id !== state.me?.id && person(id)?.newHere).length;
export const friendCount = g => g.members.filter(id => isFriend(id)).length;
export const countRsvp = (g, v) => Object.entries(g.rsvp || {}).filter(([id, r]) => r === v && g.members.includes(id)).length;
export const joinedGroups = () => state.groups.filter(isMember).sort((a, b) => nextSession(a) - nextSession(b));
export const isPaused = g => g.pausedUntil && new Date(g.pausedUntil) > new Date();
export const isOnWaitlist = g => Array.isArray(g.waitlist) && g.waitlist.includes(state.me?.id);
export const getMemberMeta = (g, uid) => (g.membersMeta || []).find(m => m.userId === uid) || { weeksIn: 0, attendedCount: 0, inactive: false, mutualFriends: 0 };

export function avatar(id, cls = '') {
  const p = person(id);
  if (!p) return '';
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
  const loc = `${g.place}, ${g.area}, ${g.city || 'Heidelberg'}`;
  const details = `${g.desc}\nMeeting spot: ${g.spot}`;
  const gp = new URLSearchParams({ action: 'TEMPLATE', text: g.name, dates: `${f(s)}/${f(e)}`, ctz: 'Europe/Berlin', details, location: loc });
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
