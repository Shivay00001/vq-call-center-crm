/* =========================================================================
 * VQ Call Center CRM — data layer (DOM-independent, testable in Node).
 *
 * Pure state + logic. No DOM access here: pass a `state` object around.
 * Persistence backend is injectable (localStorage in browser, memory in tests).
 * ========================================================================= */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.VQCRM = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STORAGE_KEY = 'vq_cc_crm_v1';
  const VERSION = 1;

  const DISPOSITIONS = [
    'Answered', 'Busy', 'No Answer', 'Voicemail', 'Callback Scheduled',
    'Not Interested', 'Wrong Number', 'DNC Request', 'Missed'
  ];
  const STATUSES = ['New', 'Attempted', 'Connected', 'Converted', 'DNC'];
  const DIRECTIONS = ['outbound', 'inbound'];

  /* ---------------- helpers ---------------- */

  function uid(prefix) {
    return (prefix || 'id') + '_' +
      Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
  }

  function nowISO() { return new Date().toISOString(); }

  /** Keep only digits; used for DNC matching + dedupe. */
  function normPhone(p) {
    return String(p || '').replace(/\D/g, '');
  }

  /** Last-10-digit loose match so +91-987… matches 0987… etc. */
  function phonesMatch(a, b) {
    a = normPhone(a); b = normPhone(b);
    if (!a || !b) return false;
    if (a === b) return true;
    const x = a.length >= 10 ? a.slice(-10) : a;
    const y = b.length >= 10 ? b.slice(-10) : b;
    return x === y && x.length >= 7;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtDur(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    const m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + String(s).padStart(2, '0');
  }

  function fmtDT(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d)) return '—';
    return d.toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric',
      hour: '2-digit', minute: '2-digit' });
  }

  function localDay(iso) {
    const d = new Date(iso || Date.now());
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') +
      '-' + String(d.getDate()).padStart(2, '0');
  }

  /* ---------------- state ---------------- */

  function blankState() {
    return { version: VERSION, contacts: [], calls: [], callbacks: [],
             dnc: [], agent: 'Agent 1' };
  }

  function defaultStorage() {
    try {
      if (typeof localStorage !== 'undefined') return localStorage;
    } catch (e) { /* private mode etc. */ }
    return null;
  }

  function memStorage() {
    const m = {};
    return {
      getItem: k => (k in m ? m[k] : null),
      setItem: (k, v) => { m[k] = String(v); },
      removeItem: k => { delete m[k]; }
    };
  }

  function load(storage) {
    storage = storage === undefined ? defaultStorage() : storage;
    if (!storage) return { state: blankState(), dirty: true };
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (!raw) return { state: blankState(), dirty: true };
      const s = JSON.parse(raw);
      const st = blankState();
      ['contacts', 'calls', 'callbacks', 'dnc'].forEach(k => {
        if (Array.isArray(s[k])) st[k] = s[k];
      });
      if (typeof s.agent === 'string') st.agent = s.agent;
      return { state: st, dirty: false };
    } catch (e) {
      return { state: blankState(), dirty: true, error: String(e) };
    }
  }

  function save(state, storage) {
    storage = storage === undefined ? defaultStorage() : storage;
    if (!storage) return false;
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch (e) { return false; }
  }

  /* ---------------- contacts ---------------- */

  function findContact(state, id) {
    return state.contacts.find(c => c.id === id) || null;
  }

  function findContactByPhone(state, phone) {
    const n = normPhone(phone);
    if (!n) return null;
    return state.contacts.find(c => phonesMatch(c.phone, phone)) || null;
  }

  function addContact(state, data, opts) {
    opts = opts || {};
    const name = String((data && data.name) || '').trim();
    const phone = String((data && data.phone) || '').trim();
    if (!name) return { ok: false, error: 'Name is required.' };
    if (!normPhone(phone)) return { ok: false, error: 'A valid phone number is required.' };
    if (!opts.allowDuplicate && findContactByPhone(state, phone)) {
      return { ok: false, error: 'A contact with this phone number already exists.', duplicate: true };
    }
    let status = String((data && data.status) || 'New');
    if (STATUSES.indexOf(status) === -1) status = 'New';
    const c = {
      id: uid('c'),
      name, phone,
      email: String((data && data.email) || '').trim(),
      company: String((data && data.company) || '').trim(),
      status,
      tags: Array.isArray(data && data.tags) ? data.tags.map(t => String(t).trim()).filter(Boolean)
            : String((data && data.tags) || '').split(/[;,]/).map(t => t.trim()).filter(Boolean),
      notes: String((data && data.notes) || ''),
      createdAt: nowISO(), updatedAt: nowISO(),
      lastCallAt: null,
      seed: !!(opts.seed || (data && data.seed))
    };
    state.contacts.push(c);
    return { ok: true, contact: c };
  }

  function updateContact(state, id, patch) {
    const c = findContact(state, id);
    if (!c) return { ok: false, error: 'Contact not found.' };
    ['name', 'phone', 'email', 'company', 'notes'].forEach(k => {
      if (patch[k] !== undefined) c[k] = String(patch[k]).trim();
    });
    if (patch.status !== undefined && STATUSES.indexOf(patch.status) !== -1) c.status = patch.status;
    if (patch.tags !== undefined) {
      c.tags = Array.isArray(patch.tags) ? patch.tags.map(t => String(t).trim()).filter(Boolean)
        : String(patch.tags).split(/[;,]/).map(t => t.trim()).filter(Boolean);
    }
    c.updatedAt = nowISO();
    return { ok: true, contact: c };
  }

  function deleteContact(state, id) {
    const i = state.contacts.findIndex(c => c.id === id);
    if (i === -1) return { ok: false, error: 'Contact not found.' };
    state.contacts.splice(i, 1);
    state.calls = state.calls.filter(k => k.contactId !== id);
    state.callbacks = state.callbacks.filter(cb => cb.contactId !== id);
    return { ok: true };
  }

  /* ---------------- DNC ---------------- */

  function isDNC(state, phone) {
    const n = normPhone(phone);
    if (!n) return false;
    return state.dnc.some(d => phonesMatch(d.phone, phone));
  }

  function addDNC(state, phone, reason, opts) {
    opts = opts || {};
    const raw = String(phone || '').trim();
    if (!normPhone(raw)) return { ok: false, error: 'Phone number required.' };
    if (isDNC(state, raw)) return { ok: false, error: 'Number already on DNC list.', duplicate: true };
    const d = { id: uid('dnc'), phone: normPhone(raw), raw,
                reason: String(reason || '').trim(),
                addedAt: nowISO(), seed: !!opts.seed };
    state.dnc.push(d);
    // reflect on matching contact
    const c = findContactByPhone(state, raw);
    if (c) { c.status = 'DNC'; c.updatedAt = nowISO(); }
    return { ok: true, dnc: d };
  }

  function removeDNC(state, id) {
    const i = state.dnc.findIndex(d => d.id === id);
    if (i === -1) return { ok: false, error: 'Entry not found.' };
    state.dnc.splice(i, 1);
    return { ok: true };
  }

  /* ---------------- calls ---------------- */

  // Disposition -> automatic contact-status transition (after a call is logged)
  const DISPOSITION_STATUS = {
    'Answered': 'Connected',
    'Busy': 'Attempted',
    'No Answer': 'Attempted',
    'Voicemail': 'Attempted',
    'Callback Scheduled': 'Attempted',
    'Not Interested': 'Attempted',
    'Wrong Number': 'Attempted',
    'DNC Request': 'DNC',
    'Missed': null // missed inbound: keep status, but flag hot follow-up
  };

  function logCall(state, data, opts) {
    opts = opts || {};
    const contact = data && data.contactId ? findContact(state, data.contactId) : null;
    if (!contact) return { ok: false, error: 'Contact is required.' };
    const disposition = String((data && data.disposition) || '');
    if (DISPOSITIONS.indexOf(disposition) === -1) {
      return { ok: false, error: 'Valid disposition is required.' };
    }
    const direction = DIRECTIONS.indexOf(data.direction) !== -1 ? data.direction : 'outbound';
    const durationSec = Math.max(0, Math.round(Number(data.durationSec) || 0));

    if (isDNC(state, contact.phone) && direction === 'outbound') {
      return { ok: false, error: 'Blocked: this number is on the DNC list.' };
    }

    const call = {
      id: uid('call'),
      contactId: contact.id,
      direction, disposition, durationSec,
      notes: String((data && data.notes) || ''),
      tags: Array.isArray(data && data.tags) ? data.tags.map(t => String(t).trim()).filter(Boolean) : [],
      agent: String((data && data.agent) || state.agent || ''),
      at: (data && data.at) || nowISO(),
      seed: !!(opts.seed || (data && data.seed))
    };
    state.calls.push(call);
    contact.lastCallAt = call.at;
    contact.updatedAt = nowISO();

    const auto = DISPOSITION_STATUS[disposition];
    if (auto && contact.status !== 'Converted') contact.status = auto;
    if (disposition === 'DNC Request') addDNC(state, contact.phone, 'Requested on call ' + call.id.slice(-6));

    // Auto-create a callback when the disposition says so and a time was given
    let callback = null;
    if (disposition === 'Callback Scheduled' && data && data.callbackAt) {
      const r = addCallback(state, { contactId: contact.id, at: data.callbackAt,
        note: data.callbackNote || ('From call ' + call.id.slice(-6)) }, opts);
      if (r.ok) callback = r.callback;
    }

    return { ok: true, call, callback };
  }

  function deleteCall(state, id) {
    const i = state.calls.findIndex(k => k.id === id);
    if (i === -1) return { ok: false, error: 'Call not found.' };
    state.calls.splice(i, 1);
    return { ok: true };
  }

  /* ---------------- callbacks ---------------- */

  function addCallback(state, data, opts) {
    opts = opts || {};
    const contact = data && data.contactId ? findContact(state, data.contactId) : null;
    if (!contact) return { ok: false, error: 'Contact is required.' };
    if (!data || !data.at) return { ok: false, error: 'Date/time is required.' };
    const at = new Date(data.at);
    if (isNaN(at)) return { ok: false, error: 'Invalid date/time.' };
    const cb = {
      id: uid('cb'),
      contactId: contact.id,
      at: at.toISOString(),
      note: String((data && data.note) || ''),
      done: false, doneAt: null,
      createdAt: nowISO(),
      seed: !!(opts.seed || (data && data.seed))
    };
    state.callbacks.push(cb);
    return { ok: true, callback: cb };
  }

  function completeCallback(state, id) {
    const cb = state.callbacks.find(x => x.id === id);
    if (!cb) return { ok: false, error: 'Callback not found.' };
    cb.done = true; cb.doneAt = nowISO();
    return { ok: true, callback: cb };
  }

  function rescheduleCallback(state, id, at) {
    const cb = state.callbacks.find(x => x.id === id);
    if (!cb) return { ok: false, error: 'Callback not found.' };
    const d = new Date(at);
    if (isNaN(d)) return { ok: false, error: 'Invalid date/time.' };
    cb.at = d.toISOString(); cb.done = false; cb.doneAt = null;
    return { ok: true, callback: cb };
  }

  function deleteCallback(state, id) {
    const i = state.callbacks.findIndex(x => x.id === id);
    if (i === -1) return { ok: false, error: 'Callback not found.' };
    state.callbacks.splice(i, 1);
    return { ok: true };
  }

  function pendingCallbacks(state, now) {
    now = now || Date.now();
    return state.callbacks
      .filter(cb => !cb.done)
      .map(cb => ({ cb, contact: findContact(state, cb.contactId),
                   overdue: new Date(cb.at).getTime() < now }))
      .sort((a, b) => new Date(a.cb.at) - new Date(b.cb.at));
  }

  /* ---------------- dashboard ---------------- */

  function dashboard(state, nowISOOverride) {
    const day = localDay(nowISOOverride);
    const todays = state.calls.filter(k => localDay(k.at) === day);
    const out = todays.filter(k => k.direction === 'outbound');
    const answered = out.filter(k => k.disposition === 'Answered').length;
    const talkSec = todays.reduce((s, k) => s + (k.durationSec || 0), 0);
    const byDisp = {};
    DISPOSITIONS.forEach(d => { byDisp[d] = 0; });
    todays.forEach(k => { if (byDisp[k.disposition] !== undefined) byDisp[k.disposition]++; });
    const pend = pendingCallbacks(state);
    const missed = todays.filter(k => k.disposition === 'Missed').length;
    const statusCounts = {};
    STATUSES.forEach(s => { statusCounts[s] = 0; });
    state.contacts.forEach(c => {
      statusCounts[c.status] = (statusCounts[c.status] || 0) + 1;
    });
    return {
      day,
      callsToday: todays.length,
      outboundToday: out.length,
      inboundToday: todays.length - out.length,
      answeredToday: answered,
      connectionRate: out.length ? Math.round(answered / out.length * 100) : 0,
      talkTimeSec: talkSec,
      talkTimeFmt: fmtDur(talkSec),
      avgCallSec: todays.length ? Math.round(talkSec / todays.length) : 0,
      byDisposition: byDisp,
      missedToday: missed,
      pendingCallbacks: pend.length,
      overdueCallbacks: pend.filter(p => p.overdue).length,
      totalContacts: state.contacts.length,
      statusCounts,
      dncCount: state.dnc.length
    };
  }

  /* ---------------- power-dialer queue ---------------- */

  function buildQueue(state, filter) {
    filter = filter || {};
    const statuses = Array.isArray(filter.statuses) && filter.statuses.length
      ? filter.statuses : ['New', 'Attempted'];
    const tag = String(filter.tag || '').trim().toLowerCase();
    const excludeCalledWithinHrs = Number(filter.excludeCalledWithinHrs) || 0;
    const cutoff = excludeCalledWithinHrs > 0
      ? Date.now() - excludeCalledWithinHrs * 3600 * 1000 : 0;

    return state.contacts
      .filter(c => statuses.indexOf(c.status) !== -1)
      .filter(c => c.status !== 'DNC' && !isDNC(state, c.phone))
      .filter(c => !tag || c.tags.some(t => t.toLowerCase().indexOf(tag) !== -1))
      .filter(c => !cutoff || !c.lastCallAt || new Date(c.lastCallAt).getTime() < cutoff)
      .sort((a, b) => {
        const x = a.lastCallAt ? new Date(a.lastCallAt).getTime() : 0;
        const y = b.lastCallAt ? new Date(b.lastCallAt).getTime() : 0;
        return x - y; // least-recently-called first
      });
  }

  /* ---------------- CSV ---------------- */

  // Minimal RFC-4180-ish parser: handles quoted fields, escaped quotes, CRLF.
  function parseCSV(text) {
    const rows = [];
    let row = [], field = '', inQ = false;
    const s = String(text || '').replace(/^\uFEFF/, '');
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (inQ) {
        if (ch === '"') {
          if (s[i + 1] === '"') { field += '"'; i++; }
          else inQ = false;
        } else field += ch;
      } else if (ch === '"') {
        inQ = true;
      } else if (ch === ',') {
        row.push(field); field = '';
      } else if (ch === '\n') {
        row.push(field); field = ''; rows.push(row); row = [];
      } else if (ch === '\r') {
        /* skip */
      } else field += ch;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.filter(r => r.length > 1 || String(r[0]).trim() !== '');
  }

  function csvCell(v) {
    v = String(v == null ? '' : v);
    return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }

  function importContactsCSV(state, text, opts) {
    opts = opts || {};
    const rows = parseCSV(text);
    if (!rows.length) return { ok: false, error: 'Empty or unreadable CSV.' };
    const header = rows[0].map(h => String(h).trim().toLowerCase());
    const idx = name => header.indexOf(name);
    if (idx('phone') === -1) {
      return { ok: false, error: 'CSV needs at least a "phone" column (name,phone,email,company,status,tags,notes).' };
    }
    let added = 0, skipped = 0;
    const errors = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const get = n => { const j = idx(n); return j === -1 ? '' : String(r[j] || '').trim(); };
      const res = addContact(state, {
        name: get('name') || get('phone'),
        phone: get('phone'),
        email: get('email'), company: get('company'),
        status: get('status'), tags: get('tags'), notes: get('notes')
      }, { seed: !!opts.seed });
      if (res.ok) added++;
      else if (res.duplicate) skipped++;
      else errors.push('Row ' + (i + 1) + ': ' + res.error);
    }
    return { ok: true, added, skipped, errors };
  }

  function exportContactsCSV(state) {
    const head = 'name,phone,email,company,status,tags,notes';
    const lines = state.contacts.map(c => [
      csvCell(c.name), csvCell(c.phone), csvCell(c.email), csvCell(c.company),
      csvCell(c.status), csvCell((c.tags || []).join(';')), csvCell(c.notes)
    ].join(','));
    return head + '\n' + lines.join('\n');
  }

  function exportCallsCSV(state) {
    const head = 'contact_name,phone,direction,disposition,duration_sec,agent,at,notes,tags';
    const lines = state.calls.map(k => {
      const c = findContact(state, k.contactId);
      return [
        csvCell(c ? c.name : '(deleted)'), csvCell(c ? c.phone : ''),
        csvCell(k.direction), csvCell(k.disposition), csvCell(k.durationSec),
        csvCell(k.agent), csvCell(k.at), csvCell(k.notes),
        csvCell((k.tags || []).join(';'))
      ].join(',');
    });
    return head + '\n' + lines.join('\n');
  }

  /* ---------------- seed data ---------------- */

  function seedSampleData(state) {
    // Clearly-marked demo data; removable in one click ("Remove sample data").
    const contacts = [
      { name: 'Aarav Mehta', phone: '+91 98200 11223', email: 'aarav@mehtahotels.in', company: 'Mehta Hotels', status: 'New', tags: ['hotel', 'hot-lead'], notes: 'GM asked for a callback after lunch.' },
      { name: 'Sarah Collins', phone: '+1 415-555-0132', email: 'sarah@collinsrealty.com', company: 'Collins Realty', status: 'Attempted', tags: ['real-estate'], notes: 'No answer on first attempt.' },
      { name: 'James Whitfield', phone: '+44 20 7946 0318', email: 'james@whitfieldlaw.co.uk', company: 'Whitfield Law', status: 'Connected', tags: ['law-firm'], notes: 'Interested in AI receptionist; wants pricing.' },
      { name: 'Priya Nair', phone: '+91 98470 44556', email: 'priya@glowspa.in', company: 'Glow Spa & Salon', status: 'New', tags: ['salon'], notes: '' },
      { name: 'Daniel Osei', phone: '+1 212-555-0176', email: 'daniel@oseidining.com', company: 'Osei Dining Group', status: 'Attempted', tags: ['restaurant'], notes: 'Busy during lunch rush — try after 3pm.' },
      { name: 'Fatima Al-Sayed', phone: '+971 50 123 4567', email: 'fatima@alsayedclinics.ae', company: 'Al Sayed Clinics', status: 'New', tags: ['clinic', 'hot-lead'], notes: '3 branches; appointment booking pain.' },
      { name: 'Rohan Iyer', phone: '+91 90000 77889', email: 'rohan@iyerbuilders.com', company: 'Iyer Builders', status: 'Connected', tags: ['real-estate'], notes: 'Asked for WhatsApp brochure.' },
      { name: 'Emily Zhang', phone: '+61 4 1234 5678', email: 'emily@zhangwellness.com.au', company: 'Zhang Wellness', status: 'New', tags: ['clinic'], notes: '' }
    ];
    const ids = {};
    contacts.forEach(d => {
      const r = addContact(state, d, { seed: true });
      if (r.ok) ids[r.contact.name] = r.contact.id;
    });
    const t = h => new Date(Date.now() - h * 3600 * 1000).toISOString();
    if (ids['Sarah Collins']) logCall(state, { contactId: ids['Sarah Collins'], direction: 'outbound', disposition: 'No Answer', durationSec: 12, agent: state.agent, at: t(26) }, { seed: true });
    if (ids['James Whitfield']) logCall(state, { contactId: ids['James Whitfield'], direction: 'outbound', disposition: 'Answered', durationSec: 326, notes: 'Walked through AI receptionist; send pricing.', tags: ['pricing-request'], agent: state.agent, at: t(5) }, { seed: true });
    if (ids['Daniel Osei']) logCall(state, { contactId: ids['Daniel Osei'], direction: 'outbound', disposition: 'Busy', durationSec: 8, agent: state.agent, at: t(3) }, { seed: true });
    if (ids['Rohan Iyer']) logCall(state, { contactId: ids['Rohan Iyer'], direction: 'inbound', disposition: 'Missed', durationSec: 0, notes: 'Missed inbound — call back ASAP.', agent: state.agent, at: t(1) }, { seed: true });
    if (ids['Aarav Mehta']) addCallback(state, { contactId: ids['Aarav Mehta'], at: new Date(Date.now() + 2 * 3600 * 1000).toISOString(), note: 'Call back after lunch (GM available).' }, { seed: true });
    if (ids['James Whitfield']) addCallback(state, { contactId: ids['James Whitfield'], at: new Date(Date.now() - 1 * 3600 * 1000).toISOString(), note: 'Send pricing then call — OVERDUE demo.' }, { seed: true });
    return { ok: true, contacts: contacts.length };
  }

  function removeSeedData(state) {
    const n = arr => arr.length;
    const before = n(state.contacts) + n(state.calls) + n(state.callbacks) + n(state.dnc);
    ['contacts', 'calls', 'callbacks', 'dnc'].forEach(k => {
      state[k] = state[k].filter(r => !r.seed);
    });
    const after = n(state.contacts) + n(state.calls) + n(state.callbacks) + n(state.dnc);
    return { ok: true, removed: before - after };
  }

  /* ---------------- exports ---------------- */

  return {
    VERSION, STORAGE_KEY, DISPOSITIONS, STATUSES, DIRECTIONS,
    blankState, load, save, memStorage,
    uid, nowISO, normPhone, phonesMatch, esc, fmtDur, fmtDT, localDay,
    findContact, findContactByPhone, addContact, updateContact, deleteContact,
    isDNC, addDNC, removeDNC,
    logCall, deleteCall, DISPOSITION_STATUS,
    addCallback, completeCallback, rescheduleCallback, deleteCallback, pendingCallbacks,
    dashboard, buildQueue,
    parseCSV, importContactsCSV, exportContactsCSV, exportCallsCSV,
    seedSampleData, removeSeedData
  };
});
