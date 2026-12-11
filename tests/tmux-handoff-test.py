#!/usr/bin/env python3
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

HELPER = Path(__file__).resolve().parents[1] / '.pi/skills/tmux-handoff/prepare-window.py'

LETEE = r'''#!/usr/bin/env python3
import os
from pathlib import Path
import subprocess
import sys
import time

args = sys.argv[1:]
assert args[:-1] == ['tmux', '-S', os.environ['SOCKET'], 'run-shell', '-b', '-t', '%12']
assert '##{pane_id}' in args[-1]
# tmux preserves ##[ as a style escape rather than decoding it to #[.
assert '##[' not in args[-1]
result = subprocess.run(['/bin/sh', '-c', args[-1].replace('##', '#')], capture_output=True)
assert result.returncode == 0 and result.stdout == result.stderr == b'', result
job = next(Path(os.environ['SHARED']).iterdir())
mode = os.environ['MODE']
if mode == 'incomplete' and (job / 'preflight.done').exists():
    (job / 'preflight.log').write_text('tnc 0\npuss 0\n')
if mode == 'timeout' and (job / 'create.done').exists():
    (job / 'create.done').unlink()
print('private-letee-output')
if (job / 'create.done').exists():
    if mode == 'letee-failed':
        sys.exit(9)
    if mode == 'letee-timeout':
        time.sleep(5)
'''

STARTUP = r'''
printf '\033]0;private-startup-out\007\ntnc 0\npane %%999\n'
printf '\033]0;private-startup-err\007\n' >&2
function fake_tnc {
  printf 'called\n' >>"$CALLS"
  [[ "$1" == --background && "$2" == "$WORKTREE" && "$TMUX_PANE" == %12 ]] || return 2
  printf '%%999\n' >&2
  if [[ "$MODE" == tnc-failed ]]; then
    printf 'private-tnc-error\n' >&2
    return 7
  fi
  if [[ "$MODE" == ambiguous ]]; then
    printf 'private-invalid-pane\n'
  else
    printf 'layout output\n%%42\n'
  fi
}
alias tnc=fake_tnc
if [[ "$MODE" != failed ]]; then alias puss=true; fi
function tmuxifier { :; }
set -o noclobber
trap 'printf "private-debug-out\n"; printf "private-debug-err\n" >&2' DEBUG
'''


class HandoffTest(unittest.TestCase):
    def run_case(self, mode):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            worktree = root / "worktree's #{pane_id}"
            worktree.mkdir()
            handoff = worktree / "Julien's handoff.md"
            handoff.touch()
            shared = root / "shared #'s #[logs]"
            shared.mkdir()
            calls = root / 'calls'
            startup = root / 'startup'
            startup.write_text(STARTUP)
            socket = str(root / "host's socket")
            for name, script in {
                'letee': LETEE,
                # Use a real interactive Bash with an isolated startup file.
                'bash': '''#!/bin/sh
if [ "$1" = -lic ]; then
  shift
  exec /bin/bash --noprofile --rcfile "$STARTUP" -ic "$@"
fi
exec /bin/bash "$@"
''',
            }.items():
                path = root / name
                path.write_text(script)
                path.chmod(0o755)
            result = subprocess.run([
                sys.executable, str(HELPER), '--timeout', '1', socket, '%12',
                str(worktree), str(handoff), str(shared),
            ], env={**os.environ, 'PATH': f'{root}:{os.environ["PATH"]}', 'MODE': mode,
                    'SOCKET': socket, 'STARTUP': str(startup), 'CALLS': str(calls),
                    'WORKTREE': str(worktree), 'SHARED': str(shared), 'TMUX_PANE': '%999'},
                capture_output=True, text=True, timeout=10)
            jobs = list(shared.iterdir())
            self.assertEqual(len(jobs), 1, result.stderr)
            files = {p.name: p.read_text() for p in jobs[0].iterdir()}
            for output in [result.stdout, result.stderr, *files.values()]:
                self.assertNotIn('private-', output)
                self.assertNotIn('\x1b', output)
                self.assertNotIn('%999', output)
            return result, files, calls.read_text().splitlines() if calls.exists() else []

    def test_success(self):
        result, files, calls = self.run_case('success')
        self.assertEqual((result.returncode, result.stdout), (0, '%42\n'), result.stderr)
        self.assertEqual(calls, ['called'])
        self.assertEqual(files['preflight.log'],
                         'tnc 0\npuss 0\ntmuxifier 0\nworktree 0\nhandoff 0\nshared 0\n')
        self.assertEqual(files['create.log'], 'tnc 0\npane %42\n')

    def test_preflight_blocks_creation(self):
        for mode, message in [('failed', 'failed checks: puss=1'),
                              ('incomplete', 'missing or invalid check results')]:
            with self.subTest(mode=mode):
                result, files, calls = self.run_case(mode)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, '')
                self.assertIn(f'preflight: {message}', result.stderr)
                self.assertNotIn('create.log', files)
                self.assertEqual(calls, [])

    def test_uncertain_creation_is_not_replayed(self):
        for mode, message in [('ambiguous', 'missing or invalid pane result'),
                              ('tnc-failed', 'tnc exited with status 7'),
                              ('timeout', 'timed out waiting for shared host results'),
                              ('letee-failed', 'letee exited with status 9'),
                              ('letee-timeout', 'letee timed out')]:
            with self.subTest(mode=mode):
                result, _, calls = self.run_case(mode)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, '')
                self.assertIn(f'create: {message}', result.stderr)
                self.assertIn('may still have created a window', result.stderr)
                self.assertEqual(calls, ['called'])


if __name__ == '__main__':
    unittest.main()
