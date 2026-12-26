/* “Turn this picture into a video”, “make the sky darker”: words about a picture that is there. For the message box of the PC, and for the connectors a chat gets (named.js). */
'use strict';
const Wish = (() => {
  const MEDIA = '(?:pictures?|images?|photos?|drawings?|illustrations?|paintings?|sketch(?:es)?|logos?|posters?|wallpapers?|thumbnails?|portraits?|artworks?|banners?|videos?|clips?|animations?)';
  const STILL = '(?:pictures?|images?|photos?|photographs?|drawings?|illustrations?|paintings?|sketch(?:es)?|logos?|posters?|wallpapers?|thumbnails?|portraits?|artworks?|banners?)', KIND = `(?:${MEDIA}|cartoons?|comics?|anime|watercolou?rs?|collages?|pixel art|movies?)`;
  const ONLY_TEXT = '(?! (?:titles?|descriptions?|scripts?|ideas?|captions?|prompts?|names?|tags?|hooks?|outlines?|plans?|concepts?|summar\\w+|editors?|editing|files?|formats?|templates?|essays?|reviews?|calls?|games?|frames?|books?|links?|urls?|nights?)\\b)';
  // A picture that is there already, to be changed or set in motion
  const REMAKE = [
    new RegExp(`\\b(?:turn|make|remake|convert|change|transform|redo|redraw|repaint|remix|render|recreate)\\b[^.?!\\n]{1,80}?\\b(?:into|as|to|in the style of|look like) (?:an? |the |some )?(?:[\\w-]+ ){0,3}?${KIND}\\b${ONLY_TEXT}`, 'i'),
    new RegExp(`\\bmake (?:it|this|that|them) (?:into )?(?:an? |the )(?:[\\w-]+ ){0,3}?${KIND}\\b${ONLY_TEXT}`, 'i'),
    new RegExp(`\\banimate (?:this|that|the|my|these) (?:[\\w-]+ ){0,3}?${STILL}\\b|\\bbring (?:this|that|the|my) (?:[\\w-]+ ){0,3}?${STILL} to life\\b`, 'i'),
  ];
  const CHANGE = [ // only where the chat has a picture: the same words are used for a page or a text
    /\banimate (?:it|this|that|them)\b|\bbring (?:it|this|that|them) to life\b/i,
    new RegExp(`\\b(?:edit|redraw|repaint|recolou?r|retouch|restyle|remake|recreate|colou?ri[sz]e|brighten|darken|sharpen|enlarge|upscale|modify|transform) (?:this|that|the|my|these) (?:[\\w-]+ ){0,3}?${STILL}\\b${ONLY_TEXT}`, 'i'),
    new RegExp(`\\b(?:change|alter|adjust|improve|enhance|redo|rework) (?:this|that|the|my|these) (?:[\\w-]+ ){0,2}?${STILL}\\b${ONLY_TEXT}(?! (?:paths?|sizes?|width|height|src|sources?|tags?|elements?|order|positions?|component|gallery|slider|upload|button|(?:in|on) (?:the|my|this|our) (?:[\\w-]+ )?(?:code|html|css|slides?|presentation|document|page|header|footer|app|website|site|blog|post|email|profile))\\b)`, 'i'),
    new RegExp(`\\b(?:remove|erase)\\b[^.?!\\n]{1,60}? from (?:this|that|the|my) (?:[\\w-]+ ){0,2}?${STILL}\\b${ONLY_TEXT}`, 'i'),
    new RegExp(`\\b(?:change|replace|add|put|swap|make|paint)\\b(?! (?:in|on|of|to|from|with|at)\\b)(?! (?:me )?(?:up )?(?:an? |the |all )?(?:[\\w-]+ ){0,2}?(?:lists?|tables?|summar\\w+|text|words|captions?|titles?|descriptions?|poems?|stor(?:y|ies)|notes?|prices?|numbers?|names?|json|csv|spreadsheets?|recipes?|plans?|quiz|letters?|e-?mails?|alt|tags?|links?)\\b)[^.?!\\n]{1,60}?\\b(?:in|from|of|to|on|into) (?:this|that|the|my) (?:[\\w-]+ ){0,2}?${STILL}\\b${ONLY_TEXT}`, 'i'),
    new RegExp(`\\bmake (?:this|that|the|my) (?:[\\w-]+ ){0,2}?${STILL} (?:\\w+er|move|look|more|less|black and white|colou?rful|come alive)\\b`, 'i'),
  ];
  // A picture that is counted, read as “the picture”: “the second photo”, “picture 2”. Which one it is, album.js finds out
  const ONE = STILL.replaceAll('s?', '').replace('sketch(?:es)?', 'sketch'), WHOSE = '(?:\\b(?:the|my|this|that) )?';
  const COUNTED = new RegExp(`${WHOSE}\\b(?:first|second|third|fourth|fifth) ((?:[\\w-]+ )?${ONE})\\b|${WHOSE}\\b(${ONE}) (?:no\\.? ?|number |#)?\\d{1,2}\\b`, 'gi');
  const uncount = (text) => String(text || '').replace(COUNTED, (_, a, b) => `the ${a || b}`);
  // What is wanted of the picture a chat is about: { op: 'animate' | 'edit', words, counted }, or null. The words go into the dialog for it.
  // near: the picture is new, so that “it” can mean it
  const THE_PIC = `(?:this|that|the|my) (?:[\\w-]+ ){0,3}?${STILL}\\b`, IT = '(?:it|this|that)(?= (?:an?|into|to|as|look|move|black|more|less|in the style|like|from|with|where|so|and|please)\\b|\\s*(?:[,.:;!?]|$))';
  const MADE_OF = new RegExp(`\\b(?:make|create|generate|render|produce|give|want|need) (?:me |us )?(?:an? |some |another )?(?:[\\w-]+ ){0,4}?${MEDIA}\\b${ONLY_TEXT} (?:of|from|out of|with|using|based on) (?:${THE_PIC}|${IT})`, 'i');
  const MOVING = /\b(?:videos?|clips?|animations?|animated?|(?:an?|short|little) movies?|gif|move|to life|come alive)\b/i;
  const ORDER = new RegExp(`^[^.?!\\n]*?(?:\\banimate (?:${THE_PIC}|it|this|that)|\\b(?:videos?|clips?|animations?|movies?|gif|to life|come alive|move)\\b)(?: (?:of|from|out of|with|using|based on) (?:${THE_PIC}|${IT}))?`, 'i');
  function pictureWish(text, near = true) {
    const raw = String(text || '').trim().replace(/^(?:(?:please|can you|could you|would you|i want you to|i(?:’|')d like you to)\s+)+/i, ''), t = uncount(raw), counted = t !== raw;
    if (!t || t.length > 400 || /\b(?:first|second|third|fourth|other|older|previous|both|all)\b/i.test(t) || !new RegExp(near ? `\\b(?:${THE_PIC}|${IT})` : `\\b${THE_PIC}`, 'i').test(t)) return null;
    if (![...REMAKE, ...CHANGE, MADE_OF].some((r) => r.test(t))) return null;
    if (!MOVING.test(t)) return { op: 'edit', words: t, counted };
    return { op: 'animate', counted, words: t.replace(ORDER, '').replace(/^[\s,.:;!?–-]*(?:(?:please|and|where|in which|so that|with|that shows|showing|while)\b)?[\s,.:;!?–-]*/i, '').trim() };
  }
  // Right after a picture was made: “now make the roof green”, “add a dog”, “remove the car”, “let it snow, as a video”. Not what is
  // about words: “add a title”
  const LEAD = /^(?:(?:ok(?:ay)?|great|nice|good|perfect|cool|thanks?|thank you|now|and|but|then|also|just|please|can you|could you|would you|i want you to|i(?:’|')d like you to)\b[\s,.!:–-]*)+/i;
  const ITS = '(?:the|its?|his|her|their|this|that|these|those|everything|all)', AFTER = new RegExp(`^(?:(?:make|paint|colou?r|turn|change|move|replace|swap|blur|brighten|darken|lighten|sharpen) ${ITS}|(?:remove|erase|delete) (?:${ITS}|any|an?)|(?:add|put) (?:${ITS}|an?|some|more|two|three)|give (?:it|him|her|them|the [\\w-]+) (?:an?|some|more|two)|let (?:${ITS}|an?|some))\\b`, 'i');
  const WORDY = /\b(?:titles?|captions?|descriptions?|(?:hash)?tags?|texts?|words?|wording|sentences?|paragraphs?|lines?|lists?|tables?|stor(?:y|ies)|poems?|summar\w+|names?|posts?|scripts?|prompts?|e-?mails?|code|functions?|pages?|files?|folders?|links?|answers?|repl(?:y|ies)|notes?|reminders?|calendar|schedules?|settings?|numbers?|prices?|memory|chat|model|language|voice|connectors?|queue|drafts?|gallery)\b/i;
  const AS_CLIP = /[\s,]*\b(?:as|into|for|in) (?:an? )?(?:[\w-]+ ){0,2}?(?:videos?|clips?|animations?|gifs?)\b[\s.?!]*$/i;
  function follows(text) {
    const t = String(text || '').trim().replace(LEAD, ''); if (!t || t.length > 160 || !AFTER.test(t) || WORDY.test(t)) return null;
    return AS_CLIP.test(t) ? { op: 'animate', words: t.replace(AS_CLIP, '') } : { op: 'edit', words: t };
  }
  const justMade = (chat) => { const m = chat?.messages || []; return m.slice(m.findLastIndex((x) => x.role === 'user') + 1).some((x) => x.gen?.some((g) => g.file && g.kind !== 'video')); };
  // a picture that is named is to be changed or set in motion, whichever it is: “turn the first picture into a video”
  const works = (text) => { const t = uncount(text).replace(new RegExp(`\\b(${STILL}) \\d{1,2}\\b`, 'gi'), 'the $1'); return t.length <= 400 && new RegExp(`\\b${THE_PIC}`, 'i').test(t) && [...REMAKE, ...CHANGE, MADE_OF].some((r) => r.test(t)); };
  const STILLS = /\.(?:png|jpe?g|webp|gif)$/i;
  // how many questions ago the newest picture of a chat came: attached, made there, worked on, or opened. null: it has none
  function since(chat) {
    let n = 0;
    for (const m of [...(chat?.messages || [])].reverse()) {
      if (m.gen?.some((g) => g.file && g.kind !== 'video') || (m.images?.length && (m.role === 'user' || m.pic)) || (m.role === 'user' && STILLS.test(m.source || ''))) return n;
      if (m.role === 'user') n++;
    }
    return null;
  }
  return { STILLS, MEDIA, REMAKE, CHANGE, pictureWish, follows, justMade, works, uncount, since };
})();
if (typeof module !== 'undefined') module.exports = Wish;
