/* Booking flow: services -> date and time -> details -> recap -> confirmation.
   Availability, slot holds and the booking itself all go through the API (see server/API.md). */
(function () {
  'use strict';

  var SERVICES = [
    { id: 'femme', name: 'Séance pour les femmes', desc: 'Écoute, soutien et massage bien-être ou massage énergétique Reiki. Une séance sur mesure, à votre rythme.', min: 90, price: 75 },
    { id: 'maman', name: 'Séance jeune maman', desc: 'Massage prénatal ou accompagnement postnatal.', min: 90, price: 75 },
    { id: 'enfant', name: 'Séance pour les enfants', desc: 'Massage bien-être et/ou énergétique Reiki. Apaiser les émotions, favoriser un sommeil plus serein.', min: 60, price: 50 },
    { id: 'bebe', name: 'Atelier massage bébé', desc: 'Atelier individuel, dès 2 mois.', min: 60, price: 60 }
  ];
  var RANGE_DAYS = 190; // the API accepts at most 200 days, the booking window is 6 months
  var TOKEN_KEY = 'mm_hold_token';
  var HOLD_KEY = 'mm_hold';

  /* ---------- helpers ---------- */
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var pad = function (n) { return String(n).padStart(2, '0'); };
  var keyOf = function (d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  var fromKey = function (k) { var p = k.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); };
  var addDays = function (d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; };
  var fmtTime = function (t) { var p = t.split(':'); return p[0].replace(/^0/, '') + 'h' + p[1]; };
  var addMin = function (t, min) { var p = t.split(':').map(Number); var s = p[0] * 60 + p[1] + min; return pad(Math.floor(s / 60)) + ':' + pad(s % 60); };
  var fmtDay = function (d, year) { return d.toLocaleDateString('fr-FR', Object.assign({ weekday: 'long', day: 'numeric', month: 'long' }, year ? { year: 'numeric' } : {})); };
  var svcById = function (id) { return SERVICES.find(function (s) { return s.id === id; }); };
  var dur = function (s) { return s.min === 90 ? '1h30' : '1h'; };
  var esc = function (v) { return String(v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var uuid = function () {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  };
  var store = {
    get: function (k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { sessionStorage.setItem(k, v); } catch (e) { /* private mode: the hold simply is not kept across a refresh */ } },
    del: function (k) { try { sessionStorage.removeItem(k); } catch (e) { /* see above */ } }
  };
  var TODAY = new Date(); TODAY.setHours(0, 0, 0, 0);

  var ICON = {
    pin: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>',
    clock: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    cal: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
    pay: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/></svg>'
  };

  /* ---------- state ---------- */
  var token = store.get(TOKEN_KEY);
  if (!token) { token = uuid(); store.set(TOKEN_KEY, token); }
  var B = { service: null, date: null, time: null, month: null, details: null, idemKey: null, step: 1, busy: false };
  var avail = {};        // { 'YYYY-MM-DD': ['09:30', ...] } from the API
  var availLoaded = false;
  var holdExpires = null; // ms timestamp, null when no hold is active
  var timerId = null;

  /* ---------- API ---------- */
  function api(method, url, body, headers) {
    var opts = { method: method, headers: Object.assign({ Accept: 'application/json' }, headers || {}) };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    return fetch(url, opts).then(function (r) {
      return r.text().then(function (t) {
        var data = null;
        try { data = t ? JSON.parse(t) : null; } catch (e) { data = null; }
        return { status: r.status, data: data };
      });
    });
  }

  function loadAvailability() {
    var from = keyOf(TODAY), to = keyOf(addDays(TODAY, RANGE_DAYS));
    return api('GET', '/api/availability?service=' + encodeURIComponent(B.service) + '&from=' + from + '&to=' + to, undefined, { 'X-Hold-Token': token })
      .then(function (r) {
        if (r.status !== 200 || !r.data) throw new Error('availability');
        avail = r.data.days || {};
        availLoaded = true;
      });
  }

  /* ---------- hold ---------- */
  function saveHold() {
    if (holdExpires) store.set(HOLD_KEY, JSON.stringify({ service: B.service, date: B.date, time: B.time }));
    else store.del(HOLD_KEY);
  }
  function setHoldExpiry(iso) {
    holdExpires = iso ? Date.parse(iso) : null;
    saveHold();
    clearInterval(timerId);
    if (holdExpires) { timerId = setInterval(tick, 1000); }
    tick();
  }
  function tick() {
    var boxes = [['holdBox', 'holdText'], ['holdBox3', 'holdText3'], ['holdBox4', 'holdText4']];
    var show = B.step >= 2 && B.step <= 4 && B.time && holdExpires !== null;
    var left = holdExpires ? holdExpires - Date.now() : 0;
    var msg;
    if (!holdExpires || left <= 0) {
      msg = 'Votre créneau n’est plus réservé à votre nom. S’il est encore libre, vous pouvez quand même le confirmer.';
      if (holdExpires && left <= 0) clearInterval(timerId);
    } else {
      var m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
      msg = 'Créneau réservé pour vous pendant ' + (m > 0 ? m + ' min ' + pad(s) + ' s' : s + ' s');
    }
    boxes.forEach(function (b) {
      var box = $('#' + b[0]); if (!box) return;
      box.hidden = !show;
      if (show) $('#' + b[1]).textContent = msg;
    });
  }
  function releaseHold() {
    var had = holdExpires !== null;
    setHoldExpiry(null);
    if (had) api('DELETE', '/api/holds/' + encodeURIComponent(token)).catch(function () { /* the 10 minute TTL is the real guarantee */ });
  }
  function createHold(date, time) {
    return api('POST', '/api/holds', { token: token, service: B.service, date: date, time: time });
  }
  // No release on pagehide on purpose: a refresh fires it too, and the visitor must keep the slot.
  // An abandoned hold simply expires after its 10 minute TTL.

  /* ---------- rendering ---------- */
  function renderStepper(step) {
    var labels = ['Séance', 'Date', 'Coordonnées', 'Confirmation'];
    $('#stepper').innerHTML = labels.map(function (l, i) {
      var n = i + 1, cls = step === 5 ? 'done' : n === step ? 'on' : n < step ? 'done' : '';
      return '<span class="' + cls + '"' + (n === step ? ' aria-current="step"' : '') + '>' + n + '. ' + l + '</span>';
    }).join('');
  }

  function renderSide() {
    var s = B.service ? svcById(B.service) : null, rows = [];
    if (s) {
      rows.push('<li>' + ICON.clock + '<span><strong>' + dur(s) + '</strong></span></li>');
      rows.push('<li>' + ICON.pay + '<span><strong>' + s.price + ' €</strong><br>chèque ou espèces, en fin de séance</span></li>');
    }
    if (B.date && B.time && s) {
      rows.push('<li>' + ICON.cal + '<span><strong>' + fmtTime(B.time) + ' à ' + fmtTime(addMin(B.time, s.min)) + '</strong><br>' + esc(fmtDay(fromKey(B.date), true)) + '</span></li>');
    }
    rows.push('<li>' + ICON.pin + '<span>La Bruffière</span></li>');
    $('#bkSide').innerHTML =
      '<img src="/logo.png" alt="">' +
      '<div class="who">Marie Mauny</div>' +
      '<p class="h2like" style="font-family:\'Playfair Display\',serif;font-size:1.5rem;line-height:1.15;margin-top:-8px">' + (s ? esc(s.name) : 'Prendre rendez-vous') + '</p>' +
      (s ? '' : '<p class="empty">Choisissez une séance pour commencer.</p>') +
      '<ul>' + rows.join('') + '</ul>';
  }

  function renderServices() {
    $('#svcs').innerHTML = SERVICES.map(function (s) {
      return '<button type="button" class="svc" data-svc="' + s.id + '" aria-pressed="' + (B.service === s.id) + '">' +
        '<div class="t">' + esc(s.name) + '</div><div class="d">' + esc(s.desc) + '</div>' +
        '<div class="m"><span>' + dur(s) + '</span><b>' + s.price + ' €</b></div></button>';
    }).join('');
    $('#to2').disabled = !B.service;
  }

  var dayAvailable = function (d) { var k = keyOf(d); return !!(avail[k] && avail[k].length); };
  var availDates = function () { return Object.keys(avail).filter(function (k) { return avail[k].length; }).sort(); };

  function renderCal() {
    var m = B.month, first = new Date(m.getFullYear(), m.getMonth(), 1);
    var offset = (first.getDay() + 6) % 7, dim = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
    $('#monthLbl').textContent = first.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
    var html = ['lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.', 'dim.'].map(function (d) { return '<div class="dow" aria-hidden="true">' + d + '</div>'; }).join('');
    for (var i = 0; i < offset; i++) html += '<div></div>';
    for (var n = 1; n <= dim; n++) {
      var d = new Date(m.getFullYear(), m.getMonth(), n), k = keyOf(d), av = dayAvailable(d);
      var cls = ['day', av ? 'avail' : '', B.date === k ? 'sel' : '', k === keyOf(TODAY) ? 'today' : ''].join(' ');
      html += '<button type="button" class="' + cls + '" ' + (av ? 'data-day="' + k + '" aria-pressed="' + (B.date === k) + '"' : 'disabled') + ' aria-label="' + esc(fmtDay(d)) + (av ? '' : ' (indisponible)') + '">' + n + '</button>';
    }
    $('#cal').innerHTML = html;
    var dates = availDates();
    var lastM = dates.length ? fromKey(dates[dates.length - 1]) : TODAY;
    $('#prevM').disabled = m <= new Date(TODAY.getFullYear(), TODAY.getMonth(), 1);
    $('#nextM').disabled = m >= new Date(lastM.getFullYear(), lastM.getMonth(), 1) || !dates.length;
  }

  function renderTimes() {
    var box = $('#times'), pick = $('#pick');
    if (!B.date) { box.hidden = true; pick.classList.remove('has-date'); return; }
    var d = fromKey(B.date);
    box.hidden = false; pick.classList.add('has-date');
    var times = avail[B.date] || [];
    // our own held time is still listed (the API never hides it from the holder)
    box.innerHTML = '<h3>' + esc(fmtDay(d)) + '</h3><div class="list">' + (times.length ? times.map(function (t) {
      return B.time === t
        ? '<div class="pair"><span class="tb on" aria-current="true">' + fmtTime(t) + '</span><button type="button" class="tb go" id="to3">Suivant</button></div>'
        : '<button type="button" class="tb" data-time="' + t + '">' + fmtTime(t) + '</button>';
    }).join('') : '<p class="none">Plus de créneau ce jour-là.</p>') + '</div>';
  }

  function recapRows() {
    var s = svcById(B.service), d = fromKey(B.date), x = B.details;
    return '<div class="r"><span class="k">Séance</span><span class="v">' + esc(s.name) + '<small>' + dur(s) + ', ' + s.price + ' €</small></span></div>' +
      '<div class="r"><span class="k">Date</span><span class="v">' + esc(fmtDay(d, true)) + '<small>' + fmtTime(B.time) + ' à ' + fmtTime(addMin(B.time, s.min)) + '</small></span></div>' +
      '<div class="r"><span class="k">Lieu</span><span class="v">La Bruffière</span></div>' +
      '<div class="r"><span class="k">Règlement</span><span class="v">Chèque ou espèces<small>en fin de séance</small></span></div>' +
      '<div class="r"><span class="k">Vous</span><span class="v">' + esc(x.prenom) + '<small>' + esc(x.email) + ' · ' + esc(x.tel) + '</small></span></div>';
  }

  /* ---------- steps ---------- */
  function setAlert(id, msg) { var el = $('#' + id); if (el) el.textContent = msg || ''; }
  function clearAlerts() { ['pickError', 'formError', 'confirmError'].forEach(function (id) { setAlert(id, ''); }); }

  function showStep(n, focus) {
    B.step = n;
    clearAlerts();
    $$('[data-step]').forEach(function (el) { el.hidden = Number(el.dataset.step) !== n; });
    renderStepper(n); renderSide();
    if (n === 1) renderServices();
    if (n === 2) enterDateStep();
    if (n === 3 && B.details) fillForm();
    if (n === 4) $('#recap').innerHTML = recapRows();
    tick();
    scrollTo(0, 0);
    if (focus !== false) { var h = $('#h-' + n); if (h) h.focus({ preventScroll: true }); }
  }

  function enterDateStep() {
    $('#pickLoading').hidden = false; $('#pick').hidden = true; $('#noSlots').hidden = true;
    return loadAvailability().then(function () {
      $('#pickLoading').hidden = true;
      var dates = availDates();
      if (!dates.length) { $('#noSlots').hidden = false; return; }
      $('#pick').hidden = false;
      // keep the chosen day when it is still bookable, otherwise preselect the nearest available one
      if (!B.date || !avail[B.date] || !avail[B.date].length) {
        B.date = dates[0]; B.time = null;
      }
      if (B.time && (avail[B.date] || []).indexOf(B.time) < 0) B.time = null;
      var d = fromKey(B.date);
      B.month = new Date(d.getFullYear(), d.getMonth(), 1);
      renderCal(); renderTimes(); renderSide();
    }).catch(function () {
      $('#pickLoading').hidden = true;
      setAlert('pickError', 'Impossible de charger les disponibilités. Vérifiez votre connexion et réessayez.');
    });
  }

  function fillForm() {
    var f = $('#detailsForm');
    ['prenom', 'email', 'tel', 'ville', 'message'].forEach(function (k) { f.elements[k].value = B.details[k] || ''; });
  }
  var readForm = function () {
    var f = $('#detailsForm'), o = {};
    ['prenom', 'email', 'tel', 'ville', 'message'].forEach(function (k) { o[k] = f.elements[k].value.trim(); });
    return o;
  };

  var FIELD_LABELS = { prenom: 'Merci d’indiquer votre prénom.', email: 'Merci d’indiquer une adresse e-mail valide.', tel: 'Merci d’indiquer votre numéro de téléphone.', ville: 'Merci d’indiquer votre ville.', consent: 'Merci d’accepter le traitement de vos informations.' };
  function showFieldErrors(errs) {
    var first = null;
    ['prenom', 'email', 'tel', 'ville', 'consent'].forEach(function (k) {
      var input = $('#' + k), err = $('#e-' + k);
      var msg = errs && errs[k] ? errs[k] : '';
      err.textContent = msg;
      if (input) { if (msg) { input.setAttribute('aria-invalid', 'true'); first = first || input; } else input.removeAttribute('aria-invalid'); }
    });
    if (first) first.focus();
    return !!first;
  }
  var validateLocal = function (d, consent) {
    var e = {};
    if (!d.prenom) e.prenom = FIELD_LABELS.prenom;
    if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(d.email)) e.email = FIELD_LABELS.email;
    if (!d.tel) e.tel = FIELD_LABELS.tel;
    if (!d.ville) e.ville = FIELD_LABELS.ville;
    if (!consent) e.consent = FIELD_LABELS.consent;
    return e;
  };

  /* ---------- actions ---------- */
  function chooseService(id) {
    if (B.service !== id) {
      releaseHold();
      B.service = id; B.date = null; B.time = null; B.idemKey = null; availLoaded = false;
    }
    renderServices(); renderSide();
  }

  function chooseDay(k) {
    if (k === B.date) return;
    releaseHold(); // changing the date frees the slot held on the previous one
    B.date = k; B.time = null; B.idemKey = null;
    setAlert('pickError', '');
    renderCal(); renderTimes(); renderSide();
  }

  function chooseTime(t) {
    if (B.busy) return;
    B.busy = true; setAlert('pickError', '');
    $$('.tb[data-time]').forEach(function (b) { b.disabled = true; });
    createHold(B.date, t).then(function (r) {
      B.busy = false;
      if (r.status === 200 && r.data) {
        B.time = t; B.idemKey = null;
        setHoldExpiry(r.data.expiresAt);
        renderTimes(); renderSide(); tick();
        return;
      }
      setHoldExpiry(null);
      B.time = null;
      if (r.status === 409) setAlert('pickError', 'Ce créneau vient d’être pris. Choisissez-en un autre.');
      else if (r.status === 429) setAlert('pickError', 'Trop de créneaux sont en cours de réservation depuis votre connexion. Patientez quelques minutes et réessayez.');
      else setAlert('pickError', 'Impossible de réserver ce créneau pour le moment. Réessayez dans un instant.');
      return loadAvailability().then(function () {
        if (!avail[B.date] || !avail[B.date].length) { var ds = availDates(); B.date = ds[0] || null; }
        if (B.date) { var d = fromKey(B.date); B.month = new Date(d.getFullYear(), d.getMonth(), 1); renderCal(); }
        renderTimes(); renderSide();
      }).catch(function () { renderTimes(); });
    }).catch(function () {
      B.busy = false;
      setAlert('pickError', 'Connexion impossible. Vérifiez votre réseau et réessayez.');
      renderTimes();
    });
  }

  function confirmBooking() {
    if (B.busy) return;
    B.busy = true; setAlert('confirmError', '');
    var btn = $('#confirmBtn'); btn.disabled = true; btn.textContent = 'Confirmation en cours…';
    if (!B.idemKey) B.idemKey = uuid(); // one key per submission, reused on a network retry
    var x = B.details;
    api('POST', '/api/bookings', {
      token: token, idempotencyKey: B.idemKey, service: B.service, date: B.date, time: B.time,
      prenom: x.prenom, email: x.email, tel: x.tel, ville: x.ville, message: x.message, consent: true, website: x.website || ''
    }).then(function (r) {
      B.busy = false; btn.disabled = false; btn.textContent = 'Confirmer le rendez-vous';
      if (r.status === 201) return done();
      if (r.status === 409) {
        // slot gone: back to the calendar, the form data stays in B.details
        setHoldExpiry(null); B.time = null; B.idemKey = null;
        showStep(2);
        setAlert('pickError', 'Désolée, ce créneau vient d’être pris ou n’est plus disponible. Choisissez-en un autre, vos informations sont conservées.');
        return;
      }
      if (r.status === 422 && r.data && r.data.errors) {
        B.idemKey = null;
        var errs = r.data.errors, fieldKeys = ['prenom', 'email', 'tel', 'ville', 'consent'];
        if (fieldKeys.some(function (k) { return errs[k]; })) { showStep(3); showFieldErrors(errs); }
        else { setAlert('confirmError', 'Votre demande n’a pas pu être validée (' + Object.keys(errs).map(function (k) { return errs[k]; }).join(' ') + '). Recommencez depuis la date.'); }
        return;
      }
      setAlert('confirmError', 'Un problème est survenu, votre rendez-vous n’est peut-être pas enregistré. Réessayez : il ne sera pas réservé deux fois.');
    }).catch(function () {
      B.busy = false; btn.disabled = false; btn.textContent = 'Confirmer le rendez-vous';
      setAlert('confirmError', 'Connexion impossible. Réessayez : votre rendez-vous ne sera pas réservé deux fois.');
    });
  }

  function done() {
    setHoldExpiry(null);
    store.del(HOLD_KEY);
    // the hold is consumed by the booking, use a fresh token for any further booking in this tab
    token = uuid(); store.set(TOKEN_KEY, token);
    showStep(5);
    $('#doneLead').textContent = 'Un mail de confirmation a été envoyé à ' + B.details.email + '. Un rappel vous sera envoyé 48 h avant.';
    $('#doneRecap').innerHTML = recapRows();
  }

  /* ---------- events ---------- */
  document.addEventListener('click', function (e) {
    var g = e.target.closest('[data-go]');
    if (g) { e.preventDefault(); showStep(Number(g.dataset.go)); return; }
    var svc = e.target.closest('[data-svc]'); if (svc) { chooseService(svc.dataset.svc); return; }
    if (e.target.closest('#to2')) { showStep(2); return; }
    var day = e.target.closest('[data-day]'); if (day) { chooseDay(day.dataset.day); return; }
    var tm = e.target.closest('[data-time]'); if (tm) { chooseTime(tm.dataset.time); return; }
    if (e.target.closest('#to3')) { showStep(3); return; }
    if (e.target.closest('#prevM')) { B.month = new Date(B.month.getFullYear(), B.month.getMonth() - 1, 1); renderCal(); return; }
    if (e.target.closest('#nextM')) { B.month = new Date(B.month.getFullYear(), B.month.getMonth() + 1, 1); renderCal(); return; }
    if (e.target.closest('#confirmBtn')) { confirmBooking(); }
  });

  $('#detailsForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var d = readForm(), consent = $('#consent').checked;
    if (showFieldErrors(validateLocal(d, consent))) return;
    d.website = $('#website').value; // honeypot, sent as is
    if (JSON.stringify(d) !== JSON.stringify(B.details)) B.idemKey = null;
    B.details = d;
    showStep(4);
  });

  /* ---------- start (restores a hold after a refresh) ---------- */
  function start() {
    renderStepper(1); renderSide(); renderServices();
    var saved = null;
    try { saved = JSON.parse(store.get(HOLD_KEY) || 'null'); } catch (e) { saved = null; }
    if (!saved || !svcById(saved.service) || !saved.date || !saved.time) { showStep(1, false); return; }
    B.service = saved.service; B.date = saved.date; B.time = saved.time;
    // the same token and slot again: the server hands back the original expiry when the hold survived
    createHold(saved.date, saved.time).then(function (r) {
      if (r.status === 200 && r.data) {
        setHoldExpiry(r.data.expiresAt);
        showStep(2, false);
      } else {
        store.del(HOLD_KEY); B.date = null; B.time = null;
        showStep(1, false);
      }
    }).catch(function () { showStep(1, false); });
  }
  start();
})();
