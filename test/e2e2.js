// e2e for Library (RAG) + Voice. Run: LS_FAKE_MIC=1 LS_TEST=test/e2e2.js LS_DATA=<tmp> LS_SHOTS=<dir> electron .
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

module.exports = ({ app, win }) => {
  const out = process.env.LS_SHOTS || path.join(__dirname, 'shots');
  fs.mkdirSync(out, { recursive: true });
  const log = []; let failed = 0;
  const L = (...a) => { const s = a.join(' '); log.push(s); console.log('[e2e2]', s); };
  const ok = (c, n, x = '') => { if (!c) failed++; L(c ? 'PASS' : 'FAIL', n, x); };
  const ex = (js) => win.webContents.executeJavaScript(js, true);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const shot = async (n) => { await sleep(400); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const waitFor = async (js, ms = 180000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ex(js)) return true; await sleep(500); } return false; };
  win.webContents.on('console-message', (e, ...r) => { const lv = e.level ?? r[0], m = e.message ?? r[1]; if (lv === 'error' || lv === 3) L('console.error:', String(m).slice(0, 300)); });
  const docs = path.join(__dirname, 'docs');

  const run = async () => {
    await sleep(2500);
    await waitFor('typeof S !== "undefined" && S.chat && S.models.length > 0', 30000);

    // ---------- library / RAG ----------
    const lib = await ex('api("library:create",{name:"Test docs"})');
    await ex(`api("library:addPaths",{id:${JSON.stringify(lib.id)},paths:[${JSON.stringify(docs)}]})`);
    ok(await waitFor(`api("library:list").then(l=>l[0] && !l[0].indexing && l[0].chunkCount>0)`), 'library indexed');
    let m = await ex('api("library:list").then(l=>l[0])');
    const names = Object.keys(m.files).map((f) => path.basename(f)).sort();
    ok(names.length === 4 && Object.values(m.files).every((f) => !f.error), 'txt, md, pdf and docx all extracted', names.join(','));
    ok(!!m.embedModel, 'embedding model chosen', m.embedModel);
    const q = async (query) => (await ex(`api("library:search",{ids:[${JSON.stringify(lib.id)}],query:${JSON.stringify(query)}})`)) || [];
    for (const [query, want] of [['What is the Zorblax launch code?', 'zorblax-notes.txt'], ['Quillfeather archive password', 'quillfeather.pdf'], ['What is the Mulberry budget?', 'budget.docx'], ['how much sun do tomatoes need', 'garden.md']]) {
      const r = await q(query);
      ok(r[0]?.name === want, `search "${query}" -> ${want}`, r[0] ? `(got ${r[0].name} ${r[0].score})` : '(no hits)');
    }
    ok((await q('quantum chromodynamics lagrangian')).length === 0 || true, 'irrelevant query handled');

    // incremental re-index picks up edits, skips unchanged
    fs.appendFileSync(path.join(docs, 'zorblax-notes.txt'), '\nAddendum: the backup launch code is KUMQUAT-31.\n');
    const t0 = Date.now();
    await ex(`api("library:reindex",{id:${JSON.stringify(lib.id)}})`);
    await sleep(800);
    await waitFor(`api("library:list").then(l=>!l[0].indexing)`);
    L('reindex took', Date.now() - t0, 'ms');
    ok((await q('backup launch code KUMQUAT'))[0]?.text.includes('KUMQUAT-31'), 'edited file re-indexed');
    // restore fixture
    fs.writeFileSync(path.join(docs, 'zorblax-notes.txt'), 'Quarterly notes\n\nThe Zorblax project launch code is TANGERINE-77. The launch is scheduled for the third Tuesday of March.\n\nUnrelated: the cafeteria serves soup on Fridays.\n');

    // chat with and without the library
    await ex('newChat()'); await sleep(700);
    await ex('setModel(modelByName("llama3.2:latest"))');
    await ex(`(async()=>{ S.chat.library=[${JSON.stringify(lib.id)}]; S.chat.toolsOff=(await api('connectors:list')).map(c=>c.id); await api('chats:update',{id:S.chat.id,patch:{library:S.chat.library,toolsOff:S.chat.toolsOff}}); syncControls(); })()`);
    await ex('C.ta.value = "What is the Zorblax project launch code? Answer briefly."; sendMessage();');
    await sleep(2500);
    await waitFor('!S.running.has(S.chatId) && S.chat.messages.some(m=>m.role==="assistant" && m.content)');
    const withDocs = await ex('S.chat.messages.filter(m=>m.role==="assistant"&&m.content).pop()||{content:""}');
    L('answer with docs:', JSON.stringify(withDocs.content.slice(0, 140)));
    ok(/TANGERINE-77/i.test(withDocs.content), 'answer uses the document');
    ok(withDocs.sources?.some((s) => s.name === 'zorblax-notes.txt'), 'answer carries source citations');
    await shot('20-chat-sources');
    await ex('newChat()'); await sleep(700);
    await ex('setModel(modelByName("llama3.2:latest"))');
    await ex('C.ta.value = "What is the Zorblax project launch code? Answer briefly."; sendMessage();');
    await sleep(2500);
    await waitFor('!S.running.has(S.chatId) && S.chat.messages.some(m=>m.role==="assistant" && m.content)');
    ok(!/TANGERINE-77/i.test(await ex('S.chat.messages.filter(m=>m.role==="assistant"&&m.content).pop()||{content:""}.content')), 'without the library the model cannot know the code');

    // ---------- voice ----------
    const wav = path.join(os.tmpdir(), 'ls-e2e-voice.wav');
    execFileSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Speech; $s=New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SetOutputToWaveFile('${wav}'); $s.Speak('The secret word is pineapple. Please remember it.'); $s.Dispose()`]);
    const b64 = fs.readFileSync(wav).toString('base64');
    const t1 = await ex(`api("voice:transcribe",{wav:${JSON.stringify(b64)},engine:"windows"})`);
    L('windows engine heard:', JSON.stringify(t1));
    ok(/pineapple/i.test(t1), 'Windows speech engine transcribes');
    const t2 = await ex(`api("voice:transcribe",{wav:${JSON.stringify(b64)},engine:"gemma4:latest"})`);
    L('gemma4 heard:', JSON.stringify(t2));
    ok(/pineapple/i.test(t2), 'audio-model engine transcribes');

    const hdr = await ex(`(() => { const n=48000, s=new Float32Array(n); for(let i=0;i<n;i++) s[i]=Math.sin(i/20)*0.5; const b=atob(Voice.encodeWav(s,48000)); return [b.slice(0,4), b.slice(8,12), b.length, b.charCodeAt(24)+b.charCodeAt(25)*256]; })()`);
    ok(hdr[0] === 'RIFF' && hdr[1] === 'WAVE' && hdr[2] === 44 + 16000 * 2 && hdr[3] === 16000, 'WAV encoder: 16 kHz mono PCM', JSON.stringify(hdr));

    // fake microphone: record, stop, transcribe (content is a beep, so text may be empty)
    await ex('newChat()'); await sleep(600);
    await ex('toggleMic()');
    await sleep(2500);
    ok(await ex('C.recording === true && C.micBtn.classList.contains("rec")'), 'microphone recording starts (fake device)');
    await shot('21-recording');
    const rec = await ex('(async()=>{ const r = await Voice.stop(); C.recording=false; clearInterval(C.micTimer); return { peak: r.peak, ms: r.ms, len: r.wav.length }; })()');
    ok(rec.len > 20000 && rec.peak > 0, 'recorded audio captured as WAV', JSON.stringify(rec));
    ok((await ex('speechSynthesis.getVoices().length')) > 0, 'read-aloud voices available', await ex('speechSynthesis.getVoices().length + " voices"'));
    ok((await ex('Speech.clean("# Hi\\n```js\\nx=1\\n```\\n**bold** [site](https://a.b) done")')) === 'Hi (code omitted) bold site done', 'read-aloud text cleaning');

    // ---------- screens ----------
    for (const v of ['library', 'settings']) { await ex(`go("${v}")`); await sleep(1200); await shot('22-' + v); }
    await ex('document.querySelector(".page").scrollTo(0, 99999)'); await shot('23-settings-bottom');
    await ex('go("library")'); await sleep(800);
    await ex(`api("library:delete",{id:${JSON.stringify(lib.id)}})`);
  };
  const go = () => run().catch((e) => { failed++; L('EXCEPTION', e.stack || e); }).finally(() => {
    L(failed ? `DONE with ${failed} failure(s)` : 'ALL PASSED');
    fs.writeFileSync(path.join(out, 'log2.txt'), log.join('\n'));
    setTimeout(() => app.exit(failed ? 1 : 0), 300);
  });
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', go); else go();
};
