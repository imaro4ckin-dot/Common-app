import assert from 'node:assert/strict';
import test from 'node:test';

import { createAiConcierge, fallbackRecommend } from '../src/ai.js';
import { createApp } from '../src/server.js';
import { createTestDb, createTestVerifier, invokeApp, linkSeededUsers } from './helpers.js';

const SAMPLE_GROUPS = [
  {
    id: 'run',
    name: 'Easy Tuesday Run',
    cat: 'running',
    date: '2026-12-08',
    time: '18:30',
    duration: 45,
    weekly: true,
    place: 'Neckarwiese',
    area: 'Neuenheim',
    city: 'Heidelberg',
    country: 'Germany',
    lang: ['English'],
    langLevel: 'all',
    cost: 0,
    size: 6,
    members: ['lena', 'kofi'],
    desc: 'Relaxed 5 km along the river.',
    distKm: 0.4
  },
  {
    id: 'tokyo-photo',
    name: 'Shibuya Dusk Photo Walk',
    cat: 'photography',
    date: '2026-12-12',
    time: '17:30',
    duration: 90,
    weekly: true,
    place: 'Hachiko Square',
    area: 'Shibuya',
    city: 'Tokyo',
    country: 'Japan',
    lang: ['English', 'Japanese'],
    langLevel: 'all',
    cost: 0,
    size: 8,
    members: ['kenji'],
    desc: 'Street photography at dusk.',
    distKm: 9300
  }
];

test('ai concierge calls Groq API, strips hallucinated group IDs, and validates suggestedGroup', async () => {
  const calls = [];
  const concierge = createAiConcierge({
    env: { GROQ_API_KEY: 'gsk_test_secret_123', GROQ_MODEL: 'llama-3.3-70b-versatile' },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                reply: 'Try Easy Tuesday Run along the Neckar!',
                recommendations: [
                  { id: 'run', reason: 'Free, beginner-friendly running in Heidelberg.' },
                  { id: 'run', reason: 'Duplicate should be ignored.' },
                  { id: 'nonexistent-id', reason: 'Hallucinated ID must be stripped.' }
                ],
                suggestedGroup: null
              })
            }
          }]
        })
      };
    }
  });

  assert.equal(concierge.enabled, true);
  const res = await concierge.recommend({ query: 'free run in Heidelberg', groups: SAMPLE_GROUPS });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer gsk_test_secret_123');
  const sentBody = JSON.parse(calls[0].init.body);
  assert.equal(sentBody.model, 'llama-3.3-70b-versatile');
  assert.deepEqual(sentBody.response_format, { type: 'json_object' });
  assert.equal(res.provider, 'groq');
  assert.equal(res.recommendations.length, 1);
  assert.equal(res.recommendations[0].id, 'run');
});

test('ai concierge falls back cleanly without key, on HTTP error, or on invalid JSON', async () => {
  const noKey = createAiConcierge({ env: {} });
  assert.equal(noKey.enabled, false);
  await assert.rejects(() => noKey.recommend({ query: '   ', groups: SAMPLE_GROUPS }), /Query is required/);

  const matchRes = await noKey.recommend({ query: 'free weekday running in Heidelberg', groups: SAMPLE_GROUPS });
  assert.equal(matchRes.provider, 'local');
  assert.equal(matchRes.recommendations[0].id, 'run');

  const noMatchRes = fallbackRecommend({ query: 'midnight underwater chess in Reykjavik', groups: SAMPLE_GROUPS });
  assert.equal(noMatchRes.provider, 'local');
  assert.deepEqual(noMatchRes.recommendations, []);
  assert.ok(noMatchRes.suggestedGroup);
  assert.match(noMatchRes.suggestedGroup.name, /Reykjavik/i);

  const errConcierge = createAiConcierge({
    env: { GROQ_API_KEY: 'gsk_test_secret_123' },
    fetchImpl: async () => ({ ok: false, status: 429 })
  });
  const errFallback = await errConcierge.recommend({ query: 'photo in Tokyo', groups: SAMPLE_GROUPS });
  assert.equal(errFallback.provider, 'local');
  assert.equal(errFallback.recommendations[0].id, 'tokyo-photo');

  const badJsonConcierge = createAiConcierge({
    env: { GROQ_API_KEY: 'gsk_test_secret_123' },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: 'not valid json {' } }] })
    })
  });
  const jsonFallback = await badJsonConcierge.recommend({ query: 'running in Heidelberg', groups: SAMPLE_GROUPS });
  assert.equal(jsonFallback.provider, 'local');
  assert.equal(jsonFallback.recommendations[0].id, 'run');
});

test('POST /api/ai/concierge validates input, hides private groups when signed out, and exposes only ai.configured', async () => {
  const db = await createTestDb();
  const tokens = await linkSeededUsers(db);
  const capturedCatalogs = [];
  const app = createApp(db, {
    env: { GROQ_API_KEY: 'gsk_super_secret_should_never_leak' },
    verifyAccessToken: createTestVerifier(tokens),
    fetchImpl: async (_url, init) => {
      const payload = JSON.parse(init.body);
      const userJson = JSON.parse(payload.messages[1].content);
      capturedCatalogs.push(userJson.catalog);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                reply: 'Try Easy Tuesday Run!',
                recommendations: [{ id: 'run', reason: 'Matches running in Heidelberg.' }],
                suggestedGroup: null
              })
            }
          }]
        })
      };
    }
  });

  try {
    // 1. /api/state exposes ai.configured boolean and never the secret key
    const pubState = await invokeApp(app, { url: '/api/state' });
    assert.equal(pubState.status, 200);
    assert.equal(pubState.data.ai.configured, true);
    assert.equal(pubState.text.includes('gsk_super_secret'), false);

    // 2. Empty query returns 400
    const badRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/ai/concierge',
      body: { query: '   ' }
    });
    assert.equal(badRes.status, 400);

    // 3. Signed-out request excludes friendsOnly groups (e.g. 'friends-coffee') from AI catalog
    const guestRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/ai/concierge',
      body: { query: 'running in Heidelberg' }
    });
    assert.equal(guestRes.status, 200);
    assert.equal(guestRes.data.provider, 'groq');
    assert.equal(guestRes.data.recommendations[0].id, 'run');
    assert.equal(capturedCatalogs[0].some(g => g.id === 'friends-coffee'), false);

    // 4. Signed-in request succeeds with personalized recommendations
    const authRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/ai/concierge',
      token: 'tok-me',
      body: { query: 'running', country: 'Germany', city: 'Heidelberg' }
    });
    assert.equal(authRes.status, 200);
    assert.equal(authRes.data.recommendations[0].id, 'run');
  } finally {
    app.closeSse();
    await db.close();
  }
});
