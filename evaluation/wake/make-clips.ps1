# Makes test clips with the voices installed in Windows. Usage: make-clips.ps1 -Out <folder>
param([Parameter(Mandatory)][string]$Out)
Add-Type -AssemblyName System.Speech
New-Item -ItemType Directory -Force $Out | Out-Null
$say = @(
  @('wake', 'Iris, pause.', 'pause'), @('wake', 'Iris, next song.', 'next'), @('wake', 'Iris, play Believer.', 'play_song'),
  @('wake', 'Iris, stop.', 'pause'), @('wake', 'Iris, volume up.', 'volume_up'), @('wake', 'Hey Iris, pause the music.', 'pause'),
  @('wake', 'Iris|Pause.', 'pause'), @('wake', 'Iris|Play Believer.', 'play_song'), # | = wait 1.5 s for Iris to listen
  @('other', 'I love Irish music so much.', ''), @('other', 'Can you pause the movie for a second?', ''),
  @('other', 'The virus is spreading again.', ''), @('other', 'Chris, are you coming tonight?', ''),
  @('other', 'I wish it would stop raining.', ''), @('other', 'What time is dinner today?', ''),
  @('singer', 'Hold me close under the falling stars, we will never be alone again tonight.', '')
)
$clips = @()
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$n = 0
foreach ($v in ($synth.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like 'en-*' })) {
  $synth.SelectVoice($v.VoiceInfo.Name)
  foreach ($s in $say) {
    $file = "tts-$n.wav"; $n++
    $synth.SetOutputToWaveFile((Join-Path $Out $file)); 
    $words = New-Object System.Speech.Synthesis.PromptBuilder
    $part = 0
    foreach ($t in $s[1].Split('|')) { if ($part++) { $words.AppendBreak([TimeSpan]::FromSeconds(1.5)) }; $words.AppendText($t) }
    $synth.Speak($words); $synth.SetOutputToNull()
    $clips += [ordered]@{ file = $file; voice = $v.VoiceInfo.Name; kind = $s[0]; text = $s[1]; want = $s[2] }
  }
}
[IO.File]::WriteAllText((Join-Path $Out 'clips.json'), (ConvertTo-Json @($clips)))
"$($clips.Count) clips"
