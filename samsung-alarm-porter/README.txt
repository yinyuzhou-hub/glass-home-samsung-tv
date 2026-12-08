Copy Samsung Clock alarms -> Google Clock (which syncs to the Pixel Watch)
==========================================================================

ONE-TIME SETUP (Windows, about 10 minutes)
1. Install Python: https://www.python.org/downloads/  (tick "Add python.exe to PATH").
2. Download Android SDK Platform-Tools for Windows:
   https://developer.android.com/tools/releases/platform-tools
   Unzip it so the "platform-tools" folder sits NEXT TO port_alarms.py.
3. On the phone, install "Clock" by Google from the Play Store and open it once.
4. On the phone, turn on USB debugging:
   Settings > About phone > Software information > tap "Build number" 7 times,
   then Settings > Developer options > USB debugging = On.
5. Plug the phone into the PC with a USB cable, unlock it, and tap "Allow"
   on the "Allow USB debugging?" prompt (tick "Always allow from this computer").

RUN IT
- Double-click run_on_windows.bat and follow the prompts. Keep the phone UNLOCKED.
  It will:
    a) check the connection,
    b) save your Samsung alarms to alarms.csv,
    c) pause so you can open alarms.csv and check it against Samsung Clock,
    d) show exactly what it will create, and ask before creating anything.

- IMPORTANT: check the repeat days in alarms.csv. Samsung doesn't document
  how it stores them, so the script makes its best guess. If they're wrong, fix the
  "days" column (e.g. "Mon Wed Fri", "weekdays", "weekends", "every day",
  or leave it blank for a one-time alarm) and save.

- If your phone won't let the script read Samsung's alarms, it makes a blank alarms.csv.
  Type your alarms in (one per line), save, and press Enter in the window.

AFTERWARDS
- Open Google Clock to confirm, then turn off the old alarms in Samsung Clock.
- Check that the alarms appear in the Clock app on the Pixel Watch.
- You can turn USB debugging off again.

Command-line use (from this folder):
  py port_alarms.py check
  py port_alarms.py export
  py port_alarms.py import --dry-run
  py port_alarms.py import [--include-disabled]
  (add  --adb platform-tools\adb.exe  if adb isn't on your PATH)
