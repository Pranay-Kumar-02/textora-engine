#!/bin/bash
# Makes a short talk in the kinds of files people have. Usage: recordings.sh <ffmpeg> <folder with speech.wav>
set -euo pipefail
f() { "$FF" -hide_banner -loglevel error -y "$@"; }
FF=$1; cd "$2"
f -i speech.wav -ar 48000 -ac 2 talk.wav; rm speech.wav
f -f lavfi -i testsrc2=size=1280x720:rate=30 -i talk.wav -shortest -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac -b:a 128k -movflags +faststart talk.mp4
f -i talk.mp4 -c:v libx265 -preset ultrafast -tag:v hvc1 -c:a copy -x265-params log-level=error talk-iphone.mov
f -i talk.wav -c:a aac -b:a 96k talk.m4a
f -i talk.wav -c:a libmp3lame -b:a 128k talk.mp3
f -i talk.wav -c:a libopus -b:a 48k talk-whatsapp.ogg
f -i talk.wav -c:a libvorbis talk-vorbis.ogg
f -i talk.wav -c:a flac talk.flac
f -i talk.mp4 -c:v libvpx -deadline realtime -cpu-used 8 -b:v 1M -c:a libopus talk.webm
f -i talk.mp4 -c copy talk.mkv
ls -l
