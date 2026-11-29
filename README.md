# BroQR

[![Test, build, and publish prerelease](https://github.com/idan/broqr/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/idan/broqr/actions/workflows/ci.yml)

A small Tauri + Rust desktop app for printing images directly to a **Brother
QL-810W over Wi-Fi**, using **62 mm (2.4″) continuous black-on-white tape**.

Drag an image directly from your browser, drop a saved file, choose, or paste;
preview it; print one label and automatically cut it. No system print dialog,
printer driver, Python runtime, cloud upload, or QR decoding is involved.

![BroQR main screen](docs/main.png)

[Configuration](docs/config.png) · [Print preview](docs/preview.png)

## Image sizing

- Preserve **all** image content: QR, bottom text, and existing white borders.
- Rotate landscape images clockwise so the shorter edge runs across the tape.
- Scale that edge to **696 dots**, the tape's printable width, at **300 dpi**.
- Use **nearest-neighbor** resampling and a fixed black/white threshold (128);
  **no smoothing and no dithering**.
- Composite transparent pixels onto white.
- Honor image orientation metadata before deciding which edge is shorter.
- Print exactly the pixels shown in the monochrome preview, from an in-memory
  snapshot rather than reopening the source file.

For example, 800 × 1000 becomes 696 × 870. A 1000 × 800 image becomes the same
size after a 90° rotation. No automatic crop, whitespace removal, or QR
regeneration is performed.

696 dots correspond to approximately **58.9 mm** of artwork width. The printer
still has physical side margins. Continuous tape also requires a minimum
**35-dot / approximately 3 mm feed margin at each end**. The app's cut-length
estimate includes these two margins; actual cutter behavior may vary. BroQR adds
no other page-layout padding.

Existing QR quiet zones are preserved, **not repaired or added**. An input code
that already lacks its required white border, or is too blurry/low-resolution,
may remain unscannable. Test an actual printed return code before relying on it.

## Run the desktop app

Install:

- A current stable [Rust toolchain](https://rustup.rs/) (dependencies require Rust
  1.88 or newer; latest stable recommended).
- [Node.js](https://nodejs.org/) **22.12 or newer** (24 LTS recommended).
- **Windows:** Visual Studio Build Tools with the **Desktop development with C++**
  workload and the Windows SDK; Microsoft Edge WebView2 Runtime. Use the default
  MSVC Rust toolchain.
- **macOS:** Xcode Command Line Tools (`xcode-select --install`).

Then, from this directory:

```sh
npm ci
npm run desktop:dev
```

In the app:

1. First run opens configuration. Click **Find printers** and select your QL-810W,
   or type its IP address. A connection check runs automatically; typing waits
   one second after the last keystroke. Successful choices are saved automatically.
2. Click **Done**. The top bar shows the selected printer and connection status;
   **Configure** returns to setup at any time.
3. Drag an image onto the main area, paste with **Ctrl/⌘ V**, or click anywhere
   in that area to choose a file. It is disabled while no printer is connected.
4. Check the preview and deliberately click **Print**. Loading never prints.
   **Clear**, next to Print, returns to the empty drop target without changing
   the selected printer. While sending, all preview interactions are disabled
   and a scanline moves down the image as an indeterminate busy indicator
   (not a measured print percentage). Successful transmission clears the image
   automatically; errors keep it available for inspection and a deliberate retry.

There are no section headers, dimensions, extra action buttons, or footers.
The window opens at 480 × 520 and can be resized. Saved printers are checked
on startup and every 15 seconds while idle; failed checks disable image input
until a later successful check.

Keyboard shortcuts: **Ctrl/⌘ O** to choose, **Ctrl/⌘ V** to paste an image (outside
text fields), and **Ctrl/⌘ Enter** to print.

The printer address is saved in the platform's application configuration
directory under `com.broqr.desktop/settings.json`, along with its discovered
name and `.local` hostname where available. Settings from earlier versions
containing only `printerAddress` are migrated automatically. Images stay only in memory;
the app does not retain copies or upload them. Browser image URLs are fetched
directly from their source, without sharing browser cookies or login state.

### Dragging from a browser

BroQR accepts image files, embedded `data:image/...` images, and HTTP(S) image
URLs supplied by Chrome/Edge/Firefox/Safari drag data. When an image is wrapped
in a link, the image's source is used instead of the surrounding page's URL.
Dropped HTML is never displayed or executed. Dropping only loads the preview;
it never prints automatically.

A private `blob:` URL belongs to the source browser and cannot be downloaded by
a different app unless the drag includes actual file bytes. An image that
requires your browser's cookies may also fail to download. In either case,
**Copy Image → Ctrl/⌘ V** is the reliable fallback; BroQR does not inspect
your browser profile or silently substitute clipboard content.

Downloads have a 15-second timeout, a 32 MiB size limit (including responses
without a Content-Length header), and a five-redirect limit. Credential-bearing
URLs and HTTPS-to-HTTP redirects are refused. Signed URLs are not included in
error messages or saved in settings. Browser files are passed to Rust as raw
bytes, so file drops still work after disabling Tauri's file-only drag handler
for HTML5/WebView2 drag-and-drop support on Windows.

### Printer discovery and connection status

**Find printers** browses local mDNS/DNS-SD services (`_pdl-datastream._tcp`,
`_printer._tcp`, `_ipp._tcp`) for about four seconds and lists matching QL-810W
printers. Results for the same hostname are combined. This uses a pure Rust
mDNS implementation—no Bonjour installation, Brother driver, or subnet scan.
Only an explicitly selected result is connected; finding one does not select it.

A discovered `.local` hostname is remembered and resolved on later connection
checks, so a changed DHCP address can be refreshed. The last IP is a fallback
when multicast resolution is unavailable. Raw-service advertisements supply the
printing port; IPP/LPR advertisements identify the printer but do not change the
raw printing port from **9100**. Generic arbitrary DNS hostname entry is not
supported; manual input accepts IP addresses or explicit IP/port pairs, such as
`192.168.1.50:9100` or `[::1]:9100`.

The computer and printer must be reachable on the same network, with raw TCP
printing enabled. Discovery needs multicast UDP 5353 and may be blocked by
firewalls, guest Wi-Fi, VPNs, or network isolation. Allow local-network access
if macOS prompts for it; the app includes its local-network usage declaration.
If discovery finds nothing, manual IP entry still works. A DHCP reservation is
useful when configuring by IP.

**Connected** means the raw printing endpoint accepted a TCP connection. The
availability check sends **no printer commands**, does not consume labels, and
does not depend on raster status replies that may be absent over Wi-Fi. It does
**not** verify the model, tape, cover, or job completion. Detailed SNMP status is
not implemented. All connection checks are automatic; there is no Test or Save
button. A newer edit/selection invalidates older check results, and settings
writes are serialized so a slow stale operation cannot restore the wrong printer.

## Build installers

On each target OS:

```sh
npm run desktop:build
```

Outputs are in `target/release/bundle/`:

- Windows: NSIS installer / MSI.
- macOS: application bundle / DMG.

One codebase, separate platform builds. [GitHub Actions](https://github.com/idan/broqr/actions)
tests the core and frontend on Windows/macOS/Linux, then builds Windows x64
installers and a **universal macOS DMG** (Intel + Apple Silicon).

Every successful push to `main` publishes a **new prerelease** with those
installers attached, after all tests and platform builds pass. Releases use tags
like `main-build-12-abc1234`, tied to the exact commit; the application version
is not automatically bumped. Notes contain only a link to the build commit and
linked commit subjects since the previous release, including draft releases.
The first release lists the full history.

Prereleases are publicly available on the [Releases page](https://github.com/idan/broqr/releases),
without signing in. Each release stays a draft until its installers finish
uploading, then is published automatically. Installers are also kept as Actions
artifacts for 30 days. Re-running a workflow can resume an unpublished draft;
it refuses to overwrite an already-published release. Manual workflow runs on
`main` can publish prereleases too. Branch/PR builds do not create releases, and
older main builds are not automatically canceled.

Windows builds remain **unsigned** unless signing credentials are configured.
Mac app bundles are **ad-hoc signed** with their bundle identifier
`com.broqr.desktop`; CI verifies the bundle and executable signatures and the
local-network declarations. This replaces the linker-only executable signature
and avoids a different executable signing identifier. It does not provide a
trusted publisher identity or notarization: Windows SmartScreen and macOS
Gatekeeper may still warn. Ad-hoc signing can still have unreliable macOS local
network permission identity. For reliable public distribution, configure Apple
Developer ID signing/notarization and Windows signing rather than disabling
security settings. `APPLE_SIGNING_IDENTITY` can override the default ad-hoc
identity when real signing credentials are configured.

Linux desktop builds are also possible, but require Tauri's native packages,
typically `libwebkit2gtk-4.1-dev build-essential libssl-dev librsvg2-dev
libayatana-appindicator3-dev`. See
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

## Rust CLI (no desktop/webview dependencies)

The workspace defaults to the headless Rust crates and CLI, so these commands
also work on systems without GTK/WebKit.

Prepare and inspect without printing:

```sh
cargo run -p broqr-cli -- prepare return.png --preview preview.png --raster label.bin
```

Check the printer without printing:

```sh
cargo run -p broqr-cli -- check --printer 192.168.1.50
```

Print one label:

```sh
cargo run -p broqr-cli -- print --printer 192.168.1.50 return.png
```

Install the standalone CLI locally with
`cargo install --path crates/broqr-cli --locked`.

## Printing and status behavior

The Rust encoder implements Brother's documented QL-8xx raster protocol directly:
400-byte invalidate, initialization, raster mode, automatic status notifications,
62 mm continuous media, quality-priority 300 dpi monochrome, minimum feed margins,
uncompressed 90-byte raster rows with 12 unused pins on each side, and final
print/feed/auto-cut.

Before sending a job, BroQR requests printer status without clearing an active
job. If a response is available, it checks the **QL-810W model**, **62 mm
continuous media**, errors, and ready state. Wrong media, open cover, busy
printer, etc. stop the job when reported.

Some network configurations expose a write-only/raw endpoint without status
replies. BroQR can still send a job in that case. The UI distinguishes:

- The desktop UI simply shows **Sent to printer** after a complete transmission.
  This is not a claim that physical printing finished. Check the physical printer
  before deliberately repeating a label if nothing came out.
- The CLI retains detailed output: **Printing completed** only when the printer
  explicitly confirms it; otherwise **Label sent, unconfirmed**.

No job is automatically retried. The UI and backend both prevent overlapping
print requests from this app. Other apps/computers should not print to the same
device simultaneously. A send failure can leave a partial job in the printer;
follow its normal recovery procedure and inspect it before retrying.

**Only ordinary black-on-white tape is supported in this version.** The
black/red DK-22251 roll requires a different raster mode and is not supported.
The generic media status does not reliably distinguish its color capability.

## Diagnostic log

Open **View → Log** from the native menu, or press **Ctrl/⌘ Shift L**.
The separate Log window updates while the main window is in use. **Copy** puts
the session log on the clipboard for sharing; **Clear** clears its entries.
Closing and reopening the Log window does not discard the session history.

The log includes app/OS version and architecture, local network interfaces,
mDNS setup and service discovery, hostname resolution, exact TCP error kinds
and OS error codes, and print-transfer outcomes. On macOS it also reports
whether the app is running from Applications, a mounted DMG, or App
Translocation, plus basic code-signature identity information. This does not
query or change macOS privacy settings.

Logs are **memory-only**, bounded to the most recent 500 entries, and reset when
the app exits. Startup context remains visible after Clear. Image pixels, image
filenames, browser URLs, clipboard contents, and HTTP-library logs are excluded.
Local network addresses and device names are included: **review before sharing**.

For connection troubleshooting: open Log, click Clear, reproduce the failed
manual connection/discovery, then click Copy. A successful `nc` test from
Terminal does not guarantee that macOS grants the GUI app equivalent local
network access; the log helps distinguish socket errors without guessing.

## Development and tests

```sh
npm run check
```

Equivalent checks:

```sh
npm run build
npm test
cargo fmt --all -- --check
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
```

`npm run dev` is a browser-only UI preview, **not** the desktop app. Native image
selection, clipboard access, and printing are disabled there. Use
`npm run desktop:dev` for real functionality.

### Physical printer smoke test

Generate a synthetic QR with a text line underneath (not an Amazon return code):

```sh
cargo run -p broqr-core --example test_image -- broqr-test.png
cargo run -p broqr-cli -- prepare broqr-test.png --preview preview.png
```

Open `broqr-test.png` in the desktop app, or print it with the CLI. Check that
the bottom text is present and readable, then scan the printed QR. Its payload
should be `BROQR TEST - NOT AN AMAZON RETURN CODE`. Try one of your real return
images next, keeping any original quiet-zone border intact.

To explicitly exercise real local multicast with a mock printer (no real printer
is contacted or printed to), run:

```sh
cargo test -p broqr-discovery multicast_smoke -- --ignored --nocapture
```

This test is skipped by default because CI/network policies may block multicast.

Tests cover sizing, bottom-content preservation, rotation, transparency,
monochrome preview parity, golden raster commands/bit packing, a generated QR
that remains decodable after scaling, mock TCP printer status/transfer behavior,
and UI print/paste/error/concurrency behavior. Browser imports also have tests
for drag formats, binary file IPC, data images, redirects, HTTP errors, download
size limits, credential/privacy handling, discovery result filtering/deduplication,
connection checks that send no bytes, first-run setup, input debounce, stale
results, serialized saving, disconnected input guards, and deliberate printing. They do **not** replace a real
printer or Windows/macOS drag-and-drop test.

Supported file formats: PNG, JPEG, WebP, BMP, GIF, TIFF. Animated/multi-page
formats use a single image; PDF/HEIC/SVG are not supported. Input limits are
32 MiB and 64 megapixels; overlong labels are rejected rather than cropped or
silently shrunk.

### Project layout

```text
src/                  TypeScript interface and UI tests
src-tauri/            Native desktop commands, settings, clipboard, packaging
crates/broqr-core/    Image preparation, Brother raster encoder, TCP/status
crates/broqr-cli/     Standalone Rust CLI
crates/broqr-input/   Bounded HTTP(S)/embedded browser image imports
crates/broqr-discovery/ Local mDNS discovery, address refresh, connection checks
.github/workflows/   Cross-platform tests and installer builds
```

Protocol reference:
[Brother QL-800 / QL-810W / QL-820NWB Raster Command Reference v1.01](https://download.brother.com/welcome/docp100278/cv_ql800_eng_raster_101.pdf),
particularly sections 2.1, 2.3.3–2.3.5, and 4.
