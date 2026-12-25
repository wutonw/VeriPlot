"""Build, test and publish matching Windows portable and agent packages."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile
from datetime import datetime

ROOT = Path(__file__).resolve().parent
KIT = ROOT / 'agent_test_kit'
PORT = ROOT / 'release_portable'
APP = 'veriplot.exe'
DLL = 'WebView2Loader.dll'
TESTS = ROOT / 'tests' / 'review'


def build_env():
    env = os.environ.copy()
    home = env.get('USERPROFILE') or env.get('HOME') or ''
    cargo_home = env.get('CARGO_HOME') or (str(Path(home) / '.cargo') if home else '')
    rustup_home = env.get('RUSTUP_HOME') or (str(Path(home) / '.rustup') if home else '')
    prefixes = []
    # Note: rustc applies the LAST matching --remap-path-prefix rule, so put broader prefixes first.
    if home:
        prefixes.append(f'--remap-path-prefix={home}=/user')
    if cargo_home:
        prefixes.append(f'--remap-path-prefix={cargo_home}=/cargo')
    if rustup_home:
        prefixes.append(f'--remap-path-prefix={rustup_home}=/rustup')
    prefixes.append(f'--remap-path-prefix={ROOT}=/veriplot')
    existing = env.get('RUSTFLAGS', '').strip()
    env['RUSTFLAGS'] = (existing + ' ' if existing else '') + ' '.join(prefixes)
    return env


def verify_no_leaked_paths(exe_path):
    blob = exe_path.read_bytes().lower()
    checks = [b'c:\\users\\', str(ROOT).lower().encode('utf-8')]
    home = os.environ.get('USERPROFILE', '').strip().lower()
    if home:
        checks.append(home.encode('utf-8'))
    for needle in checks:
        count = blob.count(needle)
        if count:
            raise RuntimeError(f'Privacy check failed: found {count} occurrences of {needle!r} in {exe_path}')
    username = os.environ.get('USERNAME', '').strip().lower()
    if username:
        # Exclude public GitHub handle `wutonw` (used in Cargo authors & Tauri identifier).
        scrubbed = blob.replace(b'wutonw', b'')
        count = scrubbed.count(username.encode('utf-8'))
        if count:
            raise RuntimeError(f'Privacy check failed: found {count} occurrences of username in {exe_path}')
    print('Privacy check OK: 0 leaked local paths or usernames in', exe_path.name, flush=True)


def run(*args, env=None):
    print('>', *args, flush=True)
    subprocess.run(args, cwd=ROOT, env=env, check=True)


def regression(directory):
    env = os.environ.copy()
    env['WEBVIEW2_BROWSER_EXECUTABLE_FOLDER'] = r'C:\__no_such_webview2__'
    for name in ('layout', 'agent', 'boundary', 'regression', 'publication', 'acceptance', 'integration'):
        target = directory / APP if name in ('layout', 'agent', 'boundary') else directory
        run(sys.executable, '-X', 'utf8', TESTS / (name + '.py'), target, env=env)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def replace(src, dest):
    # Publish from the destination volume. A locked EXE fails before replacement.
    with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as tmp:
        pending = Path(tmp.name)
    try:
        shutil.copy2(src, pending)
        os.replace(pending, dest)
    finally:
        pending.unlink(missing_ok=True)


def publish(files, stage):
    backup = ROOT / 'target' / 'release-backups' / datetime.now().strftime('%Y%m%d-%H%M%S-%f')
    backup.mkdir(parents=True)
    print('Backup:', backup, flush=True)
    originals = {}
    for dest in files:
        if dest.exists():
            saved = backup / dest.parent.name / dest.name
            saved.parent.mkdir(exist_ok=True)
            shutil.copy2(dest, saved)
            originals[dest] = saved

    changed = []
    try:
        for dest, src in files.items():
            if dest.exists() and sha(dest) == sha(src):
                continue
            replace(src, dest)
            changed.append(dest)
        for dest, src in files.items():
            if sha(dest) != sha(src):
                raise RuntimeError(f'Verification failed: {dest}')
        run(sys.executable, '-X', 'utf8', TESTS / 'layout.py', PORT / APP)
        with zipfile.ZipFile(stage / 'release_portable.zip','w',zipfile.ZIP_DEFLATED) as archive:
            for name in (APP,DLL):
                archive.write(PORT/name, 'release_portable/'+name)
        replace(stage / 'release_portable.zip', ROOT / 'target' / 'release_portable.zip')
    except BaseException:
        for dest in reversed(changed):
            try:
                if dest in originals:
                    replace(originals[dest],dest)
                else:
                    dest.unlink(missing_ok=True)
            except OSError as error:
                print(f'Restore {dest} from {backup}: {error}',file=sys.stderr)
        raise


def main():
    if not KIT.is_dir() or not (PORT/DLL).is_file():
        raise RuntimeError('Expected agent_test_kit and release_portable/WebView2Loader.dll')
    if not __debug__ or os.environ.get('PYTHONOPTIMIZE'):
        raise RuntimeError('Regression checks require Python assertions')
    env = build_env()
    run('npm.cmd','run','build')
    manifest = ROOT / 'src-tauri' / 'Cargo.toml'
    run('cargo','test','--lib','--locked','--manifest-path',manifest, env=env)
    run('cargo','build','--release','--locked','--manifest-path',manifest, env=env)
    verify_and_publish()


def verify_and_publish():
    with tempfile.TemporaryDirectory(prefix='veriplot-release-') as tmp:
        stage = Path(tmp)
        shutil.copy2(ROOT/'src-tauri/target/release/veriplot.exe',stage/APP)
        shutil.copy2(PORT/DLL,stage/DLL)
        verify_no_leaked_paths(stage/APP)
        schema = stage/'schema.json'
        run(stage/APP,'--schema','--out',schema)
        json.loads(schema.read_text(encoding='utf8'))
        regression(stage)
        publish({PORT/APP:stage/APP, PORT/'schema.json':schema, PORT/'API.md':ROOT/'docs/API.md', PORT/'API_CN.md':ROOT/'docs/API_CN.md',
                 KIT/APP:stage/APP, KIT/DLL:stage/DLL,
                 KIT/'API.md':ROOT/'docs/API.md', KIT/'API_CN.md':ROOT/'docs/API_CN.md', KIT/'schema.json':schema},stage)
        print('Verified SHA256:',sha(stage/APP))


if __name__=='__main__':
    main()
