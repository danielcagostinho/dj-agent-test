# Testing dj-agent-test

Thanks for trying this. It's an early build: a desktop app that browses and plays
your DJ library. **It only reads your music.** Nothing is renamed, retagged, moved
or deleted. It writes only its own files, in `~/.dj-agent-test-app/`: your settings,
and, only if you tick the box during setup, a history of tracks you add and play,
kept on your computer for future features. What leaves your computer: your
sign-in and how often you use the app's YouTube lookups (not what you searched),
and problem reports you choose to send.

## 1. Download

Go to the [latest release](https://github.com/danielcagostinho/dj-agent-releases/releases/latest)
and download the installer for your computer:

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

**Updating to a new version:** on Windows (from v0.6.0) the app downloads new
versions by itself; when one is ready, click **Restart to update** at the bottom
of the sidebar. On a Mac, click **Update available** there, quit the app (⌘Q),
open the new `.dmg`, drag **dj-agent-test** into Applications and click
**Replace** (no need to delete the old one first). macOS asks again the first
time you open each new version: repeat steps 2 to 4 above. Either way your folders and choices are kept, and
setup only shows you what's new.

**Optional: check the download.** `SHA256SUMS.txt` on the release lists each
file's checksum. Compare with `shasum -a 256 <file>` (Mac) or
`certutil -hashfile <file> SHA256` (Windows).

**Sign in:** from 0.8 the app asks you to sign in once, with the username and
password Daniel sent you. You stay signed in on that computer.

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

### New in 0.8.4

- **Apple Music DJ mixes as sets:** paste an Apple Music album link (like
  "Club Mix 012: Odd Mob (DJ Mix)") in Sets. The tracklist comes from the
  album, timed track by track; downloads and Rekordbox work as usual. The mix
  itself plays in Apple Music (the set's page links there).
- **Acapellas fall back to the original:** when nobody on Soulseek has the
  acapella, Find on Soulseek and Download set look for the original track
  instead and say so (an amber **Original** tag in Download set).
- **Rekordbox playlist names keep everything after a "#"** (Rekordbox cut
  them off there).
- **Signing in works on more computers:** the app now checks the sign-in
  service's certificate the way your system does (some Windows setups and
  antivirus made it fail with "couldn't reach the sign-in service"). If it
  still fails, the message now says why, and the sign-in page offers the
  latest version of the app.

### New in 0.8.3

- **Tracks are matched to Deezer automatically** when a saved set's
  tracklist loads ("matching on Deezer…" while it works). Matched rows show a
  faint link icon: click it to check or change the match. Only the exact
  version counts, and IDs are left for you. Matches are shared, so a track
  another tester's set already found shows up straight away.

### New in 0.8.2

- **Shared tracklists:** when you edit a set's tracklist, other testers see
  your version as **Shared** in the tracklist's sources (newest first; your
  name isn't shown), and you see theirs. 1001Tracklists imports aren't shared.
- **Link a row to the exact track:** hover a track in a saved set's tracklist
  and click the link icon, then pick the right release from the search. It
  works for an **ID** too, once you know what it is. Downloads and the
  wishlist then use that exact track, and other testers get the link.

### New in 0.8.1

- **Required updates:** when a version is too old to keep using, the app says
  **Update required**. On Windows it downloads the update and offers
  **Restart to update**; on a Mac, click **Download the update** and install it
  as before. Your library, sets and settings stay as they are.

### New in 0.8

- **Sign in once** with the username and password you were sent (setup asks).
  You stay signed in.
- **Report a problem** in **Settings → Account**: tell Daniel what happened,
  and tick **Include the app's logs** so he can see what went wrong.
- **Download a whole set:** on a set, **Download set** finds the best file on
  Soulseek for every track you don't have, ticks each one it found, and
  downloads the ticked ones together. Untick what you don't want, or click
  **Change** to pick a different file for a track.
- **Block Soulseek users** whose downloads never come: the ⊘ on a search
  result, **Block user** on a failed or stuck download, or **Settings →
  Experimental → Soulseek → Blocked users**. Their files stop showing up.
- **Soulseek fixes:** it no longer clashes with a Soulseek program you run
  yourself, a copy left running is stopped, and Settings says when Soulseek
  turns down your name and password (pick another name if you're new: the one
  you chose may be taken). **Show log** opens Soulseek's log in your file
  browser.
- **Rekordbox (Settings → Rekordbox):** see which library tracks aren't in
  Rekordbox yet, and get playlists to import: **Not in Rekordbox**, plus any set
  you **Send to Rekordbox** (tracks you don't have yet can come along as
  placeholders, so the set keeps its order). Tracks new to Rekordbox can come
  with **cue points** found from the audio: start, groove, a build-up before
  every drop, the drops and the outro, in colours you pick.
- **Spotify is gone:** the app no longer connects to Spotify. If you connected
  it before, **Settings → Account** offers **Disconnect Spotify** and a link to
  remove the app from your Spotify account.
- **Arrow keys** move a playing set 5 seconds back or forward.

### New in 0.7.3

- **Soulseek that won't start:** Settings now says why (and where its log
  is) instead of "see slskd.log". It no longer fails when another Soulseek
  program is open on the same computer, and a slow first start on Windows
  isn't reported as a failure. Sharing is set in the app (Settings →
  Experimental → Soulseek → Sharing): folders shared in another Soulseek
  program don't count here.

### New in 0.7.1

- **Import, reviewed:** importing from another folder now works like
  Staging: pick the files (**Select all**), then review each one (listen,
  quality, the name and tags it'll get) and **Add to library**, or **Approve
  all**. Files are copied and the copy is tagged; your originals stay as they
  are.
- **Back to what you were playing:** play a download (or another track)
  while a set or track is going, and the player bar offers **Back to …** to
  pick up where you left off.
- **Watch any track** on Soulseek: one not on your wishlist is added to it.
- **Fixes:** the Soulseek and 1001Tracklists pages no longer cover the
  Downloads panel; a download's bar no longer jumps before it starts.

### New in 0.7

- **Sets, organised:** group your sets by event, artist or year, sort them
  by added, played or title, and make your own **crates**. **Continue
  listening** shows sets you're part-way through, and the Sets page reopens
  the set you had open.
- **Choose where a tracklist comes from:** under **Tracklist**, pick
  **1001Tracklists**, **Chapters**, **Description** or **Your own**; each shows
  how many tracks it has. **Edit** any of them: your changes are kept as
  **Your own**, and the original stays to switch back to.
- **Download a set's tracks:** hover a track in a set's tracklist and click
  the download icon to find it on Soulseek (Soulseek is in Settings →
  Experimental). The dialog **recommends** the best file and keeps its search
  for an hour, so reopening it is instant (**Search again** to refresh).
- **What to download:** a new setup step (and Settings → Soulseek) asks which
  format you prefer (any lossless, FLAC, WAV, AIFF or MP3 320) and whether to
  prefer **Extended Mixes**.
- **Downloads:** **Downloads** at the bottom of the sidebar shows each
  download's progress, then lets you listen, check the quality and the name and
  tags it'll get, and **Add to library** (or **Remove**). Set rows and the
  Wishlist show the progress too.
- **Wishlist:** filter it by a saved set, group **Still looking** by set, and
  see everything you're **Watching** on Soulseek (Watching button).
- **Tidier tracklists:** a time that's out of order in a tracklist (a typo)
  is struck through and not used; "Artist – Track, Artist – Track" lines are
  read as two tracks played together.
- **Updates** are checked every 15 minutes, and the app has its own icon.

### New in 0.5

- **1001Tracklists inside the app:** **Find on 1001Tracklists** on a set, or
  **Search 1001Tracklists** on the Wishlist, opens the site in the app. Sign in
  once (a free account; you stay signed in), open a set's tracklist, and click
  **Import to this set** / **Import to wishlist**. Copying tracklists needs an
  account.
- **More tracklists by themselves:** YouTube sets without chapters use the top
  comment that lists the tracks.
- **Listen before saving:** search results and pasted links have **Play**; the
  player bar has **Save**.
- **IDs:** click **ID · check** in a set, or **Check** on the Wishlist, to see
  whether the tracklist has been updated.
- **Filter your wishlist** by artist, title or where it came from.
- **Updates:** when a newer version is out, the bottom of the sidebar says so
  and links to it.

### New in 0.4

- **Folders update by themselves:** add a track to your Library or Staging
  folder while the app is open and it appears within a few seconds, marked
  **New**.
- **Wishlist arrivals:** when a track on your wishlist turns up in Staging or
  your Library, a notification asks you to check it's the right one (play it,
  then **That's it** or **Not this one**).
- **Paste a tracklist:** in **Wishlist**, **Paste tracklist** takes a set's
  tracklist (the panel shows how to copy one from 1001Tracklists), finds each
  track, and adds the ones you pick. Unidentified tracks (IDs) can
  be kept with a link to check back on. Click the pencil on a line to fix it.
- **Sets:** save YouTube and SoundCloud mixes (paste a link, or search
  YouTube). Their tracklist is read from the video's chapters or the
  SoundCloud description when there is one; click a timestamp to jump there.
  A set keeps playing in a bar at the bottom while you use the rest of the app,
  and resumes where you left off. Star your favourites.

### Metadata

In **Library**, click **Find metadata**. The app looks each track up on Deezer
(album, artwork, release date, label) and MusicBrainz (genre). Matches wait in
**Review metadata** until you accept them; **Accept all exact matches** does the
easy ones at once. If your file is a remix or edit Deezer doesn't have, it
suggests the original, marked **Original version only**. Click a track's status
(**Synced**, **Review**, **Not found**) to fix the match or edit details by hand.
Nothing is written to your files. A big library takes a while: it goes gently,
and you can stop and resume.

## 4. Reporting problems

The quickest way: **Settings → Account → Report a problem**, with the logs
ticked. Or open an [issue](https://github.com/danielcagostinho/dj-agent-releases/issues/new) and include:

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
