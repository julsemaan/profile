# Pi links and remote image paste

## Links

In Ghostty 1.3.1 on Linux, use Ctrl+Shift+click while Pi captures mouse input.
mux15 forwards OSC 8 hyperlink capability only when its outer tmux client reports
`hyperlinks`. Passthrough alone does not enable links.

The sandbox uses mux15's bundled tmux client instead of Debian's older client.
Publish the updated base image, then run `pi-unleashed-safely --rebuild` to consume
it. The client must remain compatible with the host's tmux server.

To diagnose each tmux layer, run this inside that layer:

```sh
tmux -S "${TMUX%%,*}" display-message -p \
  '#{version} #{client_termname} #{client_termfeatures}'
printf '\033]8;;https://example.com\033\\Example link\033]8;;\033\\\n'
```

Try Ctrl+Shift+click on the label. If it fails at the outer layer, do not force
Pi's hyperlink setting. Verify Ghostty and the outer client's detection first.
`bash tests/tmux-client-test.sh` checks client/server access on a private socket.

## Open assistant file references in Neovim

Inside mux15, Ctrl+click a file link in a Pi assistant reply to open it in the
existing Neovim pane in that same inner tmux window. A `:42` suffix moves to line
42. Modified buffers remain in Neovim with their unsaved text. mux15 focuses the
editor only after the open succeeds. Ordinary web links
keep their terminal gesture described above.

The source window must contain exactly one live Neovim registered by the updated
`julsemaan/nvim-profile`. It registers its RPC socket and executable, so SSH tmux
servers do not need Neovim on their own PATH. No editor, a disconnected socket, or several live
editors produces an error. mux15 never searches another window, starts an editor,
or discards unsaved changes. If the current buffer cannot be left safely, the
open fails and focus stays in Pi.

Install matching updated mux15 versions locally and on SSH hosts, install this
profile and the updated Neovim profile, then restart existing Neovims yourself.
Start fresh Pi sandboxes so they receive workspace mount mappings. Only explicit
workspace binds from the default mount, `--mount`, and repeated `--mount2` are
eligible. Remapped paths open at their host location on the machine running the
inner tmux server, including over SSH. Container-only paths remain plain text.

The display-only extension recognizes path-like prose and inline-code references.
Use inline code or quotes for paths containing spaces. Fenced code, existing links,
user messages, and tool output are unchanged. Extensionless names should include
`./` or a directory. No filesystem scan runs while Pi renders replies.

Links use `mux15-open:///absolute/percent-encoded/path?line=N`. The URI carries
only a host filename and optional line, never an editor or tmux target. The
wrapper passes workspace mappings in `PI_FILE_LINK_MOUNTS`, base64-encoded UTF-8
NUL-separated host/container pairs with a trailing NUL.

Before relying on this, verify actual clicks locally and over SSH with separate
Neovims in two windows, a remapped mount, a line-number reference, and unsaved
editor changes. Unit tests do not verify terminal mouse forwarding.

## Remote image paste

Install this profile on the laptop and remote host, and deploy the matching
mux15 changes on both. The laptop needs Node.js 20 or newer and either
`wl-paste` for Wayland or `xclip` for X11. SSH must allow reverse Unix-socket
forwarding. No Ghostty upgrade is required.

Image paste is enabled by default in mux15. To disable it, add this before any
table headers in the laptop's `~/.config/mux15/config.toml`:

```toml
ssh_image_paste = false
```

An existing explicit `false` stays disabled after an upgrade. Remove that setting
or change it to `true` to enable image paste.

Start a fresh mux15 cockpit yourself after deployment. Attach a remote session,
then start Pi through `pi-unleashed-safely`. Existing shells discover the current
session's clipboard directory when starting the sandbox.

Copy a screenshot on the laptop, then press Ctrl+Alt+V while typing in Pi.
Alt+Shift+V and `/ssh-paste` are also available. The action inserts a private
image path at the cursor. Pi attaches the image when you submit the prompt.
Ordinary terminal text paste is unchanged. The remote paste action also accepts
clipboard text. Inline previews are not required.

To save an image outside Pi or Docker, run this in the remote mux15 Bash pane:

```sh
image=$(mux15 paste-image) && file "$image"
```

The command prints the private saved image path and rejects text-only clipboards.
It uses Python's standard library, with no Node.js, Pi, Docker, or profile helper
files required on the remote host. No manual clipboard environment export is needed.
Host-side image files remain in `/tmp` until you or the system removes them.

The managed package is a hardened, pinned copy of
`@yukikisaku/pi-ssh-paste-image@0.1.1`, with attribution and tests under
`.pi/packages/ssh-paste-image`. The original one-shot SSH wrapper is not used.
mux15 owns a dedicated SSH connection and local daemon for each attachment.
Discovery connections still reuse their existing masters.

Each laptop, host, tmux server, and session gets a separate private rendezvous directory.
The sandbox mounts only that directory, read-only. A fresh token and socket
are published on each attachment, and Pi rereads them on each paste. Returning
to the same session reconnects an already-running Pi without retaining an old
authentication token. Another laptop cannot redirect that Pi to its clipboard.
Only one image-paste attachment may own a remote tmux server at a time.
Concurrent owners are rejected, including attachments to different sessions on
that server. Normal session and host switching releases ownership.

Enabling the bridge grants the sandbox clipboard-read permission. A process with access
to the socket and token can request clipboard data without a physical keypress.
The extension itself reads only on an explicit paste action. It transfers images
and text, never files referenced by clipboard URI lists. Transfers are capped at
20 MiB and failures time out. Wayland does not fall back to a stale X11 clipboard.

Disconnecting or switching hosts stops the daemon. Empty clipboards, unavailable
connections, and oversized images report an error. Image files remain in the
container's private temporary directory until the sandbox exits.

Before relying on it, check a real screenshot, ordinary text paste, reconnect,
and host switching in your Ghostty session. Also check empty clipboard and a
disconnected transport. These terminal and laptop checks cannot be established
by unit tests alone.
