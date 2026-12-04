import { CATS, svg } from './icons.js';
import { countryCodeFor, normalizeCountryName } from './countries.js';
import { esc } from './state.js';

export const AREAS = {
  'Altstadt':          [49.4093, 8.7100],
  'Bergheim':          [49.4055, 8.6900],
  'Neuenheim':         [49.4160, 8.6950],
  'Weststadt':         [49.3990, 8.6870],
  'Handschuhsheim':    [49.4260, 8.6900],
  'Neuenheimer Feld':  [49.4180, 8.6700],
  'Bahnstadt':         [49.3980, 8.6720]
};

let leafletPromise = null;
async function loadLeaflet() {
  if (!leafletPromise) {
    leafletPromise = import('https://esm.sh/leaflet@1.9.4')
      .then(mod => mod.default || mod)
      .catch(() => null);
  }
  return leafletPromise;
}

const maps = new Map();

function safeRemoveMap(instance) {
  if (!instance?.map) return;
  try {
    instance.map.stop?.();
    instance.map.remove?.();
  } catch {
    // Ignore teardown errors if DOM node or internal panes are already detached.
  }
}

export function cleanupAllMaps() {
  for (const instance of maps.values()) safeRemoveMap(instance);
  maps.clear();
}

function renderFallback(el, text) {
  el.innerHTML = `<div class="map-fallback"><span>${esc(text)}</span></div>`;
}

async function getOrCreateMap(containerId, opts = {}) {
  const L = await loadLeaflet();
  const el = document.getElementById(containerId);
  if (!el || !el.isConnected || (opts.el && el !== opts.el)) return null;
  if (!L) {
    renderFallback(el, opts.fallbackText || 'Map tiles unavailable offline');
    return null;
  }

  if (maps.has(containerId)) {
    safeRemoveMap(maps.get(containerId));
    maps.delete(containerId);
  }

  const map = L.map(el, {
    zoomControl: !opts.mini,
    attributionControl: !opts.mini,
    scrollWheelZoom: !opts.mini,
    dragging: !opts.mini,
    touchZoom: !opts.mini,
    doubleClickZoom: !opts.mini,
    boxZoom: !opts.mini,
    keyboard: !opts.mini,
    ...(opts.mini ? { zoomAnimation: false, fadeAnimation: false, markerZoomAnimation: false } : {})
  });

  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    maxZoom: 19
  }).addTo(map);

  maps.set(containerId, { map, L, markers: [] });
  return maps.get(containerId);
}

function categoryIcon(L, catKey, selected = false) {
  const c = CATS[catKey];
  const hue = c ? c.hue : '#888';
  const bg = selected ? hue : '#fff';
  const color = selected ? '#fff' : hue;
  const border = hue;
  const size = selected ? 44 : 36;
  const iconSvg = svg(catKey, selected ? 20 : 18);
  return L.divIcon({
    className: '',
    html: `<div style="
      width:${size}px;height:${size}px;border-radius:50%;
      background:${bg};border:2.5px solid ${border};
      color:${color};display:flex;align-items:center;justify-content:center;
      box-shadow:0 2px 8px rgba(0,0,0,.18);
      transition:transform 160ms ease;
      ${selected ? 'transform:scale(1.15);z-index:10;' : ''}
    ">${iconSvg}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2]
  });
}

function youIcon(L) {
  return L.divIcon({
    className: '',
    html: `<div style="
      width:16px;height:16px;border-radius:50%;
      background:var(--accent,#2B44D9);border:3px solid #fff;
      box-shadow:0 0 0 5px color-mix(in oklab,var(--accent,#2B44D9) 22%,transparent);
    "></div>`,
    iconSize: [16, 16],
    iconAnchor: [8, 8]
  });
}

function observeReady(el, fn) {
  const ro = new ResizeObserver(entries => {
    if (!el.isConnected) { ro.disconnect(); return; }
    const rect = entries[0].contentRect;
    if (rect.width > 0 && rect.height > 0) {
      ro.disconnect();
      fn();
    }
  });
  ro.observe(el);
  const rect = el.getBoundingClientRect();
  if (el.isConnected && rect.width > 0 && rect.height > 0) {
    ro.disconnect();
    fn();
  }
}

export function initDiscoverMap(list, opts = {}) {
  const { sel, ring, youCoords, onSelect } = opts;
  const el = document.getElementById('leaflet-map');
  if (!el) return;

  observeReady(el, async () => {
    const instance = await getOrCreateMap('leaflet-map', { el, fallbackText: 'Interactive map unavailable offline — select a group from the list.' });
    if (!instance) return;
    const { map, L } = instance;
    if (!map.getContainer()?.isConnected || !map._mapPane) return;
    instance.markers.forEach(m => m.remove());
    instance.markers = [];

    const [uLat, uLng] = youCoords || AREAS.Bergheim;
    const youMarker = L.marker([uLat, uLng], { icon: youIcon(L), zIndexOffset: 1000, interactive: false }).addTo(map);
    instance.markers.push(youMarker);

    if (ring && ring > 0) {
      const circle = L.circle([uLat, uLng], {
        radius: ring * 1000,
        color: 'var(--accent,#2B44D9)',
        fillColor: 'var(--accent,#2B44D9)',
        fillOpacity: 0.05,
        weight: 1.5,
        dashArray: '6 6'
      }).addTo(map);
      instance.markers.push(circle);
    }

    list.forEach(g => {
      const isSelected = g.id === sel;
      const marker = L.marker([g.lat, g.lng], { icon: categoryIcon(L, g.cat, isSelected), title: g.name }).addTo(map);
      marker.on('click', () => { if (onSelect) onSelect(g.id); });
      instance.markers.push(marker);
    });

    if (!map.getContainer()?.isConnected || !map._mapPane) return;
    map.invalidateSize();
    if (list.length > 0) {
      const allCoords = [[uLat, uLng], ...list.map(g => [g.lat, g.lng])];
      map.fitBounds(L.latLngBounds(allCoords), { padding: [32, 32], maxZoom: 15, animate: false });
    } else {
      map.setView([uLat, uLng], 14, { animate: false });
    }
  });
}

export function initMiniMap(g, youCoords) {
  const containerId = `leaflet-mini-${g.id}`;
  const el = document.getElementById(containerId);
  if (!el) return;

  observeReady(el, async () => {
    const instance = await getOrCreateMap(containerId, { el, mini: true, fallbackText: `${g.place} · ${g.area}` });
    if (!instance) return;
    const { map, L } = instance;
    if (!map.getContainer()?.isConnected || !map._mapPane) return;
    instance.markers.forEach(m => m.remove());
    instance.markers = [];

    const [uLat, uLng] = youCoords || AREAS.Bergheim;
    const youMarker = L.marker([uLat, uLng], { icon: youIcon(L), interactive: false }).addTo(map);
    instance.markers.push(youMarker);
    const pinMarker = L.marker([g.lat, g.lng], { icon: categoryIcon(L, g.cat, true) }).addTo(map);
    instance.markers.push(pinMarker);

    if (!map.getContainer()?.isConnected || !map._mapPane) return;
    const bounds = L.latLngBounds([[uLat, uLng], [g.lat, g.lng]]);
    map.invalidateSize();
    map.fitBounds(bounds, { padding: [28, 28], maxZoom: 16, animate: false });
  });
}

export function cleanupMap(containerId) {
  if (maps.has(containerId)) {
    safeRemoveMap(maps.get(containerId));
    maps.delete(containerId);
  }
}

function pickerIcon(L) {
  return L.divIcon({
    className: '',
    html: `<div style="
      width:28px;height:28px;border-radius:50%;
      background:var(--accent,#2B44D9);border:3px solid #fff;
      box-shadow:0 2px 10px rgba(0,0,0,.35);
      cursor:grab;
    "></div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14]
  });
}

const geocodeCache = new Map();

async function fetchJsonWithTimeout(url, timeoutMs = 3500) {
  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ac ? setTimeout(() => ac.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: ac ? ac.signal : undefined
    });
    if (!res.ok) return null;
    return await res.json();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchNominatim(query, countryCode = '', limit = 5) {
  const cc = countryCode ? `&countrycodes=${encodeURIComponent(countryCode)}` : '';
  const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=json&addressdetails=1&limit=${limit}&accept-language=en${cc}`;
  return (await fetchJsonWithTimeout(url, 3500)) || [];
}

export function isDefaultHeidelbergCoords(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng)
    && Math.abs(lat - AREAS.Bergheim[0]) < 0.001
    && Math.abs(lng - AREAS.Bergheim[1]) < 0.001;
}

export async function geocodePlace({ country = '', city = '', area = '' } = {}) {
  const c = String(country || '').trim();
  const ci = String(city || '').trim();
  const ar = String(area || '').trim();
  if (!c && !ci && !ar) return null;

  if ((!c || c.toLowerCase() === 'germany') && ci.toLowerCase() === 'heidelberg' && ar && AREAS[ar]) {
    return { lat: AREAS[ar][0], lng: AREAS[ar][1], zoom: 14 };
  }

  const cacheKey = `${c}|${ci}|${ar}`.toLowerCase();
  if (geocodeCache.has(cacheKey)) {
    return geocodeCache.get(cacheKey);
  }

  const cc = countryCodeFor(c);
  const suffix = !cc && c ? `, ${c}` : '';
  const attempts = [];
  if (ar && ci && ar.toLowerCase() !== ci.toLowerCase()) {
    attempts.push({ q: `${ar}, ${ci}${suffix}`, cc, zoom: 14 });
  }
  if (ci) {
    attempts.push({ q: `${ci}${suffix}`, cc, zoom: 12 });
  }
  if (c) {
    attempts.push({ q: c, cc, zoom: 5 });
  }

  for (const a of attempts) {
    try {
      const data = await fetchNominatim(a.q, a.cc, 1);
      if (Array.isArray(data) && data.length > 0) {
        const lat = parseFloat(data[0].lat);
        const lng = parseFloat(data[0].lon);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          const result = { lat, lng, zoom: a.zoom };
          if (geocodeCache.size >= 100) geocodeCache.delete(geocodeCache.keys().next().value);
          geocodeCache.set(cacheKey, result);
          return result;
        }
      }
    } catch {
      return null;
    }
  }
  return null;
}

export async function reverseGeocode(lat, lng) {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&format=json&addressdetails=1&accept-language=en`;
    const r = await fetchJsonWithTimeout(url, 3500);
    if (!r) return null;
    const shortName = String(r.display_name || '').split(',')[0].trim();
    const city = r.address?.city || r.address?.town || r.address?.village || r.address?.municipality || r.address?.state || shortName;
    const rawArea = r.address?.neighbourhood || r.address?.suburb || r.address?.quarter || r.address?.city_district || r.address?.borough || '';
    const name = rawArea || (shortName.toLowerCase() !== city.toLowerCase() ? shortName : '');
    const country = normalizeCountryName(r.address?.country_code || r.address?.country || '', '');
    return { lat, lng, name, city, country };
  } catch {
    return null;
  }
}

/**
 * Interactive global location picker using Nominatim + Leaflet.
 * opts: { lat, lng, cityHint, searchInputId, searchBtnId, resultsListId, countrySelectId, cityInputId, areaInputId, autoSyncOnMount, onLocation(lat, lng, name, city, country, meta) }
 */
export function initLocationPicker(containerId, opts = {}) {
  cleanupMap(containerId);

  const el = document.getElementById(containerId);
  if (!el) return;

  observeReady(el, async () => {
    const L = await loadLeaflet();
    if (!el.isConnected || el !== document.getElementById(containerId)) return;
    if (!L) {
      renderFallback(el, 'Location map unavailable offline');
      return;
    }
    if (maps.has(containerId)) return;

    const startLat = opts.lat || 49.4100;
    const startLng = opts.lng || 8.6950;

    const map = L.map(el, { zoomControl: true, scrollWheelZoom: true });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      maxZoom: 19
    }).addTo(map);

    map.setView([startLat, startLng], opts.lat ? 14 : 13);
    map.invalidateSize();

    let marker = null;
    let syncTimer = null;
    let syncSeq = 0;
    let lastSyncedKey = '';

    async function syncFromCoords(lat, lng) {
      if (!opts.countrySelectId && !opts.cityInputId && !opts.areaInputId) return;
      const seq = ++syncSeq;
      const rev = await reverseGeocode(lat, lng);
      if (!rev || seq !== syncSeq || !el.isConnected) return;
      opts.onLocation?.(lat, lng, rev.name, rev.city, rev.country, { source: 'reverse' });
      lastSyncedKey = `${countrySelect?.value?.trim() || rev.country}|${cityInput?.value?.trim() || rev.city}|${areaInput?.value?.trim() || rev.name}`.toLowerCase();
    }

    function placeMarker(lat, lng, name = '', city = '', country = '', source = 'click') {
      if (marker) marker.setLatLng([lat, lng]);
      else {
        marker = L.marker([lat, lng], { icon: pickerIcon(L), draggable: true }).addTo(map);
        marker.on('dragend', e => {
          clearTimeout(syncTimer);
          const p = e.target.getLatLng();
          if (opts.onLocation) opts.onLocation(p.lat, p.lng, '', '', '', { source: 'drag' });
          syncFromCoords(p.lat, p.lng);
        });
      }
      if (opts.onLocation) opts.onLocation(lat, lng, name, city, country, { source });
    }

    map.on('click', e => {
      clearTimeout(syncTimer);
      placeMarker(e.latlng.lat, e.latlng.lng, '', '', '', 'click');
      syncFromCoords(e.latlng.lat, e.latlng.lng);
    });
    if (opts.lat && opts.lng) placeMarker(opts.lat, opts.lng, '', '', '', 'init');

    maps.set(containerId, { map, L, markers: marker ? [marker] : [] });

    const searchInput = document.getElementById(opts.searchInputId || 's-loc-search');
    const searchBtn = document.getElementById(opts.searchBtnId || 's-loc-btn');
    const geoBtn = opts.geoBtnId ? document.getElementById(opts.geoBtnId) : null;
    const resultsList = document.getElementById(opts.resultsListId || 's-loc-results');
    const countrySelect = opts.countrySelectId ? document.getElementById(opts.countrySelectId) : null;
    const cityInput = opts.cityInputId ? document.getElementById(opts.cityInputId) : null;
    const areaInput = opts.areaInputId ? document.getElementById(opts.areaInputId) : null;

    if (geoBtn) {
      geoBtn.addEventListener('click', () => {
        if (!navigator.geolocation) {
          opts.onGeoError?.('Location detection is not supported in this browser.');
          return;
        }
        const origHtml = geoBtn.innerHTML;
        geoBtn.disabled = true;
        geoBtn.textContent = 'Locating…';
        navigator.geolocation.getCurrentPosition(
          async pos => {
            const { latitude: lat, longitude: lng } = pos.coords;
            clearTimeout(syncTimer);
            syncSeq++;
            const rev = await reverseGeocode(lat, lng);
            if (!el.isConnected) return;
            const name = rev?.name || '';
            const city = rev?.city || '';
            const country = rev?.country || '';
            placeMarker(lat, lng, name, city, country, 'search');
            lastSyncedKey = `${countrySelect?.value?.trim() || country}|${cityInput?.value?.trim() || city}|${areaInput?.value?.trim() || name}`.toLowerCase();
            map.setView([lat, lng], 14);
            geoBtn.disabled = false;
            geoBtn.innerHTML = origHtml;
          },
          () => {
            if (!el.isConnected) return;
            geoBtn.disabled = false;
            geoBtn.innerHTML = origHtml;
            opts.onGeoError?.('Could not access your location — search or click the map instead.');
          },
          { enableHighAccuracy: false, timeout: 10000 }
        );
      });
    }

    async function syncFromFields() {
      const country = countrySelect?.value?.trim() || '';
      const city = cityInput?.value?.trim() || '';
      const area = areaInput?.value?.trim() || '';
      if (!country && !city && !area) return;
      const key = `${country}|${city}|${area}`.toLowerCase();
      if (key === lastSyncedKey) return;
      const seq = ++syncSeq;
      const geo = await geocodePlace({ country, city, area });
      if (!geo || seq !== syncSeq || !el.isConnected) return;
      lastSyncedKey = key;
      placeMarker(geo.lat, geo.lng, '', '', '', 'sync');
      map.setView([geo.lat, geo.lng], geo.zoom);
    }

    function scheduleSync(delayMs = 550) {
      clearTimeout(syncTimer);
      syncTimer = setTimeout(syncFromFields, delayMs);
    }

    if (countrySelect) countrySelect.addEventListener('change', () => { clearTimeout(syncTimer); syncFromFields(); });
    if (cityInput) {
      cityInput.addEventListener('input', () => scheduleSync(550));
      cityInput.addEventListener('change', () => { clearTimeout(syncTimer); syncFromFields(); });
    }
    if (areaInput) {
      areaInput.addEventListener('input', () => scheduleSync(550));
      areaInput.addEventListener('change', () => { clearTimeout(syncTimer); syncFromFields(); });
    }
    if (opts.autoSyncOnMount) syncFromFields();

    if (!searchInput || !searchBtn || !resultsList) return;

    async function doSearch() {
      const q = searchInput.value.trim();
      if (!q) return;
      resultsList.innerHTML = '<li class="loc-loading">Searching…</li>';
      resultsList.hidden = false;
      try {
        const query = opts.globalSearch ? q : (opts.cityHint ? `${q} ${opts.cityHint}` : q);
        const selectedCode = countrySelect ? countryCodeFor(countrySelect.value) : '';
        let data = await fetchNominatim(query, selectedCode, 5);
        if (!data.length && selectedCode) {
          // Fall back to worldwide search if the user typed a place in another country
          data = await fetchNominatim(query, '', 5);
        }
        if (!data.length) {
          resultsList.innerHTML = '<li class="loc-noresult">No results — try another query or click the map</li>';
          return;
        }
        resultsList.innerHTML = data.map((r, i) => {
          const shortName = r.display_name.split(',')[0].trim();
          const city = r.address?.city || r.address?.town || r.address?.village || r.address?.municipality || r.address?.state || shortName;
          const rawArea = r.address?.neighbourhood || r.address?.suburb || r.address?.quarter || r.address?.city_district || r.address?.borough || '';
          const neighbourhood = rawArea || (shortName.toLowerCase() !== city.toLowerCase() ? shortName : '');
          const country = normalizeCountryName(r.address?.country_code || r.address?.country || '', '');
          const lat = parseFloat(r.lat);
          const lng = parseFloat(r.lon);
          const latAttr = Number.isFinite(lat) ? lat : '';
          const lngAttr = Number.isFinite(lng) ? lng : '';
          return `<li><button type="button" class="loc-result" data-idx="${i}" data-lat="${esc(latAttr)}" data-lng="${esc(lngAttr)}" data-name="${esc(neighbourhood)}" data-city="${esc(city)}" data-country="${esc(country)}">${esc(r.display_name.split(',').slice(0, 3).join(', '))}</button></li>`;
        }).join('');
      } catch {
        resultsList.innerHTML = '<li class="loc-noresult">Search failed — click the map to place manually</li>';
      }
    }

    searchBtn.addEventListener('click', doSearch);
    searchInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doSearch(); } });

    resultsList.addEventListener('click', e => {
      const btn = e.target.closest('.loc-result');
      if (!btn) return;
      clearTimeout(syncTimer);
      syncSeq++;
      const lat = parseFloat(btn.dataset.lat);
      const lng = parseFloat(btn.dataset.lng);
      const name = btn.dataset.name;
      const city = btn.dataset.city;
      const country = btn.dataset.country || '';
      placeMarker(lat, lng, name, city, country, 'search');
      lastSyncedKey = `${countrySelect?.value?.trim() || country}|${cityInput?.value?.trim() || city}|${areaInput?.value?.trim() || name}`.toLowerCase();
      map.setView([lat, lng], name ? 15 : 12);
      searchInput.value = name || city;
      resultsList.hidden = true;
    });
  });
}
