// End-to-end test: runs INSIDE Electron (LS_TEST=test/e2e.js) against an isolated data dir.
const fs = require('fs');
const path = require('path');

module.exports = ({ app, win }) => {
  const out = process.env.LS_SHOTS || path.join(__dirname, 'shots');
  fs.mkdirSync(out, { recursive: true });
  const log = [];
  let failed = 0;
  const L = (...a) => { const s = a.join(' '); log.push(s); console.log('[e2e]', s); };
  const ok = (cond, name, extra = '') => { if (!cond) failed++; L(cond ? 'PASS' : 'FAIL', name, extra); };
  const ex = (js) => win.webContents.executeJavaScript(js, true);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const shot = async (n) => { await sleep(350); const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(out, n + '.png'), img.toPNG()); };
  const waitFor = async (js, ms = 150000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ex(js)) return true; await sleep(400); } return false; };
  win.webContents.on('console-message', (e, ...rest) => {
    const level = e.level ?? rest[0], msg = e.message ?? rest[1];
    if (level === 'error' || level === 2 || level === 3) L('console.error:', String(msg).slice(0, 300));
  });
  const run = async () => {
    await sleep(2500);
    await waitFor('typeof S !== "undefined" && S.chat && S.models.length > 0', 30000);
    const nModels = await ex('S.models.length');
    ok(nModels > 50, 'model list loaded', `(${nModels} models, ${await ex('chatModels().length')} chat-capable)`);
    ok(await ex('S.models.some(m=>m.embedding) && S.models.some(m=>m.vision) && S.models.some(m=>m.tools)'), 'capabilities detected (embedding/vision/tools)');
    await shot('01-welcome');

    // model dropdown
    await ex('document.querySelector(".model-btn").click()');
    await sleep(400);
    ok(await ex('document.querySelectorAll(".picker-list .pick").length > 50'), 'dropdown lists all models');
    await shot('02-model-picker');
    await ex('closePopover()');

    // plain chat with a small model
    await ex('setModel(modelByName("llama3.2:latest"))');
    await ex('C.ta.value = "Reply with exactly: Hello from a local model"; sendMessage();');
    ok(await waitFor('!S.running.has(S.chatId) && S.chat.messages.some(m=>m.role==="assistant")'), 'chat reply completed');
    const reply = await ex('S.chat.messages.filter(m=>m.role==="assistant").pop()?.content || ""');
    L('reply:', JSON.stringify(reply.slice(0, 120)));
    ok(/hello/i.test(reply), 'reply looks right');
    ok(await ex('S.chat.title !== "New chat"'), 'auto-title set', await ex('S.chat.title'));
    await shot('03-chat-reply');
    const chat1 = await ex('S.chatId');

    // separate chat stays separate
    await ex('newChat()');
    await sleep(800);
    const chat2 = await ex('S.chatId');
    ok(chat1 !== chat2 && (await ex('S.chat.messages.length')) === 0, 'new chat is separate and empty');
    ok((await ex('api("chats:get",{id:"' + chat1 + '"}).then(c=>c.messages.length)')) >= 2, 'first chat kept its history');

    // built-in tool: current time (read-only => no approval)
    await ex('setModel(modelByName("llama3.2:latest"))');
    await ex('C.ta.value = "What is the current date and time? Use your tools."; sendMessage();');
    await waitFor('!S.running.has(S.chatId) && S.chat.messages.some(m=>m.role==="assistant")');
    await waitFor('!S.running.has(S.chatId)');
    ok(await ex('S.chat.messages.some(m=>m.role==="tool" && /current_datetime/.test(m.name))'), 'model called built-in time tool');
    await shot('04-tool-card');

    // custom MCP connector + approval flow
    const fake = path.join(__dirname, 'fake-mcp.js');
    const saved = await ex(`api("connectors:save",{connector:{name:"Fake",type:"stdio",command:"node",args:[${JSON.stringify(fake)}],enabled:true,approval:"smart"}})`);
    const test = await ex(`api("connectors:test",{id:${JSON.stringify(saved.id)}})`);
    ok(test.tools.includes('echo') && test.tools.includes('lookup'), 'MCP connector connects and lists tools', test.tools.join(','));
    await ex('newChat()'); await sleep(600);
    await ex('setModel(modelByName("qwen2.5:7b"))');
    await ex('C.ta.value = "Call the echo tool with the text hi-there and then tell me what it returned."; sendMessage();');
    const gotApproval = await waitFor('S.approvals.length > 0', 240000);
    ok(gotApproval, 'action tool asks for approval');
    await shot('05-approval');
    if (gotApproval) await ex('api("tool:answer",{id:S.approvals[0].id,decision:"once"}).then(()=>{S.approvals=[];renderThread()})');
    await waitFor('!S.running.has(S.chatId)', 90000);
    ok(await ex('S.chat.messages.some(m=>m.role==="tool" && /ECHO: hi-there/i.test(m.content))'), 'approved tool ran and returned', '');
    await shot('06-after-tool');
    // read-only tool runs without approval
    await ex('newChat()'); await sleep(600);
    await ex('setModel(modelByName("qwen2.5:7b"))');
    await ex('C.ta.value = "Use the lookup tool to find the secret code word for apples and tell me the code word."; sendMessage();');
    await waitFor('!S.running.has(S.chatId)', 90000);
    ok(await ex('S.chat.messages.some(m=>m.role==="tool" && /PINEAPPLE-42/.test(m.content))') && (await ex('S.approvals.length')) === 0, 'read-only MCP tool runs without approval');

    // skills: create, list, slash
    await ex('api("skills:create",{name:"pirate-speak",description:"Answer like a pirate",body:"Always answer in pirate speak. End with: Arrr!"})');
    const skills = await ex('api("skills:list")');
    ok(skills.some((s) => s.name === 'pirate-speak' && s.enabled), 'skill created');
    await ex('newChat()'); await sleep(600);
    await ex('setModel(modelByName("llama3.2:latest")); S.skills = []');
    await ex('C.ta.value = "/pirate-speak Say good morning"; sendMessage();');
    await waitFor('!S.running.has(S.chatId) && S.chat.messages.some(m=>m.role==="assistant")');
    await waitFor('!S.running.has(S.chatId)');
    const pr = await ex('S.chat.messages.filter(m=>m.role==="assistant").pop()?.content || ""');
    L('pirate reply:', JSON.stringify(pr.slice(0, 100)));
    ok(await ex('S.chat.messages[0].skills?.includes("pirate-speak")'), 'slash command attached skill to message');

    // plugin install (Claude-style layout)
    const pdir = path.join(app.getPath('temp'), 'ls-test-plugin');
    fs.rmSync(pdir, { recursive: true, force: true });
    fs.mkdirSync(path.join(pdir, '.claude-plugin'), { recursive: true });
    fs.mkdirSync(path.join(pdir, 'skills', 'haiku-writer'), { recursive: true });
    fs.writeFileSync(path.join(pdir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'poetry-pack', version: '1.2.0', description: 'Poems and haiku.' }));
    fs.writeFileSync(path.join(pdir, 'skills', 'haiku-writer', 'SKILL.md'), '---\nname: haiku-writer\ndescription: Write haiku\n---\nWrite a 5-7-5 haiku.');
    fs.writeFileSync(path.join(pdir, '.mcp.json'), JSON.stringify({ mcpServers: { demo: { command: 'node', args: [fake] } } }));
    await ex(`api("plugins:install",{dir:${JSON.stringify(pdir)}})`);
    const plugins = await ex('api("plugins:list")');
    ok(plugins.length === 1 && plugins[0].skillCount === 1 && plugins[0].connectors.length === 1, 'plugin installed with skill + connector', JSON.stringify(plugins.map((p) => [p.name, p.skillCount, p.connectors.length])));
    ok((await ex('api("skills:list")')).some((s) => s.name === 'haiku-writer'), 'plugin skill appears in skills');
    ok((await ex('api("connectors:list")')).some((c) => c.kind === 'plugin' && !c.enabled), 'plugin connector present but off by default');

    // schedule: create + run now => separate chat
    const before = await ex('api("chats:list").then(l=>l.length)');
    const sched = await ex(`api("schedules:save",{schedule:{name:"Test schedule",prompt:"Say the word scheduled.",model:"llama3.2:latest",kind:"daily",time:"23:59",days:[],enabled:true,useTools:false,catchUp:true}})`);
    ok(!!sched.nextRun, 'schedule has next run', sched.nextRun);
    await ex(`api("schedules:run",{id:${JSON.stringify(sched.id)}})`);
    const ran = await waitFor(`api("schedules:list").then(l=>l[0].history && l[0].history.length>0)`, 120000);
    ok(ran, 'schedule ran');
    const hist = await ex('api("schedules:list").then(l=>l[0].history[0])');
    ok(hist.ok && hist.chatId, 'schedule run produced its own chat', JSON.stringify(hist).slice(0, 120));
    const sc = await ex(`api("chats:get",{id:${JSON.stringify(hist.chatId)}})`);
    ok(sc.scheduleId === sched.id && sc.messages.some((m) => m.role === 'assistant' && m.content), 'scheduled chat has a reply');
    ok((await ex('api("chats:list").then(l=>l.length)')) === before + 1, 'schedule added exactly one chat');

    // screens
    for (const v of ['schedules', 'connectors', 'skills', 'plugins', 'models', 'settings']) { await ex(`go("${v}")`); await sleep(900); await shot('10-' + v); }
    await ex('openChat(S.chats[0].id)'); await sleep(600);
    await ex('document.body.dataset.theme="light"'); await shot('11-light');
  };
  const go = () => run().catch((e) => { failed++; L('EXCEPTION', e.stack || e); }).finally(() => {
    L(failed ? `DONE with ${failed} failure(s)` : 'ALL PASSED');
    fs.writeFileSync(path.join(out, 'log.txt'), log.join('\n'));
    setTimeout(() => { process.exitCode = failed ? 1 : 0; app.exit(failed ? 1 : 0); }, 300);
  });
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', go); else go();
};
