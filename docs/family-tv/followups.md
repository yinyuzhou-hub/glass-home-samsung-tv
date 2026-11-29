# Glass Home follow-ups (reported Nov 29, to fix next session)

1. After a TV restart, Samsung TV (live TV / TV Plus) played instead of Glass Home.
   Check: Start Screen Options (Autorun Last App on, Smart Hub Home off), Glass Home first in the Home row,
   and whether the TV autoruns live TV (org.tizen.tv-viewer) as the "last app". Possible fix: guard watches for
   tv-viewer on first boot and reopens Glass Home once.
2. Back sometimes didn't reopen Glass Home.
   Check with logging: which stop reason (cooldown, other-app, tv-off, never-seen). Possibly the 5 s cooldown or
   REST launch answering 200 without opening (re-add a "did it show?" re-check for Back, like the Home-key one).
3. Back sometimes feels slower. Known: mostly TV app-switch time (1.1-1.9 s, up to ~3.9 s on some Netflix exits).
4. Exiting Crunchyroll didn't return to Glass Home.
   Check Crunchyroll's runtime app id (store id OGLLvqej7u.CrunchyrollWebApp) and whether the guard adopted it;
   add a runtime alias if it differs.

State: TV runs 2f3318e (family-tv branch). Developer Mode may be off; turn it on to install fixes.
