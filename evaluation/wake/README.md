# Wake word baseline

Plays the same clips into the real `voice.js`, `voicelevel.js` and `duck.js` in real Chrome, so two versions can be compared without anyone talking. It needs no Spotify, no `.env` and no microphone. Chrome sends the clips to Google's speech service, as it does with your voice in Iris.

```powershell
powershell -ExecutionPolicy Bypass -File evaluation\wake\make-clips.ps1 -Out $env:TEMP\iris-clips
node evaluation\wake\run.js $env:TEMP\iris-clips "music=none"
node evaluation\wake\run.js $env:TEMP\iris-clips "music=20"
```

- `music=20`: made-up music 20 dB below the voice, which is about what a real log showed with echo cancelling on. `music=5` is a bad case.
- `local=1` uses Chrome's on-device recognizer, without it the online one. On-device runs have the online one beside it, as in Iris; `ear=0` leaves it out. `lang=en-US` changes the language.
- `order=reverse` plays the clips backwards and `fresh=1` starts a new recognizer for each, to tell a hard voice from a recognizer that has listened too long.
- `boost=0` to `boost=10` sets how strongly the on-device recognizer expects "Iris" (Iris uses 5), `earlang=en-IN` changes only the online one beside it (Iris uses Hindi), and `extra=en-IN,en-US` adds recognizers that are only written down, to compare them on the same sound.
- The on-device runs show a button to click once for the language download. Set `PROFILE` to a folder to keep that download for the next run.
- Printed: how often it woke, how often the right command came out, false wakes, and the time from the start of the clip to the wake.

**What it does not show:** computer voices are not people, the music is not a song, and there is no room, speaker or echo. Own recordings answer that:

```powershell
node evaluation\wake\run.js $env:USERPROFILE\iris-voice record
```

Open http://127.0.0.1:8899/record.html in the Chrome window that plays Iris, with its music on and Iris's own microphone off. The page shows 24 lines (about 4 minutes) and saves what the echo-cancelled microphone hears, so the music that is left over is already in the clips: replay them with `music=none`. The clips stay in that folder. Never add recordings of people to git.
