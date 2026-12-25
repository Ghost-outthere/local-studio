// What happens in a clip that starts from a picture, said in full. The video model was taught with long descriptions, so a short
// wish (“the sun goes down”) is often too little for it: the sun stays where it is, and something else moves instead. A model that
// can see the picture writes the wish out first. The user's own words stay what the chat and the Gallery show.
'use strict';
const ENOUGH = 25; // a wish of so many words says enough by itself, and is used as it is
const count = (t) => (String(t || '').match(/\S+/g) || []).length;
const short = (wish) => { const n = count(wish); return n > 0 && n < ENOUGH; };
// whether a text is in the user's own words: then a long one is used as it is, also when a chat model passed it on
const words = (t) => String(t || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [], quotes = (text, said) => { const theirs = new Set(words(said)), all = words(text); return all.filter((w) => theirs.has(w)).length >= 0.7 * all.length; };
// “slow zoom in”: here the user sets the pace
const CALM = /(?<!\p{L})(?:slow(?:ly|er)?|gentl[ey]|calmly|softly|subtl[ey]|gradual(?:ly)?|langsam(?:er)?|sanft|ruhig|sachte?|lent(?:o|a|e|amente|ement)?|despacio|suavemente|doucement)(?!\p{L})/iu;
// whether the words move the camera. “drives away from the camera” and “the camera stays still” do not
const STILL = /\b(?:(?:static|fixed|stationary|motionless|locked) camera|camera (?:angle |view |position )?(?:(?:remains?|stays?|is|holds?|keeps?|stands?) (?:\w+ly )?(?:still|static|stationary|(?:fixed|steady)(?! on\b)|motionless|unchanged|in place|in position|where it is)(?! \w+ing\b)|(?:does not|doesn['’]t|never) moves?))\b/gi;
const films = (t, more = '') => new RegExp(`(?<!\\p{L})(?:[ck]amera|cámara|caméra|zoom\\w*${more})(?!\\p{L})`, 'iu').test(String(t || '').replace(STILL, ' ').replace(/\b(?:from|towards?|to|at|past|into|near|facing|faces|behind|before|by|for|of|on) (?:the |our )?(?:camera|viewer)\b/gi, ' '));
// What the video model is told beside what happens. Without it the view often moves along, or the place is drawn anew
const around = (lapse, text, flight) => `${flight ? '' : 'Static shot from a fixed camera. '}${lapse ? 'Time-lapse. ' : ''}${text} Everything else stays as it is${flight ? '.' : ', and the view stays the same from beginning to end.'}`;
// the wish without any model: fixed words around it. LONG: what takes minutes or hours in reality
const LONG = /\b(?:sun(?:set|rise)?|moon|day|night|dusk|dawn|storm|clouds?|snow|rain|fog|tide|season|autumn|winter|spring|grows?|blooms?|melts?)\b/i;
const plain = (wish) => {
  const w = String(wish || '').replace(/\s+/g, ' ').replace(/^\s+|[\s.]+$/g, ''), calm = CALM.test(w), flight = films(w, '|pan(?:s|ning)?|drone|fly(?:ing)? (?:over|through|around|past|into)');
  return around(LONG.test(w) && !calm, `${w.charAt(0).toUpperCase()}${w.slice(1)}. ${calm ? 'It can be seen clearly from beginning to end.' : 'It happens fast and all the way: at the end of the clip it is completely done.'}`, flight);
};

const SCHEMA = { type: 'object', required: ['timelapse', 'clip'], properties: { timelapse: { type: 'boolean' }, clip: { type: 'string' } } };
// goesOn: a clip is continued, and this picture is its last one. own: with words of the user's for what comes next. said: what the user
// wrote, when the wish is what a chat model made of it. Small models like to add a mood, a place or a camera nobody asked for
const ask = ({ wish, secs = 3, goesOn = false, own = true, said = '' }) => `A video model turns a picture into a short clip. The clip begins with exactly this picture and lasts only ${secs} seconds. The picture is shown to you.${goesOn ? ' It is the last picture of an earlier clip, which goes on from here.' : ''}

${own && said ? `The user said: "${said}"
A chat model made this wish of it: "${wish}"
If the user says what should happen, only that happens, and what the chat model has added to it is left out.` : own ? `The user's wish for the clip: "${wish}"` : `The earlier clip was about this: "${wish}". The user wants it to go on in the same way.`}

The video model does not follow such a short wish well. Write out for it what happens, in plain English, two to four sentences, 30 to 60 words, in the present tense:
- Begin with what moves or changes, named as it looks in the picture. Say which way it goes (up, down, or forwards, the way it faces) and through which steps, until the change is complete. Write "left" or "right" only if the wish does.
- ${CALM.test(said || wish) ? `It goes at the calm pace the wish asks for, but the change can be seen clearly within the ${secs} seconds.` : `It has to be finished within ${secs} seconds, so it goes fast: do not write "slowly", "gradually", "gently" or "begins to".`}
- End with what the last moment of the clip shows. The view stays the same: describe only what can be seen in it, and not where somebody is after leaving it.
- Say how the camera moves only if the wish asks for it.
- All that the wish asks for happens. Nothing and nobody else comes into the picture, and nothing else happens.

Two examples for other pictures:
"the flower opens": {"timelapse": true, "clip": "The closed red bud swells quickly, its petals spread outwards one after the other, and the flower opens all the way. At the end the red flower is wide open."}
"the bird flies off": {"timelapse": false, "clip": "The blue bird spreads its wings, jumps off the branch and flies forwards until it has left the picture at the edge. At the end the branch is empty."}

"timelapse" is true if this takes minutes or longer in reality, such as weather, daylight or growing plants.

Answer with JSON only: {"timelapse": true or false, "clip": "…"}`;

const dot = (s) => s.replace(/[\s.]*$/, '.');
// the answer as the words for the video model, or '' when it is of no use
function full(answer) {
  const said = String(answer?.clip || '').replace(/\s+/g, ' ').trim().replace(/^["“”'\s]+|["“”\s]+$/g, ''), n = count(said);
  if (n < 6 || n > 160) return '';
  return around(answer.timelapse === true && !/^time[- ]?lapse/i.test(said), dot(said), films(said));
}

let deps = null; const init = (d) => { deps = d; }; // ask: a question to a model, answered in JSON; facts: the models on this PC and what is loaded; log
// The words for the video model, or '': then the wish goes out as it is, because it says enough by itself. Without a model that can see the
// picture, or when it does not manage in time, the wish gets fixed words around it. at: the picture the clip begins with. by: the chat's own
// model, used if it can see. always: also a long wish, for example because a chat model made it up; said: then what the user wrote
async function write({ op, source, prompt, own = true, at, cast, by, always, said, signal, notice = () => {} }) {
  if (!deps || !count(prompt) || !(always || short(prompt))) return '';
  const gpu = require('./gpu'), characters = require('./characters'), named = characters.everyone(prompt, cast), wish = characters.nameless(prompt, named), other = () => (own && short(prompt) ? plain(wish) : '');
  try {
    const facts = await deps.facts(), sees = (name) => facts.models.find((m) => m.name === name && m.vision && !m.cloud);
    const who = sees(by) || sees(require('./automodel').choose({ messages: [{ role: 'user', content: 'What is this?', images: ['x'] }] }, facts).name), pic = who && require('./gallery').glance(at); if (!pic) return other();
    await gpu.waitIdle({ signal, notice: () => notice('Waiting for the graphics card…') });
    notice('Writing your words out in full for the video model…');
    const theirs = String(said || '').replace(/\s+/g, ' ').trim().slice(0, 600), inIt = named.filter((c) => theirs.toLowerCase().includes(c.name.toLowerCase()));
    const text = full(await deps.ask(ask({ wish, goesOn: op === 'continue', own, said: characters.nameless(theirs, inIt) }), { model: who.name, images: [pic], schema: SCHEMA, signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]), notice, temperature: 0.3 }));
    if (text) { require('./comfy').allowed({ op, source, prompt: text }); characters.fine(text, named); }
    return text || other();
  } catch (e) { if (signal.aborted) throw Object.assign(new Error('Stopped'), { name: 'AbortError' }); deps.log('WARN', 'the words for a clip: ' + String(e.message || e).slice(0, 200)); return other(); }
}
module.exports = { ENOUGH, short, quotes, ask, full, plain, init, write, SCHEMA };
