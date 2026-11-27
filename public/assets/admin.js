/* Admin: one page, upcoming appointments first, week agenda below. All data comes from /api/admin/*. */
(function () {
  'use strict';

  var SERVICES = {
    femme: { name: 'Séance pour les femmes', price: 75 },
    maman: { name: 'Séance jeune maman', price: 75 },
    enfant: { name: 'Séance pour les enfants', price: 50 },
    bebe: { name: 'Atelier massage bébé', price: 60 }
  };

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var pad = function (n) { return String(n).padStart(2, '0'); };
  var keyOf = function (d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  var fromKey = function (k) { var p = k.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); };
  var addDays = function (d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; };
  var fmtTime = function (t) { var p = t.split(':'); return p[0].replace(/^0/, '') + 'h' + p[1]; };
  var fmtDay = function (d) { return d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }); };
  var fmtShort = function (d) { return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }); };
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var svcName = function (id) { return SERVICES[id] ? SERVICES[id].name : id; };
  var svcPrice = function (id) { return SERVICES[id] ? SERVICES[id].price + ' €' : ''; };

  // Appointment instants are UTC, Marie reads them in Paris time.
  var parisDay = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'long' });
  var parisHM = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  var parisTime = function (iso) { var p = parisHM.formatToParts(new Date(iso)), h = p.find(function (x) { return x.type === 'hour'; }).value, m = p.find(function (x) { return x.type === 'minute'; }).value; return fmtTime(h + ':' + m); };

  var TODAY = new Date(); TODAY.setHours(0, 0, 0, 0);
  var mondayOf = function (d) { return addDays(d, -((d.getDay() + 6) % 7)); };
  var weekStart = mondayOf(TODAY);
  var bookings = [];
  var slots = [];

  /* ---------- api ---------- */
  function api(method, url, body) {
    var opts = { method: method, headers: { Accept: 'application/json' }, credentials: 'same-origin' };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    return fetch(url, opts).then(function (r) {
      if (r.status === 401 && url !== '/api/admin/login') { showLogin($('#v-admin').hidden ? '' : 'Votre session a expiré. Reconnectez-vous.'); throw new Error('unauthorized'); }
      return r.text().then(function (t) {
        var data = null;
        try { data = t ? JSON.parse(t) : null; } catch (e) { data = null; }
        return { status: r.status, data: data };
      });
    });
  }
  var setError = function (msg) { $('#admError').textContent = msg || ''; };
  var netError = function (e) { if (e && e.message !== 'unauthorized') setError('Connexion impossible ou erreur du serveur. Réessayez.'); };

  /* ---------- views ---------- */
  function showLogin(msg) {
    $('#v-admin').hidden = true; $('#v-login').hidden = false;
    $('#loginError').textContent = msg || '';
    $('#pwd').value = ''; $('#loginBtn').disabled = false;
    $('#pwd').focus();
  }
  function showAdmin() {
    $('#v-login').hidden = true; $('#v-admin').hidden = false;
    setError('');
    return Promise.all([loadBookings(), loadWeek()]).catch(netError);
  }

  function loadBookings() {
    return api('GET', '/api/admin/bookings').then(function (r) {
      if (r.status !== 200) throw new Error('bookings');
      bookings = r.data.bookings; renderRdvs();
    });
  }
  function loadWeek() {
    return api('GET', '/api/admin/week?start=' + keyOf(weekStart)).then(function (r) {
      if (r.status !== 200) throw new Error('week');
      slots = r.data.slots; renderAgenda();
    });
  }
  var reloadAll = function () { return Promise.all([loadBookings(), loadWeek()]).catch(netError); };

  /* ---------- appointments ---------- */
  function renderRdvs() {
    $('#rdvList').innerHTML = bookings.length ? bookings.map(function (r) {
      var tel = String(r.tel).replace(/[^\d+]/g, '');
      return '<div class="rdv">' +
        '<div class="when"><b>' + esc(parisDay.format(new Date(r.start))) + '</b><span>' + parisTime(r.start) + ' à ' + parisTime(r.end) + '</span></div>' +
        '<div class="who"><b>' + esc(r.prenom) + '</b> · ' + esc(svcName(r.service)) + ' · ' + esc(svcPrice(r.service)) +
        (r.mailError ? '<span class="tag warn">mail non envoyé</span>' : '') +
        '<div><a href="tel:' + esc(tel) + '">' + esc(r.tel) + '</a> · <a href="mailto:' + esc(r.email) + '">' + esc(r.email) + '</a> · ' + esc(r.ville) + '</div>' +
        (r.message ? '<div class="msg">« ' + esc(r.message) + ' »</div>' : '') + '</div>' +
        '<button type="button" class="danger" data-cancel="' + esc(r.id) + '">Annuler</button></div>';
    }).join('') : '<div class="empty-state">Aucun rendez-vous à venir.</div>';
  }

  /* ---------- agenda ---------- */
  function renderAgenda() {
    $('#wLbl').textContent = fmtShort(weekStart) + ' au ' + fmtShort(addDays(weekStart, 6));
    var todayKey = keyOf(TODAY), html = '';
    for (var i = 0; i < 7; i++) {
      var d = addDays(weekStart, i), k = keyOf(d), past = k < todayKey;
      var day = slots.filter(function (s) { return s.date === k; });
      html += '<div class="dcol ' + (past ? 'past' : '') + '"><div class="dh">' + d.toLocaleDateString('fr-FR', { weekday: 'short' }) + '<b>' + d.getDate() + ' ' + d.toLocaleDateString('fr-FR', { month: 'short' }) + '</b></div>';
      if (!day.length) html += '<div class="closed">Fermé</div>';
      day.forEach(function (s) {
        var tag = s.extra ? '<span class="tag">ponctuel</span>' : '', ref = esc(k + '|' + s.time);
        if (s.status === 'booked') {
          html += '<button type="button" class="chip booked" data-slot="' + ref + '" data-booking="' + esc(s.booking.id) + '"><span>' + fmtTime(s.time) + tag + '</span><small>' + esc(s.booking.prenom) + '</small></button>';
          return;
        }
        var on = s.status !== 'blocked';
        var held = s.status === 'held' ? '<span class="tag">en cours</span>' : '';
        var del = s.extra && !past ? '<button type="button" class="x" data-delslot="' + ref + '" aria-label="Supprimer le créneau ponctuel de ' + fmtTime(s.time) + '">&times;</button>' : '';
        html += '<div class="chip ' + (s.status === 'blocked' ? 'blocked' : 'free') + '"><span>' + fmtTime(s.time) + tag + held + '</span><span class="r">' + del +
          '<button type="button" class="tgl ' + (on ? 'on' : '') + '" role="switch" aria-checked="' + on + '" aria-label="' + (on ? 'Bloquer' : 'Débloquer') + ' ' + esc(fmtDay(d)) + ' à ' + fmtTime(s.time) + '" data-toggle="' + ref + '"></button></span></div>';
      });
      if (!past) html += '<button type="button" class="add-slot" data-add="' + k + '">+ Ajouter un horaire</button>';
      html += '</div>';
    }
    $('#week').innerHTML = html;
  }

  /* ---------- dialog (an action may return a promise resolving to an error text, which keeps the dialog open) ---------- */
  function openDlg(html, actions) {
    var dlg = $('#dlg');
    dlg.innerHTML = html + '<div class="alert" id="dlgError" role="alert"></div><div class="acts">' +
      actions.map(function (a, i) { return '<button type="button" class="' + (a.cls || 'cta small') + '" data-act="' + i + '">' + a.label + '</button>'; }).join('') + '</div>';
    dlg.onclick = function (e) {
      var b = e.target.closest('[data-act]'); if (!b) return;
      var a = actions[b.dataset.act];
      b.disabled = true;
      Promise.resolve(a.fn ? a.fn() : null).then(function (err) {
        if (err) { $('#dlgError').textContent = err; b.disabled = false; } else dlg.close();
      }).catch(function () { b.disabled = false; });
    };
    dlg.showModal();
  }

  function bookingDialog(ref, id) {
    var p = ref.split('|'), d = fromKey(p[0]), b = bookings.find(function (x) { return x.id === id; });
    var s = slots.find(function (x) { return x.date === p[0] && x.time === p[1]; });
    var title = '<h3>' + esc(fmtDay(d)) + ', ' + fmtTime(p[1]) + '</h3>';
    if (!b) { openDlg(title + '<p>' + esc(s.booking.prenom) + ' · ' + esc(svcName(s.booking.service)) + '</p>', [{ label: 'Fermer' }]); return; }
    openDlg(title + '<p>' + esc(svcName(b.service)) + ' · ' + esc(svcPrice(b.service)) + '<br>' + esc(b.prenom) + ', ' + esc(b.tel) + '<br>' + esc(b.email) +
      (b.message ? '<br><em>« ' + esc(b.message) + ' »</em>' : '') + '</p>',
      [{ label: 'Fermer' }, { label: 'Annuler le rendez-vous', cls: 'danger', fn: function () { return cancelDialogAfterClose(id); } }]);
  }
  // the detail dialog closes first, then the confirmation opens
  function cancelDialogAfterClose(id) { setTimeout(function () { cancelDialog(id); }, 0); return null; }

  function cancelDialog(id) {
    var b = bookings.find(function (x) { return x.id === id; });
    if (!b) return;
    openDlg('<h3>Annuler ce rendez-vous ?</h3><p>Le créneau redevient disponible. Prévenez ' + esc(b.prenom) + ' vous-même : aucun mail n’est envoyé automatiquement.</p>',
      [{ label: 'Garder' }, {
        label: 'Oui, annuler', cls: 'danger', fn: function () {
          return api('DELETE', '/api/admin/bookings/' + encodeURIComponent(id)).then(function (r) {
            if (r.status === 204 || r.status === 404) { reloadAll(); return null; }
            return 'L’annulation a échoué. Réessayez.';
          });
        }
      }]);
  }

  function addDialog(dk) {
    openDlg('<h3>Ajouter un horaire</h3><p>Ouvrez un créneau ponctuel, à l’heure de votre choix. Il apparaît tout de suite dans le calendrier de réservation.</p>' +
      '<div class="fields"><div class="f"><label for="addDate">Jour</label><input type="date" id="addDate" value="' + esc(dk) + '" min="' + keyOf(TODAY) + '"></div>' +
      '<div class="f"><label for="addTime">Heure</label><input type="time" id="addTime" value="09:00" step="900"></div></div>',
      [{ label: 'Fermer' }, {
        label: 'Ajouter', fn: function () {
          var dd = $('#addDate').value, tt = $('#addTime').value;
          if (!dd || !tt) return 'Indiquez un jour et une heure.';
          return api('POST', '/api/admin/slots', { date: dd, time: tt }).then(function (r) {
            if (r.status !== 204) return 'Ce créneau n’a pas pu être ajouté.';
            if (dd >= keyOf(weekStart) && dd <= keyOf(addDays(weekStart, 6))) loadWeek(); else { weekStart = mondayOf(fromKey(dd)); loadWeek(); }
            return null;
          });
        }
      }]);
  }

  /* ---------- actions ---------- */
  function toggle(btn) {
    var p = btn.dataset.toggle.split('|'), on = btn.getAttribute('aria-checked') === 'true';
    btn.disabled = true;
    api(on ? 'POST' : 'DELETE', '/api/admin/blocks', { date: p[0], time: p[1] }).then(function (r) {
      if (r.status !== 204) setError('Le changement a échoué. Réessayez.'); else setError('');
      return loadWeek();
    }).catch(netError);
  }
  function deleteExtra(ref) {
    var p = ref.split('|');
    api('DELETE', '/api/admin/slots', { date: p[0], time: p[1] }).then(function (r) {
      if (r.status === 409) setError('Ce créneau est réservé : annulez d’abord le rendez-vous.');
      else if (r.status !== 204 && r.status !== 404) setError('La suppression a échoué. Réessayez.');
      else setError('');
      return loadWeek();
    }).catch(netError);
  }

  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-toggle]'); if (t) { toggle(t); return; }
    var ds = e.target.closest('[data-delslot]'); if (ds) { deleteExtra(ds.dataset.delslot); return; }
    var sl = e.target.closest('[data-slot]'); if (sl) { bookingDialog(sl.dataset.slot, sl.dataset.booking); return; }
    var ad = e.target.closest('[data-add]'); if (ad) { addDialog(ad.dataset.add); return; }
    var ca = e.target.closest('[data-cancel]'); if (ca) { cancelDialog(ca.dataset.cancel); return; }
    var tab = e.target.closest('#admTabs [data-go]');
    if (tab) {
      $$('#admTabs button').forEach(function (b) { b.classList.toggle('on', b === tab); });
      if (tab.dataset.go === 'rdvs') scrollTo({ top: 0, behavior: 'smooth' });
      else scrollTo({ top: $('#adm-agenda').getBoundingClientRect().top + scrollY - 70, behavior: 'smooth' });
    }
  });
  $('#wPrev').onclick = function () { weekStart = addDays(weekStart, -7); loadWeek().catch(netError); };
  $('#wNext').onclick = function () { weekStart = addDays(weekStart, 7); loadWeek().catch(netError); };
  $('#wToday').onclick = function () { weekStart = mondayOf(TODAY); loadWeek().catch(netError); };

  $('#loginForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = $('#loginBtn'); btn.disabled = true; $('#loginError').textContent = '';
    api('POST', '/api/admin/login', { password: $('#pwd').value }).then(function (r) {
      if (r.status === 204) { $('#pwd').value = ''; showAdmin(); return; }
      btn.disabled = false;
      $('#loginError').textContent = r.status === 429 ? 'Trop de tentatives. Réessayez dans quelques minutes.' : 'Mot de passe incorrect.';
    }).catch(function () { btn.disabled = false; $('#loginError').textContent = 'Connexion impossible. Réessayez.'; });
  });
  $('#logoutBtn').onclick = function () {
    api('POST', '/api/admin/logout').catch(function () { /* the cookie expires on its own */ }).then(function () { showLogin(''); });
  };

  // already logged in (cookie still valid)? go straight to the page
  api('GET', '/api/admin/bookings').then(function (r) {
    if (r.status === 200) { bookings = r.data.bookings; showAdmin(); } else showLogin('');
  }).catch(function () { if ($('#v-admin').hidden) showLogin(''); });
})();
