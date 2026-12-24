#!/usr/bin/env python3
"""
Playwright regression check for player dock reflow and target sizing across viewports.

Usage:
  python3 tests/verify_dock_reflow.py
  python3 tests/verify_dock_reflow.py --screenshot-dir /tmp/dock-screenshots
"""

import argparse
import functools
import http.server
import os
import socketserver
import sys
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

REPO_ROOT = Path(__file__).resolve().parent.parent

DOCK_BUTTON_IDS = [
    "btn-prev-chunk",
    "btn-back-5",
    "btn-play-pause",
    "btn-fwd-5",
    "btn-next-chunk",
    "toggle-loop-range",
    "btn-speed",
]

VIEWPORT_WIDTHS = [320, 340, 360, 375, 390, 1280]


class QuietHTTPRequestHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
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


def measure_viewport(page, width: int, height: int, coarse: bool, loop_bar_visible: bool):
    if loop_bar_visible:
        page.evaluate(
            """() => {
                const bar = document.getElementById('loop-bar');
                const repick = document.getElementById('btn-loop-repick');
                const count = document.getElementById('loop-bar-count');
                const text = document.getElementById('loop-bar-text');
                if (bar) bar.hidden = false;
                if (repick) repick.hidden = false;
                if (count) count.hidden = false;
                if (text) text.textContent = 'Looping phrase (Chunk 1)';
                document.body.classList.add('has-loop-bar');
            }"""
        )
    else:
        page.evaluate(
            """() => {
                const bar = document.getElementById('loop-bar');
                if (bar) bar.hidden = true;
                document.body.classList.remove('has-loop-bar');
            }"""
        )

    return page.evaluate(
        """(buttonIds) => {
            const innerWidth = window.innerWidth;
            const innerHeight = window.innerHeight;
            const scrollWidth = document.documentElement.scrollWidth;
            const pointerCoarse = window.matchMedia('(pointer: coarse)').matches;
            const dock = document.querySelector('.player-dock');
            const dockRect = dock.getBoundingClientRect();
            const bodyPaddingBottom = parseFloat(getComputedStyle(document.body).paddingBottom) || 0;

            const buttons = buttonIds.map((id) => {
                const el = document.getElementById(id);
                const r = el.getBoundingClientRect();
                return {
                    id,
                    left: r.left,
                    right: r.right,
                    top: r.top,
                    bottom: r.bottom,
                    width: r.width,
                    height: r.height,
                };
            });

            const loopBar = document.getElementById('loop-bar');
            let loopActionsRect = null;
            if (loopBar && !loopBar.hidden) {
                const actions = loopBar.querySelector('.loop-bar-actions');
                if (actions) {
                    const r = actions.getBoundingClientRect();
                    loopActionsRect = {
                        left: r.left,
                        right: r.right,
                        width: r.width,
                        height: r.height,
                    };
                }
            }

            return {
                innerWidth,
                innerHeight,
                scrollWidth,
                pointerCoarse,
                dockHeight: dockRect.height,
                dockTop: dockRect.top,
                bodyPaddingBottom,
                buttons,
                loopActionsRect,
            };
        }""",
        DOCK_BUTTON_IDS,
    )


def run_checks(screenshot_dir: Path | None, prefix: str):
    httpd, port = start_static_server(REPO_ROOT)
    url = f"http://127.0.0.1:{port}/index.html"
    failures = []

    if screenshot_dir:
        screenshot_dir.mkdir(parents=True, exist_ok=True)

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            try:
                for coarse in (False, True):
                    pointer_label = "coarse" if coarse else "fine"
                    min_target = 44.0 if coarse else 24.0

                    for width in VIEWPORT_WIDTHS:
                        height = 667 if width < 1000 else 800
                        context = browser.new_context(
                            viewport={"width": width, "height": height},
                            has_touch=coarse,
                            is_mobile=coarse,
                        )
                        page = context.new_page()
                        # Prevent external font requests from slowing down or failing offline
                        page.route(
                            "**://fonts.googleapis.com/**",
                            lambda route: route.abort(),
                        )
                        page.route(
                            "**://fonts.gstatic.com/**",
                            lambda route: route.abort(),
                        )
                        page.goto(url, wait_until="domcontentloaded")
                        page.wait_for_selector(".player-dock")

                        for loop_bar_visible in (False, True):
                            loop_label = "loop-on" if loop_bar_visible else "loop-off"
                            case_name = f"{width}px/{pointer_label}/{loop_label}"
                            m = measure_viewport(page, width, height, coarse, loop_bar_visible)

                            if m["pointerCoarse"] != coarse:
                                failures.append(
                                    f"[{case_name}] expected pointerCoarse={coarse}, got {m['pointerCoarse']}"
                                )

                            if m["scrollWidth"] > m["innerWidth"] + 0.5:
                                failures.append(
                                    f"[{case_name}] horizontal overflow: scrollWidth={m['scrollWidth']} > innerWidth={m['innerWidth']}"
                                )

                            for btn in m["buttons"]:
                                if btn["left"] < -0.5 or btn["right"] > m["innerWidth"] + 0.5:
                                    clip = max(-btn["left"], btn["right"] - m["innerWidth"])
                                    failures.append(
                                        f"[{case_name}] #{btn['id']} clips outside [0, {m['innerWidth']}] "
                                        f"(left={btn['left']:.1f}, right={btn['right']:.1f}, clip={clip:.1f}px)"
                                    )
                                if btn["width"] < min_target - 0.5 or btn["height"] < min_target - 0.5:
                                    failures.append(
                                        f"[{case_name}] #{btn['id']} target too small: "
                                        f"{btn['width']:.1f}x{btn['height']:.1f}px (min {min_target}px)"
                                    )

                            if loop_bar_visible and m["loopActionsRect"]:
                                lr = m["loopActionsRect"]
                                if lr["left"] < -0.5 or lr["right"] > m["innerWidth"] + 0.5:
                                    failures.append(
                                        f"[{case_name}] .loop-bar-actions clips outside viewport "
                                        f"(left={lr['left']:.1f}, right={lr['right']:.1f})"
                                    )

                            if m["bodyPaddingBottom"] < m["dockHeight"] - 1.0:
                                failures.append(
                                    f"[{case_name}] body padding-bottom ({m['bodyPaddingBottom']:.1f}px) "
                                    f"< dockHeight ({m['dockHeight']:.1f}px)"
                                )

                            if screenshot_dir and width in (320, 375, 1280) and (
                                (not loop_bar_visible) or (width == 320 and coarse)
                            ):
                                out_file = screenshot_dir / f"{prefix}{width}px-{pointer_label}-{loop_label}.png"
                                page.screenshot(path=str(out_file))

                        context.close()

                # Also check 400% zoom viewport (320x256) with fine pointer & loop bar
                context = browser.new_context(viewport={"width": 320, "height": 256})
                page = context.new_page()
                page.route("**://fonts.googleapis.com/**", lambda route: route.abort())
                page.route("**://fonts.gstatic.com/**", lambda route: route.abort())
                page.goto(url, wait_until="domcontentloaded")
                page.wait_for_selector(".player-dock")
                m_zoom = measure_viewport(page, 320, 256, False, False)
                m_zoom_loop = measure_viewport(page, 320, 256, False, True)
                print(
                    f"400% zoom (320x256, fine): dockHeight={m_zoom['dockHeight']:.1f}px "
                    f"(loop-on: {m_zoom_loop['dockHeight']:.1f}px)"
                )
                context.close()
            finally:
                browser.close()
    finally:
        httpd.shutdown()

    if failures:
        print(f"FAILED ({len(failures)} issues):")
        for f in failures:
            print(f"  - {f}")
        return 1

    print(
        f"PASSED: All {len(VIEWPORT_WIDTHS) * 2 * 2} viewport/pointer/loop-bar combinations "
        "have zero horizontal overflow, zero clipping, valid target sizes, and sufficient body padding."
    )
    return 0


def main():
    parser = argparse.ArgumentParser(description="Verify player dock reflow and target sizing.")
    parser.add_argument("--screenshot-dir", type=Path, default=None)
    parser.add_argument("--prefix", type=str, default="")
    args = parser.parse_args()
    sys.exit(run_checks(args.screenshot_dir, args.prefix))


if __name__ == "__main__":
    main()
