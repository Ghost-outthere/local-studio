// What this phone keeps, so that the page is of use while the PC is off or out of reach: copies of your chats to read, and messages that
// wait to be sent. It lies in the browser's own storage for this address, is used by the page and by its worker (sw.js), and goes when
// the phone is unpaired. Nothing here leaves the phone, except to your PC.
// Only a paired phone has it: an answer that comes late, after the unpairing, may not begin it again.
'use strict';
const Kept = (() => {
  const can = typeof caches !== 'undefined'; // only at the https address
  const addr = (k) => '/kept/' + encodeURIComponent(k), paired = () => typeof P !== 'undefined' && !!P.token; // the worker has no P: there it is enough that the store is there
  const box = async (k) => (k === 'token' || paired() || (await caches.has('kept')) ? caches.open('kept') : null);
  const names = async (start) => (can ? ((await (await box())?.keys()) || []).map((r) => decodeURIComponent(new URL(r.url).pathname.slice(6))).filter((k) => k.startsWith(start)) : []);
  const blob = async (k) => { try { return (can && (await (await (await box())?.match(addr(k)))?.blob())) || null; } catch { return null; } };
  const get = async (k) => { try { return (can && (await (await (await box())?.match(addr(k)))?.json())) || null; } catch { return null; } };
  const put = async (k, v) => { try { const b = can && (await box(k)); if (b) await b.put(addr(k), new Response(v instanceof Blob ? v : JSON.stringify(v))); return !!b; } catch { return false; } }; // false: there is no room, or no pairing
  const drop = async (...ks) => { if (!can || !ks.length) return; const b = await box(); if (b) for (const k of ks) await b.delete(addr(k)); };
  const clear = async () => { if (can) await caches.delete('kept'); };
  const size = async () => { let n = 0; for (const k of await names('')) if (/^(chat|pic)/.test(k)) n += (await blob(k))?.size || 0; return n; };

  // ---- messages that wait ----
  const slot = (m) => 'out/' + String(m.at).padStart(15, '0') + ' ' + m.id; // so that their names sort by time
  const waiting = async () => (await Promise.all((await names('out/')).sort().map(get))).filter(Boolean);
  const hold = (m) => put(slot(m), m), release = (m) => drop(slot(m));
  // the page and its worker never send at the same moment, and a message is not taken back while it is on its way
  const alone = (fn) => (navigator.locks ? navigator.locks.request('ls-out', fn) : fn());
  // post(name, body) asks the PC; it throws with .away when the PC does not answer, else with the .status of its refusal
  const sendAll = (post, running) => alone(async () => {
    const busy = new Set(running), out = { sent: [], bad: [], left: 0, away: false };
    for (const m of await waiting()) {
      if (m.problem || busy.has(m.chatId)) { busy.add(m.chatId); if (!m.problem) out.left++; continue; } // in one chat they go in the order they were written
      busy.add(m.chatId);
      try { await post('send', { chatId: m.chatId, fresh: m.fresh, msgId: m.id, text: m.text, images: m.images, fileIds: m.fileIds, model: m.model }); await release(m); out.sent.push(m); }
      catch (e) {
        if (e.away || e.status === 401) { out.away = !!e.away; out.left++; break; }
        if (e.status === 409) out.left++; else { await hold({ ...m, problem: String(e.message || e) }); out.bad.push(m); }
      }
    }
    return out;
  });
  return { can, names, blob, get, put, drop, clear, size, waiting, hold, release, alone, sendAll };
})();
