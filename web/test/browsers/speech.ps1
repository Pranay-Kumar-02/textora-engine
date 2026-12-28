# A short talk, in the voice that comes with Windows
param([string]$File)
Add-Type -AssemblyName System.Speech
$talk = New-Object System.Speech.Synthesis.PromptBuilder
$talk.AppendText("Welcome to this short talk about how computers speak to each other. A network connects many machines, so that each computer can send a message to another.")
$talk.AppendBreak([TimeSpan]::FromSeconds(1.5))
$talk.AppendText("Every message is cut into small parts, and each part finds its own way. When all of them arrive, they are put together again. Thank you for listening.")
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice.SetOutputToWaveFile($File)
$voice.Speak($talk)
$voice.Dispose()
