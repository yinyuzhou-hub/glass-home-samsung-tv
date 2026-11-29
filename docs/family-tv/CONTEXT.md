# Family TV / Glass Home: project context (as of Nov 29, 2026)

Short handoff for the next session. Read this first; details live in the code and in followups.md.

## Goal
A family home screen on a Samsung QN75QN90C (Tizen, platform 9.0), with safe setup only (no rooting).
It's based on a fork of victaphu/glass-home-samsung-tv and is the TV's start screen via Autorun Last App.
Plan doc (phases): https://claude.ai/artifact/VjfrGBiGWQUvvK9AuD6853

## Where things are
- Repo: github.com/yinyuzhou-hub/glass-home-samsung-tv, branch `family-tv`.
- Yin's Windows PC (DESKTOP-3279A65): clone at `C:\Users\Yin\family-tv\glass-home-samsung-tv`, with Tizen Studio + CLI.
- Signing secrets: `C:\Users\Yin\.glass-home-secrets` (author.p12 + passwords). Never commit them.
  The cert is tied to TV DUID P7CDAJCBEOLVQ and runs out around Nov 2027, so renew it before then.
- Dock logos `app/img/apps/*.png` are git-ignored (only on the PC): youtube, youtubetv, prime, tvplus, twitch.
- The TV is at 192.168.68.79 and the PC at 192.168.68.75. Installing needs Developer Mode on
  (Apps > App Settings > 12345, host IP = PC).

## Phase 0 (done)
- Home screen with clock, weather (Shoreline 98177, F), and three widgets: photo card, Today agenda (middle),
  and month calendar (right). Solid tints, no photo drift and a one-row dock keep it at 60 fps.
- Dock: YouTube, YouTube TV, Netflix, Disney+, Max, Crunchyroll, Prime Video, Plex, Moonlight, Spotify,
  Samsung TV Plus, Twitch (opens twitch.tv; SmartTwitchTV has no Tizen build). App ids are pinned in `app/js/config.js`.
- Return to Glass Home (`app/service/guard.js`, run by the Glass Home service):
  - Every 100 ms it reads the on-screen cgroup (`/sys/fs/cgroup/cpu/running/cgroup.procs`), plus a cached
    getAppsContext list.
  - Samsung Home is `com.samsung.tv.csfs`.
  - **Back:** the app leaves the screen (with csfs in front, or nothing app-like, i.e. "early"), then Glass Home
    is reopened via the REST launcher (`POST 127.0.0.1:8001/api/v2/applications/<id>`, config `returnHomeLaunch: 'rest'`).
  - **Home key:** csfs appears over the still-shown app, then it reopens via appcontrol (`returnHomeLaunchHomeKey`),
    and re-checks after 1.3 s, relaunching once if Samsung Home covered it.
  - Timing: Glass Home's own part is about 0.2 s. The rest is the TV switching apps: Back takes 0.8–1.9 s
    (up to ~3.9 s on some Netflix exits); Home takes ~0.5–1.7 s.
- Lessons:
  - Don't slow down the getAppsContext refresh, and don't trigger extra refreshes. A "polish" attempt did both,
    and returns went to ~3 s (rolled back in 8fc3a14).
  - Measure with on-TV logging rather than going by feel. Runs right after a TV reboot are noisy.
- Measuring on the TV: dlog is empty, so add temporary logging into a ring buffer in the service. Read it via
  `sdb forward tcp:18090 tcp:8090` and POST /local/guard?k=<local key>, with Host 127.0.0.1:8090.
  Remove the logging afterwards.
- Tests: `node dev/test-guard.js` (29 checks) plus the other `dev/test-*.js`; `node dev/lint-node12.js`.
- Preview: `node dev/run.js` (UI on :18091; `?calendar=/dev/calendar.json` for sample events).

## Open items
See `followups.md`: start-up on live TV, Back sometimes not returning (add the re-check to Back),
Back speed variance, and Crunchyroll not returning (runtime id/alias).
Also unconfirmed: whether the REST relaunch still works with Developer Mode off.

## Next phases
- Phase 1 (NAS: UGREEN DXP4800 Pro, arriving Mon Dec 1): a home-hub service on the NAS.
  - Calendar: convert the private iCal URL to a JSON feed for `calendar.feedUrl`
    (shape `{events:[{title,start,end,allDay,who}]}`).
  - Photos: sync a Google Photos "Family TV" album to the NAS, served as `photos.remoteManifest`.
- Phase 2: watchlist (TMDB + Plex + deep links), plus the follow-ups above.
- Phase 3: see the plan doc.
