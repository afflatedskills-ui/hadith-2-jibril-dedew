#!/usr/bin/env python3
"""
Playwright regression check for WCAG 2.2 SC 2.4.11 Focus Not Obscured (Minimum).

Verifies that `--sticky-height` and `--dock-height` stay synced to the live
rendered heights of `#sticky-controls` and `.player-dock` across desktop and
mobile viewports (with `.loop-bar` both hidden and active), and that 0% of
every focused transcript link, chunk play button, chunk loop button, and quote
loop button overlaps `#sticky-controls` or `.player-dock` during forward (`Tab`)
and reverse (`Shift+Tab`) keyboard navigation.

Usage:
  python3 tests/verify_focus_visibility.py
  python3 tests/verify_focus_visibility.py --screenshots-dir /tmp
"""

import argparse
import functools
import http.server
import json
import math
import socketserver
import sys
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

REPO_ROOT = Path(__file__).resolve().parent.parent

VIEWPORTS = [
    (1280, 800),
    (1024, 768),
    (390, 844),
    (320, 640),
]


class QuietHTTPRequestHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def copyfile(self, source, outputfile):
        try:
            super().copyfile(source, outputfile)
        except (BrokenPipeError, ConnectionResetError):
            pass


class ThreadingTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True


def start_static_server(directory: Path):
    handler = functools.partial(QuietHTTPRequestHandler, directory=str(directory))
    httpd = ThreadingTCPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, port


def rect_overlap_area(a: dict, b: dict) -> float:
    x_overlap = max(0.0, min(a["right"], b["right"]) - max(a["left"], b["left"]))
    y_overlap = max(0.0, min(a["bottom"], b["bottom"]) - max(a["top"], b["top"]))
    return x_overlap * y_overlap


def inspect_focus_state(page) -> dict:
    return page.evaluate(
        """() => {
          const el = document.activeElement;
          const sticky = document.getElementById('sticky-controls');
          const dock = document.querySelector('.player-dock');
          const root = document.documentElement;
          const rootStyle = getComputedStyle(root);
          const toObj = (r) => ({
            top: r.top,
            bottom: r.bottom,
            left: r.left,
            right: r.right,
            width: r.width,
            height: r.height,
          });
          return {
            tag: el ? el.tagName : null,
            id: el ? el.id : null,
            className: el ? String(el.className || '') : '',
            ariaLabel: el ? el.getAttribute('aria-label') : null,
            inTranscript: Boolean(el && el.closest('#transcript-root')),
            inSticky: Boolean(el && sticky && sticky.contains(el)),
            inDock: Boolean(el && dock && dock.contains(el)),
            isSkipLink: Boolean(el && el.classList && el.classList.contains('skip-link')),
            elRect: el ? toObj(el.getBoundingClientRect()) : null,
            stickyRect: sticky ? toObj(sticky.getBoundingClientRect()) : null,
            dockRect: dock ? toObj(dock.getBoundingClientRect()) : null,
            inlineStickyHeight: root.style.getPropertyValue('--sticky-height').trim(),
            inlineDockHeight: root.style.getPropertyValue('--dock-height').trim(),
            scrollPaddingTop: parseFloat(rootStyle.scrollPaddingTop),
            scrollPaddingBottom: parseFloat(rootStyle.scrollPaddingBottom),
            scrollY: window.scrollY,
          };
        }"""
    )


def check_viewport(browser, url: str, width: int, height: int, screenshots_dir: Path | None):
    failures = []
    summary = []

    context = browser.new_context(
        viewport={"width": width, "height": height},
        reduced_motion="reduce",
    )
    page = context.new_page()
    page.goto(url, wait_until="networkidle")
    page.wait_for_selector(".segment-play-btn")
    page.wait_for_timeout(100)

    # Count expected transcript focusables (links, chunk play, chunk loop, quote loop)
    expected_transcript_focusables = page.evaluate(
        """() => {
          const root = document.getElementById('transcript-root');
          return root.querySelectorAll('a[href], button:not([disabled])').length;
        }"""
    )
    if expected_transcript_focusables == 0:
        failures.append(f"[{width}x{height}] No focusable controls found inside #transcript-root")

    for loop_active in (False, True):
        mode_label = "loop-active" if loop_active else "loop-hidden"

        if loop_active:
            # Activate chunk loop on chunk 1, then pause audio so auto-scroll does not fight Tab
            page.evaluate(
                """() => {
                  const audio = document.getElementById('audio-el');
                  audio.muted = true;
                }"""
            )
            page.click("#toggle-loop")
            page.evaluate("() => document.getElementById('audio-el').pause()")
            page.wait_for_timeout(100)
        else:
            # Ensure loop bar is hidden
            page.evaluate(
                """() => {
                  const clearBtn = document.getElementById('btn-loop-clear');
                  const loopBar = document.getElementById('loop-bar');
                  if (loopBar && !loopBar.hidden && clearBtn) clearBtn.click();
                }"""
            )
            page.wait_for_timeout(100)

        # Verify custom properties match live rendered heights
        state = inspect_focus_state(page)
        expected_sticky = f"{math.ceil(state['stickyRect']['height'])}px"
        expected_dock = f"{math.ceil(state['dockRect']['height'])}px"
        if state["inlineStickyHeight"] != expected_sticky:
            failures.append(
                f"[{width}x{height} {mode_label}] --sticky-height={state['inlineStickyHeight']!r}, expected {expected_sticky!r}"
            )
        if state["inlineDockHeight"] != expected_dock:
            failures.append(
                f"[{width}x{height} {mode_label}] --dock-height={state['inlineDockHeight']!r}, expected {expected_dock!r}"
            )

        # Verify scroll-padding exceeds actual bar heights
        if state["scrollPaddingTop"] < state["stickyRect"]["height"]:
            failures.append(
                f"[{width}x{height} {mode_label}] scroll-padding-top ({state['scrollPaddingTop']}) < sticky height ({state['stickyRect']['height']})"
            )
        if state["scrollPaddingBottom"] < state["dockRect"]["height"]:
            failures.append(
                f"[{width}x{height} {mode_label}] scroll-padding-bottom ({state['scrollPaddingBottom']}) < dock height ({state['dockRect']['height']})"
            )

        # Capture total focusable count in document for bounded tabbing
        total_focusables = page.evaluate(
            """() => {
              const els = Array.from(document.querySelectorAll('a[href], button:not([disabled]), input:not([disabled])'));
              return els.filter((el) => {
                if (el.closest('dialog:not([open])')) return false;
                if (el.closest('[hidden]')) return false;
                const s = getComputedStyle(el);
                return s.display !== 'none' && s.visibility !== 'hidden';
              }).length;
            }"""
        )

        # --- Forward Tab pass ---
        page.evaluate("() => { window.scrollTo(0, 0); if (document.activeElement) document.activeElement.blur(); }")
        page.locator("#yt-source-link").focus()
        fwd_checked = 0
        fwd_overlaps = 0
        screenshot_taken = False

        for _ in range(total_focusables + 5):
            page.keyboard.press("Tab")
            st = inspect_focus_state(page)
            if not st["elRect"] or st["inSticky"] or st["inDock"] or st["isSkipLink"]:
                continue
            if not st["inTranscript"] and st["id"] != "yt-source-link":
                continue

            el_area = st["elRect"]["width"] * st["elRect"]["height"]
            if el_area <= 0:
                continue

            fwd_checked += 1
            sticky_overlap = rect_overlap_area(st["elRect"], st["stickyRect"])
            dock_overlap = rect_overlap_area(st["elRect"], st["dockRect"])
            if sticky_overlap > 0.5 or dock_overlap > 0.5:
                fwd_overlaps += 1
                pct = max(sticky_overlap, dock_overlap) / el_area * 100.0
                failures.append(
                    f"[{width}x{height} {mode_label} Tab] Overlap {pct:.1f}% on <{st['tag']} class={st['className']!r} aria-label={st['ariaLabel']!r}> "
                    f"el=({st['elRect']['top']:.1f}..{st['elRect']['bottom']:.1f}) "
                    f"sticky=(0..{st['stickyRect']['bottom']:.1f}) dock=({st['dockRect']['top']:.1f}..{height})"
                )

            if (
                screenshots_dir is not None
                and loop_active
                and not screenshot_taken
                and width in (1280, 390)
                and st["inTranscript"]
                and fwd_checked >= 12
            ):
                shot_path = screenshots_dir / f"focus_verified_{width}x{height}_loop_active.png"
                page.screenshot(path=str(shot_path), full_page=False)
                screenshot_taken = True

            # Stop once we reach the player dock
            if st["inDock"]:
                break

        # --- Reverse Shift+Tab pass ---
        # Start from the always-visible seek slider inside the player dock at bottom of page
        page.evaluate("() => window.scrollTo(0, document.body.scrollHeight)")
        page.locator("#seek-slider").focus()
        rev_checked = 0
        rev_overlaps = 0

        for _ in range(total_focusables + 5):
            page.keyboard.press("Shift+Tab")
            st = inspect_focus_state(page)
            if not st["elRect"] or st["inSticky"] or st["inDock"] or st["isSkipLink"]:
                if st["id"] == "yt-source-link":
                    pass
                else:
                    continue
            if not st["inTranscript"] and st["id"] != "yt-source-link":
                continue

            el_area = st["elRect"]["width"] * st["elRect"]["height"]
            if el_area <= 0:
                continue

            rev_checked += 1
            sticky_overlap = rect_overlap_area(st["elRect"], st["stickyRect"])
            dock_overlap = rect_overlap_area(st["elRect"], st["dockRect"])
            if sticky_overlap > 0.5 or dock_overlap > 0.5:
                rev_overlaps += 1
                pct = max(sticky_overlap, dock_overlap) / el_area * 100.0
                failures.append(
                    f"[{width}x{height} {mode_label} Shift+Tab] Overlap {pct:.1f}% on <{st['tag']} class={st['className']!r} aria-label={st['ariaLabel']!r}> "
                    f"el=({st['elRect']['top']:.1f}..{st['elRect']['bottom']:.1f}) "
                    f"sticky=(0..{st['stickyRect']['bottom']:.1f}) dock=({st['dockRect']['top']:.1f}..{height})"
                )

            if st["id"] == "yt-source-link":
                break

        if fwd_checked < expected_transcript_focusables:
            failures.append(
                f"[{width}x{height} {mode_label}] Forward Tab only checked {fwd_checked} < {expected_transcript_focusables} transcript focusables"
            )
        if rev_checked < expected_transcript_focusables:
            failures.append(
                f"[{width}x{height} {mode_label}] Reverse Shift+Tab only checked {rev_checked} < {expected_transcript_focusables} transcript focusables"
            )

        summary.append(
            {
                "viewport": f"{width}x{height}",
                "mode": mode_label,
                "stickyHeight": round(state["stickyRect"]["height"], 1),
                "dockHeight": round(state["dockRect"]["height"], 1),
                "scrollPaddingTop": round(state["scrollPaddingTop"], 1),
                "scrollPaddingBottom": round(state["scrollPaddingBottom"], 1),
                "fwdChecked": fwd_checked,
                "fwdOverlaps": fwd_overlaps,
                "revChecked": rev_checked,
                "revOverlaps": rev_overlaps,
            }
        )

    context.close()
    return summary, failures


def run_suite(screenshots_dir: Path | None = None) -> int:
    httpd, port = start_static_server(REPO_ROOT)
    url = f"http://127.0.0.1:{port}/index.html"
    all_summaries = []
    all_failures = []

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                headless=True,
                args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"],
            )
            for width, height in VIEWPORTS:
                summary, failures = check_viewport(browser, url, width, height, screenshots_dir)
                all_summaries.extend(summary)
                all_failures.extend(failures)
            browser.close()
    finally:
        httpd.shutdown()
        httpd.server_close()

    print("FOCUS_VISIBILITY_SUMMARY=" + json.dumps(all_summaries, indent=2))
    if all_failures:
        print("FOCUS_VISIBILITY_FAILURES:")
        for f in all_failures:
            print("  -", f)
        return 1

    print("ALL_FOCUS_VISIBILITY_CHECKS_PASSED")
    return 0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--screenshots-dir", type=str, default=None)
    args = parser.parse_args()
    screenshots_dir = Path(args.screenshots_dir) if args.screenshots_dir else None
    sys.exit(run_suite(screenshots_dir=screenshots_dir))


if __name__ == "__main__":
    main()
