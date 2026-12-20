"""Off-volume backup of the state the trading logic reads and writes.

Git covers source and docs only. The files that decide what trades - ladder.json,
kalshi-auto.json, quoter-kalshi.json, the fill reconciler journals, the paper-lab
ledgers - live in %APPDATA%\\oracle-trader, outside the repo; the shadow logs live in
the repo's gitignored data/. Neither was backed up anywhere (SESSION-REPORT 7.3).

Two layers, both on a DIFFERENT physical volume from the project (G:):
  mirror/   incremental copy of everything (3.4 GB, mostly append-only jsonl)
  versions/ a zip of the SMALL state files only, one per run, rotated - so a
            corrupted or wrongly-migrated state file can be rolled back, which a
            mirror alone cannot do (the mirror would faithfully copy the damage).

Verification is not optional here: a backup that cannot be shown to restore is
indistinguishable from no backup. Every run re-reads a sample of mirrored files and
compares SHA-256 against the source, asserts the critical list is present in the
newest zip, and exits non-zero if either fails, so the scheduled task reports failure.
"""
import hashlib, json, os, random, shutil, sys, time, zipfile

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'lib'))
from win_share import copy_shared, open_shared  # reading a live log must not block the app's appends

DEST = os.environ.get('ORACLE_STATE_BACKUP_DEST', r'D:\oracle-trader-backup')
APPDATA = os.path.join(os.environ['APPDATA'], 'oracle-trader')
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # not a drive letter: G: is Google Drive on BEAST
DATA = os.path.join(REPO, 'data')
LOG = os.path.join(REPO, 'logs', 'state-backup.log')
# Chromium's profile is rebuildable and churns constantly; it is not state.
SKIP_DIRS = {'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'blob_storage',
             'Shared Dictionary', 'Session Storage', 'Local Storage', 'Network', 'Crashpad', 'logs'}
# Small, high-value, and the ones a bad migration can ruin. Absence is a failure, not a warning.
CRITICAL = ['ladder.json', 'kalshi-auto.json', 'config.json', 'history.json', 'order-journal.jsonl',
            'leadlag.json', 'ibkr-lab.json', 'fill-reconciler-kalshi.json', 'fill-reconciler-polymarket-us.json']
VERSION_MAX_BYTES = 25 * 1024 * 1024
KEEP_VERSIONS = 72
# Beyond the hourly window, the first zip of each day is kept this many days. With hourly zips alone the last good
# state before the 2026-10-30 wipe was 72 hours from deletion when a human finally noticed (it had 35 minutes left).
KEEP_DAILY = 30
SAMPLE = 6


def walk(root):
    for dp, dns, fns in os.walk(root):
        dns[:] = [d for d in dns if d not in SKIP_DIRS]
        for f in fns:
            p = os.path.join(dp, f)
            try:
                st = os.stat(p)
            except OSError:
                continue
            yield p, os.path.relpath(p, root), st


def mirror(label, root):
    """Copy only what changed. Returns (copied, bytes, total_files)."""
    out = os.path.join(DEST, 'mirror', label)
    copied = written = total = 0
    for src, rel, st in walk(root):
        total += 1
        dst = os.path.join(out, rel)
        try:
            d = os.stat(dst)
            if d.st_size == st.st_size and abs(d.st_mtime - st.st_mtime) < 2:
                continue
        except OSError:
            pass
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        try:
            # An append-only log being written while we read it copies fine; a locked
            # sqlite/leveldb file does not, and must not fail the whole run. The read
            # shares the file with writers: shutil.copy2 does not, and locking a live
            # jsonl for the length of a copy makes the app's own appends fail (EBUSY).
            copy_shared(src, dst)
            copied += 1
            written += st.st_size
        except OSError as e:
            print(f'  skip {rel}: {e}')
    return copied, written, total


def sha(p, limit=None):
    h = hashlib.sha256()
    with open_shared(p) as f:
        while True:
            b = f.read(1 << 20)
            if not b:
                break
            h.update(b)
            if limit and f.tell() > limit:
                break
    return h.hexdigest()


def virtualized():
    """The overlay folder when this process sees a packaged app's private copy of %APPDATA% instead of the real one
    (the same probe as src/main/index.ts). Run from such a shell on 2026-11-10 this script mirrored a stale 10-16
    copy of the app's state over the good backup."""
    marker = f'.virtualization-probe-{os.getpid()}'
    probe = os.path.join(APPDATA, marker)
    try:
        open(probe, 'w').close()
        packages = os.path.join(os.environ.get('LOCALAPPDATA', ''), 'Packages')
        for pkg in (os.listdir(packages) if os.path.isdir(packages) else []):
            overlay = os.path.join(packages, pkg, 'LocalCache', 'Roaming', 'oracle-trader')
            if os.path.exists(os.path.join(overlay, marker)):
                return overlay
    except OSError:
        pass
    finally:
        try:
            os.remove(probe)
        except OSError:
            pass
    return None


def validate_critical(name, data):
    obj = json.loads(data.decode('utf-8-sig'))
    if not isinstance(obj, (dict, list)) or not obj:
        raise ValueError('Empty or invalid state')
    if name == 'ibkr-lab.json':
        if not (isinstance(obj, dict) and obj.get('version') == 1
                and isinstance(obj.get('config'), dict) and isinstance(obj.get('cash'), dict)
                and all(isinstance(obj.get(k), list) for k in ['positions','trades','orders','live'])):
            raise ValueError('Invalid IBKR lab structure')


def main():
    started = time.time()
    os.makedirs(os.path.dirname(LOG), exist_ok=True)
    overlay = virtualized()
    if overlay:
        raise SystemExit(f'refusing to run: %APPDATA% is virtualized into {overlay}; run this from the scheduled task or a plain terminal')
    if not os.path.isdir(os.path.splitdrive(DEST)[0] + os.sep):
        raise SystemExit(f'backup volume {DEST} is not available')
    stats = {}
    for label, root in (('userData', APPDATA), ('data', DATA)):
        if not os.path.isdir(root):
            raise SystemExit(f'source missing: {root}')
        stats[label] = mirror(label, root)

    # Versioned zip of the small state files (userData root level and one level down).
    vdir = os.path.join(DEST, 'versions')
    os.makedirs(vdir, exist_ok=True)
    zpath = os.path.join(vdir, time.strftime('state-%Y%m%d-%H%M%S.zip'))
    zipped = []
    with zipfile.ZipFile(zpath, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for src, rel, st in walk(APPDATA):
            if st.st_size <= VERSION_MAX_BYTES and rel.count(os.sep) <= 1:
                try:
                    # Same sharing rule as the mirror: ZipFile.write() would open the
                    # source without sharing it, and order-journal.jsonl is in here.
                    info = zipfile.ZipInfo.from_file(src, rel.replace('\\', '/'))
                    info.compress_type, info._compresslevel = zipfile.ZIP_DEFLATED, 6
                    with open_shared(src) as f, z.open(info, 'w') as out:
                        shutil.copyfileobj(f, out, 1 << 20)
                except OSError as e:
                    # Electron holds an exclusive handle on `lockfile` while it runs; that file is
                    # a mutex, not state. Anything else unreadable shows up in the CRITICAL check.
                    print(f'  skip {rel}: {e}')
                    continue
                zipped.append(rel.replace('\\', '/'))

    # --- verification, on this run's own output ---
    missing = [c for c in CRITICAL if c not in zipped and
               (os.path.exists(os.path.join(APPDATA, c)) or os.path.exists(os.path.join(DEST, 'mirror','userData',c)))]
    pool = [(s, r) for s, r, st in walk(APPDATA) if st.st_size < 200 * 1024 * 1024]
    bad = []
    for src, rel in random.sample(pool, min(SAMPLE, len(pool))):
        dst = os.path.join(DEST, 'mirror', 'userData', rel)
        if not os.path.exists(dst):
            bad.append(f'{rel}: absent from mirror')
        elif time.time() - os.path.getmtime(src) < 300:
            continue  # the app rewrote it since the copy: a difference is not damage (ten false FAILED runs by 11-10)
        elif os.path.getsize(src) == os.path.getsize(dst) and sha(src, 1 << 22) != sha(dst, 1 << 22):
            bad.append(f'{rel}: content differs')

    # A critical JSON file that does not parse is the 2026-10-30 failure: NUL bytes at the right size. Say so, and
    # delete NOTHING on this run - the older zips are then the only good copies.
    unparseable = []
    with zipfile.ZipFile(zpath) as archive:
        for c in CRITICAL:
            if c.endswith('.json') and c in zipped:
                try:
                    validate_critical(c, archive.read(c))
                    with open_shared(os.path.join(APPDATA, c)) as f:
                        validate_critical(c, f.read())
                except (ValueError, OSError, zipfile.BadZipFile) as e:
                    unparseable.append(f'{c}: {str(e)[:60]}')
    corrupt = sorted(f for f in os.listdir(APPDATA) if '.corrupt-' in f and time.time() - os.path.getmtime(os.path.join(APPDATA, f)) < 7 * 86400)

    versions = sorted(f for f in os.listdir(vdir) if f.endswith('.zip'))
    first_of_day = {}
    for v in versions:
        first_of_day.setdefault(v[6:14], v)
    keep = set(versions[-KEEP_VERSIONS:]) | set(sorted(first_of_day.values())[-KEEP_DAILY:])
    if not (unparseable or missing or bad):
        for old in versions:
            if old not in keep:
                os.remove(os.path.join(vdir, old))

    ok = not missing and not bad and not unparseable
    line = (f'[{time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}] '
            f'{"ok" if ok else "FAILED"} '
            f'userData {stats["userData"][0]}/{stats["userData"][2]} copied, '
            f'data {stats["data"][0]}/{stats["data"][2]} copied, '
            f'{(stats["userData"][1] + stats["data"][1]) / 1e6:.1f} MB written, '
            f'{len(zipped)} files versioned, {len(keep)} versions kept, '
            f'{time.time() - started:.0f}s'
            + (f' | MISSING {missing}' if missing else '')
            + (f' | UNPARSEABLE {unparseable} - rotation skipped' if unparseable else '')
            + (f' | quarantined in the last 7 days: {corrupt}' if corrupt else '')
            + (f' | MISMATCH {bad}' if bad else ''))
    print(line)
    with open(LOG, 'a', encoding='utf-8') as f:
        f.write(line + '\n')
    with open(os.path.join(DEST, 'status.json'), 'w', encoding='utf-8') as f:
        json.dump({'at': time.time(), 'ok': ok, 'missing': missing, 'mismatch': bad, 'unparseable': unparseable, 'quarantined': corrupt,
                   'latestVersion': os.path.basename(zpath), 'userData': stats['userData'], 'data': stats['data']}, f)
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
