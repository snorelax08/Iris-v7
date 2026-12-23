/**
 * IrisIntent (v7) — deterministic command understanding, shared by the browser
 * (window.AkonIntent) and Node (require('../shared/intent')).
 *
 * Why shared: transport commands (pause/next/volume) are executed locally with zero
 * network, and the backend re-parses the same text with the same code so the two can
 * never drift. The browser uses `type` for local actions; the backend uses the full
 * structured object (`intent`, `entities`, `preferences`, `references`, `confidence`).
 *
 * BACKWARD COMPATIBILITY: `type` keeps every v4-v6 value
 *   pause | resume | next | previous | mute | unmute | reject |
 *   volume_up | volume_down | volume_set | select_option | play_song | unknown
 * v7 adds `restart` and `clarify` (old callers ignore unknown types) and keeps the
 * existing fields (`query`, `implicit`, `value`, `step`, `index`). Anything that needs
 * server-side resolution (track, album, playlist, artist, discovery, lyrics) keeps
 * `type: 'play_song'` so v6 frontends remain functional, and carries the precise
 * taxonomy in `intent`.
 *
 * TAXONOMY (`intent`):
 *   PLAY_TRACK, PLAY_ALBUM, PLAY_PLAYLIST, PLAY_ARTIST, PLAY_CONTEXT,
 *   SEARCH_TRACK, SEARCH_ALBUM, SEARCH_PLAYLIST, SEARCH_ARTIST,
 *   DISCOVER_BY_MOOD, DISCOVER_BY_GENRE, DISCOVER_BY_ACTIVITY,
 *   DISCOVER_BY_LANGUAGE, DISCOVER_BY_ERA, DISCOVER_SIMILAR,
 *   IDENTIFY_BY_LYRICS, REFINE_CURRENT_DISCOVERY, CLARIFY_REQUEST,
 *   PAUSE, RESUME, NEXT_TRACK, PREVIOUS_TRACK, RESTART_TRACK,
 *   SET_VOLUME, INCREASE_VOLUME, DECREASE_VOLUME, MUTE, UNMUTE,
 *   SELECT_OPTION, REJECT, UNKNOWN
 *
 * DESIGN RULES
 *  - Never turn a structured command into a song search by accident ("volume max").
 *  - A play verb always wins ("play Volume Maxx" is a song).
 *  - Never invent structure: low confidence -> clarify instead of acting.
 *  - Lexicons are data; matching is token-window based, not a pile of regexes.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AkonIntent = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ------------------------------------------------------------------ normalisation

  function norm(s) {
    return String(s || '')
      // "quesaría" is one word; the accent used to become a space.
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC')
      // Spoken/misheard spellings of "R&B" collapse to one stable token pair.
      .replace(/\br\s*&\s*b\b/gi, ' r b ')
      .replace(/\b(?:rnb|r'n'b|randb|r and b)\b/gi, ' r b ')
      .toLowerCase()
      .replace(/[’'`]/g, '')
      .replace(/[^a-z0-9\u0900-\u097f%\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Politeness / carrier words at the edges only (never mid-sentence).
  function stripPoliteness(t) {
    let prev;
    do {
      prev = t;
      t = t
        .replace(/^(hey|hi|ok|okay|yo|arre|arey|acha|accha)\s+/, '')
        .replace(/^(please|pls|plz|kindly)\s+/, '')
        .replace(/^(can|could|would|will) you (please )?/, '')
        .replace(/\s+(please|pls|plz|now|right now|for me|yaar|na)$/, '');
    } while (t !== prev);
    return t.trim();
  }

  // Phase 1: common Hinglish / ASR spellings of COMMAND words. Applied to a copy used
  // only to detect commands, never to the song query, so titles are not rewritten.
  const SPELLING = {
    tej: 'tez', kro: 'karo', krna: 'karo', karna: 'karo', kardo: 'kar do', krdo: 'kar do',
    musick: 'music', muzik: 'music', gana: 'gaana', gane: 'gaane', muje: 'mujhe', mujhko: 'mujhe',
    nxt: 'next', agle: 'agla', pichle: 'pichla', pichhla: 'pichla',
    // Real-account check 2026-12-20: Chrome en-IN wrote these for "zara", "phir",
    // "ye", "chalao", "nahi" and the commands fell through to song searches.
    jara: 'zara', fir: 'phir', yah: 'ye', chalo: 'chalao', nahin: 'nahi', dubara: 'dobara', doobara: 'dobara',
    // Real log 2026-12-23: "gaana roko" came back as "gano ruko" / "ganon ko".
    gano: 'gaane', ganon: 'gaane'
  };
  function canonSpell(t) {
    return t.split(' ').map(function (w) { return SPELLING[w] || w; }).join(' ');
  }

  // Phase 1: the bare command inside a chatty utterance. "Bhai, agla gaana chala do na"
  // -> "agla gaana". Fillers are removed only at the edges (plus a few intensifiers that
  // never carry meaning), so the anchored command regexes below stay strict.
  const CORE_LEAD = /^(?:bhai|yaar|arre|arey|haan|han|ok|okay|actually|ab|abhi|zara|please|bas|ji|iris)\s+/;
  const CORE_TRAIL = new RegExp('\\s+(?:' + [
    'please', 'zara', 'na', 'yaar', 'bhai', 'abhi', 'jaldi', 'ji', 'jao', 'le jao',
    'karo', 'kar do', 'kar dijiye', 'kar', 'do', 'chalao', 'chala do', 'chala', 'lagao', 'laga do', 'laga',
    'bajao', 'baja do', 'play karo', 'play kar do', 'play kar', 'play', 'play it', 'select', 'choose', 'chuno'
  ].join('|') + ')$');
  // "aap"/"ab" in the middle: "ye gaana aap dobara chalao" (ASR for "ab").
  const CORE_INNER = /\b(?:bilkul|zara|thoda sa|thodi si|aap|ab)\s+/g;
  function commandCore(c) {
    let t = c.replace(CORE_INNER, '');
    let prev;
    do {
      prev = t;
      t = t.replace(CORE_LEAD, '').replace(CORE_TRAIL, '').trim();
    } while (t !== prev && t);
    return t;
  }

  const OBJ = '(?: (?:the |this |that |my |ye |yeh |wo |woh )?(?:song|music|track|gaana|gana|it|playback|one|audio))?';
  const re = (body) => new RegExp('^(?:' + body + ')' + OBJ + '$');

  // ------------------------------------------------------------------ control intents

  const PAUSE = re(
    'pause|stop|stop playing|stop it|hold on|hold|halt|freeze|quiet|silence|shut up|' +
      'ruko|ruk jao|ruk ja|rok do|roko|band karo|band kar do|band kar|bas karo|bas|chup|chup karo|pause karo|pause kar do'
  );
  const PAUSE_HI = /^(gaana|gaane|gana|music|song)(?: ko)? (band karo|band kar do|rok do|roko|ruko|ruk jao|pause karo|pause kar do|stop karo|pause|band|stop)$/;

  // Checked BEFORE resume: "start again" is a restart, not a resume.
  const RESTART = re(
    'restart|start again|start over|start this again|start this song again|start the song again|start it again|' +
      'start from (?:the )?beginning|start from the start|from the beginning|from start|from the top|replay|' +
      // "play that again" is PLAY_CONTEXT (replay the last track), see contextReference.
      'play it again|play this again|play the song again|' +
      'phir se|phir se chalao|phir se bajao|dobara|dobara chalao|dobara bajao|shuru se'
  );
  // "ye gaana dobara", "is track ko shuru se", "is gaane ko restart".
  const RESTART_HI = /^(?:ye|yeh|is|iss)\s+(?:gaana|gaane|song|track)(?:\s+ko)?\s+(?:dobara|phir se|shuru se|restart|start from the beginning)$/;

  const RESUME = re(
    'resume|continue|unpause|keep playing|carry on|play|play again|start|go on|' +
      'chalu karo|chalu kar do|chalao|wapas chalao|play karo|play kar do|resume karo|' +
      'wapas gaana|gaana wapas|music wapas|chalu|phir se chalu|music phir se chalu|gaana phir se chalu|' +
      'phir chalu|music phir chalu|gaana phir chalu|music phir se|music phir|gaana phir|' +
      'continue from where (?:we|i|you) left off|pick up where (?:we|i|you) left off'
  );

  // Real log 2026-12-23: "gana chalu karo" and "gana wapas chalu karo" (start the music, verb
  // last) searched for songs called "gana". Same meaning as "play music", which resumes.
  // The verb is required: a bare "gana" is not a command.
  const START_HI = new RegExp('^(?:(?:bhai|yaar|arre|arey|ab|abhi|zara) )*' +
    '(?:wapas (?:gaana |music |song )?|(?:koi (?:bhi )?)?(?:gaana|gaane|music|song) (?:wapas )?)' +
    '(?:chalu|shuru|start|resume|play|chalao|chala|bajao|baja|lagao|laga|sunao|suna)(?: karo| kar do| kar| do)?$');
  // "agla gana chalu karo": "chalu" is only the verb, the command is what comes before it.
  const START_TRAIL = / (?:chalu|shuru|start)$/;

  const NEXT = re(
    'next|skip|skip this|skip it|skip that|next one|next please|play next|play the next|go next|go to next|go to the next|' +
      'next song please|change|change it|change the song|change song|another|another one|another song|one more|something else|' +
      'different song|different one|different track|' +
      'agla|agla gaana|agla gana|agla song|agla track|agla wala|agla wala gaana|agla wala song|next gaana|next wala|' +
      'dusra gaana|doosra gaana|gaana badlo|song badlo|badlo'
  );

  const PREVIOUS = re(
    'previous|prev|back|go back|last|play previous|play the previous|previous one|play the last|go to previous|go to the previous|' +
      'pichla|pichla gaana|pichla gana|pichhla|pichhla gaana|peeche|piche|wapas|' +
      'go back one|back one|go back one track|go back one song|pichla track|pichla song|pichla wala|' +
      'pichla gaana dobara|pichla track dobara|pichla song dobara'
  );
  // "pehle jo song chal raha tha, uspe wapas jao" (the song that was playing before).
  const PREVIOUS_HI = /^pehle jo (?:song|gaana|track) chal raha tha(?: (?:uspe|us pe|usi pe|us par) wapas(?: chalo)?)?$/;

  const REJECT = /^(no|nope|nahi|nahin|not (this|that)( one)?|wrong( one| song)?|thats wrong|that is wrong|not that song|galat|galat gaana|ye nahi|yeh nahi|nahi ye|other one|the other one)$/;
  // "no, not that song", "nahi ye wala nahi", "stop, mujhe ye nahi chahiye".
  const REJECT_LONG = /^(?:(?:no|nope|nahi|stop)\s+)?(?:not (?:this|that)(?: one| song)?|(?:mujhe\s+)?(?:ye|yeh|isko|this)(?: wala)? nahi(?: chahiye)?|nahi (?:ye|yeh)(?: wala)?(?: nahi)?)$/;

  // "Iris, cancel" searched for a song called Cancel. These do nothing ("play cancel" still plays).
  const CANCEL = /^(cancel|cancel that|never ?mind|forget it|leave it|rehne do|kuch nahi)$/;
  // Titles that are also commands: after a clear "play" they are the song ("play Hold On").
  const PLAY_TITLES = /^(hold on|freeze|silence|quiet|shut up|change)$/;

  const MUTE = /^(mute|mute it|mute the (music|song|volume)|awaaz band karo|awaz band karo|(awaaz|awaz|sound|music|volume|gaana)( ko)? mute)$/;
  const UNMUTE = /^(unmute|unmute it|unmute the (music|song|volume)|(awaaz|awaz|sound|music|volume|gaana)( ko)? unmute|(awaaz|awaz|sound|volume)( wapas)? on)$/;

  // Phase 1: shuffle / repeat (parsed only; executed from Phase 3).
  const SHUFFLE_ON = /^(shuffle|shuffle on|shuffle it|shuffle mode on|turn on shuffle|turn shuffle on|enable shuffle|shuffle chalu|shuffle on karo|shuffle the (songs|playlist|queue))$/;
  const SHUFFLE_OFF = /^(shuffle off|turn off shuffle|turn shuffle off|disable shuffle|stop shuffling|stop shuffle|no shuffle|no more shuffle|shuffle band|shuffle hatao|shuffle mode off)$/;
  const REPEAT_TRACK = /^(repeat|repeat it|repeat one|repeat this|repeat (this|the|ye|yeh) (song|track|gaana|one)|loop (this|the|it)( song| track)?|(ye|yeh|is|iss) (gaana|gaane|song|track)( ko)? (repeat|loop)( pe| par| mein)?( daal| laga| rakh| rakho| daalo| lagao)?( do)?)$/;
  // Real-account check: "repeat this playlist" was missing ("this"/"ye"), and Chrome wrote
  // "repeat off" as "repeat of"; both became song searches.
  const REPEAT_CONTEXT = /^((repeat|loop) (the |this |ye |yeh |my )?(whole |entire |full )?(playlist|album|queue)|repeat all|loop all|(playlist|album) (repeat|loop)( karo| pe daal do)?)$/;
  const REPEAT_OFF = /^(repeat off|repeat of|turn of repeat|turn off repeat|stop repeating|no repeat|repeat band|repeat hatao|loop off|stop looping|turn off loop)$/;

  // ------------------------------------------------------------------ volume

  // Applied to a normalised COPY for volume parsing only, so "play volume maxx"
  // and "volume maxx" (a real song) are never rewritten.
  function volumeNumbers(t) {
    return t.replace(/\b(?:one |a )?hundred\b/g, '100')
      .replace(/\b(onehundred|maximum|max|full|poora|puri|pura)\b/g, '100')
      // Chrome sometimes writes the number as a word; "volume fifty" became a song search.
      .replace(NUMBER_WORDS, function (_, tens, unit, single) {
        return String(tens ? TENS[tens] + (unit ? UNITS.indexOf(unit) : 0) : single === 'half' ? 50 : UNITS.indexOf(single));
      });
  }
  const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven',
    'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
  const NUMBER_WORDS = new RegExp('\\b(?:(' + Object.keys(TENS).join('|') + ')(?: (' + UNITS.slice(1, 10).join('|') + '))?|(half|' + UNITS.join('|') + '))\\b', 'g');

  const VOLUME_SET =
    /\b(?:set|change|make|put|rakho|karo|kar do|kar)\s+(?:the\s+)?(?:volume|awaaz|awaz|sound)\s+(?:to|at|on|ko|pe|par)?\s*(\d{1,3})(?:\s*(?:%|percent))?\b|\b(?:volume|awaaz|awaz|sound)\s+(?:ko\s+|to\s+|at\s+|on\s+)?(\d{1,3})(?:\s*(?:%|percent))?\b|\b(?:volume|awaaz|awaz)\s+(\d{1,3})\s+(?:pe|par|percent)\b/;

  const VOLUME_UP =
    /\b(volume up|volume badhao|volume badha|volume thoda badha|thoda volume badha|volume thoda badhao|volume tez|awaaz badhao|awaaz badha do|awaaz tez|awaz badhao|awaz tez|sound badhao|sound thoda badha|turn (?:it |the volume |the music |this )?up|louder|make it louder|increase (?:the )?volume|raise (?:the )?volume|volume increase|pump it up|crank it up|thoda (?:tez|loud|zor se)|zyada awaaz|awaaz zyada)\b/;

  const VOLUME_DOWN =
    /\b(volume down|volume kam|volume kam karo|volume kam kar do|volume thoda kam|thoda volume kam|awaaz kam karo|awaaz kam kar do|awaaz dheemi|awaaz dheere|awaz kam karo|sound kam|sound thoda kam|turn (?:it |the volume |the music |this )?down|quieter|make it quieter|softer|lower (?:the )?volume|decrease (?:the )?volume|reduce (?:the )?volume|volume decrease|volume dheere|thoda (?:dheere|kam|slow)|awaaz kam|awaaz dheere)\b/;

  const BIG_STEP = /\b(a lot|lot|much|way|bahut|zyada|more more)\b/;

  // Bare "maximum" with nothing else is genuinely ambiguous ("Maximum" is a song).
  const AMBIGUOUS_MAX = /^(max|maximum|full|pura|poora)$/;

  // ------------------------------------------------------------------ option selection

  const ORDINALS = {
    one: 0, '1': 0, first: 0, pehla: 0, pehli: 0, pehle: 0, pahla: 0,
    two: 1, '2': 1, second: 1, dusra: 1, doosra: 1, dusri: 1, doosri: 1, dusre: 1,
    three: 2, '3': 2, third: 2, teesra: 2, tisra: 2, teesri: 2, tisri: 2,
    four: 3, '4': 3, fourth: 3, chautha: 3, chauthi: 3, five: 4, '5': 4, fifth: 4, paanchva: 4
  };
  const SELECT = /^(?:play |choose |pick |select )?(?:the )?(?:(?:option|number|choice|no) )*(one|two|three|four|five|1|2|3|4|5|first|second|third|fourth|fifth|pehla|pehli|pehle|pahla|dusra|doosra|dusri|doosri|dusre|teesra|tisra|teesri|tisri|chautha|chauthi|paanchva)(?: one| wala| vala| waala| option| song| gaana)?$/;
  // "nahi, doosra nahi, teesra wala": a correction; the last choice wins.
  const SELECT_CORRECTION = /^(?:no|nahi)\s+\S+(?:\s+(?:wala|vala|one))?\s+(?:nahi|not)\s+(.+)$/;
  // The ASR often drops the leading "nahi": "dusra nahi teesra wala". Without it the
  // first word must itself be an option word, so "pyaar nahi ishq" stays a song.
  const SELECT_CORRECTION_BARE = /^(?:one|two|three|four|five|first|second|third|pehla|pehli|dusra|doosra|dusri|doosri|teesra|tisra|teesri|tisri)(?:\s+(?:wala|vala|one))?\s+(?:nahi|not)\s+(.+)$/;

  // ------------------------------------------------------------------ play / search verbs

  const PLAY_PREFIX =
    /^(?:play|put on|start playing|throw on|queue up|queue|i want to hear|i wanna hear|i want to listen to|i wanna listen to|let me hear|lets hear|lets listen to|play me|give me|i want|i need|mujhe|muje|mujhko|chahiye|bajao|chalao|lagao|sunao)\s+(.+)$/;

  // Phase 1: Hindi verbs left at the end after a leading prefix ("mujhe X sunna hai").
  const REST_TRAIL = /\s+(?:sunna hai|sunni hai|sunna|sunao|suna do|chahiye|bajao|chalao|lagao|laga do|chala do|play karo|play kar do|play kar)$/;

  const SEARCH_PREFIX = /^(?:search for|search|look up|look for|find)\s+(.+)$/;

  const PLAY_SUFFIX =
    /^(.+?)\s+(?:bajao|baja do|bajado|baja|chalao|chala do|chalado|lagao|laga do|lagado|sunao|suna do|play karo|play kar do|play kar|chalu karo|de do|bol do)$/;

  const LYRIC_HINT =
    /\b(song|one|track|gaana|gana) (that|which|jo|jisme|jismein|jis mein) |\blyrics?\b|\bthat goes\b|\b(song|track|gaana) (with|where|jisme) (?:the )?(lyrics?|line|words?|hook|part)\b/;

  // Phase 1: stronger lyric cues, checked on the whole utterance BEFORE play verbs and
  // discovery, so words inside a lyric ("my OLD friend") never become preferences.
  const LYRIC_CUE = new RegExp([
    '\\bwhich (?:song|track|gaana) has\\b',
    '\\b(?:song|one|track|gaana) (?:that|which) (?:goes|says|sings|has)\\b',
    '\\bwhose (?:chorus|hook|lyrics?|line|words)\\b',
    '\\b(?:one|song|track) where (?:the )?(?:singer|he|she|they) (?:says|sings|goes)\\b',
    '\\b(?:that|the|woh|wo|old) (?:\\w+ )?(?:song|gaana|track) with\\b',
    '\\b(?:jisme|jismein|jis mein)\\b',
    '\\bgaane ka naam\\b',
    '\\bnaam (?:kya hai|yaad nahi)\\b',
    '\\bse shuru hota hai\\b',
    '\\bgoes (?:something )?like\\b',
    '\\bjo .+ bolta hai\\b'
  ].join('|'));

  // Owner's request 2026-12-21: "woh konsa gaana tha <words>", the Hinglish "the song that
  // goes ...". Returns the remembered words, or null. Not lyrics: asking about what is
  // playing ("ye konsa gaana hai", "jo abhi baj raha tha") and "arijit ka" / "aashiqui 2 ka".
  const WHICH_HI = '(?:kon|kaun|kaon) ?s[aei]';
  const SONG_HI = '(?:gaana|gana|geet|song|track)';
  const LYRIC_QUESTION = new RegExp('^(?:(?:iris|bhai|yaar|arre|arey|are|acha|accha) )*(?:' +
    '(?:(?:woh|wo|voh|vo|vah|wah) )?' + WHICH_HI + ' ' + SONG_HI + '|' +
    '(?:woh|wo|voh|vo|vah|wah) ' + SONG_HI + ' ' + WHICH_HI + ') (?:tha|thi|hai) (.+)$');
  function lyricQuestion(t) {
    const m = String(t || '').match(LYRIC_QUESTION);
    if (!m) return null;
    const words = m[1]
      .replace(/^(?:(?:yaar|bhai|na|woh|wo) )+/, '')
      .replace(/^(?:jisme|jismein|jis mein|jo) /, '')
      .replace(/ (?:karke|kar ke)(?: (?:tha|thi|hai|kuch))?$/, '')
      .replace(/ (?:wala|wali|vala|vali)(?: (?:gaana|gana|song))?$/, '')
      .trim();
    const n = words.split(' ').length;
    if (n < 2 || /^abhi\b|\b(?:chal|baj) (?:raha|rahi)\b/.test(words)) return null;
    if (n <= 4 && / (?:ka|ki|ke)$/.test(words)) return null;
    return words;
  }

  // "play X on" ("put something romantic on") — verb sandwich.
  const PUT_ON = /^(?:put|throw|stick)\s+(.+?)\s+on$/;

  // ------------------------------------------------------------------ discovery lexicon
  //
  // Terms are normalized phrases. Matching is token-window based (longest first).
  // `label` is used to build Spotify search queries — never the raw utterance.

  const LEXICON = {
    mood: {
      romantic: {
        label: 'Romantic',
        terms: ['romantic', 'romance', 'pyaar', 'pyar', 'ishq', 'mohabbat', 'valentine',
          'date night', 'romantic vibe', 'romantic vibes', 'romantic songs', 'love songs']
      },
      sad: {
        label: 'Sad',
        terms: ['sad', 'emotional', 'heartbreak', 'heartbroken', 'breakup', 'broken heart', 'dukhi',
          'dard', 'sad vibe', 'sad vibes', 'breakup songs']
      },
      happy: {
        label: 'Happy',
        terms: ['happy', 'feel good', 'feelgood', 'khush', 'joyful', 'good mood', 'happy vibe', 'happy vibes']
      },
      chill: {
        label: 'Chill',
        terms: ['chill', 'relax', 'relaxing', 'relaxed', 'calm', 'peaceful', 'mellow',
          'sukoon', 'chill vibe', 'chill vibes']
      },
      energetic: {
        label: 'Energetic',
        terms: ['energetic', 'high energy', 'hype', 'pump up', 'pumped up', 'banger', 'bangers']
      },
      dreamy: {
        label: 'Dreamy',
        terms: ['dreamy', 'ethereal', 'dreamy vibe', 'dreamy vibes']
      },
      nostalgic: {
        label: 'Nostalgic',
        terms: ['nostalgic', 'nostalgia', 'yaadein', 'throwback', 'purani yaadein']
      },
      latenight: {
        label: 'Late Night',
        terms: ['late night', 'latenight', 'midnight', 'late night drive', '3 am', '2 am']
      },
      devotional: {
        label: 'Devotional',
        terms: ['devotional', 'bhakti', 'bhajan', 'spiritual', 'prayer']
      },
      angry: { label: 'Angry', terms: ['angry', 'rage', 'aggressive', 'gussa'] },
      motivational: { label: 'Motivational', terms: ['motivational', 'motivation', 'inspirational', 'hustle'] }
    },
    genre: {
      bollywood: { label: 'Bollywood', terms: ['bollywood', 'hindi film', 'filmi', 'hindi songs', 'desi', 'bollywood songs'] },
      punjabi: { label: 'Punjabi', terms: ['punjabi', 'bhangra', 'punjabi songs'] },
      hiphop: { label: 'Hip-Hop', terms: ['hip hop', 'hiphop', 'rap', 'desi hip hop', 'drill', 'trap'] },
      rnb: { label: 'R&B', terms: ['r b'] },
      indie: { label: 'Indie', terms: ['indie', 'indie pop', 'indie rock'] },
      pop: { label: 'Pop', terms: ['pop', 'pop music', 'top 40'] },
      rock: { label: 'Rock', terms: ['rock', 'classic rock', 'alternative rock', 'punk'] },
      edm: { label: 'EDM', terms: ['edm', 'electronic', 'house', 'techno', 'dubstep', 'trance'] },
      lofi: { label: 'Lo-Fi', terms: ['lo fi', 'lofi', 'chillhop'] },
      classical: { label: 'Classical', terms: ['classical', 'carnatic', 'hindustani'] },
      jazz: { label: 'Jazz', terms: ['jazz', 'blues', 'soul'] },
      metal: { label: 'Metal', terms: ['metal', 'heavy metal'] },
      country: { label: 'Country', terms: ['country'] },
      folk: { label: 'Folk', terms: ['folk', 'sufi'] },
      ghazal: { label: 'Ghazal', terms: ['ghazal', 'ghazals'] },
      qawwali: { label: 'Qawwali', terms: ['qawwali', 'qawali'] },
      kpop: { label: 'K-Pop', terms: ['k pop', 'kpop'] },
      acoustic: { label: 'Acoustic', terms: ['acoustic', 'unplugged'] },
      instrumental: { label: 'Instrumental', terms: ['instrumental', 'piano', 'no vocals'] }
    },
    activity: {
      workout: { label: 'Workout', terms: ['gym', 'workout', 'work out', 'exercise', 'running', 'training', 'kasrat', 'lifting'] },
      study: { label: 'Study', terms: ['study', 'studying', 'focus', 'concentration', 'concentrate', 'coding', 'office', 'padhai', 'exam'] },
      drive: { label: 'Drive', terms: ['long drive', 'road trip', 'night drive', 'driving', 'drive'] },
      party: { label: 'Party', terms: ['party', 'parties', 'club', 'celebration', 'shaadi', 'baraat', 'dance party'] },
      sleep: { label: 'Sleep', terms: ['sleep', 'sleeping', 'sleepy', 'bedtime', 'lullaby', 'sona', 'sone se pehle', 'sone ke liye', 'neend'] },
      cooking: { label: 'Cooking', terms: ['cooking', 'kitchen', 'dinner music'] }
    },
    language: {
      hindi: { label: 'Hindi', terms: ['hindi', 'hindi mein', 'hindi me'] },
      english: { label: 'English', terms: ['english', 'english songs', 'western'] },
      punjabi: { label: 'Punjabi', terms: ['punjabi'] },
      tamil: { label: 'Tamil', terms: ['tamil', 'kollywood'] },
      telugu: { label: 'Telugu', terms: ['telugu', 'tollywood'] },
      bengali: { label: 'Bengali', terms: ['bengali', 'bangla'] },
      marathi: { label: 'Marathi', terms: ['marathi'] },
      malayalam: { label: 'Malayalam', terms: ['malayalam', 'mallu'] },
      kannada: { label: 'Kannada', terms: ['kannada', 'sandalwood'] },
      urdu: { label: 'Urdu', terms: ['urdu'] },
      korean: { label: 'Korean', terms: ['korean'] },
      spanish: { label: 'Spanish', terms: ['spanish'] }
    },
    era: {
      old: { label: 'Old School', terms: ['old school', 'oldschool', 'old is gold', 'retro', 'classic', 'classics', 'purane', 'purana', 'old'] },
      '60s': { label: '60s', terms: ['60s', '1960s', 'sixties'] },
      '70s': { label: '70s', terms: ['70s', '1970s', 'seventies'] },
      '80s': { label: '80s', terms: ['80s', '1980s', 'eighties'] },
      '90s': { label: '90s', terms: ['90s', '1990s', 'nineties'] },
      '2000s': { label: '2000s', terms: ['2000s', 'noughties'] },
      '2010s': { label: '2010s', terms: ['2010s'] },
      '2020s': { label: '2020s', terms: ['2020s'] },
      latest: { label: 'Latest', terms: ['latest', 'newest', 'recent', 'fresh', 'naya', 'nayi', 'naye'] }
    },
    energy: {
      slow: { label: 'Slow', terms: ['slower', 'slow', 'dheere', 'dheema', 'dheemi', 'soft', 'soothing'] },
      upbeat: { label: 'Upbeat', terms: ['upbeat', 'up tempo', 'uptempo', 'faster', 'fast', 'peppy'] }
    }
  };

  const DIMENSIONS = ['mood', 'genre', 'activity', 'language', 'era', 'energy'];

  // term -> { dim, canon, label }; longest phrases win in matching.
  const TERM_INDEX = (function () {
    const index = {};
    for (const dim of DIMENSIONS) {
      for (const canon of Object.keys(LEXICON[dim])) {
        const def = LEXICON[dim][canon];
        for (const term of def.terms) {
          const key = term.trim();
          if (!index[key]) index[key] = { dim: dim, canon: canon, label: def.label };
        }
      }
    }
    return index;
  })();

  const MAX_TERM_TOKENS = 3;

  // Presence words that turn "something romantic" / "sad song" into a discovery
  // request. They stay OUT of RESIDUAL_FILLERS, so "Love Song" (no lexicon term)
  // is still resolved as a title through the normal track pipeline.
  const MARKERS = new Set([
    'something', 'anything', 'some', 'any', 'music', 'song', 'songs', 'track', 'tracks',
    'playlist', 'playlists', 'mix', 'beats', 'hits', 'tunes', 'gaana', 'gaane', 'gana', 'geet', 'kuch', 'koi', 'kutch'
  ]);

  // Removed from the RESIDUAL to decide whether the utterance is purely a vibe
  // request. Deliberately does NOT include song/music/gaana: "Love Song" is a title.
  const RESIDUAL_FILLERS = new Set([
    'play', 'bajao', 'baja', 'chalao', 'chala', 'lagao', 'laga', 'sunao', 'suna', 'put', 'throw',
    'on', 'some', 'any', 'something', 'anything', 'a', 'an', 'the', 'for', 'me', 'please', 'now',
    'my', 'ye', 'yeh', 'wo', 'woh', 'that', 'this', 'is', 'it', 'of', 'to', 'in', 'wala', 'vala',
    'wali', 'vali', 'ka', 'ki', 'ke', 'se', 'kuch', 'koi', 'ek', 'thoda', 'thodi', 'zyada',
    'more', 'aur', 'and', 'type', 'kinda', 'kind', 'style', 'vibes', 'vibe', 'karo', 'kar', 'do',
    'de', 'na', 'yaar', 'lassi', 'but', 'bhi', 'please',
    // Real-account check 2026-12-20: Chrome en-IN spellings of "kuch" and "chalao".
    'kutch', 'chalo', 'jalao', 'jala'
  ]);

  const NEGATORS = new Set(['not', 'no', 'without', 'except', 'nahi', 'bina', 'avoid']);

  // Phase 5: "Arijit ke alawa" and the ways Chrome en-IN writes it (alava, ilava, elawa,
  // aalawa, kalawa, "ko chhod ke"); "except/without/but not X". One pattern for both
  // spotting an exclusion and pulling the name out.
  const EXCL_BEFORE = /^(.*?)\s+(?:(?:ke|ka|ki|k)\s+(?:(?:a{1,2}|e|i)l{1,2}a{1,2}[wv]a|alwa|siva|siwa|bina|bagair|bager)|kalawa|kalava|ko\s+chhod\s*(?:ke|kar|kr))$/;
  const EXCL_AFTER = /\b(?:except|without|apart from|other than|but not)\s+(.+)$/;

  function tokenize(text) {
    const n = norm(text);
    return n ? n.split(' ') : [];
  }

  /**
   * parsePreferences(text) -> {
   *   preferences: { mood?, genre?, activity?, language?, era?, energy? },
   *   labels: { mood: 'Romantic', ... },
   *   terms: matched phrases,
   *   residual: tokens left after removing matched terms and function words,
   *   marker: true when a "something/some/music/songs/..." word was present
   * }
   */
  function parsePreferences(text) {
    const tokens = tokenize(text);
    const preferences = {};
    const labels = {};
    const matched = [];
    const used = new Array(tokens.length).fill(false);
    const exclude = [];
    const conflicts = [];

    // Greedy longest-window match so "old school" beats "old", "lo fi" beats nothing.
    for (let size = MAX_TERM_TOKENS; size >= 1; size--) {
      for (let i = 0; i + size <= tokens.length; i++) {
        if (used[i]) continue;
        let free = true;
        for (let k = 0; k < size; k++) if (used[i + k]) free = false;
        if (!free) continue;
        const phrase = tokens.slice(i, i + size).join(' ');
        const hit = TERM_INDEX[phrase];
        if (!hit) continue;
        // Phase 1: a negated term ("not too sad", "not the usual Bollywood",
        // "without rap") is an exclusion, not a preference.
        const before = tokens.slice(Math.max(0, i - 3), i);
        if (before.some(function (w) { return NEGATORS.has(w); })) {
          exclude.push(hit.dim + ':' + hit.canon);
        } else {
          // Phase 4: opposite wishes ("sad happy", "upbeat but slow") get a question
          // instead of silently keeping the first one.
          for (const d in preferences) {
            if (opposed(d + ':' + preferences[d], hit.dim + ':' + hit.canon)) conflicts.push([labels[d], hit.label]);
          }
          if (preferences[hit.dim] === undefined) {
            // One canonical value per dimension: the first (longest) match wins.
            preferences[hit.dim] = hit.canon;
            labels[hit.dim] = hit.label;
          } else if (hit.dim === 'genre' && preferences.genre === 'bollywood' && hit.canon !== 'bollywood') {
            // Phase 5: "indie Hindi songs" is indie in Hindi, not Bollywood: the umbrella
            // gives way to the specific genre and stays as the language.
            preferences.genre = hit.canon;
            labels.genre = hit.label;
            if (!preferences.language) { preferences.language = 'hindi'; labels.language = 'Hindi'; }
          } else if (hit.dim === 'genre' && hit.canon === 'bollywood' && !preferences.language) {
            preferences.language = 'hindi';
            labels.language = 'Hindi';
          }
        }
        used[i] = true;
        for (let k = 1; k < size; k++) used[i + k] = true;
        matched.push(phrase);
      }
    }

    let marker = false;
    const residual = [];
    for (let i = 0; i < tokens.length; i++) {
      if (used[i]) continue;
      if (MARKERS.has(tokens[i])) marker = true;
      if (RESIDUAL_FILLERS.has(tokens[i])) continue;
      residual.push(tokens[i]);
    }

    // A named exclusion ("romantic chalao but Arijit ke alawa") is a discovery request even
    // when Chrome drops the "kuch"/"songs" marker word: the name is not a song title.
    if (!marker && (EXCL_BEFORE.test(tokens.join(' ')) || EXCL_AFTER.test(tokens.join(' ')))) marker = true;

    return { preferences: preferences, labels: labels, terms: matched, residual: residual, marker: marker, tokens: tokens, exclude: exclude, conflicts: conflicts };
  }

  // Pairs that can't both be true of one song. "Sad romantic" is a real request, so
  // only clear opposites are listed.
  const OPPOSITES = [
    ['mood:happy', 'mood:sad'], ['mood:chill', 'mood:energetic'],
    ['energy:slow', 'energy:upbeat'], ['energy:slow', 'mood:energetic']
  ];
  function opposed(a, b) {
    return OPPOSITES.some(function (p) { return (p[0] === a && p[1] === b) || (p[0] === b && p[1] === a); });
  }

  function hasPreferences(preferences) {
    return Object.keys(preferences).length > 0;
  }

  /**
   * Is this utterance a music DISCOVERY request (mood/genre/...), not a title?
   * A bare mood word ("play sad") counts; a title containing one ("Love Song")
   * does not, because "song" stays in the residual.
   */
  const WEAK_GENRES = new Set(['acoustic', 'instrumental']);
  function isWeak(dim, canon) {
    return dim === 'mood' || dim === 'era' || dim === 'energy' || (dim === 'genre' && WEAK_GENRES.has(canon));
  }

  function isDiscovery(pref) {
    if (!hasPreferences(pref.preferences)) return false;
    const dims = Object.keys(pref.preferences);
    if (pref.marker) return true;
    if (dims.length >= 2) return true;
    // A genre/language/activity word is rarely a title on its own. Era, energy and
    // version-like genres are weak ("Old Town Road", "Slow Dancing in the Dark",
    // "Fast Car", "Believer acoustic") and need a marker word or an empty residual.
    if (dims.some(function (d) { return !isWeak(d, pref.preferences[d]); })) return true;
    // Pure mood word with nothing else ("play sad", "something romantic"): residual empty.
    return pref.residual.length === 0;
  }

  function discoveryIntentFor(preferences) {
    // Primary label when several preferences are present: activity > genre > mood
    // (the reviewed dataset's convention, 2026-12-20). All slots are kept in `preferences`.
    // "Bollywood" is an umbrella (Hindi film music), so a mood beats it:
    // "nostalgic Bollywood" is mood discovery, "romantic Punjabi" is genre discovery.
    const umbrella = preferences.genre === 'bollywood';
    const order = umbrella ? ['activity', 'mood', 'genre', 'language', 'era'] : ['activity', 'genre', 'mood', 'language', 'era'];
    for (const dim of order) {
      if (!preferences[dim]) continue;
      if (dim === 'mood') return 'DISCOVER_BY_MOOD';
      if (dim === 'genre') return 'DISCOVER_BY_GENRE';
      if (dim === 'activity') return 'DISCOVER_BY_ACTIVITY';
      if (dim === 'language') return 'DISCOVER_BY_LANGUAGE';
      if (dim === 'era') return 'DISCOVER_BY_ERA';
    }
    return 'DISCOVER_BY_MOOD';
  }

  // ------------------------------------------------------------------ small helpers

  function cleanPhrase(s) {
    return String(s || '')
      .replace(/\s+/g, ' ')
      .replace(/^(?:the|a|an)\s+/, '')
      .trim();
  }

  function out(fields) {
    const base = { type: 'unknown', intent: 'UNKNOWN', confidence: 0.3, entities: {}, preferences: {}, references: [] };
    return Object.assign(base, fields);
  }

  function control(t) {
    if (SHUFFLE_ON.test(t)) return { type: 'shuffle_on', intent: 'SHUFFLE_ON', confidence: 0.97 };
    if (SHUFFLE_OFF.test(t)) return { type: 'shuffle_off', intent: 'SHUFFLE_OFF', confidence: 0.97 };
    if (REPEAT_OFF.test(t)) return { type: 'repeat_off', intent: 'REPEAT_OFF', confidence: 0.97 };
    if (REPEAT_CONTEXT.test(t)) return { type: 'repeat_context', intent: 'REPEAT_CONTEXT', confidence: 0.96 };
    if (REPEAT_TRACK.test(t)) return { type: 'repeat_track', intent: 'REPEAT_TRACK', confidence: 0.96 };
    if (PAUSE.test(t) || PAUSE_HI.test(t)) return { type: 'pause', intent: 'PAUSE', confidence: 0.99 };
    if (RESTART.test(t) || RESTART_HI.test(t)) return { type: 'restart', intent: 'RESTART_TRACK', confidence: 0.98 };
    if (NEXT.test(t)) return { type: 'next', intent: 'NEXT_TRACK', confidence: 0.97 };
    // "wapas gaana (chalao)" brings the music back (resume); bare "wapas" stays previous.
    if (/^(?:wapas gaana|gaana wapas|music wapas)$/.test(t)) return { type: 'resume', intent: 'RESUME', confidence: 0.9 };
    if (PREVIOUS.test(t) || PREVIOUS_HI.test(t)) return { type: 'previous', intent: 'PREVIOUS_TRACK', confidence: 0.97 };
    if (RESUME.test(t)) return { type: 'resume', intent: 'RESUME', confidence: 0.96 };
    if (REJECT.test(t) || REJECT_LONG.test(t)) return { type: 'reject', intent: 'REJECT', confidence: 0.95 };
    if (MUTE.test(t)) return { type: 'mute', intent: 'MUTE', confidence: 0.98 };
    if (UNMUTE.test(t)) return { type: 'unmute', intent: 'UNMUTE', confidence: 0.98 };
    return null;
  }

  function volume(t) {
    const v = volumeNumbers(t);
    let m;
    if ((m = v.match(VOLUME_SET))) {
      const n = parseInt(m[1] || m[2] || m[3], 10);
      if (!Number.isNaN(n)) {
        return { type: 'volume_set', intent: 'SET_VOLUME', value: Math.max(0, Math.min(100, n)), confidence: 0.98 };
      }
    }
    // Bare "max/full": unambiguous volume only when paired with a volume noun.
    if (/\b(volume|awaaz|awaz|sound)\s+(100|max|maximum|full)\b|\b(100|max|full)\s+(volume|awaaz|awaz)\b/.test(v)) {
      return { type: 'volume_set', intent: 'SET_VOLUME', value: 100, confidence: 0.97 };
    }
    let step = BIG_STEP.test(t) ? 30 : 15;
    // "turn it up to 80" is a level; "volume up by 20" is a step. Both used to be +15.
    if (VOLUME_UP.test(v) || VOLUME_DOWN.test(v)) {
      if ((m = v.match(/\bto (\d{1,3})\b/))) {
        return { type: 'volume_set', intent: 'SET_VOLUME', value: Math.min(100, parseInt(m[1], 10)), confidence: 0.96 };
      }
      if ((m = v.match(/\b(?:by|up|down) (\d{1,3})\b/)) && +m[1] > 0) step = Math.min(100, parseInt(m[1], 10));
    }
    if (VOLUME_UP.test(t)) return { type: 'volume_up', intent: 'INCREASE_VOLUME', step: step, confidence: 0.95 };
    if (VOLUME_DOWN.test(t)) return { type: 'volume_down', intent: 'DECREASE_VOLUME', step: step, confidence: 0.95 };
    // Phase 1: a volume noun plus a direction word in a short utterance, with any filler
    // between them ("awaaz thodi tez karo", "bhai volume zara kam kar").
    if (t.split(' ').length <= 6 && /\b(volume|awaaz|awaz|sound)\b/.test(t) && !/\bmute\b/.test(t)) {
      if (/\b(tez|badha\w*|zyada|up|loud|louder|high|upar|increase)\b/.test(t)) {
        return { type: 'volume_up', intent: 'INCREASE_VOLUME', step: step, confidence: 0.9 };
      }
      if (/\b(kam|dheere|dheema|dheemi|down|low|lower|neeche|decrease)\b/.test(t)) {
        return { type: 'volume_down', intent: 'DECREASE_VOLUME', step: step, confidence: 0.9 };
      }
    }
    return null;
  }

  function clarify(question, partial) {
    return out(Object.assign({
      type: 'clarify',
      intent: 'CLARIFY_REQUEST',
      question: question,
      confidence: 0.35
    }, partial || {}));
  }

  // ------------------------------------------------------------------ extraction

  /**
   * extractIntent(text) -> structured intent (see file header).
   * Never throws; unknown input returns { type: 'unknown' }.
   */
  function extractIntent(text) {
    // Real-account check 2026-12-20: Chrome heard "play upbeat" as "place a beat".
    const t = stripPoliteness(norm(text)).replace(/^place a beat\b/, 'play upbeat');
    if (!t) return out({ type: 'unknown' });

    // 1. Option selection ("option two", "dusra wala").
    const sel = t.match(SELECT);
    if (sel) {
      return out({
        type: 'select_option',
        intent: 'SELECT_OPTION',
        index: ORDINALS[sel[1]],
        fallbackQuery: t.replace(/^play /, ''),
        confidence: 0.97
      });
    }

    // 2. Transport / mute / reject.
    //    Exception: "play another romantic song" is a discovery refinement, not "next".
    const prefAll = parsePreferences(t);
    const wantsMore = /\b(another|one more|something else|different)\b/.test(t);
    if (wantsMore && isDiscovery(prefAll)) {
      return discoveryResult(t, prefAll, { refine: true, confidence: 0.88 });
    }

    const ctl = control(t);
    if (ctl) return out(ctl);
    if (CANCEL.test(t)) return out({ type: 'unknown', confidence: 0.9 });

    // 2b. Phase 1: the same commands inside chatty Hinglish ("agla gaana chalao",
    //     "pause kar zara", "option two select karo"). Detection uses a spelling-
    //     normalised copy with edge fillers removed; the anchored regexes stay strict,
    //     so a title with extra words is still a song.
    const c = canonSpell(t);
    if (!/^play\s/.test(t)) {
      const core = commandCore(c);
      const corr = core.match(SELECT_CORRECTION) || core.match(SELECT_CORRECTION_BARE);
      const selCore = (corr ? corr[1] : core).match(SELECT);
      if (selCore) {
        return out({
          type: 'select_option',
          intent: 'SELECT_OPTION',
          index: ORDINALS[selCore[1]],
          fallbackQuery: core,
          confidence: 0.93
        });
      }
      const ctlCore = core && core !== t ? control(core) : null;
      if (ctlCore) return out(Object.assign(ctlCore, { confidence: Math.round((ctlCore.confidence - 0.04) * 100) / 100 }));
      // Before START_TRAIL: "wapas chalu karo" starts the music, "wapas" alone goes back.
      if (START_HI.test(c)) return out({ type: 'resume', intent: 'RESUME', confidence: 0.92 });
      const started = START_TRAIL.test(core) ? control(commandCore(core.replace(START_TRAIL, ''))) : null;
      if (started) return out(Object.assign(started, { confidence: 0.92 }));
    }

    // 3. Explicit volume commands, checked BEFORE any play/implicit song reading.
    //    ("set volume to maximum" must never be a song search.)
    if (AMBIGUOUS_MAX.test(t)) {
      return clarify('Did you mean "volume max", or a song called Maximum?');
    }
    // An explicit play request takes precedence over volume-like words in a song title
    // (for example, "play Turn Up the Music").
    // Only the literal verb "play" counts here: softer prefixes such as "i want" or
    // "mujhe" are also used for volume requests ("i want it louder").
    if (!/^play\s/.test(t)) {
      const vol = volume(t) || volume(c);
      if (vol) return out(vol);
    }

    // 3b. Lyric fragments, before any verb or preference reading.
    if (LYRIC_CUE.test(t) || lyricQuestion(t)) {
      return out({
        type: 'play_song',
        intent: 'IDENTIFY_BY_LYRICS',
        query: t,
        implicit: false,
        confidence: 0.78
      });
    }

    // 4. Play / search verbs.
    let rest = null;
    let search = false;
    let pre = t.match(PLAY_PREFIX);
    if (pre) {
      rest = stripPoliteness(pre[1]);
    } else if ((pre = t.match(SEARCH_PREFIX))) {
      rest = stripPoliteness(pre[1]);
      search = true;
    } else if ((pre = t.match(PUT_ON))) {
      rest = stripPoliteness(pre[1]);
    }

    if (rest !== null) {
      rest = rest.replace(REST_TRAIL, '').trim() || rest;
      // "play music", "play something" (no preferences) -> resume, not a song search.
      if (!search && /^(some |any |a |ek )?(music|songs?|something|anything|kuch bhi|koi gaana|koi bhi gaana|kuch|koi)$/.test(rest)) {
        return out({ type: 'resume', intent: 'RESUME', confidence: 0.9 });
      }

      // Transport after a play verb: "play next", "play the previous one".
      const inner = rest.replace(/^the\s+/, '');
      const ctlRest = PLAY_TITLES.test(inner) ? null : control(inner);
      if (ctlRest && ctlRest.type !== 'reject') return out(ctlRest);

      // "play a romantic hindi song" etc.
      const pref = parsePreferences(rest);
      const early = beforeDiscovery(rest, pref, search);
      if (early) return early;
      // "play Rap God", "play Party in the USA": one genre/activity word inside other words,
      // after a clear "play", is a title. Vibe requests say "songs"/"music" or only the vibe.
      const titled = /^play\s/.test(t) && !pref.marker && pref.residual.length > 0 && Object.keys(pref.preferences).length === 1;
      if (!search && !titled && isDiscovery(pref)) {
        return discoveryResult(rest, pref, { confidence: 0.9 });
      }

      const structured = structural(rest, t, { search: search });
      if (structured) return structured;

      if (search) {
        return out({
          type: 'play_song',
          intent: 'SEARCH_TRACK',
          query: cleanPhrase(rest),
          implicit: false,
          confidence: 0.85
        });
      }

      // Lyric fragments ("play the song that goes ...").
      if (LYRIC_HINT.test(rest)) {
        return out({
          type: 'play_song',
          intent: 'IDENTIFY_BY_LYRICS',
          query: rest,
          implicit: false,
          confidence: 0.8
        });
      }

      return trackResult(rest, false);
    }

    // 5. "<title> bajao" / "chalao" (Hindi verb at the end).
    const suf = t.match(PLAY_SUFFIX);
    if (suf) {
      const phrase = stripPoliteness(suf[1]);
      const pref = parsePreferences(phrase);
      const early = beforeDiscovery(phrase, pref, false);
      if (early) return early;
      if (isDiscovery(pref)) return discoveryResult(phrase, pref, { confidence: 0.88 });
      const structured = structural(phrase, t, { search: false });
      if (structured) return structured;
      if (LYRIC_HINT.test(phrase)) {
        return out({
          type: 'play_song',
          intent: 'IDENTIFY_BY_LYRICS',
          query: phrase,
          implicit: false,
          confidence: 0.8
        });
      }
      return trackResult(phrase, false);
    }

    // 6. No verb: pure discovery/refinement or an implicit song guess.
    const pref = parsePreferences(t);
    const early = beforeDiscovery(t, pref, false);
    if (early) return early;
    if (isDiscovery(pref)) {
      const refine = pref.residual.length === 0;
      return discoveryResult(t, pref, { refine: refine, confidence: 0.82 });
    }

    // Context-only references: "the album", "that song", "in hindi" with no other words.
    const ref = contextReference(t, pref);
    if (ref) return ref;

    // Lyric hint without a verb ("song that goes ...").
    if (LYRIC_HINT.test(t)) {
      return out({
        type: 'play_song',
        intent: 'IDENTIFY_BY_LYRICS',
        query: t,
        implicit: false,
        confidence: 0.75
      });
    }

    return trackResult(t, true);
  }

  function discoveryResult(text, pref, opts) {
    if (pref.conflicts && pref.conflicts.length) {
      const c = pref.conflicts[0];
      return clarify(`Do you want it ${c[0].toLowerCase()} or ${c[1].toLowerCase()}?`, { query: cleanPhrase(text), entities: { conflict: c } });
    }
    const preferences = pref.preferences;
    const confidence = opts.confidence || 0.85;
    // Phase 5: "Arijit ke alawa", "except Arijit", "but not Diljit": an artist to leave out.
    const exclude = (pref.exclude || []).slice();
    const phrase = cleanPhrase(text);
    let who = '';
    const after = phrase.match(EXCL_AFTER);
    const before = phrase.match(EXCL_BEFORE);
    if (after) who = after[1];
    if (before) {
      // The last few words before "ke alawa" that aren't fillers or music words.
      const words = before[1].split(' ');
      const name = [];
      while (words.length && name.length < 3) {
        const w = words.pop();
        if (/^(?:but|par|lekin|aur|chalao|chalo|chala|jalao|lagao|laga|do|songs?|gaane|gaana|music|play|kuch|kutch|koi)$/.test(w) || TERM_INDEX[w]) break;
        name.unshift(w);
      }
      who = name.join(' ');
    }
    who = who.trim();
    if (who && !who.split(' ').some(function (w) { return TERM_INDEX[w]; }) && !/^(?:too|the|usual|that|this|so|very)\b/.test(who)) {
      exclude.push('artist:' + who);
    }
    return out({
      type: 'play_song',
      intent: opts.refine ? 'REFINE_CURRENT_DISCOVERY' : discoveryIntentFor(preferences),
      query: cleanPhrase(text),
      implicit: false,
      preferences: preferences,
      labels: pref.labels,
      exclude: exclude,
      references: opts.refine ? ['currentDiscovery'] : [],
      refine: !!opts.refine,
      confidence: confidence
    });
  }

  function trackResult(phrase, implicit) {
    const cleaned = cleanPhrase(phrase);
    // "it", "that", "this" alone: only meaningful with context — the backend decides.
    if (/^(it|that|this|that one|this one|the song|that song|this song|the track|that track)$/.test(cleaned)) {
      return out({
        type: 'play_song',
        intent: 'PLAY_CONTEXT',
        query: cleaned,
        implicit: implicit,
        references: ['currentTrack'],
        confidence: 0.6
      });
    }
    // "his latest song", "her new track": artist comes from context.
    const pron = cleaned.match(/^(his|her|their|uska|uski|unki)\s+(latest|newest|new|recent)?\s*(song|track|gaana|gana|album)?$/);
    if (pron) {
      return out({
        type: 'play_song',
        intent: pron[3] === 'album' ? 'PLAY_ALBUM' : 'PLAY_ARTIST',
        query: cleaned,
        implicit: false,
        entities: { artistRef: pron[1], latest: true },
        references: ['currentArtist'],
        confidence: 0.7
      });
    }
    return out({
      type: 'play_song',
      intent: implicit ? 'PLAY_TRACK' : 'PLAY_TRACK',
      query: cleaned,
      implicit: implicit,
      confidence: implicit ? 0.55 : 0.85
    });
  }

  /**
   * Album / playlist / artist / similarity structures. Returns null if the phrase
   * is a plain track request.
   */
  function structural(rest, full, opts) {
    const search = !!(opts && opts.search);
    const phrase = cleanPhrase(rest);

    // ---- similarity: "something like The Weeknd", "similar to Drake", "jaisa Arijit"
    const sim = phrase.match(/^(?:something\s+|some\s+|songs?\s+|music\s+)?(?:like|similar to|sounds like|same as|jaisa|jaise)\s+(.+)$/);
    // "play Like a Prayer", "Like I Can": a title, not "similar to a prayer".
    if (sim && !/^like (?:a|an|i|you|we|my) /.test(phrase)) {
      let target = sim[1].trim();
      // "X but slower" -> keep "slower" as an energy preference, not part of the artist.
      const butIdx = target.search(/\s+but\s+/);
      let preferences = {};
      if (butIdx > 0) {
        const tail = parsePreferences(target.slice(butIdx));
        preferences = tail.preferences;
        target = target.slice(0, butIdx).trim();
      }
      if (!target) return null;
      // Phase 5: "similar to this" is the song playing, not an artist called "this".
      if (/^(?:this|that|it|this one|this song|that song|ye|yeh|isko|iske|is gaane)$/.test(target)) {
        return out({ type: 'play_song', intent: 'DISCOVER_SIMILAR', query: target, implicit: false, references: ['currentTrack'], preferences: preferences, confidence: 0.85 });
      }
      return out({
        type: 'play_song',
        intent: 'DISCOVER_SIMILAR',
        query: target,
        implicit: false,
        entities: { similarTo: target },
        preferences: preferences,
        confidence: 0.85
      });
    }

    // ---- playlist: "my workout playlist", "playlist chill vibes", "the playlist"
    const plMatches = [
      /^(?:the\s+|my\s+)?playlist(?:\s+(?:called|named)\s+(.+))?$/,
      /^(?:my\s+)?(.+?)\s+playlist$/,
      /^playlist\s+(.+)$/
    ];
    for (const p of plMatches) {
      const m = phrase.match(p);
      if (!m) continue;
      const title = (m[1] || '').trim();
      if (!title) {
        return out({
          type: 'play_song',
          intent: search ? 'SEARCH_PLAYLIST' : 'PLAY_CONTEXT',
          query: 'playlist',
          implicit: false,
          entities: { collection: 'playlist' },
          references: search ? [] : ['currentPlaylist'],
          confidence: 0.7
        });
      }
      return out({
        type: 'play_song',
        intent: search ? 'SEARCH_PLAYLIST' : 'PLAY_PLAYLIST',
        query: title,
        implicit: false,
        entities: { collection: 'playlist', title: title },
        confidence: 0.85
      });
    }

    // ---- album: "latest album by X", "X's latest album", "play After Hours album"
    const albumPatterns = [
      { re: /^(?:the\s+)?(?:latest|newest|new)\s+album(?:\s+(?:by|of|from)\s+(.+))?$/, artist: 1, latest: true },
      { re: /^(.+?)'s?\s+(?:latest|newest|new)\s+album$/, artist: 1, latest: true },
      { re: /^album\s+(?:by|of|from)\s+(.+)$/, artist: 1, latest: true },
      { re: /^album\s+(?:called\s+|named\s+)?(.+?)(?:\s+by\s+(.+))?$/, title: 1, artist: 2 },
      { re: /^(.+?)\s+album(?:\s+by\s+(.+))?$/, title: 1, artist: 2 }
    ];
    for (const p of albumPatterns) {
      const m = phrase.match(p.re);
      if (!m) continue;
      const title = p.title ? (m[p.title] || '').trim() : '';
      const artist = p.artist ? (m[p.artist] || '').trim() : '';
      if (!title && !artist) {
        return out({
          type: 'play_song',
          intent: search ? 'SEARCH_ALBUM' : 'PLAY_CONTEXT',
          query: 'album',
          implicit: false,
          entities: { collection: 'album', latest: !!p.latest },
          references: search ? [] : ['currentAlbum'],
          confidence: 0.7
        });
      }
      return out({
        type: 'play_song',
        intent: search ? 'SEARCH_ALBUM' : 'PLAY_ALBUM',
        query: title || artist,
        implicit: false,
        entities: { collection: 'album', title: title || null, artist: artist || null, latest: !!p.latest },
        confidence: 0.87
      });
    }

    // ---- artist: "songs by Arijit", "Arijit ke gaane", "Arijit Singh songs"
    const artistPatterns = [
      /^(?:songs?|tracks?|music|gaane|gana|gaana|geet)\s+(?:by|of|from)\s+(.+)$/,
      /^(.+?)\s+(?:ke|ka|ki)\s+(?:gaane|gana|gaana|song|songs|music)$/,
      /^(.+?)\s+songs?$/,
      /^artist\s+(.+)$/,
      // Phase 1: "something by Shreya", "some Coldplay", "thoda Lucky Ali", "Arijit ka".
      /^(?:something|anything|kuch|koi)\s+(?:by|from)\s+(.+)$/,
      /^(?:some|thoda|thoda sa)\s+(.+)$/,
      /^(.+?)\s+(?:ka|ke|ki)$/
    ];
    for (const p of artistPatterns) {
      const m = phrase.match(p);
      if (!m || !m[1] || !m[1].trim()) continue;
      // "Hawayein wala song" is a title, not an artist called "Hawayein wala".
      if (/\b(?:wala|vala|waala|wali|vali)$/.test(m[1].trim())) continue;
      const artist = m[1].replace(ARTIST_LEAD, '').trim();
      if (!artist) continue;
      // A bare "<name> ka" is an artist only when short; "O Sanam Lucky Ali ka" is a
      // title followed by its artist, which the track resolver handles.
      if (p === artistPatterns[artistPatterns.length - 1] && artist.split(' ').length > 3) continue;
      return out({
        type: 'play_song',
        intent: search ? 'SEARCH_ARTIST' : 'PLAY_ARTIST',
        query: artist,
        implicit: false,
        // "play kesariya song" / "play arijit singh song": one song or its singer. The
        // server checks which (orTitle); "songs" always means the singer.
        entities: p === artistPatterns[2] && / song$/.test(phrase) ? { artist: artist, orTitle: true } : { artist: artist },
        confidence: 0.85
      });
    }

    // ---- context-only references tied to a collection noun
    const ref = contextReference(phrase, null);
    if (ref && !search) return ref;

    return null;
  }

  // Leading filler before an artist name: "woh Arman Malik ka", "kuch accha sa Arijit ka".
  const ARTIST_LEAD = /^(?:(?:woh|wo|vo|koi|kuch|yaar|thoda|thoda sa|some|accha sa|acha sa|achha sa|accha|acha|badhiya|mast)\s+)+/;
  const PRONOUN_ARTIST = /^(his|her|their|uska|uski|uske|unka|unki|unke|iska|iski)\b/;
  const THIS_REF = '(?:this|this one|this song|ye|yeh|isko|iske|is|isi|isse)';

  /**
   * Phase 1: readings that must win BEFORE the discovery lexicon is consulted:
   * session references ("play that again", "a song from this album"), "similar to
   * this", pronoun-artist requests ("uska naya gaana"), under-specified requests that
   * need a question, "my X playlist", and "<era> <artist> ke gaane". Returns null when
   * none apply.
   */
  function beforeDiscovery(phrase, pref, search) {
    const p = cleanPhrase(phrase);
    const ctx = function (refs, conf, extra) {
      return out(Object.assign({ type: 'play_song', intent: 'PLAY_CONTEXT', query: p, implicit: false, references: refs, confidence: conf }, extra || {}));
    };

    if (search) return null;

    // "play new songs" looked for an artist called "New".
    if (/^(?:some |the )?new (?:songs|music|gaane|releases)$/.test(p)) {
      return discoveryResult('latest songs', parsePreferences('latest songs'), { confidence: 0.88 });
    }

    // Replay the last track: "that again", "that one again", "wahi gaana dobara".
    if (/^(?:that|that one|that song|the same song|same song|wahi|wahi gaana|wahi song)(?: (?:again|dobara|phir se|ek baar aur))(?: laga| lagao| chala| chalao)?$/.test(p)) {
      return ctx(['lastTrack'], 0.8);
    }
    // A track from the current album.
    if (/^(?:a |any |another )?(?:song|track|gaana)? ?(?:from|of|off) (?:this|the current|is|current) album$/.test(p)) {
      return ctx(['currentAlbum'], 0.8, { entities: { collection: 'album' } });
    }
    // Accept the option on screen: "haan yehi wala", "yes this one, play it".
    if (/^(?:haan |han |yes |yeah )?(?:yehi|yahi|yahi wala|yehi wala|ye wala|this one)(?: wala)?(?: play it| play karo| chala do| laga do)?$/.test(p) && /\b(?:haan|han|yes|yeah|yehi|yahi)\b/.test(p)) {
      return ctx(['lastOptions'], 0.75);
    }
    // Something Iris suggested earlier: "jo abhi suggest kiya tha ...".
    if (/\b(?:jo|that|what) (?:abhi |you |tumne |aapne )?(?:suggest|suggested|recommend|recommended)\b/.test(p)) {
      // Phase 4: "uska second version" names which one; without it Iris asks.
      const ord = p.match(/\b(first|second|third|1st|2nd|3rd|pehla|pehli|dusra|doosra|dusri|teesra|tisra)\b/);
      const index = ord ? { first: 0, '1st': 0, pehla: 0, pehli: 0, second: 1, '2nd': 1, dusra: 1, doosra: 1, dusri: 1, third: 2, '3rd': 2, teesra: 2, tisra: 2 }[ord[1]] : undefined;
      return ctx(['lastSuggestion'], 0.7, index === undefined ? {} : { entities: { index: index } });
    }

    // Similar to what is playing: "more songs like this", "iske jaise aur gaane".
    const simThis = new RegExp('^(?:play )?(?:more |some |something |aur )?(?:songs? |music |gaane |tracks? )?(?:like|similar to|jaise|jaisa|jaisi) ' + THIS_REF + '(?: one| song| gaana)?$');
    const simHi = new RegExp('^' + THIS_REF + ' (?:jaise|jaisa|jaisi|jaise hi)(?: aur)?(?: gaane| songs| music| tracks| gaana)?$');
    if (simThis.test(p) || simHi.test(p)) {
      return out({ type: 'play_song', intent: 'DISCOVER_SIMILAR', query: p, implicit: false, references: ['currentTrack'], confidence: 0.82 });
    }
    // "same vibe, but choose a different singer".
    // Real-account check 2026-12-20: Chrome wrote "same vibe" as "sim bhai" / "same bhai";
    // those spellings count only with the "different singer" clause, so a title stays a title.
    const DIFF_SINGER = /\b(?:different|another|dusra|doosra|alag) (?:singer|artist)\b/;
    let vibe = p.match(/^(?:same|isi) (?:vibe|vibes|type|mood|kind|feel)(?: (?:but|par|lekin) (.+))?$/);
    const vibeAsr = !vibe && p.match(/^(?:same|sim|sem) (?:bhai|wipe|vibe|vibes)(?: (?:but|par|lekin))? (.+)$/);
    if (vibeAsr && DIFF_SINGER.test(vibeAsr[1])) vibe = vibeAsr;
    if (vibe) {
      const exclude = vibe[1] && DIFF_SINGER.test(vibe[1]) ? ['artist:current'] : [];
      return out({ type: 'play_song', intent: 'DISCOVER_SIMILAR', query: p, implicit: false, references: ['currentDiscovery'], exclude: exclude, confidence: 0.8 });
    }

    // Phase 4: more by the artist playing now: "more songs by that artist",
    // "wahi artist ka ek aur gaana", "isi singer ke aur gaane".
    if (/^(?:now )?(?:play )?(?:some )?(?:more|another|other|ek aur|aur|kuch aur)(?: songs?| tracks?| music| gaane| gaana)? (?:by|from|of) (?:that|this|the same|same) (?:artist|singer|band)$/.test(p) ||
      /^(?:wahi|wohi|usi|isi|same|us|is) (?:artist|singer|band) (?:ka|ki|ke) (?:(?:ek aur|aur|dusra|doosra|koi aur|kuch aur) )?(?:gaana|gana|gaane|song|songs)$/.test(p)) {
      return out({
        type: 'play_song', intent: 'PLAY_ARTIST', query: p, implicit: false,
        entities: { artistRef: 'that artist' }, references: ['currentArtist'], confidence: 0.78
      });
    }

    // Pronoun artist: "his latest song", "uska naya gaana".
    if (PRONOUN_ARTIST.test(p) && /^\S+(?: (?:latest|newest|new|recent|naya|nayi|naye|wala|vala))?(?: (?:song|track|gaana|gana|gaane|songs|album))?$/.test(p)) {
      const isAlbum = /\balbum$/.test(p);
      return out({
        type: 'play_song',
        intent: isAlbum ? 'PLAY_ALBUM' : 'PLAY_ARTIST',
        query: p,
        implicit: false,
        entities: { artistRef: p.split(' ')[0], latest: !!pref.preferences.era },
        preferences: pref.preferences,
        references: ['currentArtist'],
        confidence: 0.75
      });
    }

    // Under-specified: ask instead of guessing.
    // "are so" / "so" and a bare "wala gana" are how Chrome wrote "arey woh movie wala gaana".
    const vague = p.match(/^(?:(?:are|arey|arre) )?(?:that|the|woh|wo|vo|so) (?:new|naya|nayi|latest|old|purana|purani|famous|popular|movie|film)(?: wala| vala| wali)? (?:song|gaana|gana|track|one)$/) ||
      p.match(/^(?:new|newer|latest|old|older|other) one$/) ||
      p.match(/^(?:wala|vala|wali) (?:song|gaana|gana)$/) ||
      p.match(/^(?:that|woh|wo|vo) (?:(.+?) )?(?:song|gaana|gana|track) (?:by|from|of) (.+)$/) ||
      p.match(/^(.+?) (?:ka|ki|ke) (?:woh|wo|vo) (?:song|gaana|gana|track)$/);
    if (vague) {
      // Phase 4: keep what the user did say, so their answer can be combined with it:
      // "that song by Arijit" -> "Which Arijit song?" -> "Kesariya" -> "kesariya arijit".
      const ent = { hint: p };
      const by = p.match(/^(?:that|woh|wo|vo) (?:(.+?) )?(?:song|gaana|gana|track) (by|from|of) (.+)$/);
      const ka = p.match(/^(.+?) (?:ka|ki|ke) (?:woh|wo|vo) (?:song|gaana|gana|track)$/);
      if (by && by[2] === 'by') ent.artist = by[3];
      if (by && by[2] !== 'by') { ent.from = by[3]; if (by[1]) ent.artist = by[1]; }
      if (ka) ent.artist = ka[1].replace(ARTIST_LEAD, '');
      const name = (w) => w.replace(/\b\w/g, (c) => c.toUpperCase());
      const q = ent.artist && ent.from ? `Which ${name(ent.artist)} song from ${name(ent.from)}?`
        : ent.artist ? `Which ${name(ent.artist)} song do you mean?`
          : ent.from ? `Which song from ${name(ent.from)}?` : 'Which song do you mean?';
      return clarify(q, { query: p, entities: ent });
    }

    // The user's own playlist: "my workout playlist" (not a workout discovery).
    const mine = p.match(/^(?:my|meri|mera|apni|apna)\s+(.+?)\s+playlist$/);
    if (mine) {
      return out({
        type: 'play_song', intent: 'PLAY_PLAYLIST', query: mine[1], implicit: false,
        entities: { collection: 'playlist', title: mine[1], owner: 'me' }, confidence: 0.85
      });
    }

    // "<era/energy> <artist> ke gaane": an artist request carrying preferences.
    const prefDims = Object.keys(pref.preferences);
    if (prefDims.length && prefDims.every(function (d) { return d === 'era' || d === 'energy'; }) && pref.residual.length) {
      const rest = pref.tokens.filter(function (w, i) { return pref.terms.indexOf(w) < 0; }).join(' ');
      const m = rest.match(/^(.+?)\s+(?:ke|ka|ki)\s+(?:gaane|gana|gaana|songs?|music)$/);
      if (m) {
        const artist = m[1].replace(ARTIST_LEAD, '').trim();
        return out({
          type: 'play_song', intent: 'PLAY_ARTIST', query: artist, implicit: false,
          entities: { artist: artist }, preferences: pref.preferences, confidence: 0.8
        });
      }
    }
    return null;
  }

  function contextReference(t, pref) {
    if (/^(?:the\s+)?(?:album|albums)$/.test(t)) {
      return out({
        type: 'play_song',
        intent: 'PLAY_CONTEXT',
        query: t,
        implicit: false,
        entities: { collection: 'album' },
        references: ['currentAlbum'],
        confidence: 0.75
      });
    }
    if (/^(?:the\s+)?(?:playlist|playlists)$/.test(t)) {
      return out({
        type: 'play_song',
        intent: 'PLAY_CONTEXT',
        query: t,
        implicit: false,
        entities: { collection: 'playlist' },
        references: ['currentPlaylist'],
        confidence: 0.75
      });
    }
    if (/\b(?:song|track|gaana|gana)\s+(?:i|we)\s+(?:was|were|just)\s+(?:listening|hearing|playing|played)\b/.test(t) ||
        /\b(?:last|previous)\s+(?:song|track)\b/.test(t) ||
        /^(?:play\s+)?(?:that|the)\s+(?:song|track|one)$/.test(t)) {
      return out({
        type: 'play_song',
        intent: 'PLAY_CONTEXT',
        query: t,
        implicit: false,
        references: ['lastTrack'],
        confidence: 0.72
      });
    }
    if (/^(?:something\s+)?similar$/.test(t) || /^something\s+similar$/.test(t)) {
      return out({
        type: 'play_song',
        intent: 'REFINE_CURRENT_DISCOVERY',
        query: t,
        implicit: false,
        references: ['currentDiscovery'],
        refine: true,
        confidence: 0.7
      });
    }
    if (pref && pref.residual.length === 0 && hasPreferences(pref.preferences)) {
      return discoveryResult(t, pref, { refine: true, confidence: 0.8 });
    }
    return null;
  }

  return {
    extractIntent: extractIntent,
    normalizeCommand: function (s) { return stripPoliteness(norm(s)); },
    parsePreferences: parsePreferences,
    lyricQuestion: lyricQuestion,
    LEXICON: LEXICON,
    // Exposed for tests and for the backend assistant.
    _internal: { isDiscovery: isDiscovery, TERM_INDEX: TERM_INDEX }
  };
});
