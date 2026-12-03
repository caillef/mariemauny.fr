/* Contact form: POST /api/contact, honeypot field kept empty for humans. */
(function () {
  'use strict';
  var form = document.getElementById('contactForm');
  var thanks = document.getElementById('contactThanks');
  var alertBox = document.getElementById('contactError');
  var btn = document.getElementById('contactSubmit');
  var btnText = btn.textContent;
  var FIELDS = { prenom: 'c-prenom', email: 'c-email', message: 'c-msg', consent: 'c-consent' };
  var MSG = {
    prenom: 'Merci d’indiquer votre prénom.',
    email: 'Merci d’indiquer une adresse e-mail valide.',
    message: 'Merci d’écrire votre message.',
    consent: 'Merci d’accepter le traitement de vos informations.'
  };

  function showErrors(errs) {
    var first = null;
    Object.keys(FIELDS).forEach(function (k) {
      var input = document.getElementById(FIELDS[k]), err = document.getElementById('e-' + k);
      var msg = errs[k] || '';
      err.textContent = msg;
      if (msg) { input.setAttribute('aria-invalid', 'true'); first = first || input; } else input.removeAttribute('aria-invalid');
    });
    if (first) first.focus();
    return !!first;
  }

  var GIFT = 'Bonjour Marie,\n\nJe souhaite offrir un bon cadeau. Pouvez-vous me recontacter pour définir ensemble la séance ?\n\nMerci !';
  // Appends to anything already typed, so a click never erases the visitor's text.
  function fillGift() {
    var box = form.elements.message, typed = box.value.trim();
    if (typed.indexOf(GIFT) === -1) box.value = typed ? typed + '\n\n' + GIFT : GIFT;
  }
  document.getElementById('giftFill').addEventListener('click', fillGift);
  // Coming from the booking page for a voucher: don't send the visitor back there.
  if (new URLSearchParams(location.search).get('sujet') === 'bon-cadeau') {
    fillGift();
    document.getElementById('bookCta').hidden = true;
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    alertBox.textContent = '';
    var v = {
      prenom: form.elements.prenom.value.trim(), email: form.elements.email.value.trim(), tel: form.elements.tel.value.trim(),
      message: form.elements.message.value.trim(), consent: form.elements.consent.checked, website: form.elements.website.value
    };
    var errs = {};
    if (!v.prenom) errs.prenom = MSG.prenom;
    if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(v.email)) errs.email = MSG.email;
    if (!v.message) errs.message = MSG.message;
    if (!v.consent) errs.consent = MSG.consent;
    if (showErrors(errs)) return;

    btn.disabled = true; btn.textContent = 'Envoi en cours…';
    fetch('/api/contact', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(v) })
      .then(function (r) {
        if (r.status === 204) { form.hidden = true; thanks.hidden = false; thanks.focus(); return; }
        btn.disabled = false; btn.textContent = btnText;
        if (r.status === 422) {
          return r.json().then(function (d) { if (!showErrors((d && d.errors) || {})) alertBox.textContent = 'Votre message n’a pas pu être validé. Vérifiez les champs et réessayez.'; });
        }
        alertBox.textContent = r.status === 429
          ? 'Vous avez envoyé plusieurs messages à la suite. Réessayez dans une heure, ou appelez-moi au 06 08 00 56 05.'
          : 'L’envoi n’a pas fonctionné. Réessayez dans un instant, ou appelez-moi au 06 08 00 56 05.';
      })
      .catch(function () {
        btn.disabled = false; btn.textContent = btnText;
        alertBox.textContent = 'Connexion impossible. Vérifiez votre réseau et réessayez.';
      });
  });
})();
