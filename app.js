/* VQ Call Center CRM — UI layer. Requires store.js (VQCRM) loaded first. */
(function () {
  'use strict';
  const S = window.VQCRM;
  const $ = id => document.getElementById(id);
  const esc = S.esc;

  let state;
  const persist = () => S.save(state);
  const selected = new Set();
  let queue = null;       // power-dialer session {list, idx, done, summary}
  let queueReturn = false; // after dialer closes, advance queue
  let importRows = null;   // staged CSV text for confirm

  /* ---------------- toast / modal / drawer ---------------- */

  let toastTimer = null;
  function toast(msg, isErr) {
    const t = $('toast');
    t.textContent = msg;
    t.className = 'toast' + (isErr ? ' err' : '');
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 3200);
  }

  function openModal(html) { $('modalCard').innerHTML = html; $('modal').classList.remove('hidden'); }
  function closeModal() { $('modal').classList.add('hidden'); }
  $('modal').addEventListener('click', e => { if (e.target === $('modal')) closeModal(); });

  function openDrawer(contactId) {
    const c = S.findContact(state, contactId);
    if (!c) return;
    $('drawerTitle').textContent = c.name;
    $('drawerBody').innerHTML = drawerHTML(c);
    wireDrawer(c);
    $('drawer').classList.remove('hidden');
  }
  function closeDrawer() { $('drawer').classList.add('hidden'); }
  $('drawerClose').addEventListener('click', closeDrawer);

  /* ---------------- boot ---------------- */

  function boot() {
    const loaded = S.load(); // default localStorage backend
    state = loaded.state;
    if (loaded.dirty) persist();
    if (!state.agent) state.agent = 'Agent 1';
    $('agentName').value = state.agent;
    $('agentName').addEventListener('change', e => {
      state.agent = e.target.value.trim() || 'Agent 1';
      persist(); render();
    });
    // tabs
    $('tabs').addEventListener('click', e => {
      const b = e.target.closest('button[data-tab]');
      if (!b) return;
      document.querySelectorAll('.tabs button').forEach(x => x.classList.remove('active'));
      b.classList.add('active');
      document.querySelectorAll('.tab').forEach(x => x.classList.remove('active'));
      $('tab-' + b.dataset.tab).classList.add('active');
      renderTab(b.dataset.tab);
    });
    wireContacts(); wireDialer(); wireCallbacks(); wireLog(); wireDNC(); wireData(); wireFilters();
    render();
    setInterval(renderBadge, 60000); // keep callback reminders fresh
  }

  function render() {
    renderBadge();
    const active = document.querySelector('.tabs button.active').dataset.tab;
    renderTab(active);
  }

  function renderTab(tab) {
    ({ dashboard: renderDashboard, contacts: renderContacts, dialer: renderDialer,
       callbacks: renderCallbacks, log: renderLog, dnc: renderDNC, data: renderData })[tab]();
  }

  function renderBadge() {
    const pend = S.pendingCallbacks(state);
    const over = pend.filter(p => p.overdue).length;
    $('pendingCount').textContent = pend.length;
    $('pendingBadge').style.borderColor = over ? 'var(--warn)' : '';
    const b = $('reminderBanner');
    if (over > 0) {
      b.classList.remove('hidden');
      b.innerHTML = `⚠️ <b>${over}</b> overdue callback${over > 1 ? 's' : ''}. ` +
        `<button class="btn small" onclick="document.querySelector('[data-tab=callbacks]').click()">View callbacks</button>`;
    } else b.classList.add('hidden');
  }

  /* ---------------- dashboard ---------------- */

  function renderDashboard() {
    const d = S.dashboard(state);
    $('stCalls').textContent = d.callsToday;
    $('stCallsSub').textContent = `${d.outboundToday} out · ${d.inboundToday} in`;
    $('stTalk').textContent = d.talkTimeFmt;
    $('stAvg').textContent = `avg ${S.fmtDur(d.avgCallSec)} / call`;
    $('stRate').textContent = d.connectionRate + '%';
    $('stCb').textContent = d.pendingCallbacks;
    $('stCbSub').textContent = d.overdueCallbacks ? `⚠️ ${d.overdueCallbacks} overdue` : 'all on time';
    $('stMissed').textContent = d.missedToday;
    $('stContacts').textContent = d.totalContacts;
    $('stPipeline').textContent = S.STATUSES.map(s => `${d.statusCounts[s] || 0} ${s}`).join(' · ');
    $('stContacts').textContent = d.totalContacts;
    // disposition chart
    const max = Math.max(1, ...Object.values(d.byDisposition));
    $('dispChart').innerHTML = S.DISPOSITIONS.map(dp => {
      const n = d.byDisposition[dp] || 0;
      return `<div class="bar-row"><span class="bar-lbl">${esc(dp)}</span>` +
        `<span class="bar" style="width:${Math.round(n / max * 100)}%"></span>` +
        `<span class="bar-n">${n}</span></div>`;
    }).join('');
    // upcoming callbacks
    const pend = S.pendingCallbacks(state).slice(0, 6);
    $('dashCallbacks').innerHTML = pend.length ? pend.map(p => {
      const c = p.contact;
      return `<div class="row"><span>${p.overdue ? '<span class="overdue-flag">OVERDUE</span> ' : ''}` +
        `<b>${esc(c ? c.name : '(deleted)')}</b> · ${esc(S.fmtDT(p.cb.at))}` +
        (p.cb.note ? `<br><span class="muted">${esc(p.cb.note)}</span>` : '') + `</span>` +
        `<button class="btn small" data-call="${c ? c.id : ''}">☎ Call</button></div>`;
    }).join('') : '<p class="muted">No pending callbacks. 🎉</p>';
    // recent activity
    const recent = [...state.calls].sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 8);
    $('recentActivity').innerHTML = recent.length ? recent.map(k => {
      const c = S.findContact(state, k.contactId);
      return `<div class="row"><span><span class="disp">${esc(k.disposition)}</span> ` +
        `<b>${esc(c ? c.name : '(deleted)')}</b> ` +
        `<span class="muted">${k.direction === 'outbound' ? '⬆ out' : '⬇ in'} · ${S.fmtDur(k.durationSec)} · ${esc(k.agent)}</span></span>` +
        `<span class="muted">${esc(S.fmtDT(k.at))}</span></div>`;
    }).join('') : '<p class="muted">No calls logged yet.</p>';
    // wire dash call buttons
    $('dashCallbacks').querySelectorAll('[data-call]').forEach(b =>
      b.addEventListener('click', () => b.dataset.call && openDialer(b.dataset.call)));
  }

  /* ---------------- contacts ---------------- */

  function wireFilters() {
    ['contactSearch', 'contactStatusFilter', 'contactTagFilter'].forEach(id =>
      $(id).addEventListener('input', renderContacts));
    $('logDispFilter').innerHTML = '<option value="">All dispositions</option>' +
      S.DISPOSITIONS.map(d => `<option>${esc(d)}</option>`).join('');
  }

  function filteredContacts() {
    const q = $('contactSearch').value.trim().toLowerCase();
    const st = $('contactStatusFilter').value;
    const tg = $('contactTagFilter').value.trim().toLowerCase();
    return state.contacts.filter(c => {
      if (st && c.status !== st) return false;
      if (tg && !(c.tags || []).some(t => t.toLowerCase().includes(tg))) return false;
      if (q) {
        const hay = [c.name, c.phone, c.email, c.company, (c.tags || []).join(' ')]
          .join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  }

  function renderContacts() {
    const list = filteredContacts();
    $('contactsBody').innerHTML = list.map(c => {
      const dnc = S.isDNC(state, c.phone);
      return `<tr class="${c.status === 'DNC' ? 'dnc-row' : ''}">` +
        `<td><input type="checkbox" data-sel="${c.id}" ${selected.has(c.id) ? 'checked' : ''}></td>` +
        `<td><a href="#" data-open="${c.id}"><b>${esc(c.name)}</b></a>${c.seed ? ' <span class="tag">sample</span>' : ''}</td>` +
        `<td><a href="tel:${esc(c.phone.replace(/\s/g, ''))}">${esc(c.phone)}</a></td>` +
        `<td>${esc(c.company)}</td>` +
        `<td><select data-status="${c.id}" class="status st-${c.status}">` +
          S.STATUSES.map(s => `<option ${s === c.status ? 'selected' : ''}>${s}</option>`).join('') +
        `</select></td>` +
        `<td>${(c.tags || []).map(t => `<span class="tag">${esc(t)}</span>`).join('')}</td>` +
        `<td class="muted">${esc(S.fmtDT(c.lastCallAt))}</td>` +
        `<td style="white-space:nowrap">` +
          `<button class="btn small" data-call="${c.id}" ${dnc ? 'disabled title="On DNC list"' : ''}>☎</button> ` +
          `<button class="btn small" data-missed="${c.id}" title="Log missed call">📵</button> ` +
          `<button class="btn small" data-edit="${c.id}">✎</button>` +
        `</td></tr>`;
    }).join('');
    $('contactsCount').textContent = `${list.length} of ${state.contacts.length} contacts`;
    $('deleteSelectedBtn').classList.toggle('hidden', selected.size === 0);
    $('deleteSelectedBtn').textContent = `Delete selected (${selected.size})`;
    $('selectAll').checked = list.length > 0 && list.every(c => selected.has(c.id));

    $('contactsBody').querySelectorAll('[data-sel]').forEach(cb =>
      cb.addEventListener('change', () => {
        cb.checked ? selected.add(cb.dataset.sel) : selected.delete(cb.dataset.sel);
        renderContacts();
      }));
    $('contactsBody').querySelectorAll('[data-open]').forEach(a =>
      a.addEventListener('click', e => { e.preventDefault(); openDrawer(a.dataset.open); }));
    $('contactsBody').querySelectorAll('[data-call]').forEach(b =>
      b.addEventListener('click', () => openDialer(b.dataset.call)));
    $('contactsBody').querySelectorAll('[data-missed]').forEach(b =>
      b.addEventListener('click', () => missedCallModal(b.dataset.missed)));
    $('contactsBody').querySelectorAll('[data-edit]').forEach(b =>
      b.addEventListener('click', () => contactFormModal(b.dataset.edit)));
    $('contactsBody').querySelectorAll('[data-status]').forEach(sel =>
      sel.addEventListener('change', () => {
        S.updateContact(state, sel.dataset.status, { status: sel.value });
        persist(); renderContacts(); renderBadge();
      }));
  }

  function wireContacts() {
    $('addContactBtn').addEventListener('click', () => contactFormModal(null));
    $('selectAll').addEventListener('change', e => {
      filteredContacts().forEach(c => e.target.checked ? selected.add(c.id) : selected.delete(c.id));
      renderContacts();
    });
    $('deleteSelectedBtn').addEventListener('click', () => {
      if (!selected.size || !confirm(`Delete ${selected.size} selected contact(s)?`)) return;
      [...selected].forEach(id => S.deleteContact(state, id));
      selected.clear(); persist(); render();
      toast('Deleted selected contacts.');
    });
  }

  function contactFormModal(id) {
    const c = id ? S.findContact(state, id) : null;
    openModal(`
      <h3>${c ? 'Edit contact' : 'Add contact'}</h3>
      <div class="form-row">
        <label>Name*<br><input id="fName" value="${esc(c ? c.name : '')}"></label>
        <label>Phone*<br><input id="fPhone" type="tel" value="${esc(c ? c.phone : '')}"></label>
      </div>
      <div class="form-row">
        <label>Email<br><input id="fEmail" type="email" value="${esc(c ? c.email : '')}"></label>
        <label>Company<br><input id="fCompany" value="${esc(c ? c.company : '')}"></label>
      </div>
      <div class="form-row">
        <label>Status<br><select id="fStatus">${S.STATUSES.map(s =>
          `<option ${c && c.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
        <label>Tags (; separated)<br><input id="fTags" value="${esc(c ? (c.tags || []).join('; ') : '')}"></label>
      </div>
      <label class="muted">Notes<br><textarea id="fNotes" rows="3">${esc(c ? c.notes : '')}</textarea></label>
      <div class="modal-actions">
        <button class="btn" id="mCancel">Cancel</button>
        <button class="btn primary" id="mSave">${c ? 'Save' : 'Add'}</button>
      </div>`);
    $('mCancel').addEventListener('click', closeModal);
    $('mSave').addEventListener('click', () => {
      const data = { name: $('fName').value, phone: $('fPhone').value,
        email: $('fEmail').value, company: $('fCompany').value,
        status: $('fStatus').value, tags: $('fTags').value, notes: $('fNotes').value };
      const r = c ? S.updateContact(state, c.id, data) : S.addContact(state, data);
      if (!r.ok) { toast(r.error, true); return; }
      persist(); closeModal(); render();
      toast(c ? 'Contact updated.' : 'Contact added.');
    });
  }

  /* ---------------- screen-pop drawer ---------------- */

  function drawerHTML(c) {
    const calls = state.calls.filter(k => k.contactId === c.id)
      .sort((a, b) => new Date(b.at) - new Date(a.at));
    const cbs = state.callbacks.filter(cb => cb.contactId === c.id && !cb.done)
      .sort((a, b) => new Date(a.at) - new Date(b.at));
    const dnc = S.isDNC(state, c.phone);
    return `
      <div class="kv"><b>Phone</b><span><a href="tel:${esc(c.phone.replace(/\s/g, ''))}">${esc(c.phone)}</a>${dnc ? ' <span class="status st-DNC">DNC</span>' : ''}</span></div>
      <div class="kv"><b>Company</b><span>${esc(c.company) || '—'}</span></div>
      <div class="kv"><b>Email</b><span>${esc(c.email) || '—'}</span></div>
      <div class="kv"><b>Status</b><span><span class="status st-${c.status}">${esc(c.status)}</span></span></div>
      <div class="kv"><b>Tags</b><span>${(c.tags || []).map(t => `<span class="tag">${esc(t)}</span>`).join('') || '—'}</span></div>
      <div class="field"><label>Notes</label>
        <textarea id="dNotes" rows="3">${esc(c.notes)}</textarea>
        <button class="btn small" id="dSaveNotes">Save notes</button></div>
      <div class="field"><label>Edit tags (; separated)</label>
        <input type="text" id="dTags" value="${esc((c.tags || []).join('; '))}" style="width:100%">
        <button class="btn small" id="dSaveTags" style="margin-top:.3rem">Save tags</button></div>
      <div class="field" style="display:flex;gap:.4rem;flex-wrap:wrap">
        <button class="btn primary" id="dCall" ${dnc ? 'disabled' : ''}>☎ Call now</button>
        <button class="btn" id="dCallback">⏰ Schedule callback</button>
        <button class="btn" id="dMissed">📵 Log missed call</button>
      </div>
      ${cbs.length ? `<h3>Open callbacks</h3>` + cbs.map(cb =>
        `<div class="hist-item">${esc(S.fmtDT(cb.at))} — ${esc(cb.note || '')}</div>`).join('') : ''}
      <h3>Call history (${calls.length})</h3>
      ${calls.length ? calls.slice(0, 20).map(k =>
        `<div class="hist-item"><span class="disp">${esc(k.disposition)}</span> ` +
        `<span class="muted">${k.direction === 'outbound' ? '⬆' : '⬇'} ${S.fmtDur(k.durationSec)} · ${esc(k.agent)} · ${esc(S.fmtDT(k.at))}</span>` +
        (k.notes ? `<br>${esc(k.notes)}` : '') +
        ((k.tags || []).length ? `<br>${k.tags.map(t => `<span class="tag">${esc(t)}</span>`).join('')}` : '') +
        `</div>`).join('') : '<p class="muted">No calls yet.</p>'}`;
  }

  function wireDrawer(c) {
    $('dSaveNotes').addEventListener('click', () => {
      S.updateContact(state, c.id, { notes: $('dNotes').value });
      persist(); toast('Notes saved.');
    });
    $('dSaveTags').addEventListener('click', () => {
      S.updateContact(state, c.id, { tags: $('dTags').value });
      persist(); render(); openDrawer(c.id); toast('Tags saved.');
    });
    $('dCall').addEventListener('click', () => { closeDrawer(); openDialer(c.id); });
    $('dCallback').addEventListener('click', () => callbackFormModal(c.id));
    $('dMissed').addEventListener('click', () => missedCallModal(c.id));
  }

  /* ---------------- dialer (call-logging panel) ----------------
     Honest simulated dialer: no telephony. Agent dials on their own phone
     via the tel: link, tracks talk time here, then logs the disposition. */

  let dialTimer = null, dialStart = null, dialContactId = null;

  function openDialer(contactId) {
    const c = S.findContact(state, contactId);
    if (!c) return;
    if (S.isDNC(state, c.phone)) { toast('Blocked: number is on the DNC list.', true); return; }
    dialContactId = contactId;
    stopDialTimer();
    $('dialerCard').innerHTML = `
      <h3>☎ Call panel <span class="muted" style="font-weight:400">— demo dialer, no real telephony</span></h3>
      <p class="center"><b style="font-size:1.1rem">${esc(c.name)}</b><br>
      <span class="big-phone">${esc(c.phone)}</span></p>
      <p class="center"><a class="btn primary" href="tel:${esc(c.phone.replace(/\s/g, ''))}">📱 Dial on my phone</a></p>
      <p class="muted center">Dial on your own phone, then track &amp; log the outcome here.</p>
      <div class="call-timer" id="dialClock">0:00</div>
      <div class="center" style="display:flex;gap:.5rem;justify-content:center;flex-wrap:wrap">
        <button class="btn primary" id="dialConnect">✓ Connected — start timer</button>
        <button class="btn" id="dialMissed">📵 Log missed call</button>
        <button class="btn" id="dialClose">✕ Close</button>
      </div>
      <div id="dialOutcome" class="hidden"></div>`;
    $('dialerModal').classList.remove('hidden');
    $('dialConnect').addEventListener('click', () => {
      dialStart = Date.now();
      dialTimer = setInterval(() => {
        $('dialClock').textContent = S.fmtDur((Date.now() - dialStart) / 1000);
      }, 500);
      $('dialOutcome').classList.remove('hidden');
      $('dialOutcome').innerHTML = dispositionFormHTML(Math.round((Date.now() - dialStart) / 1000));
      wireDispositionForm(c, false);
      $('dialConnect').disabled = true;
    });
    $('dialMissed').addEventListener('click', () => missedCallModal(contactId, true));
    $('dialClose').addEventListener('click', closeDialer);
  }

  function stopDialTimer() {
    if (dialTimer) { clearInterval(dialTimer); dialTimer = null; }
  }

  function closeDialer(logged) {
    stopDialTimer();
    $('dialerModal').classList.add('hidden');
    dialContactId = null;
    if (logged && queueReturn === 'armed') { queueReturn = false; queueAdvance(); }
    else queueReturn = false;
  }

  function dispositionFormHTML(presetSec) {
    return `
      <h3 style="margin-top:1rem">Log outcome</h3>
      <div class="disp-grid">
        ${S.DISPOSITIONS.map((d, i) =>
          `<label><input type="radio" name="disp" value="${esc(d)}" ${i === 0 ? 'checked' : ''}> ${esc(d)}</label>`).join('')}
      </div>
      <div class="form-row">
        <label>Duration (sec)<br><input id="oDur" type="number" min="0" value="${presetSec || 0}"></label>
        <label>Tags (; separated)<br><input id="oTags" type="text" placeholder="e.g. pricing-request"></label>
      </div>
      <div id="cbWhenWrap" class="hidden">
        <label class="muted">Callback date/time<br>
        <input id="oCbAt" type="datetime-local"></label>
        <input id="oCbNote" type="text" placeholder="Callback note (optional)" style="width:100%;margin-top:.4rem">
      </div>
      <label class="muted">Notes<br><textarea id="oNotes" rows="2"></textarea></label>
      <div class="modal-actions">
        <button class="btn" id="oCancel">Cancel</button>
        <button class="btn primary" id="oSave">✓ Log call</button>
      </div>`;
  }

  function wireDispositionForm(c, fromQueue) {
    document.querySelectorAll('input[name=disp]').forEach(r =>
      r.addEventListener('change', () =>
        $('cbWhenWrap').classList.toggle('hidden',
          document.querySelector('input[name=disp]:checked').value !== 'Callback Scheduled')));
    $('oCancel').addEventListener('click', closeDialer);
    $('oSave').addEventListener('click', () => {
      const disp = document.querySelector('input[name=disp]:checked').value;
      const dur = Math.max(0, Math.round(Number($('oDur').value) || 0));
      let cbAt = null, cbNote = '';
      if (disp === 'Callback Scheduled') {
        if (!$('oCbAt').value) { toast('Pick a callback date/time.', true); return; }
        cbAt = new Date($('oCbAt').value).toISOString();
        cbNote = $('oCbNote').value.trim();
      }
      const r = S.logCall(state, {
        contactId: c.id, direction: 'outbound', disposition: disp,
        durationSec: dur, notes: $('oNotes').value.trim(),
        tags: $('oTags').value, agent: state.agent,
        callbackAt: cbAt, callbackNote: cbNote
      });
      if (!r.ok) { toast(r.error, true); return; }
      persist(); closeDialer(true); render();
      toast(`Call logged: ${disp} (${S.fmtDur(dur)}).`);
    });
  }

  function missedCallModal(contactId, fromDialer) {
    const c = S.findContact(state, contactId);
    if (!c) return;
    openModal(`
      <h3>📵 Log missed call — ${esc(c.name)}</h3>
      <p class="muted">Inbound call you couldn't pick up. It'll appear as a hot follow-up on the dashboard.</p>
      <label class="muted">Note<br><textarea id="mNotes" rows="2" placeholder="e.g. rang twice, no voicemail"></textarea></label>
      <div class="modal-actions">
        <button class="btn" id="mCancel">Cancel</button>
        <button class="btn primary" id="mSave">Log missed call</button>
      </div>`);
    $('mCancel').addEventListener('click', () => { closeModal(); if (fromDialer) openDialer(contactId); });
    $('mSave').addEventListener('click', () => {
      const r = S.logCall(state, { contactId: c.id, direction: 'inbound',
        disposition: 'Missed', durationSec: 0,
        notes: $('mNotes').value.trim(), agent: state.agent });
      if (!r.ok) { toast(r.error, true); return; }
      persist(); closeModal();
      if (fromDialer) { closeDialer(true); }
      render(); toast('Missed call logged — follow up soon.');
    });
  }

  /* ---------------- power dialer queue ---------------- */

  function wireDialer() {
    const preview = () => {
      const q = S.buildQueue(state, queueFilter());
      $('queuePreview').textContent = q.length
        ? `${q.length} contact(s) match — least-recently-called first.`
        : 'No contacts match these filters.';
    };
    ['queueTag', 'queueSkipHrs'].forEach(id => $(id).addEventListener('input', preview));
    $('queueStatuses').addEventListener('change', preview);
    $('startQueueBtn').addEventListener('click', () => {
      const list = S.buildQueue(state, queueFilter());
      if (!list.length) { toast('Queue is empty — adjust filters.', true); return; }
      queue = { list, idx: 0, done: 0, logged: [] };
      $('dialerSetup').classList.add('hidden');
      $('dialerRun').classList.remove('hidden');
      $('queueDone2').classList.add('hidden');
      renderQueueCard();
      preview();
    });
    $('queueSkipBtn').addEventListener('click', () => queueAdvance(true));
    $('queuePrevBtn').addEventListener('click', () => {
      if (queue && queue.idx > 0) { queue.idx--; renderQueueCard(); }
    });
    $('queueEndBtn').addEventListener('click', endQueue);
    $('queueAgainBtn').addEventListener('click', () => {
      $('dialerRun').classList.add('hidden');
      $('dialerSetup').classList.remove('hidden');
      queue = null;
    });
    preview();
  }

  function queueFilter() {
    return {
      statuses: [...$('queueStatuses').selectedOptions].map(o => o.value),
      tag: $('queueTag').value,
      excludeCalledWithinHrs: Number($('queueSkipHrs').value) || 0
    };
  }

  function renderDialer() {
    if (!queue) { $('dialerSetup').classList.remove('hidden'); $('dialerRun').classList.add('hidden'); }
    else renderQueueCard();
  }

  function renderQueueCard() {
    if (!queue) return;
    if (queue.idx >= queue.list.length) { endQueue(true); return; }
    const c = queue.list[queue.idx];
    const calls = state.calls.filter(k => k.contactId === c.id)
      .sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 3);
    $('queuePos').textContent = queue.idx + 1;
    $('queueTotal').textContent = queue.list.length;
    $('queueDone').textContent = queue.done;
    $('queueCard').innerHTML = `
      <div class="kv"><b>Name</b><span><b>${esc(c.name)}</b>${c.seed ? ' <span class="tag">sample</span>' : ''}</span></div>
      <div class="kv"><b>Phone</b><span class="big-phone" style="text-align:left">${esc(c.phone)}</span></div>
      <div class="kv"><b>Company</b><span>${esc(c.company) || '—'}</span></div>
      <div class="kv"><b>Status</b><span><span class="status st-${c.status}">${esc(c.status)}</span></span></div>
      <div class="kv"><b>Tags</b><span>${(c.tags || []).map(t => `<span class="tag">${esc(t)}</span>`).join('') || '—'}</span></div>
      ${c.notes ? `<p class="muted">${esc(c.notes)}</p>` : ''}
      ${calls.length ? '<b class="muted">Last calls:</b>' + calls.map(k =>
        `<div class="hist-item"><span class="disp">${esc(k.disposition)}</span> <span class="muted">${esc(S.fmtDT(k.at))}${k.notes ? ' — ' + esc(k.notes) : ''}</span></div>`).join('') : '<p class="muted">No prior calls.</p>'}
      <div class="center" style="display:flex;gap:.5rem;justify-content:center;margin-top:.8rem;flex-wrap:wrap">
        <a class="btn primary" href="tel:${esc(c.phone.replace(/\s/g, ''))}">📱 Dial on my phone</a>
        <button class="btn primary" id="qLog">✓ Log outcome</button>
        <button class="btn" id="qPop">👤 Full profile</button>
      </div>`;
    $('qLog').addEventListener('click', () => { queueReturn = 'armed'; openDialer(c.id); });
    $('qPop').addEventListener('click', () => openDrawer(c.id));
  }

  function queueAdvance(skipped) {
    if (!queue) return;
    if (!skipped) queue.done++;
    queue.idx++;
    if (queue.idx >= queue.list.length) endQueue(true);
    else renderQueueCard();
  }

  function endQueue(finished) {
    if (!queue) return;
    $('queueCard').innerHTML = '';
    $('queueDone2').classList.remove('hidden');
    $('queueSummary').innerHTML =
      `<p>${finished ? 'Queue complete.' : 'Session ended.'} ` +
      `Dispositioned <b>${queue.done}</b> of ${queue.list.length} contacts.</p>`;
    queue = null;
    renderBadge();
  }

  /* ---------------- callbacks ---------------- */

  function callbackFormModal(contactId) {
    const options = state.contacts
      .filter(c => c.status !== 'DNC' && !S.isDNC(state, c.phone))
      .map(c => `<option value="${c.id}" ${c.id === contactId ? 'selected' : ''}>${esc(c.name)} — ${esc(c.phone)}</option>`).join('');
    const def = new Date(Date.now() + 3600e3);
    const pad = n => String(n).padStart(2, '0');
    const defVal = `${def.getFullYear()}-${pad(def.getMonth() + 1)}-${pad(def.getDate())}T${pad(def.getHours())}:${pad(def.getMinutes())}`;
    openModal(`
      <h3>⏰ Schedule callback</h3>
      <div class="form-row"><label>Contact<br><select id="cbContact">${options}</select></label></div>
      <div class="form-row"><label>When<br><input id="cbAt" type="datetime-local" value="${defVal}"></label></div>
      <label class="muted">Note<br><input id="cbNote" type="text" style="width:100%" placeholder="e.g. call after lunch"></label>
      <div class="modal-actions">
        <button class="btn" id="mCancel">Cancel</button>
        <button class="btn primary" id="mSave">Schedule</button>
      </div>`);
    $('mCancel').addEventListener('click', closeModal);
    $('mSave').addEventListener('click', () => {
      const r = S.addCallback(state, { contactId: $('cbContact').value,
        at: $('cbAt').value, note: $('cbNote').value.trim() });
      if (!r.ok) { toast(r.error, true); return; }
      persist(); closeModal(); render();
      toast('Callback scheduled for ' + S.fmtDT(r.callback.at));
    });
  }

  function wireCallbacks() {
    $('schedCbBtn').addEventListener('click', () => callbackFormModal(null));
  }

  function renderCallbacks() {
    const pend = S.pendingCallbacks(state);
    const doneList = state.callbacks.filter(cb => cb.done)
      .sort((a, b) => new Date(b.doneAt) - new Date(a.doneAt)).slice(0, 20);
    const row = (cb, contact, isDone) => `
      <tr class="${!isDone && new Date(cb.at).getTime() < Date.now() ? 'overdue' : ''}">
        <td>${!isDone && new Date(cb.at).getTime() < Date.now() ? '<span class="overdue-flag">OVERDUE</span> ' : ''}${esc(S.fmtDT(cb.at))}</td>
        <td>${esc(contact ? contact.name : '(deleted)')}</td>
        <td>${esc(contact ? contact.phone : '—')}</td>
        <td>${esc(cb.note)}</td>
        <td>${isDone ? '✅ Done' : '⏳ Pending'}</td>
        <td style="white-space:nowrap">
          ${!isDone ? `<button class="btn small" data-cbdone="${cb.id}">✓ Done</button>
          <button class="btn small" data-cbresched="${cb.id}">🕐 Reschedule</button>
          ${contact ? `<button class="btn small" data-cbcall="${contact.id}">☎</button>` : ''}` : ''}
          <button class="btn small danger" data-cbdel="${cb.id}">✕</button>
        </td></tr>`;
    $('callbacksBody').innerHTML =
      pend.map(p => row(p.cb, p.contact, false)).join('') +
      doneList.map(cb => row(cb, S.findContact(state, cb.contactId), true)).join('') ||
      '<tr><td colspan="6" class="muted">No callbacks scheduled.</td></tr>';

    $('callbacksBody').querySelectorAll('[data-cbdone]').forEach(b =>
      b.addEventListener('click', () => { S.completeCallback(state, b.dataset.cbdone); persist(); render(); toast('Callback marked done.'); }));
    $('callbacksBody').querySelectorAll('[data-cbdel]').forEach(b =>
      b.addEventListener('click', () => { if (confirm('Delete this callback?')) { S.deleteCallback(state, b.dataset.cbdel); persist(); render(); } }));
    $('callbacksBody').querySelectorAll('[data-cbcall]').forEach(b =>
      b.addEventListener('click', () => openDialer(b.dataset.cbcall)));
    $('callbacksBody').querySelectorAll('[data-cbresched]').forEach(b =>
      b.addEventListener('click', () => {
        const cb = state.callbacks.find(x => x.id === b.dataset.cbresched);
        openModal(`<h3>Reschedule callback</h3>
          <input id="rsAt" type="datetime-local" style="width:100%">
          <div class="modal-actions"><button class="btn" id="mCancel">Cancel</button>
          <button class="btn primary" id="mSave">Save</button></div>`);
        $('mCancel').addEventListener('click', closeModal);
        $('mSave').addEventListener('click', () => {
          const r = S.rescheduleCallback(state, cb.id, $('rsAt').value);
          if (!r.ok) { toast(r.error, true); return; }
          persist(); closeModal(); render(); toast('Rescheduled.');
        });
      }));
  }

  /* ---------------- call log ---------------- */

  function wireLog() {
    ['logSearch', 'logDispFilter', 'logDirFilter', 'logDateFilter'].forEach(id =>
      $(id).addEventListener('input', renderLog));
    $('clearLogDateBtn').addEventListener('click', () => { $('logDateFilter').value = ''; renderLog(); });
    $('exportCallsBtn').addEventListener('click', () => download('call-log.csv', S.exportCallsCSV(state)));
  }

  function renderLog() {
    const q = $('logSearch').value.trim().toLowerCase();
    const dp = $('logDispFilter').value, dr = $('logDirFilter').value, dt = $('logDateFilter').value;
    const list = [...state.calls]
      .sort((a, b) => new Date(b.at) - new Date(a.at))
      .filter(k => {
        if (dp && k.disposition !== dp) return false;
        if (dr && k.direction !== dr) return false;
        if (dt && S.localDay(k.at) !== dt) return false;
        if (q) {
          const c = S.findContact(state, k.contactId);
          const hay = [c ? c.name : '', c ? c.phone : '', k.notes, (k.tags || []).join(' ')].join(' ').toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    $('logBody').innerHTML = list.slice(0, 300).map(k => {
      const c = S.findContact(state, k.contactId);
      return `<tr><td class="muted">${esc(S.fmtDT(k.at))}</td>
        <td><b>${esc(c ? c.name : '(deleted)')}</b><br><span class="muted">${esc(c ? c.phone : '')}</span></td>
        <td class="${k.direction === 'outbound' ? 'dir-out' : 'dir-in'}">${k.direction === 'outbound' ? '⬆ Out' : '⬇ In'}</td>
        <td><span class="disp">${esc(k.disposition)}</span></td>
        <td>${S.fmtDur(k.durationSec)}</td><td class="muted">${esc(k.agent)}</td>
        <td>${esc(k.notes)}${(k.tags || []).map(t => ` <span class="tag">${esc(t)}</span>`).join('')}</td>
        <td><button class="btn small danger" data-delcall="${k.id}">✕</button></td></tr>`;
    }).join('');
    $('logCount').textContent = `${list.length} call(s)${list.length > 300 ? ' — showing latest 300' : ''}`;
    $('logBody').querySelectorAll('[data-delcall]').forEach(b =>
      b.addEventListener('click', () => {
        if (confirm('Delete this call record?')) { S.deleteCall(state, b.dataset.delcall); persist(); render(); }
      }));
  }

  /* ---------------- DNC ---------------- */

  function wireDNC() {
    $('addDncBtn').addEventListener('click', () => {
      const r = S.addDNC(state, $('dncPhone').value, $('dncReason').value.trim());
      if (!r.ok) { toast(r.error, true); return; }
      $('dncPhone').value = ''; $('dncReason').value = '';
      persist(); render(); toast('Added to DNC list.');
    });
  }

  function renderDNC() {
    $('dncBody').innerHTML = state.dnc.map(d =>
      `<tr><td><b>${esc(d.raw || d.phone)}</b></td><td>${esc(d.reason)}</td>` +
      `<td class="muted">${esc(S.fmtDT(d.addedAt))}</td>` +
      `<td><button class="btn small danger" data-rmdnc="${d.id}">Remove</button></td></tr>`).join('') ||
      '<tr><td colspan="4" class="muted">DNC list is empty.</td></tr>';
    $('dncBody').querySelectorAll('[data-rmdnc]').forEach(b =>
      b.addEventListener('click', () => {
        if (confirm('Remove from DNC list? (Outbound dialing will be allowed again.)')) {
          S.removeDNC(state, b.dataset.rmdnc); persist(); render();
        }
      }));
  }

  /* ---------------- data tab ---------------- */

  function download(name, text) {
    const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  function wireData() {
    $('expContactsBtn').addEventListener('click', () => download('contacts.csv', S.exportContactsCSV(state)));
    $('expCallsBtn').addEventListener('click', () => download('call-log.csv', S.exportCallsCSV(state)));
    $('previewImportBtn').addEventListener('click', () => {
      const file = $('importFile').files[0];
      const done = text => {
        importRows = text;
        const clone = JSON.parse(JSON.stringify(state));
        const r = S.importContactsCSV(clone, text);
        $('importPreview').classList.remove('hidden');
        if (!r.ok) { $('importSummary').innerHTML = `<span class="overdue-flag">${esc(r.error)}</span>`; importRows = null; return; }
        $('importSummary').innerHTML =
          `Would add <b>${r.added}</b>, skip <b>${r.skipped}</b> duplicate(s).` +
          (r.errors.length ? `<br><span class="overdue-flag">${r.errors.length} row error(s):</span> ${esc(r.errors.slice(0, 3).join(' | '))}${r.errors.length > 3 ? ' …' : ''}` : '');
      };
      if (file) { const fr = new FileReader(); fr.onload = () => done(fr.result); fr.readAsText(file); }
      else if ($('importText').value.trim()) done($('importText').value);
      else toast('Choose a file or paste CSV first.', true);
    });
    $('confirmImportBtn').addEventListener('click', () => {
      if (!importRows) return;
      const r = S.importContactsCSV(state, importRows);
      if (!r.ok) { toast(r.error, true); return; }
      importRows = null; $('importPreview').classList.add('hidden');
      $('importText').value = ''; $('importFile').value = '';
      persist(); render();
      toast(`Imported ${r.added} contact(s), skipped ${r.skipped}.`);
    });
    $('seedBtn').addEventListener('click', () => {
      S.seedSampleData(state); persist(); render();
      toast('Sample data loaded (marked "sample" — removable anytime).');
    });
    $('unseedBtn').addEventListener('click', () => {
      const r = S.removeSeedData(state); persist(); render();
      toast(`Removed ${r.removed} sample record(s).`);
    });
    $('wipeBtn').addEventListener('click', () => {
      if (confirm('WIPE ALL DATA? This cannot be undone.') && confirm('Really delete everything?')) {
        state = S.blankState(); state.agent = $('agentName').value || 'Agent 1';
        persist(); render(); toast('All data wiped.');
      }
    });
  }

  function renderData() {
    try {
      const bytes = (localStorage.getItem(S.STORAGE_KEY) || '').length;
      $('storageInfo').textContent =
        `${state.contacts.length} contacts · ${state.calls.length} calls · ` +
        `${state.callbacks.length} callbacks · ${state.dnc.length} DNC entries · ` +
        `≈${(bytes / 1024).toFixed(1)} KB in localStorage`;
    } catch (e) { $('storageInfo').textContent = 'Storage info unavailable.'; }
  }

  /* ---------------- go ---------------- */

  // Test hook (used by automated smoke tests; harmless in production).
  window.VQCRM_TEST = {
    renderTab, openDrawer, openDialer, dispositionFormHTML, drawerHTML,
    renderBadge, buildQueueUI: renderDialer,
    getState: () => state,
    setState: s => { state = s; persist(); render(); }
  };

  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
