/**
 * IrisHindi — writes Hindi text the way song titles are written on Spotify ("केसरिया" -> "kesariya").
 *
 * Why: the online recognizer that listens beside the on-device one is set to Hindi, because English
 * recognition wrote "Kesariya" as "quesaria" and "Tum Hi Ho" as "tu mio" (replay of a real voice,
 * 2026-12-23). It answers in Hindi script, also for English words ("प्ले", "नेक्स्ट"), while the
 * parser and the song search work with Latin letters. Pure text, no network.
 */
const IrisHindi = (() => {
  // English words and names a command uses, and Hindi ones that letter by letter miss the usual spelling.
  const WORDS = {
    'इरिस': 'iris', 'आइरिस': 'iris', 'आयरिस': 'iris', 'आईरिस': 'iris', 'आइरिश': 'irish', 'आयरिश': 'irish',
    'प्ले': 'play', 'पॉज': 'pause', 'पोज': 'pause', 'पौज': 'pause', 'स्टॉप': 'stop', 'नेक्स्ट': 'next',
    'प्रीवियस': 'previous', 'रिज्यूम': 'resume', 'रीस्टार्ट': 'restart', 'म्यूट': 'mute', 'अनम्यूट': 'unmute',
    'वॉल्यूम': 'volume', 'अप': 'up', 'डाउन': 'down', 'सॉन्ग': 'song', 'सॉन्ग्स': 'songs', 'म्यूजिक': 'music',
    'बाय': 'by', 'गाने': 'gaane', 'अगला': 'agla', 'अगले': 'agle', 'पिछला': 'pichla', 'पिछले': 'pichle',
    'आवाज': 'awaaz', 'अपना': 'apna', 'अपनी': 'apni', 'सिंह': 'singh'
  };
  // Words it wrote for "Iris". voice.js takes "rs" as "Iris" only with a clear command after it.
  ['आरएस', 'आईएस', 'वायरस', 'पाइरेट्स', 'एरीज'].forEach((w) => { WORDS[w] = 'rs'; });

  // "Pause" on its own came back as "कैसे", "कॉल", "कॉल्स" and "कॉज्ड" every time. Alone they are no command.
  const LONE_PAUSE = /^(इरिस |आइरिश |वायरस |आरएस |आईएस )?(कैसे|कॉल|कॉल्स|कॉज्ड|फॉल्स|पॉल)$/;

  const CONSONANTS = {
    'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n', 'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n',
    'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
    'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'ळ': 'l', 'व': 'v',
    'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h'
  };
  const DOTTED = { 'ज': 'z', 'फ': 'f' }; // with a dot below; the others keep their letter
  const VOWELS = {
    'अ': 'a', 'आ': 'a', 'इ': 'i', 'ई': 'i', 'उ': 'u', 'ऊ': 'u', 'ऋ': 'ri', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऑ': 'o', 'ऍ': 'e',
    'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e'
  };
  const SIGN = /[\u093e-\u094d]/; // a vowel sign, or the mark for "no vowel"

  function word(w) {
    const s = w.normalize('NFD'); // a dotted letter becomes the letter and its dot
    const known = WORDS[s.replace(/\u093c/g, '')];
    if (known) return known;
    let out = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (CONSONANTS[c]) {
        const dot = s[i + 1] === '\u093c';
        out += (dot && DOTTED[c]) || CONSONANTS[c];
        if (dot) i++;
        // The unwritten "a" is spoken, except at the end of a word.
        if (i + 1 < s.length && !SIGN.test(s[i + 1])) out += 'a';
      } else if (c === 'ं' || c === 'ँ') {
        out += 'n';
      } else if (c !== '\u094d') {
        out += VOWELS[c] || (/[\u0900-\u097f]/.test(c) ? '' : c);
      }
    }
    return out;
  }

  function toLatin(text) {
    const t = String(text || '').normalize('NFC').trim();
    const pause = LONE_PAUSE.exec(t);
    if (pause) return pause[1] ? `${word(pause[1].trim())} pause` : 'pause';
    return t.replace(/[\u0900-\u0963\u0966-\u097f]+/g, word).replace(/[।॥]/g, ' ').trim();
  }

  return { toLatin };
})();
window.IrisHindi = IrisHindi;
