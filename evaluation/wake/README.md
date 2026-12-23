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
- The on-device runs show a button to click once for the language download. Set `PROFILE` to a folder to keep that download for the next run.
- Printed: how often it woke, how often the right command came out, false wakes, and the time from the start of the clip to the wake.

**What it does not show:** computer voices are not people, the music is not a song, and there is no room, speaker or echo. Own recordings can go in the same folder with a line each in `clips.json` (`file`, `voice`, `kind` wake/other, `text`, `want`). Keep recordings of people out of git.
