import { api } from '../api.js';
import { mergeState, ui } from '../state.js';
import { sheet, toast } from '../sheets.js';
import {
  formEditGroup,
  formGroup,
  updateEditPreview,
  updatePreview
} from '../views/forms.js';

export function bindFormEvents({ route, render }) {
  document.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset?.filter) {
      ui[t.dataset.filter] = t.value;
      ui.pin = null;
      render();
      return;
    }
    if (t.closest('#start-form')) {
      if (t.name === 'cost') document.getElementById('amount-wrap').hidden = t.value !== 'paid';
      updatePreview();
    }
    if (t.closest('#edit-form')) {
      if (t.name === 'cost') document.getElementById('e-amount-wrap').hidden = t.value !== 'paid';
      updateEditPreview(route().g);
    }
  });

  document.addEventListener('input', e => {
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
    try {
      if (f.id === 'chat-form') {
        const text = f.elements.text.value.trim();
        if (!text) return;
        mergeState(await api(`/api/groups/${encodeURIComponent(f.dataset.id)}/messages`, { method: 'POST', body: JSON.stringify({ text }) }));
        render();
        document.getElementById('chat-input')?.focus({ preventScroll: true });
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
        const fd = new FormData(f);
        mergeState(await api('/api/me', {
          method: 'PATCH',
          body: JSON.stringify({
            name: fd.get('name'),
            since: fd.get('since'),
            city: fd.get('city'),
            area: fd.get('area'),
            homeLat: ui.profileLat,
            homeLng: ui.profileLng,
            intro: fd.get('intro'),
            interests: fd.getAll('interests'),
            languages: fd.getAll('languages'),
            availability: fd.getAll('availability').map(Number)
          })
        }));
        render();
        toast('Profile updated. Suggestions refreshed.');
      }
    } catch (err) {
      toast(err.message);
    }
  });
}
