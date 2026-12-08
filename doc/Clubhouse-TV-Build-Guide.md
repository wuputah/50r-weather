# Build your own clubhouse TV

**FOR THE LOCKHART FLYING CLUB · BUILD GUIDE**

Everything we learned building DuckWorksTV, our office TV channel with local weather and a VFR pilot page for 50R, written so you and an AI coding agent can build your own version and make it yours.

---

Covers: hardware and OS image, server, ingest pipeline, playback and scheduling, the TV player, weather, radar, the VFR pilot weather page, operations, testing, and finding and vetting YouTube footage, including prompts you can paste into an agent.

Based on DuckWorksTV version 1.9.0 · 8 December 2026

---

## Contents

1. [What this is](#1-what-this-is)
2. [Two ways to start](#2-two-ways-to-start)
3. [How to use this guide with an agent](#3-how-to-use-this-guide-with-an-agent)
4. [System overview](#4-system-overview)
5. [Hardware and the OS image](#5-hardware-and-the-os-image)
6. [The server: modules, database, API](#6-the-server-modules-database-api)
7. [Ingest: getting videos onto the box](#7-ingest-getting-videos-onto-the-box)
8. [Playback, channels and the daily schedule](#8-playback-channels-and-the-daily-schedule)
9. [The TV player](#9-the-tv-player)
10. [Weather: info panel, radar, info segment](#10-weather-info-panel-radar-info-segment)
11. [The VFR pilot weather page (in depth)](#11-the-vfr-pilot-weather-page-in-depth)
12. [Operations: deploy, update, backup, Wi-Fi](#12-operations-deploy-update-backup-wi-fi)
13. [Testing approach](#13-testing-approach)
14. [Finding and vetting videos](#14-finding-and-vetting-videos)
15. [Prompts for Claude or another agent](#15-prompts-for-claude-or-another-agent)
16. [Build order](#16-build-order)
17. [Gotchas and lessons learned](#17-gotchas-and-lessons-learned)
18. [Appendix: file map, settings, API list](#18-appendix)

---

## 1. What this is

We built **DuckWorksTV** for our office: a Raspberry Pi 5 plugged into a TV that plays videos like a TV channel, with a timed weather segment and a VFR pilot page for Lockhart Municipal (50R). You asked about a version for the clubhouse, so this guide is how to make one.

It is written to be **handed to an AI coding agent** (Claude Code or similar) along with whoever is driving it. Every part of the system is described with its design, the reasons behind it, and the exact numbers: URLs, parameters, thresholds and formulas. An agent can build from it without seeing our code. Take what you want, drop what you don't, and change anything. None of it is hard to build; most of our time went into deciding what we wanted, and those decisions are written down here so you can skip that part or make different ones.

### What our version does

- **Plays on boot, unattended.** It runs Chromium in kiosk mode under the `cage` Wayland compositor and recovers by itself from bad files, lost Wi-Fi and power cuts. Nobody ever has to press play.
- **Web panel** at `http://duckworkstv.local` with six tabs: Now playing, Add videos, Library, Channels, Storage, Settings. People paste YouTube links, whole playlists or direct file links, or upload files from a phone. It has no login yet, but the code has a place ready for Google sign-in.
- **Ingest pipeline:** yt-dlp or a direct download, then SHA-256 dedupe, black-bar detection, intro/outro and burned-in overlay detection with OCR, H.264 1080p conversion and two-pass loudness normalization to −16 LUFS. Every video is stored on the Pi.
- **Playback:** Shuffle everything, Shuffle channels, Stay on one channel, or Follow the daily schedule. Sequential channels remember their place across reboots, and every play is recorded in a history.
- **TV picture:** two `<video>` elements for gapless changes, a live blurred fill behind anything that isn't 16:9, and per-channel watermarks.
- **Weather:** a corner panel (clock, date, calendar, weather, 6-hour forecast, animated radar) and a timed full-screen segment of three pages: now and today; radar and 7-day; pilot weather.
- **Operations:** a reproducible SD card image build, one-command deploy with rollback, daily backups, an optional move to a USB SSD, a Wi-Fi watchdog and weekly yt-dlp updates.

### At a glance

| ~8,500 | 3 parts | $0/mo | 1 Pi |
| --- | --- | --- | --- |
| lines of app, image and test code | Python server, plain-JS player, plain-JS panel | every data source is free with no API key | Raspberry Pi 5, SD card or USB SSD, any HDMI TV |

> **The part we'd keep exactly as is**
>
> **The pilot page never makes the go/no-go call.** No "good day to fly", no VFR/IFR colors, every value labeled with the station it came from, and old data clearly marked as old. On a clubhouse wall this matters even more than in our office: a screen that seems to advise on whether to fly is a safety and liability problem. Section 11 has the details.

---

## 2. Two ways to start

| | Start from our code and change it | Build your own from this guide |
| --- | --- | --- |
| **What you get** | A working system right away: the image build, deploy and rollback tooling, and the Wi-Fi and HDMI fixes we found on real hardware. | Code you and your agent wrote, in whatever stack you prefer (Python, Node, Go, a signage OS, a plain web page on a smart TV). |
| **Pilot page** | Already built for 50R and tested against live data. The field, runway and stations are three constants at the top of `aviation.py`. | Section 11 has every endpoint, formula and data quirk, so it rebuilds directly. |
| **Changing it** | Plain Python and JS, no build step. The duck theme is CSS, emoji and copy, all easy to swap. | No inherited choices at all. |
| **Pi problems** | Already solved in the image. | Section 17 lists them so your agent can build the fixes in from the start: Wi-Fi power save, HDMI ports, power supply, the cursor in the middle of the screen. |

Ask us if you'd like a copy of our code. Either way, this guide is the spec.

### Ideas for a clubhouse version

- **Lead with the pilot page.** We put our DuckWorksTV title on it so it looked like nerd extras in an office. At the club, call it "Pilot weather", turn it on, run the segment as often as every 10 minutes, and give it more screen time. Or skip videos entirely and make a weather-only display that rotates the three weather pages.
- **Pick a name and look.** Set your own hostname (for example `flyingclubtv.local`), colors, watermark and logo.
- **Fill the channels with aviation footage.** Section 15.3 has a prompt with aviation-specific rules, such as no crash or "close call" videos.
- **More pages**, each easy to add:
  - Today's aircraft schedule, if your scheduling system has an iCal or API feed.
  - Club events and announcements, from a Google Calendar iCal URL.
  - METARs from several nearby fields side by side, in a small raw-text table.
  - PIREPs within 50 nm, from the `/api/data/pirep` endpoint in the same aviationweather.gov Data API.
  - Sunrise as well as sunset: the same NOAA equation with the hour angle sign flipped.
  - TFRs and NOTAMs, with care: the FAA NOTAM API needs a key, and `tfr.faa.gov` isn't a stable API. If you show them, label them "not a briefing: check official sources".

> **If you start from our code**
>
> - Generate your own `secrets/` (device password, SSH key, Wi-Fi) with `secrets/make-secrets.sh`. Don't reuse ours.
> - Rebuild the SD card image from source rather than using a built `.img`, which has secrets baked in.
> - Our video library isn't in the code; you start with an empty TV. The `duck-videos/`, `jet-videos/` and similar folders are our clip-hunting working files and can be left out.
> - Rebrand: CSS colors, the 🦆 in `player.js` and the panel, `DEFAULT_WATERMARK` in `config.py`, `HOSTNAME` in `secrets/device.env`.

---

## 3. How to use this guide with an agent

Give your agent this guide and tell it which parts you want. Sections 4–13 describe each part of the system as we built it, with the numbers needed to reproduce it. Sections 10 and 11 (weather and pilot weather) go deepest. Sections 14–15 cover finding video, with prompts ready to paste. Section 16 suggests a build order with a check for each step, and Section 17 lists the mistakes we made and fixed, so your agent doesn't repeat them. Section 15.5 is a starting prompt for the build itself.

Two labels mark audience-specific notes:

- **`ENGINEER`** design choices, trade-offs, where to change things.
- **`AGENT`** instructions for the AI agent: how to work, what to verify, what never to do without a person present.

> **`AGENT` Working rules that served us well**
>
> - **Build and test in a separate Linux VM or WSL distro**, not on the person's other environments. We used a dedicated WSL distro (Debian 13) with the test server on port 8080.
> - **Never write to an SD card or SSD without a person present.** Flashing erases a disk; confirm the disk number first.
> - **Verify on the real device after deploying:** SSH in, read `journalctl`, hit the API. Say plainly what you checked and what you didn't. For example: "I watched the TV's status reports, not the screen."
> - **Treat YouTube gently:** one download at a time with 6–20 s sleeps, no cookies, and stop at the first "confirm you're not a bot". Parallel probing once got our whole office IP blocked for about an hour, which also stopped the TV's own downloads.
> - **Ask before changing what the TV plays** (switching channels, starting a new channel) unless told to. Let people review new clips before they go on the TV.
> - **Never put personal data in requests to outside services.** Use a generic User-Agent such as `ClubTV (clubhouse weather display)`.

---

## 4. System overview

```text
Phone / laptop ──HTTP──► duckworkstv.service (FastAPI + uvicorn on :80, user "duck", Nice=10)
                         │
                         ├─ SQLite (WAL): videos, channels, channel_videos, jobs, plays, settings
                         ├─ Ingest worker thread (one job at a time)
                         │    yt-dlp / httpx download ─► SHA-256 dedupe ─► ffprobe ─► debar (black bars)
                         │    ─► tidy (intros/outros/overlays, ONNX OCR) ─► ffmpeg H.264 ≤1080p + loudnorm
                         │    ─► /var/lib/duckworkstv/media/videos/*.mp4 + thumbnail
                         ├─ Playback scheduler: /api/player/next suggests, /started commits
                         ├─ Schedule follower (asyncio task, checks every 10 s)
                         ├─ Weather (Open-Meteo), radar tiles (IEM NEXRAD + Esri) and aviation
                         │    (aviationweather.gov, api.weather.gov, Open-Meteo GFS), cached on the Pi
                         └─ SSE broker ──► commands to the TV (skip, requeue, display changed, control…)

TV (HDMI) ◄── cage (Wayland kiosk) ◄── Chromium --kiosk http://127.0.0.1/player
              duckworkstv-player.service on tty1 (CPUWeight=400 so playback always wins)
```

### Key design decisions

| Decision | Why |
| --- | --- |
| The player is a web page in Chromium, not mpv/VLC | Overlays (watermark, info panel, radar, full-screen segment, animations) are trivial in HTML/CSS. Chromium decodes 1080p H.264 well on the Pi 5's Cortex-A76 cores. The page loads from `127.0.0.1`, so the TV keeps playing when the network drops. |
| Convert everything to one format at ingest | H.264 High at 1080p or less, AAC stereo, MP4 with faststart. Playback then never meets a codec it can't handle. The Pi 5 has no H.264 hardware encoder, so conversion is libx264 on the CPU at roughly real time, at low priority. Most YouTube downloads are already H.264 and are copied without re-encoding. |
| The server suggests the next video; the player commits it | `/next` only suggests (the player preloads it). Playback state advances only when the player reports `/started`, so skips and abandoned preloads never lose a sequential channel's position. |
| Server-Sent Events for commands | One-way push is all the TV needs. It's simpler than WebSockets and reconnects by itself (`retry: 2000`, with a ping every 15 s). |
| SQLite with a key/value settings table | One file to back up. New settings need no migration. Missing columns are added at startup (`_migrate`). |
| The Pi proxies and caches every outside API | Any number of screens cost one lookup. API hosts never see the TV, and the TV keeps its last data when a source is down. |
| Plain JS, no build step | Edit, deploy, done. Each of the panel and player is one HTML, one CSS and one JS file. |

---

## 5. Hardware and the OS image

### Hardware

- **Raspberry Pi 5** (ours: Model B Rev 1.1, 2 GB RAM). A second unit runs on a **Pi 4B 2 GB** and plays 1080p30 at 29–30 fps with about 1 dropped frame per second. The Pi 4 is fine for a ducks-only screen; use a Pi 5 if the box also converts video.
- **Official 27 W (5.1 V / 5 A) USB-C supply.** Ordinary USB-C PD chargers, even 100 W ones, only offer 5 V / 3 A. The Pi runs on them, but it logs undervoltage and can stop on a solid red LED during reboot. Check with `vcgencmd get_throttled`; `0x0` is good.
- **Active cooler** recommended: conversions keep the CPU busy for minutes at a time. The 4-pin fan is controlled by firmware and doesn't spin until the SoC warms up.
- **Storage:** a 256 GB SD card to start. Later we moved to a 1 TB USB SSD in a blue USB 3 port, with a USB 3 cable. A script copies the running system to it, and the SD card holds daily backups.
- **HDMI:** either micro-HDMI port works. If two screens are connected, HDMI0 (next to the USB-C power socket) gets the sound.

### Image build (`pi/build-image.sh`)

This script turns Raspberry Pi OS Lite (64-bit, Trixie 2026-10-06) into a ready-to-flash image, on Linux or WSL, as root, using an arm64 chroot through `qemu-user-static`. It takes about 20 minutes, mostly installing Chromium under emulation. `REFRESH=1` re-installs only the app files into an existing image, which is much faster.

1. Copy the base image, grow it to `IMG_SIZE` (7 GB by default), and resize partition 2.
2. Install the packages: `cage chromium wlr-randr ffmpeg python3-venv python3-pip nodejs curl rsync rfkill alsa-utils`, the Mesa GL/EGL/VA drivers, and fonts including `fonts-noto-color-emoji` for the 🦆 (plus `rpi-chromium-mods` when available). Node.js is there for yt-dlp's YouTube JavaScript challenges (`--js-runtimes node`).
3. Create user `duck` with passwordless sudo, install the SSH key from `secrets/`, and set the hostname, time zone (America/Chicago) and Wi-Fi from `secrets/device.env`.
4. Make the venv at `/opt/duckworkstv/venv`, install `requirements.txt`, copy `app/` to `/opt/duckworkstv/app`, and copy `pi/rootfs/` over `/` with explicit file modes. Files from a Windows drive show up as 0777, which must never reach the Pi.
5. Enable `duckworkstv`, `duckworkstv-player`, the Wi-Fi watchdog, the backup timer and the yt-dlp update timer. Mask Pi OS's first-boot wizards.
6. Kernel command line: ask for `1920x1080@60` on both HDMI ports but force neither on, because a forced-on empty port becomes a phantom screen that cage spreads the player across. Wi-Fi country goes in `cfg80211.ieee80211_regdom=US`.
7. Write `/var/lib/NetworkManager/NetworkManager.state` with `WirelessEnabled=true`. Base Pi OS ships it as false, which left our first real boot with Wi-Fi off. Clear any saved rfkill soft-block too.

Flashing: Raspberry Pi Imager → *Use custom* → pick the `.img.xz` → choose **No** when it offers OS customisation, because the image already has everything. On our Windows PC, Imager's CLI hung near the end. A raw-write PowerShell script run as administrator worked instead: clear the disk, write the image with its first 4 MiB last, then read it back and compare SHA-256.

### Services (`pi/rootfs/etc/systemd/system/`)

| Unit | What it does |
| --- | --- |
| `duckworkstv.service` | Runs `python -m duckworks` as `duck`, with `CAP_NET_BIND_SERVICE` for port 80, `Nice=10`, `CPUWeight=20`, `IOWeight=20` and `Restart=always`. |
| `duckworkstv-player.service` | Runs the kiosk launcher on tty1 with `PAMName=login`, so cage gets a proper seat. `CPUWeight=400`, `Restart=always`. |
| `duckworkstv-wifi-watchdog.timer` | Every minute it pings the gateway. After 2 failed minutes it reconnects; every 4th failed minute it reloads the `brcmfmac` driver and restarts NetworkManager. It does nothing while Ethernet is plugged in. |
| `duckworkstv-wifi-unblock.service` | Clears the Wi-Fi rfkill block on every boot. |
| `duckworkstv-backup.timer` | Daily, once running from the SSD: copies the DB, logos, thumbnails, env file, Wi-Fi settings and boot config to `/duckworkstv-backups/<date>/` on the SD card. Keeps 15 days. Videos are not backed up. |
| `duckworkstv-ytdlp-update.timer` | Upgrades yt-dlp weekly, because YouTube changes often. |

### The kiosk launcher (`/opt/duckworkstv/bin/duckworkstv-kiosk`)

- Waits (up to 60 s) until the server answers, so Chromium never shows its own error page.
- Edits Chromium's Preferences to clear the "crashed" flag after power cuts, so no "restore pages?" bubble appears.
- Picks the audio card from whichever HDMI port reports `connected` in `/sys/class/drm`. `asound.conf` reads `DUCKWORKS_AUDIO_CARD`.
- **Hides the mouse pointer.** `cage` draws a cursor in the middle of the screen until a client sets one, and CSS `cursor:none` only applies after the pointer moves. The launcher writes a 68-byte Xcursor theme whose cursor is one transparent pixel and points `XCURSOR_PATH` at it.
- Inside cage, uses `wlr-randr` to switch every output to 1920×1080@60, so a 4K TV doesn't make the GPU composite 4K.
- Chromium flags: `--kiosk --ozone-platform=wayland --autoplay-policy=no-user-gesture-required --noerrdialogs --disable-infobars --disable-session-crashed-bubble --enable-features=AcceleratedVideoDecodeLinuxGL,AcceleratedVideoDecodeLinuxZeroCopyGL --ignore-gpu-blocklist` and a few more.

*Muting a unit with no app change: on our second unit we set Chromium's profile preference `profile.default_content_setting_values.sound = 2`, which mutes sound in the browser.*

---

## 6. The server: modules, database, API

The server is a Python 3 FastAPI app under uvicorn. Its dependencies are `fastapi uvicorn httpx yt-dlp[default] numpy onnxruntime`. It is configured by `DUCKWORKS_*` environment variables (`/etc/duckworkstv.env` on the Pi), so the same code runs on the Pi and on a PC.

| Module | Lines | Responsibility |
| --- | ---: | --- |
| `main.py` | 892 | FastAPI app, every route, the lifespan (DB init, worker start, schedule follower), static files with cache busting. |
| `ingest.py` | 806 | Job queue worker: link parsing, playlist expansion, downloads, dedupe, probing, encoder choice, ffmpeg, thumbnails. |
| `tidy.py` | 631 | Intro/outro detection and burned-in subtitle and watermark cropping (ONNX text detection and recognition). |
| `aviation.py` | 386 | Pilot weather for 50R (Section 11). |
| `playback.py` | 313 | What plays next; play history; schedule switching. |
| `debar.py` | 242 | Black-bar (letterbox and pillarbox) detection and the library re-encode pass. |
| `tvinfo.py` | 188 | TV display settings (defaults and parsing) and Open-Meteo weather. |
| `db.py` | 174 | SQLite schema, migrations, helpers, default settings. |
| `radar.py` | 93 | Radar frame list and the tile proxy/cache (Section 10). |
| `schedule.py` | 92 | Daily schedule blocks, validation, time zone. |
| `storage.py`, `events.py`, `auth.py`, `config.py` | ~200 | Disk usage breakdown, SSE broker, auth placeholder, configuration. |

### Database schema

```sql
videos(id, title, kind='file'|'live', source_type upload|direct|youtube|ytdlp, source_url, filename, thumb,
       duration, width, height, fps, vcodec, acodec, size_bytes, normalized, source_hash (SHA-256 of original),
       enabled (1 = in rotation), play_count, error_count, last_played_at, added_by, created_at,
       bars_checked, tidy_checked (NULL not checked / 0 couldn't / 1 nothing found / 2 changed), tidy_note)
channels(id, name UNIQUE NOCASE, mode sequential|random, cursor_video_id, watermark (emoji/text),
         watermark_image, suppress_info, suppress_segment, created_at)
channel_videos(channel_id, video_id, position)  PK(channel_id, video_id), cascades
jobs(id, source_type upload|url, source, title, thumb_url, temp_path, normalize, channel_ids JSON,
     status uploading|expanding|queued|downloading|processing|done|duplicate|error|cancelled,
     stage, progress 0..1, message, video_id, added_by, created_at, updated_at)
plays(id, video_id, title, channel_id, channel, started_at, ended_at, duration, position,
      outcome finished|skipped|failed|interrupted)     -- last 5,000 kept
settings(key PRIMARY KEY, value)                       -- every setting, as text
```

**`ENGINEER`** `kind` is there so live feeds can be added later without breaking anything: the scheduler and player only pick `kind='file'`. `added_by` is recorded on every row now, so turning on Google sign-in later only means changing `auth.current_user()`.

### API surface (summary)

| Area | Routes |
| --- | --- |
| Library | `GET /api/videos`, `PATCH /api/videos/{id}` (title, enabled, channels), `DELETE /api/videos/{id}` |
| Channels | `GET/POST /api/channels`, `PATCH/DELETE /api/channels/{id}`, `GET/PUT /api/channels/{id}/videos` (order), `PUT/DELETE /api/channels/{id}/watermark` (logo upload) |
| Queue | `GET /api/jobs`, `POST /api/jobs {"urls":[…],"normalize":true,"channel_ids":[3]}`, `POST /api/upload?filename=&normalize=&channels=` (raw body), `PATCH /api/jobs/{id}`, retry, remove, clear finished |
| Playback | `GET /api/state`, `PUT /api/playback`, `GET/PUT /api/schedule`, resume schedule, `POST /api/skip`, `POST /api/control` (restart, back 30, ahead 30, pause/play), `POST /api/play-now` |
| Display and weather | `GET/PUT /api/display`, `GET /api/weather/places?q=`, `PUT /api/weather/place`, `PUT /api/radar/marker`, `GET /api/weather`, `POST /api/segment/run` |
| Maintenance | `GET/PUT /api/maintenance/bars`, `GET/PUT /api/maintenance/tidy`, `GET /api/storage`, `GET /api/history` |
| TV player (keep local-only) | `/api/player/next`, `/display`, `/weather`, `/aviation`, `/radar`, `/radar/tile/{kind}/{z}/{x}/{y}.png`, `/started`, `/heartbeat`, `/failed`, `/events` (SSE) |

---

## 7. Ingest: getting videos onto the box

### Accepting links

- Links may be separated by newlines, spaces or commas (`split_links`).
- YouTube is recognized by host and video id: `watch?v=`, `youtu.be/`, `/shorts/`, `/embed/` and `/live/` all map to the same id. A playlist link (`list=`) expands into one job per video, up to 200, skipping private, deleted and already-present videos.
- Direct file links (with or without an extension, Dropbox share links, `.zip`) stream to disk with httpx; zips are unpacked. Any other web page is tried with yt-dlp.
- The queue shows the title and thumbnail immediately, from YouTube oEmbed, yt-dlp metadata or a frame grab, in a 3-thread pool.

### Duplicates

There are two layers. First, a link whose source key (the YouTube id or the normalized URL) is already in the library or queue isn't downloaded again. Second, every finished download or upload is hashed with SHA-256 and compared with `videos.source_hash`. Either way the job becomes a ♻️ *duplicate* row, and any channels picked are added to the existing video.

### The processing chain (one job at a time)

1. **Download.** yt-dlp with `format = "bv*+ba/b"` and `format_sort = ["res:1080", "vcodec:h264", "acodec:aac"]`, merged to MKV. That prefers H.264, so most YouTube videos skip re-encoding.
2. **Check for duplicates** (SHA-256), then **analyze** with ffprobe: dimensions, rotation, fps, codecs, duration.
3. **Check for black bars** (`debar.detect`). ffmpeg `cropdetect` runs on keyframes only, which is cheap even for long videos. A pixel counts as black at luma ≤ 24. Each edge is set where 97% of frames stay inside it. Bars thinner than 2% are ignored, no more than 45% is taken off a direction, at least 6 keyframes are needed, and opposite bars must be about the same size. The same-size rule came from a trial that wrongly flagged a night shot with dark ground, and a screen recording with a dark terminal window at one edge.
4. **Look for intros, outros and overlays** (`tidy.py`, next page).
5. **Convert.** The crop happens in the same ffmpeg pass, so it costs no extra generation of quality. Video filter: crop, then scale to fit 1920×1080 without upscaling, `setsar=1`, `yuv420p`. Encoder: `libx264 -preset veryfast -crf 20 -profile:v high -level:v 4.1`, or `h264_v4l2m2m` if a self-test encode decodes cleanly (true on a Pi 4, not a Pi 5). H.264 at 1080p or less that needs no crop or cut is stream-copied.
6. **Audio:** two-pass EBU R128 `loudnorm` to I = −16 LUFS, TP = −1.5, LRA = 11, stereo AAC. The first pass measures; the second applies the measured values. Measured results land at −16.0 ± 0.4 LUFS. Normalization can be turned off per video, up until the job reaches the audio step.
7. Write MP4 with `+faststart`, strip metadata and subtitles, then make a thumbnail.

Disk safety: a job refuses to start if it would leave less than `RESERVE_GB` (4 GB) free.

### `tidy.py`: cut intros and outros, crop burned-in text

Early on, the vetting process *rejected* any clip with a title card, end screen or channel bug. That threw away a lot of good footage, so we switched to having those parts **cut or cropped automatically** instead.

- **Models:** PaddleOCR PP-OCRv3 text detection and recognition, exported to ONNX (Apache-2.0, in `duckworks/models/`), run with onnxruntime on 3 threads so one core stays free for playback.
- **Intros and outros:** the first and last 60 s are sampled at 4 fps, with text detection on every 4th sample (1 fps). A sample is a "card" when it is black or carries text outside the known overlays. A frozen picture alone doesn't count, because slideshows exist. The intro ends where 3 s of clean footage begin; the outro starts where clean footage last ends. Limits: never cut more than 45 s or 30% of the video from one end, always keep 8 s, and ignore cuts under 0.4 s.
- **YouTube hints:** SponsorBlock "intro" and "outro" segments, queried by hash prefix so the full video id isn't sent, and chapters named like intro, opening, outro, end screen or credits. Whichever cuts more wins, up to 120 s and still within 30%.
- **Overlays:** 60 text-detection samples across the whole video build a text map in 4×4 px cells. Text in the same cell in ≥ 50% of samples is a **watermark**. Text that recurs (≥ 8% of samples, coming and going at least 3 times) in the top 25% or bottom 35% band is **subtitles**.
- **Crop budget:** each overlay is removed by trimming the nearest edge (for a corner, whichever of the two edges is cheaper), but only if no edge loses more than 12% and at least 78% of the picture's area remains. Otherwise the overlay stays.
- **Library pass:** both debar and tidy also run over the existing library when the queue is idle, after a start time set in the `debar_start` / `tidy_start` settings, so a big batch can wait for the night. Old files are moved to trash for 6 hours before deletion. The first black-bar pass checked every video in about 4 minutes and re-encoded 15.

> **What tidy can't fix, so vetting must still reject it:** watermarks centered or faint and semi-transparent in the middle of the picture, captions in mid-frame, and videos that are a still image.

---

## 8. Playback, channels and the daily schedule

### Modes

| Mode | Behavior |
| --- | --- |
| `shuffle_all` | Random video from the whole library (in rotation only). |
| `shuffle_channels` | Plays N videos from one channel (`videos_per_channel`), then hops to a different random non-empty channel. Each channel uses its own order. |
| `single_channel` | Stays on one channel. |
| Follow schedule | The schedule's current block picks one of the three; time with no block plays `shuffle_channels`. Picking any mode by hand turns following off until "📅 Follow schedule" is picked again. |

- **Random** avoids anything in the most recent half of the pool and never repeats the current video.
- **Sequential** stores `cursor_video_id` per channel, so it survives reboots. It walks the full order, so it keeps its place even when the last-played video is taken out of rotation.
- **In rotation / out of rotation** (`videos.enabled`): the video stays in the library and can still be played with ▶ Play now, but shuffle and channels skip it.
- **Play now** sets a one-shot override, cleared when the TV reports it started (or failed).

### The daily schedule (`schedule.py`)

- Blocks like `{"start":"07:00","end":"09:30","mode":"single_channel","channel_id":3,"switch":"now"|"after"}`, the same every day, may cross midnight (`22:00–02:00`). They are validated minute by minute for overlaps.
- Times use the **Pi's time zone**, read from `/etc/localtime` (America/Chicago), whatever time zone the browser editing them is in, so the schedule always runs on Texas time.
- An asyncio task checks every 10 s. When the effective mode changes, it publishes `skip` (switch now: cut immediately, like a station changing programs) or `requeue` (switch after: let the current video finish, but drop the next one already lined up). Where two blocks meet, the incoming block's setting wins.

### Play history

The TV reports `/started` with `prev = {video_id, position, reason}`. The server closes the previous play as *finished, skipped, failed* or *interrupted* (for example after a TV restart). The panel groups plays by day, with today's count and total watch time. The last 5,000 plays are kept.

---

## 9. The TV player

The player is `static/player/index.html + player.css + player.js`, about 1,060 lines of plain JS.

### Gapless playback

- Two `<video>` elements: one plays while the other preloads the next suggestion. On `ended` they swap, and the player reports `/started`.
- A `preloadGen` counter is bumped when the programming changes, so a suggestion still in flight is dropped (the `requeue` command).
- Every video is shown with `object-fit: contain`: fit to the screen, never cropped or stretched.

### Blurred fill behind non-16:9 video

When the video's aspect ratio is more than 1% off the screen's, each frame is drawn into a **384×216 canvas** with `ctx.filter = 'blur(12px) brightness(0.55) saturate(1.3)'`. CSS then stretches the canvas to full screen behind the video. Drawing happens about every 30 ms from `requestVideoFrameCallback`, with a 40 ms interval as a fallback. Because the canvas is tiny and the filter runs on the GPU, the fill is live and cheap. The "over the video" info segment reuses the same canvas with a lighter blur.

### Watermark

Each channel's logo image, emoji or text is shown in a corner (🦆 by default). Size (0.5×–4× in 0.25 steps), corner, margin and opacity (80% by default) are set TV-wide and pushed live over SSE.

### Watchdog and resilience

- A stall check watches `currentTime`. Stuck or broken videos are skipped and reported to `/failed`; the panel shows "⚠️ errors" on that video. After 5 failures in a row the TV shows a message and keeps retrying.
- If the server is unreachable, it shows a friendly notice and keeps polling. A server restart mid-video is adopted through the heartbeat, so deploys don't interrupt the TV.
- An empty library shows a duck and "Add some from your phone or laptop at http://duckworkstv.local".
- The heartbeat reports position, fps and dropped frames. The panel's Now playing card shows the TV's live fps.

### Remote control

The Now playing card can restart the video, go back or ahead 30 s, pause or play, and skip. These go through SSE to the TV. A pause from the panel sets `userPaused`, so the watchdog doesn't resume it.

---

## 10. Weather: info panel, radar, info segment

All weather settings live on the panel's Settings tab and are stored as key/value settings. `tvinfo.DEFAULTS` is the single source of truth for each setting's default *and* type: a boolean default parses `"1"` / `"0"`, an int default parses an int, and so on. Changing a setting pushes a `display` event, and the TV re-renders within a second.

### 10.1 Weather data: Open-Meteo

- **Place search:** `https://geocoding-api.open-meteo.com/v1/search?name=…&count=8&language=en&format=json`. The chosen place `{name, region, lat, lon}` is stored as JSON in `weather_place`.
- **Forecast:** `https://api.open-meteo.com/v1/forecast` with:

```text
current = temperature_2m, relative_humidity_2m, apparent_temperature, weather_code, is_day, wind_speed_10m
hourly  = temperature_2m, precipitation_probability, weather_code, is_day
daily   = temperature_2m_max, temperature_2m_min, precipitation_probability_max, weather_code
temperature_unit = fahrenheit|celsius, wind_speed_unit = mph|kmh,
timezone = auto, timeformat = unixtime, forecast_days = 7
```

- **Caching:** asked at most every 10 minutes, with a 45 s timeout (Open-Meteo can take 20 s or more when busy). If it fails, data up to 3 hours old is served and a retry happens in 2 minutes. The TV asks the Pi, never Open-Meteo directly.
- **Icons:** WMO weather codes map to an emoji and words, with a night variant (☀️ by day, 🌙 at night). For example 0 Clear, 2 Partly cloudy, 45 Fog, 61 Light rain, 95 Thunderstorms.

### 10.2 Corner info panel

- Rows, top to bottom, each with its own on/off: time (12-hour), date and weekday, this month's calendar, current weather (icon, temperature with a small °F/°C marker on big temperatures only, humidity, wind), today's high, low and rain chance, the next 6 hours (temperature and rain chance), and radar.
- Settings: corner (never the watermark's corner; the server rejects a clash), width as a % of screen width (18% by default), margin from the edges, backing color (`#1c2410`), opacity (65%) and corner radius as a % of the width, so it scales with the panel.
- **Fit:** everything scales with the width. If the panel would run off the screen, or into a watermark on the same side, it shrinks to fit.
- Per channel, *Suppress side info* hides the panel while that channel is on.

### 10.3 Radar (`radar.py` and the player)

| Piece | Source and details |
| --- | --- |
| Radar pictures | The US NEXRAD reflectivity mosaic from the **Iowa Environmental Mesonet** (Iowa State). It's free, needs no key, updates every 5 minutes, and keeps old frames by time stamp, which is exactly what a "last hour" loop needs.<br>Newest time: `https://mesonet.agron.iastate.edu/data/gis/images/4326/USCOMP/n0q_0.json` → `meta.valid`<br>Tiles: `https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/ridge::USCOMP-N0Q-{YYYYmmddHHMM}/{z}/{x}/{y}.png` |
| Base map and labels | **Esri Dark Gray Canvas**, no key. `World_Dark_Gray_Base` goes under the radar and `World_Dark_Gray_Reference` (place names) on top:<br>`https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/{layer}/MapServer/tile/{z}/{y}/{x}` (note the order: y before x) |
| Rejected options | **RainViewer** stopped serving free tiles closer than zoom 7 in 2026, which is too coarse for one town. **CARTO** tiles now come stamped "API KEY REQUIRED". If Esri ever goes away, Stadia Maps' free tier (with a key) is the fallback. |
| Caching | The Pi proxies every tile through `/api/player/radar/tile/{kind}/{z}/{x}/{y}.png`. The cache is an in-memory LRU of 1,500 tiles (a few MB), zoom 3–11 only, images only. The frame list is refreshed at most every 2 minutes. If IEM doesn't answer, the newest frame is guessed as the clock time minus 10 minutes, rounded down to 5 minutes. |

- **Frames:** 13 pictures, 5 minutes apart: from 60 minutes ago to now.
- **Animation:** it plays from oldest to newest over 5 s, holds the newest for 3 s, and repeats. A time bar underneath reads *60 min · 45 min · 30 min · 15 min · Now* and turns yellow during the hold. A chip in the corner shows each frame's clock time.
- **Map geometry:** the map is 384×240 tile pixels (8:5), centered on the marker. A wide panel, or the segment's big radar, uses the next zoom level up at twice the pixels: the same area, sharper. Tiles are stitched into canvases per layer; each radar frame is its own canvas, and the animation swaps them.
- **Marker:** coordinates are pasted in the format `29.7752254°N, -97.6797214°W` and parsed; with no marker, the weather town is used. A yellow pulsing pin marks the spot.
- **Zoom:** a slider from "A few states (~800 km)" to "Close up (~50 km)", z = 6–10. The default is z = 8, "Around town (~200 km)".
- **When it shows:** Always, Never, or **When rain's forecast**: raining now (weather code ≥ 51) or a 30%+ chance in any of the next 6 hours. When hidden, it takes no room; the test panel went from 692 to 524 px tall.

### 10.4 The info segment ("Local on the 8s")

- **Timing:** every 10, 15, 20, 30 or 60 minutes, on a chosen minute (for example :08, :18, :28). It fires once per slot and not if the page loads after second 20 of that minute.
- **Modes:**
  - **Never.**
  - **On time, cutting in:** pauses the video, then resumes where it left off.
  - **Between videos:** once due, waits for the current video to end.
  - **Over the video:** on time; the video keeps playing, sound and all, dimmed and blurred behind the panels. The blur reuses the fill canvas, so it costs almost nothing.
- The corner panel and watermark are hidden during the segment. Any remote-control button ends it early. "Show the info segment now" runs it on demand. Per channel, *Suppress information segment* skips it on that channel.
- **Pages**, in order, each with a progress bar and slide-in animation:
  1. **Now and today** (30 s by default; ours runs 45 s): clock, current conditions, today's high and low, calendar, next 6 hours.
  2. **Radar and 7-day** (45 s, on by default): the last hour of radar, big, beside the week ahead. Each day shows an icon, a low–high bar drawn on *one scale for the whole week* (so a warm-up stands out at a glance), and the rain chance. It ignores the corner panel's radar setting and always shows radar.
  3. **Pilot weather** (20 s by default, ours runs 45 s; off by default): Section 11.

---

## 11. The VFR pilot weather page (in depth)

### 11.1 Origin and the hard rule

We wanted at-a-glance VFR information in the weather segment, so that John Cyrier walking past could think either "might be a good day to fly" or "looks like I'm keeping her in the hangar". The non-negotiable rule:

> **The page must never make the go/no-go call**
>
> - No "good day to fly", no verdicts, no green/red lights, no VFR/MVFR/IFR color coding.
> - Flight category, if shown at all, is **plain small text** (for example `MVFR`).
> - Color is allowed only to mark **change** (the altimeter's trend arrow), never good or bad.
> - **Every value is labeled with its source station**, so nobody mistakes a San Marcos reading for field conditions at 50R.
> - Show the data's age, and if the observation is over 90 minutes old, **say so** and dim the numbers rather than presenting them as current.

On our office TV we later changed the page header from "PILOT WEATHER" to the same 🦆 DUCKWORKS TV title as the other pages, so it reads as nerdy extras. At the clubhouse you can call it what it is.

### 11.2 Field and station facts (verified)

| Fact | Value and source |
| --- | --- |
| Field | Lockhart Municipal, **50R**, 29.8503 N, −97.6724, **elevation 532 ft** (OurAirports) |
| Runway | **18/36**, 4,001 × 75 ft, asphalt, lit. Crosswind math uses **true** headings 182° and 002°, because METAR winds are true. |
| Own weather station | **None.** 50R has no AWOS or ASOS. |
| Observation stations, in order of preference | **KHYI** San Marcos (~10–12 nm), then **KAUS** Austin-Bergstrom (~25 nm), then **KBAZ** New Braunfels (~20 nm). The first one with a report under 90 minutes old is used; if none, the first one with any report. |
| TAF | KHYI's if valid now (its TAF is **part-time**), otherwise KAUS's. |

*The engineer adapting this for another field changes only `FIELD`, `OBS_STATIONS` and `TAF_STATIONS` at the top of `aviation.py`.*

### 11.3 Data sources (all free, no key)

| Data | Endpoint and parameters | Kept for |
| --- | --- | --- |
| METAR (last 4 h, for the trend) | `https://aviationweather.gov/api/data/metar?ids=KHYI,KAUS,KBAZ&format=json&hours=4` | 3 h |
| TAF | `…/api/data/taf?ids=KHYI,KAUS&format=json`; first with `validTimeTo > now` | 12 h |
| Next 6 hours for the field | `https://api.weather.gov/points/29.8503,-97.6724` → `properties.forecastGridData` (cached URL) → gridpoint series `ceilingHeight`, `visibility`, `windDirection`, `windSpeed`, `windGust`, `probabilityOfThunder`, `skyCover` | 6 h |
| Winds aloft at 3k and 6k ft | `https://api.open-meteo.com/v1/forecast` with `models=gfs_seamless`, `wind_speed_unit=kn`, hourly `wind_speed` / `wind_direction` / `geopotential_height` / `temperature` at 1000, 975, 950, 925, 900, 850, 800, 750 and 700 hPa, `forecast_hours=3`, `past_hours=1` | 6 h |
| SIGMETs | `…/api/data/airsigmet?format=json` | 3 h |
| AIRMETs (G-AIRMET) | `…/api/data/gairmet?format=json&type=airmet` | 3 h |
| Sunset, civil twilight | Computed on the Pi (NOAA equation) | n/a |

> **Winds aloft gotcha:** the original plan used aviationweather.gov's `/api/data/windtemp` (FB winds-aloft tables). They were **retired in November 2026 along with the NAM model**, and the endpoint now returns an error. The page uses GFS through Open-Meteo instead and labels it "GFS model", so nobody mistakes it for an official FB forecast.

All requests send `User-Agent: DuckWorksTV (home TV weather)` and `Accept: application/json`, with a 25 s timeout. The Pi refreshes at most every 10 minutes (`REFRESH = 600`), under a lock, when the TV asks. Each part refreshes independently: if one source fails, its last good copy is kept until its "kept for" time runs out, and the page simply leaves that part out after that.

### 11.4 Computations

#### Ceiling
The lowest layer with cover `BKN`, `OVC` or `OVX` and a known base, or the vertical visibility (`VV`; values under 100 are in hundreds of feet). If there's no ceiling, the page shows the lowest layer (for example `"SCT 4,500 · No ceiling · lowest layer"`), or `CLR` if no clouds are reported.

#### Visibility
Parse `"10+"` → 10 with a plus flag, `"1 1/2"` → 1.5, `"1/2"` → 0.5, and strip `SM`. Display `10+ SM`, `6 SM`, plus the weather string (`HZ`, `BR`, `-RA`) or "No weather reported".

#### Altimeter and 3-hour trend
```text
inHg  = altim_hPa × 0.0295300   (rounded to 0.01)
trend = inHg(now) − inHg(same station's report 2.5–3.6 h earlier)
arrow: ↑ if trend ≥ +0.02, ↓ if ≤ −0.02, else → (flat arrows aren't colored)
```

#### Density altitude (for 50R's elevation, using the station's temperature and altimeter)
```text
pressure_alt = 532 + (29.92 − altimeter_inHg) × 1000
isa_temp_C   = 15 − 1.98 × pressure_alt / 1000
density_alt  = pressure_alt + 118.8 × (temp_C − isa_temp_C)      → rounded to 100 ft
```

#### Wind components (both runway ends)
```text
for each end in (18 → 182° true, 36 → 002° true):
    a          = radians(wind_dir − end_heading)
    head       = round(speed × cos a)          (negative = tailwind)
    cross      = round(|speed × sin a|), from "right" if sin a > 0 else "left"
    gust_cross = round(|gust × sin a|)         (when gusting)
display: "Rwy 18: 7 kt head, 9 kt cross R, gusts 15"
```

A small SVG shows the runway from above (north up, rotated to its true heading, numbers 18 and 36) inside a compass ring, with the wind arrow drawn blowing *from* the reported direction. Variable or calm wind draws no arrow.

#### NWS gridpoint expansion
NWS gridpoint values come as ISO-8601 intervals, for example `"2026-11-23T17:00:00+00:00/PT3H": value`. Each is expanded into one value per hour start, handling `P1D`, `PT3H` and `P1DT6H`. Then, for each of the next 8 whole hours (6 are shown):

- **Ceiling:** meters × 3.28084, rounded to 100 ft. The NWS sends a tiny or negative ceiling to mean "no ceiling"; treat ≤ 0 as none.
- **Visibility:** meters ÷ 1609.344, one decimal. Wind and gust: km/h × 0.539957 → knots. Thunder: the % as given.

#### Winds aloft interpolation
1. Take the hourly sample nearest to now.
2. For each pressure level, convert the geopotential height to feet, and wind direction and speed to u/v components (`u = spd·sin θ`, `v = spd·cos θ`).
3. Sort by height. For 3,000 and 6,000 ft, find the two levels that bracket the altitude and linearly interpolate u, v and temperature.
4. Convert back: `direction = atan2(u, v)` in degrees, rounded to 10° (0 becomes 360); `speed = hypot(u, v)`.

*Interpolating u/v rather than direction avoids the 350°→010° wraparound bug.*

#### Advisories: only when one covers the field
- **SIGMETs:** valid now, polygon of at least 3 points. Show it if the field is inside the polygon, or for **convective** SIGMETs, within **25 nm** of its edge. Distance to the edge is computed on a flat local projection (1° lat = 60 nm, 1° lon = 60·cos(lat) nm), as the closest point on each segment. The text is factual: `CONV SIGMET 45E`.
- **G-AIRMETs:** valid time within 90 minutes of now; hazards `TURB-LO/HI`, `LLWS`, `SFC_WND`, `IFR`, `MT_OBSC`, `ICE`; field inside the polygon (ray casting). Text such as `AIRMET TANGO: MOD TURB BLW 080` or `AIRMET SIERRA: IFR`, deduplicated.

#### Sunset and end of civil twilight
NOAA's simplified solar equations: the fractional year γ, the equation of time, the declination, and the hour angle for zenith 90.833° (sunset) and 96° (civil dusk). Setting time in minutes from UTC midnight is `720 − 4·(lon − HA) − eqtime`. After civil dusk, tomorrow's times are shown. The calculation has no network dependency.

### 11.5 Page layout (1920×1080)

*A sketch of the real page; the numbers are made-up examples.*

```text
┌ DuckWorks TV ─────────────────────────── 50R Lockhart Muni · 532 ft · Rwy 18/36 ┐
│ Observed 2153Z at KHYI San Marcos, 11 nm from 50R · 23 min ago             MVFR │
├─────────┬──────────┬──────────────────────────┬──────────┬──────────┬───────────┤
│ CEILING │ VISIBIL. │ WIND   (runway graphic)  │ TEMP/DEW │ DENS ALT │ ALTIMETER │
│ BKN4,500│ 10+ SM   │ 190° 12G22 kt            │ 24°/19°C │ 2,800 ft │ 30.02 ↓   │
│ ft AGL  │ HZ       │ Rwy 18: 12 head, 2 cross │ Spread 5°│ at 50R   │ −0.04 3 h │
│ KHYI    │ KHYI     │ Rwy 36: 12 tail, 2 cross │ KHYI     │ KHYI t&a │ KHYI      │
├─────────┴──────────┴──────────────────────────┴──────────┴──────────┴───────────┤
│ NEXT 6 HOURS · NWS forecast for 50R      4PM   5PM   6PM   7PM   8PM   9PM      │
│   Ceiling                                None  None  4,500 3,000 3,000 2,500    │
│   Visibility                             10+   10+   10+   6 SM  6 SM  5 SM     │
│   Wind, kt                               190°12G22 …                            │
│   Thunder                                0%    0%    10%   20%   20%   10%      │
├─────────────────────────────────────────────────────────────────────────────────┤
│ [AIRMET TANGO: MOD TURB BLW 080]   (advisory chips appear only when relevant)   │
├───────────────────┬───────────────────────┬─────────────────────────────────────┤
│ Daylight          │ Winds aloft · GFS     │ KHYI 232153Z 19012G22KT 10SM …      │
│ Sunset   5:34 PM  │ 3,000 ft 200° 25 kt   │ TAF KAUS 231720Z 2318/2424 …        │
│ Twilight 5:59 PM  │ 6,000 ft 220° 30 kt   │ (raw METAR and TAF, monospace)      │
└───────────────────┴───────────────────────┴─────────────────────────────────────┘
```

- **Units:** temperatures in °C (aviation convention), wind in knots, visibility in SM, altimeter in inHg, heights in feet, and the observation time in Zulu with the local age next to it.
- **Fit:** big numbers shrink one pixel at a time until they fit their tile (a 12,000 ft ceiling or −12°/−15° is wider than "10+ SM"). The same goes for strip cells and key/value rows.
- **Stale:** over 90 minutes, the "now" row gets a dimmed class, and a note reads `"KHYI's latest report is 2 h 10 min ago. These are not current conditions."`
- **No data:** `"Aviation weather isn't available right now."` Never zeros or blanks that could be misread.
- It was tested with live data and with a made-up stormy case (gusts, a broken layer, 1½ SM in rain and mist, below-freezing temperatures, three advisories, a 2½-hour-old report). Everything fit at 1080p.

### 11.6 Rebuilding just the pilot page

If you only want a weather display, the pilot page is a self-contained unit: `aviation.py` (about 390 lines, depends only on `httpx`), one route returning `aviation.data()` as JSON, and the `pilotPage()` / `runwayGraphic()` / `fitPilot()` functions plus the `.pilot` CSS from the player. A minimal kiosk is a Pi running Chromium on a page that rotates the three segment pages forever. It needs no ingest, database or channels.

---

## 12. Operations: deploy, update, backup, Wi-Fi

### Deploying code

```bash
.\deploy.ps1              # Windows: tar app/ → scp → ssh "sudo duckworkstv-update"
./deploy.sh [host]        # macOS / Linux
.\deploy.ps1 -Rollback    # swap back to /opt/duckworkstv/app.prev
.\deploy.ps1 -Force       # install even while a job is converting (that job restarts)
```

- `duckworkstv-update` refuses while a job is uploading, downloading or processing, because the restart would throw that work away.
- It installs any new requirements, keeps the previous version as `app.prev`, and restarts the server (a couple of seconds, no reboot).
- The TV player restarts *only* if its own files changed. Otherwise the TV keeps playing and adopts the restarted server through its heartbeat.
- It rejects junk: no `duckworks/main.py`, no install.
- Windows PowerShell 5.1 mangles binary pipes, so the script goes through a temporary `.tgz` file.

### Moving to a USB SSD

`sudo duckworkstv-move-to-ssd /dev/sda` copies the whole running system while the TV plays, stops the server for a final sync, gives the SSD new partition ids, and sets the bootloader to try USB first, then the SD card. It refuses on a USB 2 link (480 Mb/s) and waits for idle if a conversion is running. We ran it overnight as a transient systemd unit. The SD card is left unchanged as a fallback.

### The Wi-Fi saga (read this before deploying anywhere)

1. **First boot:** Wi-Fi stayed off because base Pi OS ships NetworkManager state with `WirelessEnabled=false`. Fixed in the build, plus an unblock service on every boot.
2. **Silent dropout:** the TV kept playing, but the panel became unreachable. NetworkManager still said "connected"; the `brcmfmac` chip had stopped passing traffic, a known fault when power saving is on. Fix: `wifi.powersave=2` in a NetworkManager drop-in, `autoconnect-retries=0` (retry forever; the default gives up after 4 tries), and the ping-based watchdog timer.
3. **Lesson:** "site down, TV playing" means a network problem, not an app problem, because the player is served from `127.0.0.1`.

For several networks (as on our second unit), add extra NetworkManager profiles with priorities. Open networks need no password. The build script currently supports a single network; the others were added with `nmcli`.

### Useful commands on the Pi

```bash
systemctl status duckworkstv duckworkstv-player
journalctl -u duckworkstv -f             # server: downloads, conversions, weather lookups
journalctl -u duckworkstv-player -f      # Chromium / cage
sudo systemctl restart duckworkstv-player
vcgencmd get_throttled                   # 0x0 = power OK
sudo duckworkstv-backup --list | sudo duckworkstv-restore 2026-11-05
sudo systemctl start duckworkstv-ytdlp-update
```

---

## 13. Testing approach

- **Dev and test VM:** a WSL Debian 13 distro runs the same server on `:8080` with data in `/srv/dwtest` (`tools/vm-run.sh`). The panel and player are checked in a browser, and screenshots come from a headless-Chromium script over the DevTools protocol (load the URL, wait, run JS, screenshot). The page cache (`lru_cache` on `_page`) means the server must restart for HTML, JS or CSS changes to show.
- **Media coverage:** YouTube at 1080p60 and 240p, Sintel (a 1.1 GB direct download), zipped Blender mirrors, a 4K 10-bit HEVC upload with 5.1 audio, and vertical, 4:3, ultrawide and 360p clips. Loudness was measured after ingest.
- **Unit tests:** `tools/test_scheduler.py` (11 cases: modes, sequential cursor, out-of-rotation skipping), `tools/test_schedule.py` (blocks, midnight wrap, overlaps).
- **Shell scenario tests** in `tools/`: duplicates, history, playlists, queue settings, watermark, live schedule switching, update and rollback, backup and restore, SSD move.
- **Image checks:** an arm64 chroot (imports, ffmpeg, Chromium, units, no world-writable files, clean fsck), and a boot of the image's root filesystem under `systemd-nspawn`: the server comes up as `duck` on `:80` in about 20 s. QEMU's raspi4b machine can't boot this userspace, so nspawn is the boot test. The TV player, Wi-Fi and HDMI need real hardware.
- **Weather:** live-data runs plus injected extreme cases (the stormy pilot case, no-weather fallbacks, a clear sky with an empty radar layer checked by zooming out to see echoes elsewhere).

> **`AGENT`** After every deploy: confirm the service restarted, the version string, that `/api/state` shows `player_online: true`, and that the next segment ran by watching heartbeats or logs. Say explicitly when you could not see the actual screen.

---

## 14. Finding and vetting videos

Most of our TV's content came from agent sessions that searched YouTube, downloaded small copies, built contact sheets and checked every clip before anything reached the TV. Batches so far: anime robots (32 clips), US rocket launches, fighter jets and warbirds (several rounds, including WWII, next-gen, cancelled prototypes, bombers and Navions), ducks (two batches; the second had 50 clips and was fully automated), and a secular holiday set (9 cartoons are on the TV; 32 clips totalling 2 h 12 min were recommended).

### 14.1 The pipeline

```text
queries.tsv ─► search.sh ─► raw.tsv ─► filter.py ─► cands.tsv ─► (agent shortlists) ─► picks.txt
  yt-dlp "ytsearchN:“" --flat-playlist --print "%(id)s\t%(duration)s\t%(view_count)s\t%(channel)s\t%(title)s"
  (metadata only, no downloads; 3–6 queries in parallel is OK for search pages)

picks.txt ─► vet.sh (ONE at a time, 6–20 s sleeps, stop on "not a bot") ─► 144p–720p copy + info.json
          ─► contact sheets + analysis (analyze2.py) ─► subagent visual review ─► verdicts.tsv
          ─► preview board (local http) ─► human vets ─► deliver.sh ─► POST /api/jobs or /api/upload”
```

### 14.2 Search and filter

- **Name specific scenes, models or species**, not "compilation". For example "unicorn vs sinanju", "bufflehead duck", "F-22 demo", "Falcon 9 launch from beach". Scene uploads tend to be raw cuts. When English results come back subtitled, add Japanese queries to reach raw rips.
- **Favor older uploads:** run each query twice, once with YouTube's `before:2022-01-01` operator, to avoid AI-generated videos. Flat search results have no upload date; it comes from `info.json` later.
- **Filter by regex** on title and channel: drop shorts, reactions, vlogs, how-tos, "top 10", compilations, lyrics, karaoke, ASMR, "8 hours", news and big media channels (they brand their clips), kids' channels, and AI keywords (`ai, sora, veo, kling, midjourney, generated`). For holiday content we also dropped religious terms, to keep it secular.
- **Duration window:** 25 s to 8 minutes for ducks. Longer videos are fine if they will be split into 5–10 minute parts, or if only an 8-minute window is used.
- **Score** by log(views) plus a bonus for pre-2022 and for appearing in several searches.

### 14.3 Visual checks (ffmpeg)

| Sheet | How | Catches |
| --- | --- | --- |
| Full-frame contact sheet | `fps=1/2…1/8`, `scale=192:108`, `drawtext` timestamp, `tile=12x8` (or ~30 frames per clip, 6×5) | Nudity, gore, intros, HUD, wrong subject, personal footage |
| Bottom strip | Crop the bottom 30%, one every 1–2 s, tiled | Subtitles and lower-third captions |
| Head and tail | First and last 10 s at 1 fps, as **separate images**. A single "headtail" filter only captured the opening. | Title cards, end screens, "subscribe" cards, fades to long black |
| Temporal mean | `tmix=frames=60` over evenly spaced frames, contrast boosted | **Static corner bugs and faint watermarks** (they stay sharp while the scene blurs away), burned-in subtitle bands, and **still-image videos** (the mean is as sharp as a single frame) |

YouTube storyboards (`-f sb0`) came back corrupted in November 2026; download a real low-res stream instead.

### 14.4 Automated analysis (`analyze2.py`, duck batch 2)

- **Real frame rate:** per-frame differences against the local 90th percentile (15-frame window). A frame whose difference is under 25% of it counts as a repeat. Real fps = fps × (1 − repeat share). **Below 20 rejects.** This catches fake slow-motion: a 30 fps clip slowed 4× plays at 7.5 real fps.
- **Still runs:** more than 5 s with no change means a title or end card (or a still-image video).
- **Sharpness:** detail lost by a 2× down-and-up resample. Low means it was upscaled from low resolution.
- **OCR** (RapidOCR) on frames every 3 s and on the mean frame. Any text rejected in batch 2; now that `tidy.py` exists, edge text is acceptable.
- The app's own `debar.detect`, to report the picture left after cropping.
- **Narration check:** faster-whisper on the audio, fed ffmpeg-decoded PCM. Speech means commentary.

### 14.5 Subagent review

Batches of 10–25 clips go to parallel review subagents. Each gets the sheet paths and the rules, and returns one line per clip in a fixed format:

```text
<id> PASS|FLAG|REJECT — <reason with timestamps> — <what it shows + quality>
```

Reviewers must state which images they did *not* open (coverage gaps). The main agent consolidates the verdicts, dedupes copies of the same scene (keeping the cleanest, highest-resolution one) and builds the board.

> **Concurrency gotcha:** two subagents appending to the same `verdicts.tsv` produced malformed lines. Give each reviewer its own output file and merge afterwards.

### 14.6 Preview board and delivery

- **Serve the board over local http** (`python -m http.server`), **not file://**. YouTube embeds fail from file:// with "Error 153". Each card shows the thumbnail, title, channel, length, upload date (green before 2022), resolution, sheets and a one-line vetting note, with filters for group and status and a running total runtime.
- Deliver links with `POST /api/jobs {"urls":[…],"normalize":true,"channel_ids":[N]}`; the Pi downloads 1080p itself, and tidy runs there. For videos that need splitting, download 1080p locally, cut on keyframes into equal 5–10 minute parts (`ffmpeg -f segment -segment_times`), and upload each part with `POST /api/upload?filename=…&channels=N`.
- Expect copyright blocks: official Disney, Warner and Peanuts uploads returned "This video is not available", and the Pi would hit the same blocks.

### 14.7 Content rules we settled on (reuse or change them)

| Rule | Where it came from |
| --- | --- |
| No burned-in subtitles, watermarks, corner bugs, intros or outros the uploader added, narration, reaction cams or game HUD | The base prompt |
| Nothing sexual or lewd (no fanservice, bikinis). Moderate violence, guns and blood are fine; detailed gore is not | Robots batch |
| Avoid branded official channels (Netflix Anime, Crunchyroll, Movieclips, RetroCrush): they add intros and end cards | Robots batch |
| Animals: wildlife or park footage only; no farm, backyard, pet care or how-to | Ducks |
| Reject still photo + audio uploads ("duck sounds") | One slipped through to the TV and was deleted |
| Reject low resolution and fake slow-motion (real fps < 20) | Ducks batch 2 |
| Rockets: only successful launches (no failures as decoration), no weapon missiles, telemetry overlays OK | Rockets |
| No swastikas: WWII footage needs a close look at German aircraft | Jets |
| No still album art, no plain-text lyric videos (animated specials with sing-along lyrics are OK), no footage centered on strangers' personal lives (family trips, tourists, vlogs). Crowds are fine | Holiday |
| No AI-generated clips; prefer uploads from before 2022 | Holiday |
| Don't reject for intro/outro cards or edge overlays; tidy.py cuts and crops them. Still reject centered or faint mid-frame watermarks, mid-video captions and stills | tidy.py (2 Dec) |
| Split anything over 10 minutes into 5–10 minute parts | Holiday |

---

## 15. Prompts for Claude or another agent

These are ready to paste. The first is the generic prompt we refined with Claude during our first batch (anime robots), which was then reused for rockets, jets and ducks. The others build on it with what was learned later.

### 15.1 The original generic clip prompt (as used)

```text
Find me 15–25 YouTube clips of {TOPIC}.

Every clip must be a straight cut of footage:
- No burned-in subtitles or captions in any language.
- No watermarks, channel logos or corner bugs, including faint ones.
- No intros, outros, end cards, title cards or uploader-added credits.
- No narration, commentary, reaction cams, overlays or edited-in memes.
- No game HUD or menus.
- Avoid branded official channels (Netflix, Crunchyroll, Movieclips, etc.).
- Nothing sexual or lewd.
- Moderate violence, including guns and blood, is fine. No detailed gore.

Vet every candidate:
1. Download a low-res copy and tile a frame every 2–4 s into contact sheets. Check for nudity, gore,
   watermarks, intros/outros and HUD.
2. Tile the bottom ~30% of the frame every 1–2 s to catch subtitles.
3. Check the first and last 10 s for intros and end cards.
4. Reject on any hit, or flag it with a timestamp.

Deliver:
- A viewer page served over local http (not file://), with a one-line vetting note per clip.
- A plain URL list in page order.
- Total runtime.
```

*Topic-specific rules go as plain sentences after the last block, for example "no weapon missiles", "telemetry is fine" or "no farm/care videos".*

### 15.2 Improved version (recommended): adds everything learned since

```text
Find {N} YouTube clips of {TOPIC} for an ambient office TV channel. Work autonomously.

The TV adds its own watermark and automatically cuts intro/outro cards and crops small edge overlays,
so judge the FOOTAGE. Every clip must be:
- Real footage of {TOPIC} as the main subject the whole way through. No still image over audio,
  no slideshow of photos, no AI-generated video. Prefer uploads from before 2022.
- Free of burned-in subtitles or captions mid-frame, and of watermarks that are centered,
  large or semi-transparent across the picture (small corner bugs are OK; they get cropped).
- Free of narration, commentary, reaction cams, talking heads, listicle/countdown overlays,
  memes, game HUD or menus.
- Not centered on specific people's personal lives (family trips, "my kids", vlogs, tourists
  posing). Crowds and passers-by are fine.
- Nothing sexual or lewd. Moderate violence is fine; no detailed gore.
- At least 720p, and a real frame rate of at least 20 fps (reject fake slow-motion made by
  slowing 30 fps footage).
- 25 s to 10 min long; anything longer will be split into 5–10 min parts, so say where.
{TOPIC-SPECIFIC RULES AS SENTENCES}

How to work:
- Search with yt-dlp flat searches ("ytsearch25:", metadata only). Use specific queries
  (models, species, scenes, places), and run each once more with "before:2022-01-01".
- Filter titles/channels: drop shorts, compilations, top-10s, reactions, vlogs, how-tos, news and
  big media channels, kids' channels, lyrics/karaoke, ASMR, "10 hours", AI keywords.
- Download vetting copies at 360p STRICTLY ONE AT A TIME with 6–20 s random sleeps. Never use
  cookies. If yt-dlp says "confirm you're not a bot", stop all YouTube traffic and tell me.
- For each clip make: a full contact sheet (~30 frames with timestamps), the bottom 30% every
  1–2 s, the first and last 10 s as separate sheets, and a temporal-mean frame (ffmpeg tmix)
  to expose static logos, subtitle bands and still images.
- Review sheets in batches with subagents. Each returns one line per clip:
  " PASS|FLAG|REJECT — reason with timestamps — what it shows + quality",
  and lists any images it didn't open. Each subagent writes its own file.
- Drop near-duplicates of the same scene; keep the cleanest, highest-resolution copy.

Deliver:
- A preview board served over local http (not file://): thumbnail, title, channel, length,
  upload date, resolution, sheets, one-line verdict, filters by group and status, total runtime.
- A plain URL list in board order, and what came up empty and why.
- Do NOT add anything to the TV or create a channel until I've reviewed the board.
```

### 15.3 Aviation version for your clubhouse TV

```text
{Use 15.2 with TOPIC = "general aviation and classic aircraft", N = 40, plus these rules:}

Mix: Cessna/Piper/Beechcraft/Mooney trainers and singles, Navions, Cubs and taildraggers,
warbirds (P-51, T-6, Corsair, B-17, B-25), aerobatic airshow routines, seaplanes and
backcountry STOL, glider and balloon flights, and scenic Texas Hill Country flying.

- Only uneventful flights: no crashes, accidents, incidents, emergencies, "close calls",
  go-around fails, gear-up landings or near misses, even if nobody got hurt.
- No pilot vlog narration or talking-head cockpit cams. Engine and wind sound, and normal ATC
  radio audio, are fine. In-cockpit footage is fine if it's about the view and the flying.
- Flight-sim footage only if it's clearly labeled and photoreal, and never with sim HUD/menus.
- No military weapons releases, strafing or combat. Airshow pyrotechnics are fine.
- WWII aircraft: check for swastikas or other insignia on German aircraft and reject them.
- Prefer cinematic air-to-air, ground-to-air and wingtip/tail camera shots; reject shaky
  phone footage unless the aircraft is rare.
```

### 15.4 Autonomous add-to-TV version (what duck batch 2 used)

```text
Add {N} more {TOPIC} clips to DuckWorksTV with the same criteria as last time, plus: avoid
low-res videos and low real frame rates (e.g. "slo-mo" filmed at 30 fps that plays at 7.5 fps).
Automatically add the clips to the TV and work autonomously.

Upload with POST http://{tv-host}/api/jobs {"urls":[...], "normalize": true, "channel_ids":[{ID}]},
in batches of ~10, and watch GET /api/jobs until they are done. Skip anything that ends up as a
duplicate. When finished, report: clips added, total runtime, rejects by reason, and anything that
failed to download.
```

### 15.5 Prompt for a coding agent to rebuild the system

```text
Build "{NAME}TV": a Raspberry Pi 5 that plays videos on a TV like a TV channel, with a web panel
where people add videos and a weather segment that includes a VFR pilot weather page for {FIELD}.
Use the attached guide (from DuckWorksTV) as the specification; follow its build order
(Section 16) as milestones, and its numbers (thresholds, URLs, formulas) unless I say otherwise.

Ground rules:
- Develop and test in a dedicated Linux VM or WSL distro; don't touch my other environments.
- Never write to an SD card or disk without me present; confirm the disk first.
- Stack: Python FastAPI + SQLite + plain HTML/CSS/JS (no build step); Chromium kiosk under cage.
- All weather sources must be free and keyless, cached on the Pi, labeled with their source.
- Pilot page: NEVER make a go/no-go call. No verdicts, no VFR/IFR colors; flight category as plain
  small text; color only for trend arrows; every value labeled with its station; stale (>90 min)
  data clearly marked.
- After each milestone: show me screenshots from a headless browser at 1920x1080, list what you
  tested and what you could not test (anything needing real hardware).
```

### 15.6 Review-subagent prompt (for one batch)

```text
You are reviewing contact sheets for {K} YouTube clips for an office TV channel about {TOPIC}.
For each id in {LIST}, open sheets/{id}_full.jpg, _bottom*.jpg, _head.jpg, _tail.jpg and
_mean.jpg. Ignore the yellow timestamps; they're ours.

Reject for: {RULES}. A sharp mean image means a static logo (look at its corners) or a still
video. Small corner logos and intro/outro cards are OK (they get cut automatically) but mention them.

Write exactly one line per clip to {OUT_FILE} (your own file; don't touch others):
  PASS|FLAG|REJECT —  —
Then reply with the counts and a list of every image you did NOT open.
```

---

## 16. Build order

A suggested order, where each step ends with something visible and a check that it works. Skip whatever you don't want: a weather-only display needs steps 1, 2, 6, 7 and 9.

| # | Phase | Build | Acceptance check |
| ---: | --- | --- | --- |
| 1 | Skeleton | FastAPI app, SQLite schema with migrations, settings table, config from env vars, static panel and player pages, SSE broker. | `GET /` and `/player` load; a test SSE event reaches the player. |
| 2 | Player basics | Two-video gapless playback, `/next` and `/started`, `object-fit: contain`, watermark, watchdog, heartbeat, empty-library screen. | Three local test clips play back to back with no black gap; a broken file is skipped and reported. |
| 3 | Ingest | Upload and links, yt-dlp, dedupe (id + SHA-256), ffprobe, libx264 conversion, two-pass loudnorm, thumbnails, queue UI with progress. | A 4K HEVC file ends up as 1080p H.264 at −16 ± 0.5 LUFS; the same file twice gives a ♻️ row. |
| 4 | Channels and modes | Channels CRUD, ordering, modes, sequential cursor, in/out of rotation, play now, history. | Scheduler unit tests pass; a sequential channel resumes in place after a server restart. |
| 5 | Schedule | Blocks, overlap validation, midnight wrap, now/after switching, Pi time zone. | A block starting in 2 minutes switches the TV on time, in both switch modes. |
| 6 | Weather and panel | Open-Meteo place search and forecast cache, corner info panel with fit logic, settings UI. | The panel stays on screen at every width and every corner; it shows the last data when offline. |
| 7 | Radar and segment | IEM and Esri tile proxy, 5 s play / 3 s hold loop, timeline; segment timer, the three modes, pages 1–2. | Measured loop timing is 5.0 s / 3.0 s; the segment fires on the chosen minute; "over the video" keeps the sound. |
| 8 | Tidy and debar | Black-bar detection and crop; ONNX text detection; intro/outro cuts; overlay crops within budget; idle library pass. | Letterboxed 4:3 test clips lose their bars; a clip with an end card loses it; nothing is cut beyond the limits. |
| 9 | Pilot page | Section 11 in full. | Matches a hand calculation for density altitude and crosswind; the stormy fixture fits at 1080p; a stale fixture shows the warning. |
| 10 | Image and ops | build-image.sh, kiosk launcher, systemd units, Wi-Fi fixes, deploy/update/rollback, backups, yt-dlp timer. | nspawn boot brings up the server; a real Pi boots into playback; pulling the router's power for 5 minutes recovers without help. |

---

## 17. Gotchas and lessons learned

| Area | Problem → fix |
| --- | --- |
| Power | A 100 W PD charger still gives 5 V / 3 A: undervoltage and a solid red LED on reboot → use the official 27 W supply. |
| HDMI | The picture appeared shifted, and the wrong port had sound → make the launcher port-agnostic and pick audio from the connected port; request 1080p60 but force neither port on. |
| Cursor | A mouse pointer in the middle of the TV → a transparent 1-pixel Xcursor theme. |
| Wi-Fi | Disabled on first boot; later a silent hang with power save on → NetworkManager state fix, `wifi.powersave=2`, infinite retries, a ping watchdog. |
| Chromium | A "restore pages?" bubble after power loss → clear the crash flags in Preferences before launch. |
| Codecs | The Pi 5 has no H.264 encoder (only HEVC decode) → libx264 veryfast at Nice 10; prefer H.264 sources from yt-dlp so most videos are stream-copied. |
| Deploys | A restart killed a running conversion → refuse while busy, `--force` to override; the player restarts only when its files change. |
| Windows to Pi | Files from a Windows drive arrive as mode 0777; PowerShell 5.1 corrupts binary pipes; Imager's CLI hangs → explicit modes in rsync, a temporary `.tgz`, a raw-write script with read-back verification. |
| Weather APIs | FB winds aloft retired (Nov 2026); RainViewer limited to zoom 7; CARTO wants a key; Open-Meteo is sometimes slow → GFS through Open-Meteo, IEM radar, Esri tiles, 45 s timeouts and serving stale data on errors. |
| Aviation data | KHYI's TAF is part-time → fall back to KAUS. METAR wind is true → use true runway headings. The NWS sends a negative ceiling for "none". Winds must be interpolated as u/v. |
| Black bars | Dark scenes look like bars; a watermark in a bar blocks detection → keyframe percentiles (97%), a same-size rule for opposite bars, leaving uncertain cases alone. |
| Calendar UI | The today marker pushed its number down a row → style the marker without changing the line box. |
| Layout | Segment panels overlapped at some sizes → measure and shrink to fit after rendering, for every panel. |
| YouTube | A 10-thread probe got the whole office IP bot-blocked for about an hour → one at a time, with sleeps, no cookies, stop on the first block. |
| Vetting | Storyboards came back corrupt; a single head/tail filter missed the tail; parallel writers corrupted a TSV → real low-res downloads, separate sheets, one output file per reviewer. |
| Two units on one network | Both named `duckworkstv` would clash over mDNS → give each its own hostname (our second unit is `justducks`). |

---

## 18. Appendix

### A. Repository map

| Path | What |
| --- | --- |
| `app/duckworks/*.py` | The server (Section 6). `models/` holds the PP-OCRv3 ONNX models (Apache-2.0, see `NOTICE`). |
| `app/duckworks/static/panel/` | The web panel: index.html, panel.css, panel.js (~2,050 lines together). |
| `app/duckworks/static/player/` | The TV player: index.html, player.css, player.js (~1,480 lines together). |
| `pi/build-image.sh`, `pi/rootfs/` | Image build, systemd units, kiosk launcher, update, backup, restore, SSD move and Wi-Fi watchdog scripts. |
| `deploy.ps1`, `deploy.sh` | Push code to the Pi. |
| `secrets/` | Private: device password, SSH key, Wi-Fi (`device.env`). `make-secrets.sh` makes new ones and never overwrites. |
| `tools/` | VM run scripts, boot tests, scenario tests, unit tests. |
| `duck-videos/scripts/`, `holiday-videos/scripts/`, `rocket-videos/scripts/` | Clip search, filter, download, analysis, board and delivery scripts (Section 14). |
| `HANDOFF-vfr-slide.md` | The original pilot page brief. |

### B. TV display settings and defaults (`tvinfo.DEFAULTS`)

| Setting | Default | Setting | Default |
| --- | --- | --- | --- |
| `watermark_show` / `corner` | `true` / `br` | `info_show` / `corner` | `false` / `tr` |
| `watermark_opacity` | 80 % | `info_width` | 18 % of screen |
| `watermark_size` | 2.0 (0.5–4, 0.25 steps) | `info_bg` / `opacity` / `radius` | `#1c2410` / 65 % / 6 % |
| `watermark_margin` | 4 % of height | `info_margin` | 4 % of height |
| `info` rows: `time`, `date`, `calendar`, `weather`, `today`, `forecast` | all `true` | `radar_mode` / `radar_zoom` | `rain` / 8 |
| `segment_mode` | `never` | `segment_every` / `segment_at` | 10 min / `:08` |
| `segment_seconds` | 30 | `outlook_show` / `seconds` | `true` / 45 |
| `pilot_show` / `seconds` | `false` / 20 | `weather_units` | `f` |

*On our TV, the segment pages currently run 45 s each (2 min 15 s in total), with the pilot page on.*

### C. Other settings (`db.DEFAULT_SETTINGS` and friends)

`playback_mode` (shuffle_all), `playback_channel_id`, `videos_per_channel` (1), `schedule` (JSON blocks), `schedule_enabled`, `tidy_cut` / `tidy_crop` / `tidy_sponsorblock` (all on), `debar_start`, `tidy_start`, `weather_place` (JSON), `radar_marker` (JSON).

### D. Environment variables (`/etc/duckworkstv.env`)

```ini
DUCKWORKS_DATA=/var/lib/duckworkstv      DUCKWORKS_APP_DIR=/opt/duckworkstv
DUCKWORKS_PORT=80                        DUCKWORKS_PUBLIC_HOST=duckworkstv.local
DUCKWORKS_RESERVE_GB=4                   DUCKWORKS_H264_ENCODER=auto | h264_v4l2m2m | libx264
DUCKWORKS_AUTH=none                      (google: planned; auth.py has the place for it)
```

### E. Glossary

**METAR:** routine airport weather observation. **TAF:** terminal aerodrome forecast. **AIRMET / SIGMET:** advisories for hazards to aircraft (G-AIRMET is the graphical version). **Ceiling:** lowest broken or overcast layer. **Density altitude:** the altitude the aircraft "feels" given temperature and pressure. **GFS / NAM:** weather models. **NEXRAD:** the US weather radar network. **LUFS:** loudness units. **SSE:** Server-Sent Events. **cage:** a Wayland compositor that runs one fullscreen app.

---

*Written from DuckWorksTV's source code and build history. Figures from test runs (fps, timings, loudness) are the values we measured. Questions, or want our code? Just ask.*
