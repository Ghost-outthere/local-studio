// Runs inside a web page, in a world of its own that the page can neither see nor change: reads the page as numbered text, says what
// stands behind a number, and presses or fills in exactly that. See browse.js, which decides whether it may.
// It is sent to the page as text, so it has to stand on its own: no names from outside, no backticks or dollar-braces in it.
'use strict';
const LIB = function () {
  if (window.__site) return; const ids = new WeakMap(), refs = []; let marked = null;
  const one = (s, n) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trim() + '…' : s; }, up = (e) => e.tagName ? e.tagName.toUpperCase() : '';
  const attr = (e, n) => (e.getAttribute && e.getAttribute(n)) || '';
  const win = (e) => e.ownerDocument.defaultView || window;
  const seen = (e) => { const s = win(e).getComputedStyle(e); if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0) return false; const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 || s.display === 'contents'; };
  const id = (e) => { let n = ids.get(e); if (!n) { n = refs.length + 1; refs.push(e); ids.set(e, n); } return n; };
  const ROLES = /^(button|link|checkbox|radio|tab|menuitem|menuitemcheckbox|menuitemradio|option|switch|combobox|textbox|searchbox|spinbutton|slider)$/;
  const FIELD = (e) => { const t = up(e); return t === 'TEXTAREA' || t === 'SELECT' || t === 'INPUT' || e.isContentEditable && !(e.parentElement && e.parentElement.isContentEditable); };
  const acts = (e) => { const t = up(e); return t === 'BUTTON' || t === 'A' && (e.hasAttribute('href') || attr(e, 'onclick')) || t === 'SUMMARY' || FIELD(e) || ROLES.test(attr(e, 'role')) || !!attr(e, 'onclick') && e.children.length < 4; };
  const by = (e, list) => list.split(/\s+/).map((x) => { const y = x && e.ownerDocument.getElementById(x); return y ? y.textContent : ''; }).join(' ');
  // how a person would call it
  const label = (e) => {
    const t = up(e), own = one(attr(e, 'aria-label') || by(e, attr(e, 'aria-labelledby')), 120); if (own) return own;
    if (FIELD(e)) { const l = e.labels && e.labels.length ? Array.from(e.labels).map((x) => { const c = x.cloneNode(true); c.querySelectorAll('input,select,textarea,button').forEach((y) => y.remove()); return c.textContent; }).join(' ') : ''; if (t === 'INPUT' && /^(submit|button|reset|image)$/i.test(e.type)) return one(attr(e, 'value') || attr(e, 'alt') || attr(e, 'title') || (/^submit$/i.test(e.type) ? 'Submit' : ''), 120); return one(l || attr(e, 'placeholder') || attr(e, 'title') || attr(e, 'name'), 120); }
    const words = one(e.innerText || e.textContent, 160); if (words) return words;
    const pic = e.querySelector && e.querySelector('img[alt],svg title,[aria-label],[title]'); return one(attr(e, 'title') || (pic && (attr(pic, 'alt') || attr(pic, 'aria-label') || attr(pic, 'title') || pic.textContent)), 120);
  };
  const formOf = (e) => e.form || (e.closest && e.closest('form')) || null, fields = (f) => Array.from(f.querySelectorAll('input,textarea,select')).filter((x) => !/^(hidden|submit|button|reset|image)$/i.test(x.type || ''));
  const CARD = /card.?(num|no)|cc.?(num|csc|exp|name)|cardnumber|cvv|cvc|csc|security.?code|expir|iban|routing.?n|account.?n(um|o)|sort.?code|social.?security|\bssn\b|passport|tax.?id/i, CODE = /one.?time|\botp\b|verification.?code|2fa|two.?factor|authenticat|\bpin\b|security.?code/i;
  // what may only be typed by the user
  const own = (e) => { const t = String(e.type || '').toLowerCase(), auto = attr(e, 'autocomplete').toLowerCase(), all = [attr(e, 'name'), e.id, attr(e, 'placeholder'), label(e), auto].join(' '); return t === 'password' || /password|passcode|passwort|contrase|mot de passe|kennwort/i.test(all) ? 'password' : /^cc-|\bcc-/.test(auto) || CARD.test(all) ? 'payment or identity number' : /one-time-code/.test(auto) || CODE.test(all) ? 'code' : t === 'file' ? 'file' : ''; };
  const kind = (e) => { const t = up(e), r = attr(e, 'role'), y = String(e.type || '').toLowerCase(); if (t === 'SELECT' || r === 'combobox' && t !== 'INPUT') return 'list'; if (y === 'checkbox' || /checkbox|switch/.test(r)) return 'checkbox'; if (y === 'radio' || r === 'radio') return 'choice'; if (t === 'INPUT' && /^(submit|button|reset|image)$/.test(y) || t === 'BUTTON' || r === 'button') return 'button'; if (t === 'TEXTAREA' || t === 'INPUT' || e.isContentEditable || /textbox|searchbox|spinbutton/.test(r)) return 'field'; if (t === 'A' && e.hasAttribute('href') || r === 'link') return 'link'; if (r === 'tab') return 'tab'; if (r === 'option' || /menuitem/.test(r)) return 'choice'; return 'button'; };
  const ticked = (e) => e.checked === true || /true/.test(attr(e, 'aria-checked')) || /true/.test(attr(e, 'aria-selected'));
  let links = false; // with the addresses
  const tag = (e) => {
    const k = kind(e), n = id(e), l = label(e), off = e.disabled || attr(e, 'aria-disabled') === 'true' ? ', switched off' : '', o = k === 'field' || k === 'list' ? own(e) : '';
    if (k === 'field') { const v = o ? '' : e.isContentEditable ? one(e.innerText, 60) : one(e.value, 60); return '[' + n + '] field “' + l + '”' + (o ? ' (' + o + ': only the user fills this in)' : v ? ' = “' + v + '”' : ', empty') + (e.required ? ', needed' : '') + off; }
    if (k === 'list') { const s = e.options ? Array.from(e.options) : [], at = s[e.selectedIndex]; return '[' + n + '] list “' + l + '”' + (at ? ' = “' + one(at.text, 50) + '”' : '') + (s.length ? ' (' + s.slice(0, 12).map((x) => one(x.text, 30)).join(' | ') + (s.length > 12 ? ' | … ' + s.length + ' in all' : '') + ')' : '') + off; }
    if (k === 'checkbox' || k === 'choice') return '[' + n + '] ' + k + ' “' + l + '” ' + (ticked(e) ? '(chosen)' : '(not chosen)') + off;
    return '[' + n + '] ' + k + ' “' + l + '”' + (links && k === 'link' && /^https?:/i.test(e.href) ? ' (' + (e.href.length > 300 ? e.href.slice(0, 300) + '…' : e.href) + ')' : '') + off;
  };
  const BLOCK = /^(P|DIV|SECTION|ARTICLE|MAIN|HEADER|FOOTER|NAV|ASIDE|UL|OL|LI|TABLE|TR|FORM|FIELDSET|H[1-6]|PRE|BLOCKQUOTE|DL|DT|DD|FIGURE|HR|BR|DIALOG|DETAILS|LABEL|LEGEND)$/;
  // the page as text, in the order it stands there, with a number before everything that can be used
  const text = (withLinks) => { links = !!withLinks;
    const out = []; let line = '', n = 0; const end = () => { const t = line.replace(/\s+/g, ' ').trim(); line = ''; if (t && t !== out[out.length - 1]) out.push(t); };
    const walk = (node) => {
      if (n++ > 40000 || out.length > 6000) return;
      if (node.nodeType === 3) { line += node.data; return; } if (node.nodeType !== 1) return;
      const t = up(node); if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|HEAD|LINK|META|OBJECT|EMBED|CANVAS)$/.test(t)) return; if (t === 'BR') return end();
      const hidden = attr(node, 'aria-hidden') === 'true' && !acts(node); if (hidden || !seen(node) && !(t === 'INPUT' && /^(checkbox|radio)$/i.test(node.type) && node.labels && node.labels.length && seen(node.labels[0]))) { if (win(node).getComputedStyle(node).display === 'none' || hidden || !node.children.length) return; }
      if (t === 'IFRAME') { let d = null; try { d = node.contentDocument; } catch (e) {} end(); if (d && d.body) walk(d.body); else { let host = ''; try { host = new URL(node.src).host; } catch (e) {} if (host) out.push('(a part from ' + host + ' that only the user can use)'); } return; }
      if (t === 'IMG') { const a = one(attr(node, 'alt'), 80); if (a) line += ' (picture: ' + a + ') '; return; } if (t === 'SVG') return;
      if (acts(node)) { const k = kind(node); if (k === 'link' || line.trim() && !BLOCK.test(up(node.parentElement))) line += ' ' + tag(node) + ' '; else { end(); line = tag(node); end(); } if (/^(link|button|tab)$/.test(k) && node.querySelector('button,a[href],input,select,textarea')) for (const c of node.querySelectorAll('button,a[href],input,select,textarea')) { line += ' ' + tag(c) + ' '; } return; }
      if (t === 'LABEL' && node.control && (seen(node.control) || node.contains(node.control))) { if (node.contains(node.control)) { end(); line = tag(node.control); } for (const a of node.querySelectorAll('a[href]')) line += ' ' + tag(a) + ' '; if (node.contains(node.control)) end(); return; } // its words stand with the field
      const block = BLOCK.test(t) || /^(block|flex|grid|table-row|list-item)$/.test(win(node).getComputedStyle(node).display); if (block) end(); if (/^H[1-6]$/.test(t)) line = '#'.repeat(Number(t[1])) + ' '; else if (t === 'LI') line = '- '; else if (t === 'TD' || t === 'TH') line += line.trim() ? ' | ' : '';
      const root = node.shadowRoot || node; for (const c of t === 'SLOT' ? node.assignedNodes() : root.childNodes) walk(c); if (node.shadowRoot && !node.shadowRoot.querySelector('slot')) for (const c of node.childNodes) walk(c); if (block) { if (/^#+ $/.test(line)) line = ''; end(); }
    };
    const top = Array.from(document.querySelectorAll('dialog[open],[aria-modal=true]')).filter(seen).pop(); if (top) { out.push('(A window lies over the page:)'); walk(top); end(); out.push('(Behind it:)'); }
    const all = document.body || document.documentElement; if (all) walk(all); end(); return out.join('\n');
  };
  const get = (n) => { const e = refs[n - 1]; return e && e.isConnected ? e : null; };
  // everything that is needed to judge a press, as plain data
  const info = (n) => {
    const e = get(n); if (!e) return null; const f = formOf(e), k = kind(e), t = up(e), list = f ? fields(f) : [], y = String(e.type || '').toLowerCase();
    const href = t === 'A' ? e.href : '', real = k === 'link' && /^https?:/i.test(href) && !/^#/.test(attr(e, 'href')) && attr(e, 'role') !== 'button';
    const search = (x) => /search/i.test([x.type, attr(x, 'role'), attr(x, 'name'), x.id, attr(x, 'placeholder'), attr(x, 'aria-label')].join(' ')) || /^(q|query|s|keywords?)$/i.test(attr(x, 'name'));
    const typed = list.filter((x) => !/^(checkbox|radio|range|color)$/i.test(x.type || '') && up(x) !== 'SELECT');
    return { n, kind: k, label: label(e), words: FIELD(e) ? '' : one(e.innerText || e.textContent, 160), off: !!e.disabled || attr(e, 'aria-disabled') === 'true', long: up(e) === 'TEXTAREA' || !!e.isContentEditable, shown: seen(e) || !!(e.labels && e.labels.length && seen(e.labels[0])), href: real ? href : '', own: k === 'field' || k === 'list' ? own(e) : '', ticked: ticked(e), options: e.options ? Array.from(e.options).map((x) => one(x.text, 80)) : null, download: t === 'A' && e.hasAttribute('download'),
      submits: !!f && (t === 'BUTTON' ? !/^(button|reset)$/.test(y) : t === 'INPUT' && /^(submit|image)$/.test(y)), around: one((e.closest('dialog,[role=dialog],form,li,tr,article,section') || e.parentElement || e).innerText, 200),
      form: f ? { button: up(e) === 'TEXTAREA' ? Array.from(f.querySelectorAll('button,input')).filter((x) => /^(submit|image)$/i.test(x.type) && seen(x)).map(label)[0] || '' : '', post: /^post$/i.test(attr(e, 'formmethod') || attr(f, 'method')), action: one(attr(e, 'formaction') || attr(f, 'action'), 200), search: attr(f, 'role') === 'search' || typed.length === 1 && search(typed[0]), typed: typed.length, personal: list.some((x) => /^(email|tel|password|file)$/i.test(x.type || '') || up(x) === 'TEXTAREA' || own(x) || /e-?mail|phone|address|surname|first.?name|last.?name|full.?name|message|comment/i.test([attr(x, 'name'), x.id, attr(x, 'autocomplete')].join(' '))),
        filled: list.slice(0, 30).map((x) => [label(x) || attr(x, 'name') || 'field', own(x) ? (x.value ? '(filled in by you)' : '') : /^(checkbox|radio)$/i.test(x.type || '') ? (x.checked ? 'chosen' : '') : up(x) === 'SELECT' ? one(x.options[x.selectedIndex] && x.options[x.selectedIndex].text, 80) : one(x.value, 300)]).filter((x) => x[1]) } : null };
  };
  const wake = (e) => { e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); };
  const press = (n) => {
    const e = get(n); if (!e) return false; wake(e); const r = e.getBoundingClientRect(), o = { bubbles: true, cancelable: true, composed: true, view: win(e), clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, button: 0, detail: 1 }, W = win(e);
    for (const t of ['pointerover', 'mouseover', 'pointerdown', 'mousedown', 'pointerup', 'mouseup']) e.dispatchEvent(new (/pointer/.test(t) ? W.PointerEvent : W.MouseEvent)(t, Object.assign({ buttons: /down/.test(t) ? 1 : 0, pointerId: 1, isPrimary: true, pointerType: 'mouse' }, o))); if (e.focus) e.focus({ preventScroll: true }); if (e.isConnected) e.click(); return true;
  };
  const tell = (e, t) => e.dispatchEvent(new (win(e).Event)(t, { bubbles: true, composed: true }));
  const fill = (n, value) => {
    const e = get(n); if (!e) return null; wake(e); if (e.focus) e.focus({ preventScroll: true });
    if (e.isContentEditable) { const d = e.ownerDocument, s = win(e).getSelection(), r = d.createRange(); r.selectNodeContents(e); s.removeAllRanges(); s.addRange(r); d.execCommand('insertText', false, value); return one(e.innerText, 300); }
    if (e.readOnly) return null; const d = Object.getOwnPropertyDescriptor(up(e) === 'TEXTAREA' ? win(e).HTMLTextAreaElement.prototype : win(e).HTMLInputElement.prototype, 'value'); d.set.call(e, value); tell(e, 'input'); tell(e, 'change'); return e.value;
  };
  const pick = (n, want) => {
    const e = get(n); if (!e || !e.options) return null; const w = String(want).trim().toLowerCase(), all = Array.from(e.options), o = all.find((x) => x.text.trim().toLowerCase() === w) || all.find((x) => x.value.toLowerCase() === w) || all.find((x) => x.text.toLowerCase().includes(w)); if (!o || o.disabled) return '';
    wake(e); e.selectedIndex = o.index; tell(e, 'input'); tell(e, 'change'); return o.text.trim();
  };
  const enter = (n) => { const e = get(n); if (!e) return false; e.focus({ preventScroll: true }); const o = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true }, go = e.dispatchEvent(new (win(e).KeyboardEvent)('keydown', o)); e.dispatchEvent(new (win(e).KeyboardEvent)('keypress', o)); e.dispatchEvent(new (win(e).KeyboardEvent)('keyup', o)); const f = formOf(e); if (go && f && up(e) !== 'TEXTAREA' && e.isConnected) { const b = Array.from(f.querySelectorAll('button,input')).find((x) => /^(submit|image)$/i.test(x.type)); f.requestSubmit(b && !b.disabled ? b : undefined); } return true; };
  const mark = (n) => { if (marked) marked.remove(); marked = null; const e = n && get(n); if (!e) return false; wake(e); let r = e.getBoundingClientRect(); if (r.width < 2 && e.labels && e.labels[0]) r = e.labels[0].getBoundingClientRect(); marked = document.createElement('div'); marked.style.cssText = 'all:initial;position:fixed;z-index:2147483647;pointer-events:none;border:4px solid #d97757;border-radius:8px;box-shadow:0 0 0 9999px rgba(0,0,0,.28);left:' + (r.x - 7) + 'px;top:' + (r.y - 7) + 'px;width:' + (r.width + 6) + 'px;height:' + (r.height + 6) + 'px'; document.documentElement.append(marked); return [r.x, r.y, r.width, r.height, window.innerWidth]; }; // where it is, for the picture
  // how much of it there is, to see when it has come to rest
  const size = () => (document.body ? document.body.getElementsByTagName('*').length + ':' + document.body.innerText.length : '0') + ':' + location.href;
  const bare = () => ({ url: location.href, title: one(document.title, 160), robot: !!document.querySelector('iframe[src*=recaptcha],iframe[src*=hcaptcha],iframe[src*="challenges.cloudflare"],#challenge-form,.g-recaptcha,.h-captcha,.cf-turnstile') && !!Array.from(document.querySelectorAll('iframe[src*=recaptcha],iframe[src*=hcaptcha],iframe[src*="challenges.cloudflare"],#challenge-form,.g-recaptcha,.h-captcha,.cf-turnstile')).filter((e) => { const r = e.getBoundingClientRect(); return seen(e) && r.width > 120 && r.height > 40; }).length, password: Array.from(document.querySelectorAll('input[type=password]')).some(seen) });
  const down = () => { const h = document.documentElement.scrollHeight; window.scrollTo(0, h); const box = Array.from(document.querySelectorAll('main,div,section')).find((e) => /(auto|scroll)/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 200 && e.clientHeight > innerHeight / 2); if (box) box.scrollTop = box.scrollHeight; return h; };
  // the address of the page after this one, when it is a list on several pages
  const NEXT = /^\W*(?:(?:go to )?(?:the )?next(?: page)?|older(?: posts| entries)?|(?:zur )?n(?:ä|ae)chsten?(?: seite)?|weiter|siguientes?|p(?:á|a)gina siguiente|(?:page )?suivante?|successiv[ao]|pr(?:ó|o)xim[ao])\W*$/i;
  const next = () => {
    const here = location.href.replace(/#.*/, ''), good = (l) => l && /^https?:/.test(l.href) && new URL(l.href).host === location.host && l.href.replace(/#.*/, '') !== here;
    const rel = Array.from(document.querySelectorAll('a[rel~="next"][href],link[rel~="next"][href]')).find(good); if (rel) return rel.href;
    const l = Array.from(document.querySelectorAll('a[href]')).filter((a) => { const t = one(attr(a, 'aria-label') || a.textContent || a.title, 40); return (NEXT.test(t) || /^[»›→>]+$/.test(t)) && good(a) && seen(a); }).pop(); return l ? l.href : '';
  };
  window.__site = { text, info, press, fill, pick, enter, mark, size, bare, down, next };
};
// the text that goes into the page: the library when it is not there yet, then one call of it
const call = (name, ...args) => `(${LIB.toString()})(); window.__site.${name}(${args.map((a) => JSON.stringify(a)).join(', ')})`;
module.exports = { call, LIB };
