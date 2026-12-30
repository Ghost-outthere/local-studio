/* What a request for your OK says, in plain words: in the PC window, on the phone page, in the phone's alerts (phone/sw.js), and what the PC sends for them. */
'use strict';
const Asking = (() => {
  // the app's own tools; any other keeps its name, without the underscores
  const DOES = { list_dir: 'look into a folder', read_file: 'read a file', look_at_page: 'look at a page', write_file: 'write a file', edit_file: 'change a file', write_document: 'make a document', search_text: 'search your files', web_fetch: 'open a web page', web_search: 'search the web', generate_image: 'make a picture', generate_video: 'make a video', watch_video: 'watch a video', delegate_task: 'give a task to another model', ask_helper: 'give work to a helper', create_schedule: 'set up a task', create_skill: 'write a skill', run_command: 'run a command', start_program: 'start a program that keeps running', run_gpu_job: 'run a program on the graphics card', start_gpu_job: 'start a program on the graphics card', youtube_upload: 'post a video on YouTube', tiktok_post_video: 'post a video on TikTok', facebook_post_text: 'post a text on Facebook', facebook_post_video: 'post a video on Facebook', instagram_post_reel: 'post a Reel on Instagram' };
  // those of the websites connector, whose names are too short to stand alone
  const SITES = { open_site: 'open a website', read_page: 'read a website', click: 'press something on a website', fill_in: 'write something into a website', choose: 'choose something on a website', back: 'go back on a website', look: 'look at a website', your_turn: 'do your part on a website' };
  const plain = (t) => String(t || '').replace(/__/g, ': ').replace(/_/g, ' ').trim(), does = (tool, connector) => (connector === 'Websites' && Object.hasOwn(SITES, tool) ? SITES[tool] : Object.hasOwn(DOES, tool) ? DOES[tool] : plain(tool));
  const title = (a) => (a.connector && a.tool ? `${a.connector}: ${does(a.tool, a.connector)}` : plain(a.name));
  const question = (a) => (a.hand ? 'A website needs you' : a.connector === 'Websites' && Object.hasOwn(SITES, a.tool || '') ? `OK to ${SITES[a.tool]}?` : Object.hasOwn(DOES, a.tool || '') ? `OK to ${DOES[a.tool]}?` : `OK to use ${title(a)}?`);
  // Signs that show nothing or turn the text around, such as in “four\u202Etxt.exe”, which would look like “fourexe.txt”: they are named
  const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, seen = (t) => t.replace(/\r\n/g, '\n').replace(HIDDEN, (c) => `⟨U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`);
  // its details, whole and word for word: what it is about first, then the rest
  const FIRST = /^(?:press|fill in|choose|what to do|path|file|folder|url|link|to|title|name|subject|query)$/i;
  const HOW = { append: 'added at the end of the file, which keeps what is in it', prepend: 'added at the beginning of the file, which keeps what is in it', replace: 'in place of all that is in the file now' };
  // picture: the one a picture or clip starts from, as the PC names and shows it
  const START = { true: (p) => p?.words || 'the newest picture of this chat', false: () => 'these words alone, no picture' };
  const parts = (args, picture) => Object.entries(args && typeof args === 'object' ? args : {}).map(([k, v]) => (k === 'mode' && 'path' in args && 'content' in args && Object.hasOwn(HOW, v) ? ['how', HOW[v]] : k === 'from_picture' && Object.hasOwn(START, String(v)) ? ['starts from', START[String(v)](picture)] : [seen(plain(k)), typeof v === 'string' ? v : JSON.stringify(v).length > 60 ? JSON.stringify(v, null, 2) : JSON.stringify(v)])).sort((a, b) => FIRST.test(b[0]) - FIRST.test(a[0]));
  const box = (args, picture) => h('div', { class: 'asks' }, parts(args, picture).map(([k, v]) => [h('div', { class: 'muted' }, k), k === 'starts from' && picture?.thumb ? h('div', {}, h('pre', {}, seen(v)), h('img', { src: picture.thumb, alt: '' })) : h('pre', {}, seen(v))]), pageOf(picture));
  // the website as it stands, with a frame around what is about to be pressed
  const pageOf = (p) => (typeof p?.page === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(p.page) ? h('img', { src: p.page, class: 'askpage', dataset: { askPage: '1' }, alt: 'The website, with a frame around what is about to be pressed' }) : null);
  return { does, title, question, parts, box, HIDDEN };
})();
if (typeof module !== 'undefined') module.exports = Asking;
