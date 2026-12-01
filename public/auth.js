let client = null;
let config = { configured: false, domain: '', clientId: '', audience: '' };
let authenticated = false;
let authUser = null;
let authError = '';

function buildAuthorizationParams(extra = {}) {
  const params = {
    redirect_uri: window.location.origin,
    ...extra
  };
  if (config.audience) {
    params.audience = config.audience;
  }
  return params;
}

export async function initAuth() {
  authError = '';
  try {
    const res = await fetch('/api/auth/config');
    if (res.ok) {
      config = await res.json();
    }
  } catch {
    config = { configured: false, domain: '', clientId: '', audience: '' };
  }

  if (!config.configured) {
    return getAuthState();
  }

  if (!window.auth0 || typeof window.auth0.createAuth0Client !== 'function') {
    authError = 'Auth0 SDK failed to load. Check your internet connection and reload.';
    return getAuthState();
  }

  try {
    client = await window.auth0.createAuth0Client({
      domain: config.domain,
      clientId: config.clientId,
      cacheLocation: 'localstorage',
      useRefreshTokens: true,
      useRefreshTokensFallback: true,
      authorizationParams: buildAuthorizationParams()
    });

    const params = new URLSearchParams(window.location.search);
    if (params.has('error')) {
      const code = params.get('error');
      const desc = params.get('error_description');
      authError = desc ? `${code}: ${desc}` : code;
      window.history.replaceState({}, document.title, window.location.pathname + window.location.hash);
    } else if (params.has('code') && params.has('state')) {
      try {
        const result = await client.handleRedirectCallback();
        const returnTo = typeof result?.appState?.returnTo === 'string' && result.appState.returnTo.startsWith('#')
          ? result.appState.returnTo
          : window.location.hash;
        window.history.replaceState({}, document.title, window.location.pathname + (returnTo || ''));
      } catch (err) {
        authError = err?.error_description || err?.message || 'Sign-in callback failed.';
        window.history.replaceState({}, document.title, window.location.pathname + window.location.hash);
      }
    }

    authenticated = await client.isAuthenticated();
    authUser = authenticated ? await client.getUser() : null;
  } catch (err) {
    authError = err?.error_description || err?.message || 'Could not initialize Auth0.';
    authenticated = false;
    authUser = null;
  }

  return getAuthState();
}

export function getAuthState() {
  return {
    configured: Boolean(config.configured),
    ready: Boolean(client),
    authenticated,
    user: authUser,
    error: authError
  };
}

export function clearAuthError() {
  authError = '';
}

export async function getAccessToken() {
  if (!client || !authenticated) return null;
  try {
    return await client.getTokenSilently({
      authorizationParams: buildAuthorizationParams()
    });
  } catch (err) {
    if (err?.error === 'login_required' || err?.error === 'consent_required' || err?.error === 'missing_refresh_token') {
      authenticated = false;
      authUser = null;
      return null;
    }
    throw err;
  }
}

export async function login({ signup = false, returnTo = window.location.hash || '#discover' } = {}) {
  if (!config.configured) {
    throw new Error('Auth0 is not configured yet. Add AUTH0_DOMAIN and AUTH0_CLIENT_ID to .env and restart the server.');
  }
  if (!client) {
    throw new Error(authError || 'Auth0 client is not ready.');
  }
  await client.loginWithRedirect({
    appState: { returnTo },
    authorizationParams: buildAuthorizationParams(signup ? { screen_hint: 'signup' } : {})
  });
}

export function logout() {
  authenticated = false;
  authUser = null;
  if (!client) return;
  client.logout({
    logoutParams: {
      returnTo: window.location.origin
    }
  });
}
