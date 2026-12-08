import { api } from '../api.js';
import { currencyForCountry } from '../countries.js';
import { geocodePlace, isDefaultHeidelbergCoords } from '../map.js';
import { mergeState, profileLocationKey, state, ui } from '../state.js';
import { renderDmSheet, sheet, toast } from '../sheets.js';
import {
  formEditGroup,
  formGroup,
  updateEditPreview,
  updatePreview
} from '../views/forms.js';

function resizeAvatarFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image file'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Unsupported image format'));
      img.onload = () => {
        const size = 160;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

export function bindFormEvents({ route, render }) {
  document.addEventListener('change', async e => {
    const t = e.target;
    if (t.id === 'p-avatar-file' && t.files?.[0]) {
      try {
        const dataUrl = await resizeAvatarFile(t.files[0]);
        const hidden = document.getElementById('p-avatar-url');
        const preview = document.getElementById('p-avatar-preview');
        if (hidden) hidden.value = dataUrl;
        if (preview) preview.innerHTML = `<img class="av av-img lg" src="${dataUrl}" alt="">`;
        toast('Photo ready — click Save profile to apply.');
      } catch (err) {
        toast(err.message);
      }
      t.value = '';
      return;
    }
    if (t.dataset?.filter) {
      if (t.dataset.filter === 'country') {
        ui.countryPicked = true;
        ui.city = 'any';
      }
      ui[t.dataset.filter] = t.value;
      ui.pin = null;
      render();
      return;
    }
    if (t.id === 'p-country' || t.id === 'p-city') {
      const countryEl = document.getElementById('p-country');
      const cityEl = document.getElementById('p-city');
      const areaEl = document.getElementById('p-area');
      const curArea = areaEl?.value?.trim() || '';
      const savedArea = String(state.me?.area || '').trim();
      const countryChanged = countryEl && countryEl.value !== (state.me?.country || 'Germany');
      const cityChanged = cityEl && cityEl.value.trim().toLowerCase() !== String(state.me?.city || 'Heidelberg').trim().toLowerCase();
      if (areaEl && curArea && savedArea && curArea.toLowerCase() === savedArea.toLowerCase() && (countryChanged || cityChanged)) {
        areaEl.value = '';
      }
      return;
    }
    if (t.closest('#start-form')) {
      if (t.name === 'cost') document.getElementById('amount-wrap').hidden = t.value !== 'paid';
      if (t.name === 'country') {
        const curEl = document.getElementById('s-currency');
        if (curEl) curEl.value = currencyForCountry(t.value);
      }
      updatePreview();
    }
    if (t.closest('#edit-form')) {
      if (t.name === 'cost') document.getElementById('e-amount-wrap').hidden = t.value !== 'paid';
      if (t.name === 'country') {
        const curEl = document.getElementById('e-currency');
        if (curEl) curEl.value = currencyForCountry(t.value);
      }
      updateEditPreview(route().g);
    }
  });

  document.addEventListener('input', e => {
    if (e.target.id === 'discover-search') {
      ui.search = e.target.value;
      ui.pin = null;
      render();
      return;
    }
    if (e.target.closest('#start-form')) {
      if (e.target.setCustomValidity) e.target.setCustomValidity('');
      updatePreview();
    }
    if (e.target.closest('#edit-form')) {
      if (e.target.setCustomValidity) e.target.setCustomValidity('');
      updateEditPreview(route().g);
    }
  });

  document.addEventListener('submit', async e => {
    const f = e.target;
    e.preventDefault();
    if (f.dataset.busy === '1') return;
    const submitBtn = f.querySelector('button[type="submit"]');
    const manageBtn = Boolean(submitBtn && f.id !== 'profile-form' && f.id !== 'ai-concierge-form');
    f.dataset.busy = '1';
    if (manageBtn) {
      submitBtn.disabled = true;
      submitBtn.setAttribute('aria-busy', 'true');
    }
    try {
      if (f.id === 'chat-form') {
        const text = f.elements.text.value.trim();
        if (!text) return;
        mergeState(await api(`/api/groups/${encodeURIComponent(f.dataset.id)}/messages`, { method: 'POST', body: JSON.stringify({ text }) }));
        f.elements.text.value = '';
        render();
        document.getElementById('chat-input')?.focus({ preventScroll: true });
      } else if (f.id === 'msg-edit-form') {
        const text = f.elements.text.value.trim();
        if (!text) return;
        mergeState(await api(`/api/groups/${encodeURIComponent(f.dataset.id)}/messages/${encodeURIComponent(f.dataset.mid)}`, {
          method: 'PATCH',
          body: JSON.stringify({ text })
        }));
        ui.editingMsgId = null;
        render();
        toast('Message updated.');
      } else if (f.id === 'dm-form') {
        const uid = f.dataset.uid;
        const text = f.elements.text.value.trim();
        if (!text || !uid) return;
        mergeState(await api(`/api/dms/${encodeURIComponent(uid)}`, { method: 'POST', body: JSON.stringify({ text }) }));
        renderDmSheet(uid, '');
        render();
        const dmInp = document.getElementById('dm-input');
        if (dmInp) { dmInp.value = ''; dmInp.focus({ preventScroll: true }); }
      } else if (f.id === 'intro-form') {
        const textEl = document.getElementById('intro-text');
        const text = textEl?.value.trim();
        if (!text) return;
        mergeState(await api(`/api/groups/${encodeURIComponent(f.dataset.id)}/messages`, { method: 'POST', body: JSON.stringify({ text }) }));
        sheet.close();
        render();
        toast('Said hello to the group!');
      } else if (f.id === 'plan-form') {
        const what = f.elements.what.value.trim();
        const whenTxt = f.elements.when.value.trim();
        if (!what) { f.elements.what.reportValidity(); return; }
        if (!whenTxt) { f.elements.when.reportValidity(); return; }
        mergeState(await api(`/api/groups/${encodeURIComponent(f.dataset.id)}/messages`, { method: 'POST', body: JSON.stringify({ plan: { what, when: whenTxt } }) }));
        ui.plan = false;
        render();
        toast('Plan shared with the group.');
      } else if (f.id === 'host-notes-form') {
        const icebreaker = f.elements.icebreaker.value.trim();
        const tips = f.elements.tips.value.trim();
        mergeState(await api(`/api/groups/${encodeURIComponent(f.dataset.id)}`, { method: 'PATCH', body: JSON.stringify({ icebreaker, tips }) }));
        ui.editHostNotes = false;
        render();
        toast('Group tips & icebreaker updated.');
      } else if (f.id === 'start-form') {
        for (const id of ['s-name', 's-place']) {
          const el = document.getElementById(id);
          if (!el.value.trim()) { el.setCustomValidity('Please fill this in.'); el.reportValidity(); return; }
        }
        const g = formGroup();
        const start = new Date(`${g.date}T${g.time}:00`);
        if (!(start > new Date())) {
          const d = document.getElementById('s-date');
          d.setCustomValidity('Pick a date and time in the future.');
          d.reportValidity();
          return;
        }
        if (!g.lat || !g.lng) {
          const geo = await geocodePlace({ country: g.country, city: g.city, area: '' });
          if (geo) { g.lat = geo.lat; g.lng = geo.lng; }
        }
        const res = await api('/api/groups', { method: 'POST', body: JSON.stringify(g) });
        mergeState(res.state);
        location.hash = 'group-' + res.id;
        toast("Group started. You're the host.");
      } else if (f.id === 'edit-form') {
        for (const id of ['e-name', 'e-place']) {
          const el = document.getElementById(id);
          if (el && !el.value.trim()) { el.setCustomValidity('Please fill this in.'); el.reportValidity(); return; }
        }
        const g = formEditGroup(route().g);
        mergeState(await api(`/api/groups/${encodeURIComponent(f.dataset.id)}`, { method: 'PATCH', body: JSON.stringify(g) }));
        location.hash = 'group-' + f.dataset.id;
        toast('Group updated.');
      } else if (f.id === 'profile-form') {
        const submitBtn = f.querySelector('button[type="submit"]');
        const origLabel = submitBtn?.textContent || 'Save profile';
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = 'Saving…';
        }
        try {
          const fd = new FormData(f);
          const country = String(fd.get('country') || '').trim();
          const city = String(fd.get('city') || '').trim();
          const area = String(fd.get('area') || '').trim();
          const locKey = profileLocationKey(country, city, area);
          const prevKey = profileLocationKey(state.me?.country, state.me?.city, state.me?.area);
          const staleDefault = isDefaultHeidelbergCoords(ui.profileLat, ui.profileLng)
            && (country !== 'Germany' || city.toLowerCase() !== 'heidelberg');
          let homeLat = ui.profileLat;
          let homeLng = ui.profileLng;
          if (ui.profileCoordsKey !== locKey && (locKey !== prevKey || staleDefault)) {
            const geo = await geocodePlace({ country, city, area }).catch(() => null);
            if (geo) {
              homeLat = geo.lat;
              homeLng = geo.lng;
              ui.profileLat = geo.lat;
              ui.profileLng = geo.lng;
              ui.profileCoordsKey = locKey;
            }
          }
          mergeState(await api('/api/me', {
            method: 'PATCH',
            body: JSON.stringify({
              name: fd.get('name'),
              since: fd.get('since'),
              country,
              city,
              area,
              homeLat,
              homeLng,
              avatarUrl: String(fd.get('avatarUrl') ?? ''),
              intro: fd.get('intro'),
              interests: fd.getAll('interests'),
              languages: fd.getAll('languages'),
              availability: fd.getAll('availability').map(Number),
              onboardingCompleted: true
            })
          }));
          ui.country = state.me?.country || 'any';
          ui.countryPicked = false;
          ui.city = 'any';
          render();
          toast('Profile updated. Suggestions refreshed.');
        } finally {
          if (submitBtn && submitBtn.isConnected) {
            submitBtn.disabled = false;
            submitBtn.textContent = origLabel;
          }
        }
      } else if (f.id === 'report-form') {
        const fd = new FormData(f);
        await api('/api/reports', {
          method: 'POST',
          body: JSON.stringify({
            targetType: fd.get('targetType'),
            targetId: fd.get('targetId'),
            reason: fd.get('reason'),
            details: fd.get('details')
          })
        });
        sheet.close();
        toast('Report submitted. Thank you for helping keep Common safe.');
      } else if (f.id === 'ai-concierge-form') {
        if (ui.aiLoading) return;
        const query = String(f.elements.query?.value || '').trim();
        if (!query) {
          toast('Describe what kind of group you are looking for.');
          return;
        }
        ui.aiQuery = query;
        ui.aiLoading = true;
        ui.aiError = '';
        render();
        try {
          ui.aiResult = await api('/api/ai/concierge', {
            method: 'POST',
            body: JSON.stringify({
              query,
              country: ui.country !== 'any' ? ui.country : '',
              city: ui.city !== 'any' ? ui.city : ''
            })
          });
        } catch (err) {
          ui.aiError = err.message || 'Could not reach Common AI right now.';
        } finally {
          ui.aiLoading = false;
          render();
        }
      }
    } catch (err) {
      toast(err.message);
    } finally {
      delete f.dataset.busy;
      if (manageBtn && submitBtn.isConnected) {
        submitBtn.disabled = false;
        submitBtn.removeAttribute('aria-busy');
      }
    }
  });
}
