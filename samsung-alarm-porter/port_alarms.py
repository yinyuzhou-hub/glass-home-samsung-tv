#!/usr/bin/env python3
"""
Copy alarms from Samsung Clock to Google Clock over ADB.

Google Clock alarms then sync to a Pixel Watch automatically.

Usage (phone plugged in, USB debugging on, phone UNLOCKED):

    python port_alarms.py check                 # test the connection and what can be read
    python port_alarms.py export                # Samsung alarms -> alarms.csv (review it!)
    python port_alarms.py import --dry-run      # show what would be created
    python port_alarms.py import                # create them in Google Clock
    python port_alarms.py                       # all of the above, step by step, with prompts

Only needs Python 3.8+ and the Android "adb" tool (Platform Tools) on your PATH,
or pass --adb /path/to/adb.

If the phone refuses to share Samsung's alarm list, `export` writes a blank
alarms.csv for you to fill in by hand; `import` then still does the work.
"""

import argparse
import csv
import os
import re
import shlex
import subprocess
import sys
import time
from datetime import datetime

GOOGLE_CLOCK = "com.google.android.deskclock"
SAMSUNG_CLOCK = "com.sec.android.app.clockpackage"
SAMSUNG_URIS = [
    "content://com.samsung.sec.android.clockpackage/alarm",
    "content://com.sec.android.app.clockpackage/alarm",
]
DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]  # Calendar.SUNDAY=1 ... SATURDAY=7
CSV_FIELDS = ["enabled", "time", "days", "label", "raw_repeattype"]

ADB = os.environ.get("ALARM_PORTER_ADB", "adb")


# --------------------------------------------------------------------------- adb helpers

def adb(*args, check=False):
    try:
        p = subprocess.run([ADB, *args], capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=60)
    except FileNotFoundError:
        sys.exit(f"Could not find adb ('{ADB}'). Install Android Platform Tools "
                 "and put it on your PATH, or pass --adb /path/to/adb.")
    out = (p.stdout or "") + (p.stderr or "")
    if check and p.returncode != 0:
        sys.exit(f"adb {' '.join(args)} failed:\n{out}")
    return p.returncode, out


def shell(*words):
    """Run a command on the phone; every word is quoted for the phone's shell."""
    return adb("shell", " ".join(shlex.quote(str(w)) for w in words))


def require_device():
    _, out = adb("devices")
    lines = [l for l in out.splitlines()[1:] if l.strip()]
    ok = [l for l in lines if l.split()[-1] == "device"]
    if any(l.split()[-1] == "unauthorized" for l in lines):
        sys.exit("Phone is connected but not authorized. Unlock it and tap 'Allow' "
                 "on the USB debugging prompt, then run again.")
    if not ok:
        sys.exit("No phone found. Plug it in, turn on USB debugging "
                 "(Settings > Developer options), and run again.")
    if len(ok) > 1:
        sys.exit("More than one device connected. Unplug the others (or set ANDROID_SERIAL).")
    _, model = shell("getprop", "ro.product.model")
    return model.strip()


def has_package(pkg):
    _, out = shell("pm", "path", pkg)
    return "package:" in out


# --------------------------------------------------------------------------- reading Samsung

ROW_RE = re.compile(r"^Row:\s*\d+\s+(.*)$")
SPLIT_RE = re.compile(r", (?=[A-Za-z_][A-Za-z0-9_]*=)")


def parse_content_query(text):
    rows = []
    for line in text.splitlines():
        m = ROW_RE.match(line.strip())
        if not m:
            continue
        row = {}
        for part in SPLIT_RE.split(m.group(1)):
            key, _, val = part.partition("=")
            row[key.strip()] = None if val == "NULL" else val
        rows.append(row)
    return rows


def read_samsung_rows():
    """Returns (rows, uri) or (None, reason)."""
    reasons = []
    for uri in SAMSUNG_URIS:
        code, out = shell("content", "query", "--uri", uri)
        low = out.lower()
        if "row:" in low:
            return parse_content_query(out), uri
        if "no result found" in low:
            reasons.append(f"{uri}: readable but empty")
        elif "permission" in low or "securityexception" in low:
            reasons.append(f"{uri}: blocked by the phone (permission denied)")
        else:
            reasons.append(f"{uri}: {out.strip().splitlines()[-1] if out.strip() else 'no answer'}")
    return None, "\n  ".join(reasons)


def to_int(v, default=None):
    try:
        return int(str(v).strip())
    except (TypeError, ValueError):
        return default


def decode_time(row):
    t = to_int(row.get("alarmtime"))
    if t is not None and 0 <= t <= 2359 and t % 100 < 60:
        return f"{t // 100:02d}:{t % 100:02d}"
    ms = to_int(row.get("alerttime"))
    if ms and ms > 10**11:
        return datetime.fromtimestamp(ms / 1000).strftime("%H:%M")
    return ""


def decode_days(repeattype):
    """Best guess at Samsung's format: one hex digit per day, Sunday first,
    followed by a flag digit, e.g. 0x01111100 = Mon-Fri. Always review the CSV."""
    r = to_int(repeattype, 0) or 0
    days = [DAY_NAMES[i] for i in range(7) if (r >> (4 * (7 - i))) & 0xF]
    return " ".join(days)


def samsung_rows_to_alarms(rows):
    alarms = []
    for row in rows:
        alarms.append({
            "enabled": "yes" if to_int(row.get("active"), 0) else "no",
            "time": decode_time(row),
            "days": decode_days(row.get("repeattype")),
            "label": (row.get("alarmname") or "").strip(),
            "raw_repeattype": row.get("repeattype") or "",
        })
    alarms.sort(key=lambda a: a["time"])
    return alarms


# --------------------------------------------------------------------------- CSV

def write_csv(path, alarms):
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=CSV_FIELDS)
        w.writeheader()
        for a in alarms:
            w.writerow(a)


def parse_days(text):
    text = (text or "").strip().lower()
    if text in ("", "once", "none", "-"):
        return []
    if text in ("every day", "everyday", "daily", "all"):
        return list(range(1, 8))
    if text in ("weekdays", "mon-fri"):
        return [2, 3, 4, 5, 6]
    if text in ("weekends", "sat-sun"):
        return [1, 7]
    out = []
    for tok in re.split(r"[\s,;/]+", text):
        if not tok:
            continue
        idx = next((i for i, d in enumerate(DAY_NAMES) if tok.startswith(d.lower()[:2])), None)
        if idx is None:
            raise ValueError(f"unknown day '{tok}'")
        if idx + 1 not in out:
            out.append(idx + 1)
    return sorted(out)


def read_csv(path):
    alarms, problems = [], []
    raw = open(path, "rb").read()
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:          # Excel on Windows may save as ANSI
        text = raw.decode("cp1252", errors="replace")
    first = text.splitlines()[0] if text else ""
    delim = ";" if first.count(";") > first.count(",") else ","   # Excel in some regions
    import io
    with io.StringIO(text, newline="") as f:
        for n, row in enumerate(csv.DictReader(f, delimiter=delim), start=2):
            row = {(k or "").strip().lower(): v for k, v in row.items()}
            if (row.get("label") or "").strip().upper().startswith("EXAMPLE"):
                continue
            t = (row.get("time") or "").strip()
            m = re.fullmatch(r"(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap])\.?m?\.?|(\d{1,2}):(\d{2})(?::\d{2})?",
                             t.lower())
            if m and m.group(4):
                m = re.fullmatch(r"(\d{1,2}):(\d{2})()", f"{m.group(4)}:{m.group(5)}")
            if not m:
                if any((v or "").strip() for v in row.values()):
                    problems.append(f"line {n}: time '{t}' should look like 07:30")
                continue
            h, mi, ap = int(m.group(1)), int(m.group(2)), m.group(3)
            if ap:
                h = h % 12 + (12 if ap == "p" else 0)
            if not (0 <= h <= 23 and 0 <= mi <= 59):
                problems.append(f"line {n}: time '{t}' out of range")
                continue
            try:
                days = parse_days(row.get("days"))
            except ValueError as e:
                problems.append(f"line {n}: {e}")
                continue
            alarms.append({
                "hour": h, "minute": mi, "days": days,
                "label": (row.get("label") or "").strip(),
                "enabled": (row.get("enabled") or "yes").strip().lower() not in ("no", "n", "0", "false", "off"),
            })
    return alarms, problems


def describe(a):
    days = ", ".join(DAY_NAMES[d - 1] for d in a["days"]) or "once"
    label = f'  "{a["label"]}"' if a["label"] else ""
    return f'{a["hour"]:02d}:{a["minute"]:02d}  {days}{label}'


# --------------------------------------------------------------------------- writing Google Clock

def set_alarm_args(a):
    args = ["am", "start", "-a", "android.intent.action.SET_ALARM", "-p", GOOGLE_CLOCK,
            "--ei", "android.intent.extra.alarm.HOUR", a["hour"],
            "--ei", "android.intent.extra.alarm.MINUTES", a["minute"],
            "--ez", "android.intent.extra.alarm.SKIP_UI", "true",
            "--ez", "android.intent.extra.alarm.VIBRATE", "true"]
    if a["label"]:
        args += ["--es", "android.intent.extra.alarm.MESSAGE", a["label"]]
    if a["days"]:
        args += ["--eial", "android.intent.extra.alarm.DAYS", ",".join(map(str, a["days"]))]
    return args


def create_alarm(a):
    code, out = shell(*set_alarm_args(a))
    bad = ("error" in out.lower() or "exception" in out.lower()
           or "unable to resolve" in out.lower())
    return (code == 0 and not bad), out.strip()


# --------------------------------------------------------------------------- commands

def cmd_check(_args):
    model = require_device()
    print(f"Phone found: {model}")
    print(f"Samsung Clock installed: {'yes' if has_package(SAMSUNG_CLOCK) else 'no'}")
    g = has_package(GOOGLE_CLOCK)
    print(f"Google Clock installed:  {'yes' if g else 'NO - install it from the Play Store first'}")
    rows, info = read_samsung_rows()
    if rows is None:
        print("Samsung alarm list: NOT readable over ADB on this phone:\n  " + info)
        print("-> 'export' will write a blank alarms.csv for you to fill in by hand.")
    else:
        print(f"Samsung alarm list: readable ({len(rows)} alarms via {info})")
        if rows:
            print("  columns seen: " + ", ".join(rows[0].keys()))
    return 0 if g else 1


def cmd_export(args):
    require_device()
    rows, info = read_samsung_rows()
    if rows is None:
        write_csv(args.csv, [{"enabled": "yes", "time": "07:00", "days": "Mon Tue Wed Thu Fri",
                              "label": "EXAMPLE - replace or delete this line", "raw_repeattype": ""}])
        print("This phone won't share Samsung Clock's alarm list over ADB:\n  " + info)
        print(f"I wrote a template to {args.csv}. Open it in Excel/Sheets/Notepad, add one line per "
              "alarm (time like 07:30, days like 'Mon Wed Fri', 'every day', or blank for once), "
              "then run:  python port_alarms.py import")
        return 2
    alarms = samsung_rows_to_alarms(rows)
    write_csv(args.csv, alarms)
    print(f"Saved {len(alarms)} Samsung alarms to {args.csv}:\n")
    for a in alarms:
        print(f'  {a["time"]:5}  {"on " if a["enabled"] == "yes" else "off"}  '
              f'{a["days"] or "once":28} {a["label"]}')
    print("\nPLEASE CHECK the times and repeat days against the Samsung Clock app "
          "(the repeat-day format isn't documented by Samsung). Fix anything in the CSV, then import.")
    return 0


def cmd_import(args):
    alarms, problems = read_csv(args.csv)
    if problems:
        print("Problems in the CSV (fix these and run again):")
        for p in problems:
            print("  " + p)
        return 1
    if not args.include_disabled:
        skipped = [a for a in alarms if not a["enabled"]]
        alarms = [a for a in alarms if a["enabled"]]
        if skipped:
            print(f"Skipping {len(skipped)} alarm(s) that are off in Samsung Clock "
                  "(use --include-disabled to copy them too).")
    if not alarms:
        print("Nothing to import.")
        return 0
    if not args.dry_run:
        require_device()
        if not has_package(GOOGLE_CLOCK):
            shell("am", "start", "-a", "android.intent.action.VIEW",
                  "-d", f"market://details?id={GOOGLE_CLOCK}")
            print("Google Clock isn't installed. I opened its Play Store page on your phone - "
                  "install it, open it once, then run import again.")
            return 1
    print(f"{'Would create' if args.dry_run else 'Creating'} {len(alarms)} alarm(s) in Google Clock:")
    if args.dry_run:
        for a in alarms:
            print("  " + describe(a))
            print("      adb shell " + " ".join(shlex.quote(str(w)) for w in set_alarm_args(a)))
        return 0
    failed = 0
    for a in alarms:
        ok, out = create_alarm(a)
        print(f"  [{'ok' if ok else 'FAILED'}] {describe(a)}")
        if not ok:
            failed += 1
            print("        " + out.replace("\n", "\n        "))
        time.sleep(args.delay)
    print()
    if failed:
        print(f"{failed} alarm(s) failed. Keep the phone unlocked with the screen on and try again; "
              "Google Clock skips duplicates, so re-running is safe.")
        return 1
    print("Done. Open Google Clock to check them, then turn off the old alarms in Samsung Clock "
          "so nothing rings twice. They'll appear on your Pixel Watch within a minute or so.")
    return 0


def cmd_all(args):
    if cmd_check(args) != 0:
        return 1
    print()
    if os.path.exists(args.csv) and input(f"{args.csv} already exists. Overwrite it from the phone? [y/N] ").lower() != "y":
        print("Keeping the existing file.")
    else:
        cmd_export(args)
    input(f"\nOpen {args.csv}, check/fix it, save it, then press Enter to continue...")
    args.dry_run = True
    if cmd_import(args) != 0:
        return 1
    if input("\nCreate these alarms in Google Clock now? [y/N] ").lower() != "y":
        print("Stopped. Nothing was created.")
        return 0
    args.dry_run = False
    return cmd_import(args)


def main(argv=None):
    global ADB
    p = argparse.ArgumentParser(description="Copy Samsung Clock alarms into Google Clock over ADB.")
    p.add_argument("command", nargs="?", default="all", choices=["all", "check", "export", "import"])
    p.add_argument("--csv", default="alarms.csv", help="CSV file to write/read (default alarms.csv)")
    p.add_argument("--adb", help="path to adb if it's not on your PATH")
    p.add_argument("--dry-run", action="store_true", help="import: show what would happen, change nothing")
    p.add_argument("--include-disabled", action="store_true", help="import: also copy alarms that are off")
    p.add_argument("--delay", type=float, default=1.5, help="seconds between alarms (default 1.5)")
    args = p.parse_args(argv)
    if args.adb:
        ADB = args.adb
    return {"all": cmd_all, "check": cmd_check, "export": cmd_export, "import": cmd_import}[args.command](args)


if __name__ == "__main__":
    sys.exit(main())
