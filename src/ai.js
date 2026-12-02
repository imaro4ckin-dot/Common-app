import { CATS } from './data.js';

const DEFAULT_MODEL = 'llama-3.3-70b-versatile';
const DEFAULT_API_URL = 'https://api.groq.com/openai/v1/chat/completions';
const PLACEHOLDER_KEYS = new Set(['your-groq-api-key', 'YOUR_GROQ_API_KEY', 'gsk_your_key']);

const CAT_KEYWORDS = {
  running: ['run', 'running', 'jog', 'jogging', '5k', '10k', 'marathon', 'trail'],
  games: ['game', 'games', 'board', 'boardgame', 'catan', 'cards', 'tabletop', 'quiz'],
  coffee: ['coffee', 'cafe', 'café', 'espresso', 'chat', 'tea', 'breakfast', 'brunch'],
  creative: ['art', 'draw', 'drawing', 'sketch', 'sketching', 'paint', 'craft', 'creative', 'design'],
  coworking: ['cowork', 'coworking', 'work', 'study', 'laptop', 'remote', 'focus', 'coding'],
  cooking: ['cook', 'cooking', 'bake', 'baking', 'food', 'dinner', 'potluck', 'kitchen', 'meal'],
  hiking: ['hike', 'hiking', 'walk', 'walking', 'trail', 'nature', 'mountain', 'outdoors'],
  photography: ['photo', 'photography', 'camera', 'walk', 'sunset', 'dusk', 'pictures'],
  language: ['language', 'german', 'spanish', 'french', 'english', 'japanese', 'speak', 'practice', 'tandem'],
  climbing: ['climb', 'climbing', 'boulder', 'bouldering'],
  music: ['music', 'jam', 'guitar', 'sing', 'singing', 'band', 'jazz', 'concert'],
  volunteering: ['volunteer', 'volunteering', 'charity', 'cleanup', 'community', 'help']
};

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'any', 'are', 'at', 'be', 'for', 'from', 'group', 'groups',
  'i', 'in', 'is', 'looking', 'me', 'meetup', 'meetups', 'near', 'or', 'some',
  'something', 'that', 'the', 'this', 'to', 'want', 'what', 'with'
]);

function normalizeText(raw, maxLen = 240) {
  return String(raw || '').trim().slice(0, maxLen);
}

function cleanKey(raw) {
  const key = String(raw || '').trim();
  if (!key || PLACEHOLDER_KEYS.has(key)) return '';
  return key;
}

function getDayOfWeek(dateStr) {
  if (!dateStr) return null;
  const d = new Date(`${dateStr}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d.getUTCDay();
}

function parseHour(timeStr) {
  const m = /^(\d{1,2}):/.exec(String(timeStr || ''));
  return m ? Number(m[1]) : null;
}

function detectIntent(query) {
  const lower = query.toLowerCase();
  const rawTokens = lower.match(/[a-z0-9\u00c0-\u024f\u0400-\u04ff]+/gi) || [];
  const keywords = rawTokens.filter(w => w.length >= 3 && !STOP_WORDS.has(w));

  const cats = new Set();
  for (const [cat, words] of Object.entries(CAT_KEYWORDS)) {
    if (words.some(w => lower.includes(w))) cats.add(cat);
  }

  const inPlaceMatch = /\bin\s+([a-z0-9\u00c0-\u024f\u0400-\u04ff-]{3,})(?:\s|$|,|\.)/i.exec(query);
  const requestedPlace = inPlaceMatch ? inPlaceMatch[1].trim() : '';

  return {
    lower,
    keywords,
    cats,
    requestedPlace,
    freeOnly: /\bfree\b|\bno cost\b|\bcheap\b/i.test(lower),
    weekend: /\bweekend\b|\bsaturday\b|\bsunday\b/i.test(lower),
    weekday: /\bweekday\b|\bweeknight\b|\bafter work\b|\bmonday\b|\btuesday\b|\bwednesday\b|\bthursday\b|\bfriday\b/i.test(lower),
    morning: /\bmorning\b|\bearly\b|\bbreakfast\b/i.test(lower),
    evening: /\bevening\b|\bnight\b|\bafter work\b|\bdusk\b/i.test(lower),
    beginnerChill: /\bchill\b|\brelaxed\b|\bbeginner\b|\bfriendly\b|\bslow\b|\bnewcomer\b|\bnew\b/i.test(lower)
  };
}

function buildDraftSuggestion(query, intent, { me, country, city }) {
  const firstCat = [...intent.cats][0] || 'coffee';
  const catLabel = CATS[firstCat]?.label || 'Social';
  const place = intent.requestedPlace || city || me?.city || country || me?.country || '';
  const cleanTitlePlace = place ? ` in ${place}` : '';
  const nameBase = `${catLabel} Crew${cleanTitlePlace}`.slice(0, 60);
  const topicNote = normalizeText(query, 90);
  return {
    name: nameBase,
    cat: CATS[firstCat] ? firstCat : 'coffee',
    desc: `Weekly small-group ${catLabel.toLowerCase()} meetup sparked by "${topicNote}". Relaxed pace for newcomers.`.slice(0, 200),
    tips: 'Open to beginners — come as you are, no special gear required.',
    icebreaker: 'What brought you to the city and what have you enjoyed discovering so far?'
  };
}

function buildMatchReason(g, matchedCats, matchedWords, intent, me) {
  const parts = [];
  if (matchedCats.length > 0) {
    parts.push(`Matches your ${CATS[g.cat]?.label.toLowerCase() || g.cat} search`);
  } else if (matchedWords.length > 0) {
    parts.push(`Matches "${matchedWords.slice(0, 2).join(', ')}"`);
  }
  if (intent.freeOnly && Number(g.cost) === 0) parts.push('is free');
  if (me?.interests?.includes(CATS[g.cat]?.label)) parts.push('fits your profile interests');
  if (g.city) parts.push(`meets in ${g.city}`);
  if (parts.length === 0) parts.push(`Small ${g.membersCount || g.members?.length || 0}/${g.size} group nearby`);
  const sentence = parts.join(', ');
  return (sentence.charAt(0).toUpperCase() + sentence.slice(1) + '.').slice(0, 180);
}

/**
 * Deterministic fallback concierge used when GROQ_API_KEY is unset or unavailable.
 */
export function fallbackRecommend({ query, groups = [], me = null, country = '', city = '' } = {}) {
  const cleanQuery = normalizeText(query, 240);
  const intent = detectIntent(cleanQuery);

  let pool = Array.isArray(groups) ? groups : [];
  if (country) {
    pool = pool.filter(g => (g.country || 'Germany').toLowerCase() === country.toLowerCase());
  }
  if (city) {
    pool = pool.filter(g => (g.city || 'Heidelberg').toLowerCase() === city.toLowerCase());
  }

  if (intent.requestedPlace) {
    const reqLower = intent.requestedPlace.toLowerCase();
    const isPlaceModifier = !STOP_WORDS.has(reqLower) && !Object.values(CAT_KEYWORDS).flat().includes(reqLower);
    if (isPlaceModifier) {
      const placeMatches = pool.filter(g => {
        const geoHay = `${g.city || ''} ${g.country || ''} ${g.area || ''} ${g.place || ''}`.toLowerCase();
        return geoHay.includes(reqLower);
      });
      if (placeMatches.length > 0) {
        pool = placeMatches;
      } else {
        const draft = buildDraftSuggestion(cleanQuery, intent, { me, country, city });
        return {
          provider: 'local',
          model: 'smart-match',
          reply: `No active groups match "${cleanQuery}" yet. You can start the first one in seconds.`,
          recommendations: [],
          suggestedGroup: draft
        };
      }
    }
  }

  const scored = [];
  for (const g of pool) {
    const hay = `${g.name} ${g.cat} ${CATS[g.cat]?.label || ''} ${g.place} ${g.area} ${g.city || ''} ${g.country || ''} ${g.desc || ''} ${g.tips || ''} ${(g.lang || []).join(' ')}`.toLowerCase();
    const matchedCats = intent.cats.has(g.cat) ? [g.cat] : [];
    const matchedWords = intent.keywords.filter(w => hay.includes(w));

    const hasSemanticSignal = matchedCats.length > 0 || matchedWords.length > 0 || (intent.freeOnly && Number(g.cost) === 0);
    if (!hasSemanticSignal) continue;

    let score = matchedCats.length * 40 + matchedWords.length * 16;
    if (intent.freeOnly) {
      if (Number(g.cost) === 0) score += 20;
      else score -= 35;
    }

    const dow = getDayOfWeek(g.date);
    if (intent.weekend && (dow === 0 || dow === 6)) score += 14;
    if (intent.weekday && dow !== null && dow >= 1 && dow <= 5) score += 14;

    const hr = parseHour(g.time);
    if (intent.morning && hr !== null && hr < 12) score += 12;
    if (intent.evening && hr !== null && hr >= 17) score += 12;

    if (intent.beginnerChill && g.langLevel === 'all') score += 8;
    if (me?.country && g.country === me.country) score += 10;
    if (me?.city && g.city?.toLowerCase() === me.city.toLowerCase()) score += 8;
    if (me?.interests?.includes(CATS[g.cat]?.label)) score += 12;
    if (Number.isFinite(g.distKm)) score += Math.max(0, 10 - Math.min(10, g.distKm / 2));

    if (score > 0) {
      scored.push({
        g,
        score,
        reason: buildMatchReason(g, matchedCats, matchedWords, intent, me)
      });
    }
  }

  scored.sort((a, b) => b.score - a.score || (a.g.distKm ?? 9999) - (b.g.distKm ?? 9999));
  const top = scored.slice(0, 3);

  if (top.length === 0) {
    const draft = buildDraftSuggestion(cleanQuery, intent, { me, country, city });
    return {
      provider: 'local',
      model: 'smart-match',
      reply: `No close matches found for "${cleanQuery}" right now. Want to start this crew yourself?`,
      recommendations: [],
      suggestedGroup: draft
    };
  }

  return {
    provider: 'local',
    model: 'smart-match',
    reply: `Found ${top.length} matching ${top.length === 1 ? 'group' : 'groups'} for "${cleanQuery}".`,
    recommendations: top.map(item => ({ id: item.g.id, reason: item.reason })),
    suggestedGroup: null
  };
}

function buildGroupCatalog(groups, country, city, me) {
  let pool = Array.isArray(groups) ? [...groups] : [];
  if (country) {
    const cFiltered = pool.filter(g => (g.country || 'Germany').toLowerCase() === country.toLowerCase());
    if (cFiltered.length > 0) pool = cFiltered;
  }
  if (city) {
    const ciFiltered = pool.filter(g => (g.city || 'Heidelberg').toLowerCase() === city.toLowerCase());
    if (ciFiltered.length > 0) pool = ciFiltered;
  }

  const targetCountry = country || me?.country || '';
  pool.sort((a, b) => {
    const aMatch = targetCountry && a.country === targetCountry ? 0 : 1;
    const bMatch = targetCountry && b.country === targetCountry ? 0 : 1;
    return aMatch - bMatch || (a.distKm ?? 9999) - (b.distKm ?? 9999);
  });

  return pool.slice(0, 40).map(g => ({
    id: g.id,
    name: g.name,
    cat: g.cat,
    catLabel: CATS[g.cat]?.label || g.cat,
    place: g.place,
    area: g.area,
    city: g.city || 'Heidelberg',
    country: g.country || 'Germany',
    time: g.time,
    duration: g.duration,
    weekly: Boolean(g.weekly),
    lang: g.lang,
    langLevel: g.langLevel || 'all',
    cost: Number(g.cost) || 0,
    currency: g.currency || 'EUR',
    spotsLeft: Math.max(0, (Number(g.size) || 6) - (g.members?.length || 0)),
    membersCount: g.members?.length || 0,
    size: Number(g.size) || 6,
    desc: normalizeText(g.desc, 160),
    distKm: Number.isFinite(g.distKm) ? Number(g.distKm.toFixed(1)) : null
  }));
}

function sanitizeGroqPayload(raw, validById, model, fallback) {
  if (!raw || typeof raw !== 'object') return fallback;

  const seen = new Set();
  const recommendations = [];
  if (Array.isArray(raw.recommendations)) {
    for (const item of raw.recommendations) {
      const id = item && typeof item.id === 'string' ? item.id.trim() : '';
      if (!id || !validById.has(id) || seen.has(id)) continue;
      seen.add(id);
      const reason = normalizeText(item.reason, 180) || 'Matches what you are looking for.';
      recommendations.push({ id, reason });
      if (recommendations.length >= 3) break;
    }
  }

  let suggestedGroup = null;
  if (raw.suggestedGroup && typeof raw.suggestedGroup === 'object') {
    const sgName = normalizeText(raw.suggestedGroup.name, 60);
    if (sgName) {
      const rawCat = String(raw.suggestedGroup.cat || '').trim();
      suggestedGroup = {
        name: sgName,
        cat: CATS[rawCat] ? rawCat : 'coffee',
        desc: normalizeText(raw.suggestedGroup.desc, 200),
        tips: normalizeText(raw.suggestedGroup.tips, 200),
        icebreaker: normalizeText(raw.suggestedGroup.icebreaker, 140)
      };
    }
  }

  const reply = normalizeText(raw.reply, 320)
    || (recommendations.length
      ? `Here ${recommendations.length === 1 ? 'is a group' : `are ${recommendations.length} groups`} that match your request.`
      : 'No exact matches found yet — try starting a new group below.');

  return {
    provider: 'groq',
    model,
    reply,
    recommendations,
    suggestedGroup: recommendations.length === 0 ? (suggestedGroup || fallback.suggestedGroup) : suggestedGroup
  };
}

/**
 * Create the Discover AI Concierge backed by Groq Chat Completions (with deterministic local fallback).
 */
export function createAiConcierge({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const apiKey = cleanKey(env.GROQ_API_KEY);
  const model = normalizeText(env.GROQ_MODEL, 80) || DEFAULT_MODEL;
  const apiUrl = normalizeText(env.GROQ_API_URL, 300) || DEFAULT_API_URL;
  const enabled = Boolean(apiKey);

  async function recommend({ query, groups = [], me = null, country = '', city = '' } = {}) {
    const cleanQuery = normalizeText(query, 240);
    if (!cleanQuery) {
      throw new Error('Query is required');
    }

    const visibleGroups = Array.isArray(groups) ? groups : [];
    const validById = new Map(visibleGroups.map(g => [String(g.id), g]));
    const fallback = fallbackRecommend({ query: cleanQuery, groups: visibleGroups, me, country, city });

    if (!enabled) {
      return fallback;
    }

    const catalog = buildGroupCatalog(visibleGroups, country, city, me);
    const profileContext = me
      ? {
          country: me.country || 'Germany',
          city: me.city || 'Heidelberg',
          interests: Array.isArray(me.interests) ? me.interests.slice(0, 8) : [],
          languages: Array.isArray(me.languages) ? me.languages.slice(0, 6) : []
        }
      : null;

    const systemPrompt = [
      'You are Common AI, the friendly meetup concierge for Common (small weekly local groups of 3-20 people).',
      'Recommend ONLY groups whose exact `id` appears in `catalog`. Never invent IDs or groups.',
      `Allowed categories for suggestedGroup.cat: ${Object.keys(CATS).join(', ')}.`,
      'Return strict JSON with this shape:',
      '{"reply":"1-2 concise friendly sentences","recommendations":[{"id":"<exact id from catalog>","reason":"concise 1-sentence reason"}],"suggestedGroup":null}',
      'If 0 catalog groups genuinely fit the query (or requested city/activity is missing), return "recommendations":[] and set "suggestedGroup":{"name":"short title <=60 chars","cat":"valid category","desc":"short welcoming description","tips":"first-timer tip","icebreaker":"friendly question"}.'
    ].join(' ');

    const userPrompt = JSON.stringify({
      query: cleanQuery,
      activeFilters: { country: country || 'any', city: city || 'any' },
      userProfile: profileContext,
      catalog
    });

    try {
      const res = await fetchImpl(apiUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model,
          temperature: 0.35,
          max_tokens: 450,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ]
        }),
        signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(12_000) : undefined
      });

      if (!res.ok) {
        return fallback;
      }

      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        return fallback;
      }

      const parsed = JSON.parse(content);
      return sanitizeGroqPayload(parsed, validById, model, fallback);
    } catch {
      return fallback;
    }
  }

  return {
    enabled,
    model,
    recommend
  };
}
