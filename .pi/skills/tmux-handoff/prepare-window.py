#!/usr/bin/env python3
"""Preflight and create one detached coding window on the host tmux server."""

import argparse
from pathlib import Path
import re
import shlex
import subprocess
import sys
import tempfile
import time

CHECKS = {
    'tnc': 'type tnc',
    'puss': 'type puss',
    'tmuxifier': 'command -v tmuxifier',
    'worktree': '[[ -d "$1" && -r "$1" && -x "$1" ]]',
    'handoff': '[[ -f "$2" && -r "$2" ]]',
    'shared': '[[ -r "${3%/*}" && -w "${3%/*}" && -x "${3%/*}" ]]',
}
PANE = r'%[0-9]+'
# Keep the result file closed during login startup, including its DEBUG trap.
# Status 125 means writing the log failed, so the wrapper must not publish .done.
CHILD = 'trap - DEBUG\nexec 3>|"$3.log" || exit 125\n'
PREFLIGHT = CHILD + '\n'.join(
    f'if {check}; then rc=0; else rc=$?; fi\n'
    f'printf \'{name} %s\\n\' "$rc" >&3 || exit 125'
    for name, check in CHECKS.items()
)
CREATE = CHILD + r'''
export TMUX_PANE="$4"
if output=$(tnc --background "$1" 3>&- 2>/dev/null); then rc=0; else rc=$?; fi
printf 'tnc %s\n' "$rc" >&3 || exit 125
pane=${output##*$'\n'}
if [[ $rc == 0 && $pane =~ ^%[0-9]+$ ]]; then
    printf 'pane %s\n' "$pane" >&3 || exit 125
fi
'''
# This job always exits quietly. Only the shared files carry the host status.
WRAPPER = '''
stem=$1
shift
: >"$stem.log" || exit 0
if bash -lic "$@"; then rc=0; else rc=$?; fi
if printf '%s\\n' "$rc" >"$stem.status" && [ "$rc" -ne 125 ]; then
    : >"$stem.done" || :
fi
exit 0
'''


class StageError(Exception):
    pass


def quote_for_tmux(value):
    # tmux preserves ##[ for styling. Separate the hash from the bracket
    # with shell quotes, which /bin/sh removes after tmux expands the format.
    if '#[' in value:
        quoted = "'#'".join(shlex.quote(part) for part in value.split('#'))
    else:
        quoted = shlex.quote(value)
    return quoted.replace('#', '##')


def run_stage(args, job, stage, payload):
    stem = job / stage
    command = '>/dev/null 2>&1 ' + ' '.join(map(quote_for_tmux, [
        'bash', '-c', WRAPPER, 'handoff', str(stem), payload, 'handoff',
        str(args.worktree), str(args.handoff), str(stem), args.source_pane,
    ]))
    try:
        result = subprocess.run([
            'letee', 'tmux', '-S', str(args.socket), 'run-shell', '-b',
            '-t', args.source_pane, command,
        ], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL, timeout=args.timeout)
    except subprocess.TimeoutExpired:
        raise StageError('letee timed out') from None
    except OSError:
        raise StageError('could not invoke letee') from None
    if result.returncode:
        raise StageError(f'letee exited with status {result.returncode}')

    deadline = time.monotonic() + args.timeout
    try:
        while not stem.with_suffix('.done').exists():
            if time.monotonic() >= deadline:
                raise StageError('timed out waiting for shared host results')
            time.sleep(0.05)
        status = stem.with_suffix('.status').read_text(encoding='ascii')
        log = stem.with_suffix('.log').read_text(encoding='ascii')
    except (OSError, UnicodeError):
        raise StageError('could not read shared host results') from None
    if not re.fullmatch(r'(?:0|[1-9][0-9]{0,2})\n', status):
        raise StageError('invalid host status')
    if status != '0\n':
        raise StageError(f'host exited with status {status.strip()}')
    return log


def absolute_path(value):
    path = Path(value)
    if not path.is_absolute():
        raise argparse.ArgumentTypeError('expected an absolute path')
    return path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('socket', type=absolute_path)
    parser.add_argument('source_pane')
    parser.add_argument('worktree', type=absolute_path)
    parser.add_argument('handoff', type=absolute_path)
    parser.add_argument('shared_log_dir', type=absolute_path)
    parser.add_argument('--timeout', type=int, default=30, help='seconds per invocation or wait')
    args = parser.parse_args()
    if not re.fullmatch(PANE, args.source_pane):
        parser.error('source pane must be % followed by digits')
    if args.timeout <= 0:
        parser.error('timeout must be positive')
    try:
        job = Path(tempfile.mkdtemp(prefix='tmux-handoff-', dir=args.shared_log_dir))
    except OSError:
        print('preflight: could not create a shared result directory', file=sys.stderr)
        return 1
    print(f'Shared results: {str(job)!r}', file=sys.stderr)
    stage = 'preflight'
    try:
        log = run_stage(args, job, stage, PREFLIGHT)
        checks = re.fullmatch(''.join(f'{name} ([0-9]{{1,3}})\n' for name in CHECKS), log)
        if checks is None:
            raise StageError('missing or invalid check results')
        failed = [f'{name}={rc}' for name, rc in zip(CHECKS, checks.groups()) if rc != '0']
        if failed:
            raise StageError('failed checks: ' + ', '.join(failed))

        stage = 'create'
        log = run_stage(args, job, stage, CREATE)
        failed_tnc = re.fullmatch(r'tnc ([1-9][0-9]{0,2})\n', log)
        if failed_tnc:
            raise StageError(f'tnc exited with status {failed_tnc[1]}')
        pane = re.fullmatch(f'tnc 0\npane ({PANE})\n', log)
        if pane is None:
            raise StageError('missing or invalid pane result')
        print(pane[1])
    except StageError as exc:
        print(f'{stage}: {exc}', file=sys.stderr)
        if stage == 'create':
            print('The job may still have created a window. Inspect existing windows and logs; do not retry.',
                  file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
