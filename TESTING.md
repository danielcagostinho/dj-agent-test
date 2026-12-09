# Testing dj-agent-test

Thanks for trying this. It's an early build: a desktop app that browses and plays
your DJ library. **It only reads your music.** Nothing is renamed, retagged, moved
or deleted. The only thing it writes is its own settings, in `~/.dj-agent-test-app/`.

## 1. Download

Go to the [Releases page](https://github.com/danielcagostinho/dj-agent-test/releases)
and grab the newest build:

- **Mac (Apple Silicon: M1 or later):** the `.dmg`
- **Windows 10/11:** the `.exe`

Intel Macs aren't supported yet.

## 2. Install

The app isn't code-signed yet, so your computer will warn you the first time.

**Mac**

1. Open the `.dmg` and drag **dj-agent-test** into Applications.
   **Don't open it from the disk image window**; always open it from Applications.
2. Open the app from Applications. macOS says *"Apple could not verify
   'dj-agent-test.app' is free of malware…"*. Click **Done** (not Move to Trash).
3. Open **System Settings → Privacy & Security**, scroll down to **Security**, and
   click **Open Anyway** next to the message about dj-agent-test.
4. Click **Open Anyway** again and enter your password. From then on it opens
   normally.

**Windows**

1. Run the `.exe`. If SmartScreen says "Windows protected your PC", click
   **More info → Run anyway**.
2. Follow the installer.

**Optional: check the download.** `SHA256SUMS.txt` on the release lists each
file's checksum. Compare with `shasum -a 256 <file>` (Mac) or
`certutil -hashfile <file> SHA256` (Windows).

## 3. What to try

1. **Welcome:** the first launch walks you through setup. Pick your **Library
   folder** (your main music folder) and, optionally, your **Staging folder**
   (where new downloads land). Does the track count it shows look right?
2. **Library:** does every track show up? Are artist, title and version read
   correctly from the filename? Do search and sort behave?
3. **Staging:** do new downloads show up? Try each sort option.
4. **Playback:** play a few tracks. Check the waveform, seeking, and that album
   art appears when the file has it.

Supported formats: MP3, FLAC, WAV, AIFF. Filenames are expected to look like
`Artist - Title (Version).mp3`; tell us about files that come out wrong.

## 4. Reporting problems

Open an [issue](https://github.com/danielcagostinho/dj-agent-test/issues/new) and include:

- Mac or Windows, and the OS version
- The app version (in the release name, e.g. `v0.1.0`)
- What you did, what you expected, what happened
- For a misparsed track: the exact filename
- A screenshot if it's visual

Rough edges, "this felt slow", and "I expected X" are all useful.

## Uninstall

- **Mac:** delete the app from Applications and the `~/.dj-agent-test-app` folder.
- **Windows:** uninstall from Settings → Apps, then delete
  `%USERPROFILE%\.dj-agent-test-app`.
