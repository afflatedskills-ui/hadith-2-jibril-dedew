#!/usr/bin/env python3
"""
Playwright CDP benchmark & regression check for playback sync DOM writes.

Usage:
  python3 tests/verify_playback_sync.py                  # Run benchmark + all regression checks
  python3 tests/verify_playback_sync.py --benchmark-only # Run 3s CDP benchmark only (for before/after comparison)
  python3 tests/verify_playback_sync.py --screenshot /tmp/player.png
"""

import argparse
import functools
import http.server
import json
import os
import socketserver
import sys
import threading
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

REPO_ROOT = Path(__file__).resolve().parent.parent


class RangeHTTPRequestHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def send_head(self):
        path = self.translate_path(self.path)
        if os.path.isdir(path):
            return super().send_head()
        ctype = self.guess_type(path)
        try:
            f = open(path, "rb")
        except OSError:
            self.send_error(404, "File not found")
            return None
        fs = os.fstat(f.fileno())
        file_len = fs[6]
        range_header = self.headers.get("Range")
        if range_header and range_header.startswith("bytes="):
            try:
                spec = range_header.replace("bytes=", "").split(",")[0].strip()
                start_s, end_s = spec.split("-")
                start = int(start_s) if start_s else 0
                end = int(end_s) if end_s else file_len - 1
                end = min(end, file_len - 1)
                if start > end or start >= file_len:
                    f.close()
                    self.send_error(416, "Requested Range Not Satisfiable")
                    return None
                self.send_response(206)
                self.send_header("Content-type", ctype)
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("Content-Range", f"bytes {start}-{end}/{file_len}")
                self.send_header("Content-Length", str(end - start + 1))
                self.end_headers()
                f.seek(start)
                self._range_remaining = end - start + 1
                return f
            except Exception:
                pass
        self._range_remaining = None
        self.send_response(200)
        self.send_header("Content-type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(file_len))
        self.end_headers()
        return f

    def copyfile(self, source, outputfile):
        remaining = getattr(self, "_range_remaining", None)
        try:
            if remaining is None:
                super().copyfile(source, outputfile)
            else:
                buf_size = 64 * 1024
                while remaining > 0:
                    chunk = source.read(min(buf_size, remaining))
                    if not chunk:
                        break
                    outputfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass


class ThreadingTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True


def start_static_server(directory: Path):
    handler = functools.partial(RangeHTTPRequestHandler, directory=str(directory))
    httpd = ThreadingTCPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, port


INSTRUMENT_SCRIPT = """
(() => {
  window.__domWriteStats = {
    timeCurrentWrites: 0,
    timeCurrentRedundant: 0,
    timeCurrentValues: [],
    seekSliderWrites: 0,
    seekSliderRedundant: 0,
    seekSliderValues: [],
  };

  const tcDesc = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent');
  Object.defineProperty(Node.prototype, 'textContent', {
    configurable: true,
    get() {
      return tcDesc.get.call(this);
    },
    set(val) {
      if (this && this.id === 'time-current') {
        const prev = tcDesc.get.call(this);
        const nextStr = String(val);
        window.__domWriteStats.timeCurrentWrites += 1;
        if (prev === nextStr) {
          window.__domWriteStats.timeCurrentRedundant += 1;
        }
        window.__domWriteStats.timeCurrentValues.push(nextStr);
      }
      return tcDesc.set.call(this, val);
    },
  });

  const valDesc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  Object.defineProperty(HTMLInputElement.prototype, 'value', {
    configurable: true,
    get() {
      return valDesc.get.call(this);
    },
    set(val) {
      if (this && this.id === 'seek-slider') {
        const prev = valDesc.get.call(this);
        const nextStr = String(val);
        window.__domWriteStats.seekSliderWrites += 1;
        if (prev === nextStr) {
          window.__domWriteStats.seekSliderRedundant += 1;
        }
        window.__domWriteStats.seekSliderValues.push(nextStr);
      }
      return valDesc.set.call(this, val);
    },
  });
})();
"""


def get_cdp_metrics(cdp) -> dict:
    raw = cdp.send("Performance.getMetrics")["metrics"]
    return {m["name"]: m["value"] for m in raw}


def reset_dom_stats(page):
    page.evaluate(
        """() => {
          window.__domWriteStats.timeCurrentWrites = 0;
          window.__domWriteStats.timeCurrentRedundant = 0;
          window.__domWriteStats.timeCurrentValues = [];
          window.__domWriteStats.seekSliderWrites = 0;
          window.__domWriteStats.seekSliderRedundant = 0;
          window.__domWriteStats.seekSliderValues = [];
        }"""
    )


def run_suite(benchmark_only: bool = False, screenshot_path: str | None = None):
    httpd, port = start_static_server(REPO_ROOT)
    url = f"http://127.0.0.1:{port}/index.html"
    failures = []

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                headless=True,
                args=[
                    "--no-sandbox",
                    "--autoplay-policy=no-user-gesture-required",
                ],
            )
            context = browser.new_context(viewport={"width": 1280, "height": 800})
            page = context.new_page()
            page.add_init_script(INSTRUMENT_SCRIPT)

            cdp = context.new_cdp_session(page)
            cdp.send("Performance.enable")

            page.goto(url, wait_until="networkidle")
            # Wait for transcript to render, then explicitly load audio metadata (preload="none")
            page.wait_for_selector(".word")
            page.evaluate(
                """() => {
                  const a = document.getElementById('audio-el');
                  if (a && a.readyState < 1) a.load();
                }"""
            )
            page.wait_for_function(
                "() => { const a = document.getElementById('audio-el'); return a && a.readyState >= 1 && Number.isFinite(a.duration) && a.duration > 0; }",
                timeout=15000,
            )

            # Mute audio and start from t = 0
            page.evaluate(
                """() => {
                  const a = document.getElementById('audio-el');
                  a.muted = true;
                  a.currentTime = 0;
                }"""
            )
            page.wait_for_timeout(150)
            reset_dom_stats(page)

            # --- 1. 3-second muted playback CDP benchmark ---
            m_before = get_cdp_metrics(cdp)
            page.evaluate("() => document.getElementById('audio-el').play()")
            page.wait_for_timeout(3000)
            page.evaluate("() => document.getElementById('audio-el').pause()")
            page.wait_for_timeout(100)
            m_after = get_cdp_metrics(cdp)

            stats = page.evaluate("() => window.__domWriteStats")
            current_time = page.evaluate("() => document.getElementById('audio-el').currentTime")

            layout_count = int(m_after.get("LayoutCount", 0) - m_before.get("LayoutCount", 0))
            layout_duration_ms = (
                m_after.get("LayoutDuration", 0.0) - m_before.get("LayoutDuration", 0.0)
            ) * 1000.0
            recalc_style_count = int(
                m_after.get("RecalcStyleCount", 0) - m_before.get("RecalcStyleCount", 0)
            )

            bench = {
                "playbackSeconds": round(current_time, 3),
                "layoutCount": layout_count,
                "layoutDurationMs": round(layout_duration_ms, 2),
                "recalcStyleCount": recalc_style_count,
                "timeCurrentWrites": stats["timeCurrentWrites"],
                "timeCurrentRedundant": stats["timeCurrentRedundant"],
                "seekSliderWrites": stats["seekSliderWrites"],
                "seekSliderRedundant": stats["seekSliderRedundant"],
            }
            print("BENCHMARK_RESULT=" + json.dumps(bench))

            if screenshot_path:
                page.screenshot(path=screenshot_path, full_page=False)

            if benchmark_only:
                browser.close()
                return 0

            # Assert benchmark expectations
            if stats["timeCurrentRedundant"] > 0:
                failures.append(
                    f"Redundant #time-current writes during 3s playback: {stats['timeCurrentRedundant']} (total {stats['timeCurrentWrites']})"
                )
            if stats["timeCurrentWrites"] > 6:
                failures.append(
                    f"Too many #time-current writes during 3s playback: {stats['timeCurrentWrites']} (expected <= 6, ~1/sec)"
                )
            if stats["seekSliderRedundant"] > 0:
                failures.append(
                    f"Redundant #seek-slider writes during 3s playback: {stats['seekSliderRedundant']} (total {stats['seekSliderWrites']})"
                )
            if stats["seekSliderWrites"] > 25:
                failures.append(
                    f"Too many #seek-slider writes during 3s playback: {stats['seekSliderWrites']} (expected ~12-16 at 0.25s quantization)"
                )
            if layout_count > 60:
                failures.append(
                    f"LayoutCount too high during 3s playback: {layout_count} (expected near ~21, well under 60)"
                )

            # Verify pause wrote exact currentTime to seekSlider (within step=0.05)
            slider_at_pause = page.evaluate(
                "() => parseFloat(document.getElementById('seek-slider').value)"
            )
            if abs(slider_at_pause - current_time) > 0.06:
                failures.append(
                    f"Stale #seek-slider after pause: slider={slider_at_pause}, audio.currentTime={current_time}"
                )

            # --- 2. Scrubbing (pointerdown -> input -> pointerup -> change) ---
            reset_dom_stats(page)
            scrub_res = page.evaluate(
                """() => {
                  const slider = document.getElementById('seek-slider');
                  const audio = document.getElementById('audio-el');
                  const tc = document.getElementById('time-current');
                  slider.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
                  // Simulate dragging within the same second (e.g. 42.1 -> 42.4 -> 42.8)
                  for (const v of [42.1, 42.4, 42.8]) {
                    slider.value = String(v);
                    slider.dispatchEvent(new Event('input', { bubbles: true }));
                  }
                  slider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
                  slider.dispatchEvent(new Event('change', { bubbles: true }));
                  return {
                    audioTime: audio.currentTime,
                    sliderVal: parseFloat(slider.value),
                    timeText: tc.textContent,
                    tcWrites: window.__domWriteStats.timeCurrentWrites,
                    tcRedundant: window.__domWriteStats.timeCurrentRedundant,
                  };
                }"""
            )
            if scrub_res["timeText"] != "00:42":
                failures.append(f"Scrub #time-current mismatch: got {scrub_res['timeText']}, expected 00:42")
            if scrub_res["tcRedundant"] > 0:
                failures.append(
                    f"Redundant #time-current writes during scrub: {scrub_res['tcRedundant']} (total {scrub_res['tcWrites']})"
                )
            if abs(scrub_res["sliderVal"] - 42.8) > 0.06:
                failures.append(f"Stale #seek-slider after scrub: got {scrub_res['sliderVal']}, expected ~42.8")

            # --- 3. Pointercancel during scrub resumes playback updates ---
            page.evaluate(
                """() => {
                  const slider = document.getElementById('seek-slider');
                  const audio = document.getElementById('audio-el');
                  audio.currentTime = 10.0;
                  slider.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
                  slider.value = '50.0';
                  slider.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true }));
                }"""
            )
            page.evaluate("() => document.getElementById('audio-el').play()")
            page.wait_for_timeout(600)
            page.evaluate("() => document.getElementById('audio-el').pause()")
            page.wait_for_timeout(100)
            cancel_res = page.evaluate(
                """() => {
                  const slider = document.getElementById('seek-slider');
                  const audio = document.getElementById('audio-el');
                  return {
                    audioTime: audio.currentTime,
                    sliderVal: parseFloat(slider.value),
                  };
                }"""
            )
            if abs(cancel_res["sliderVal"] - cancel_res["audioTime"]) > 0.06:
                failures.append(
                    f"Stale #seek-slider after pointercancel: slider={cancel_res['sliderVal']}, audio={cancel_res['audioTime']}"
                )

            # --- 4. Loop wrap updates #seek-slider and #time-current cleanly ---
            # Activate chunk loop on chunk 0, jump near end of chunk 0, and let it wrap
            page.evaluate(
                """() => {
                  document.getElementById('btn-prev-chunk').click();
                  const audio = document.getElementById('audio-el');
                  audio.currentTime = 0;
                }"""
            )
            page.wait_for_timeout(100)
            # Enable chunk loop via toggle-loop button
            page.click("#toggle-loop")
            # Use chunk 0 end from transcript.json via fetch
            seg0 = page.evaluate(
                """async () => {
                  const res = await fetch('data/transcript.json');
                  const d = await res.json();
                  return d.segments[0];
                }"""
            )
            page.evaluate(
                f"""() => {{
                  const audio = document.getElementById('audio-el');
                  audio.currentTime = {max(0.0, seg0['e'] - 0.15)};
                  return audio.play();
                }}"""
            )
            page.wait_for_timeout(700)
            page.evaluate("() => document.getElementById('audio-el').pause()")
            page.wait_for_timeout(100)
            wrap_res = page.evaluate(
                """() => {
                  const audio = document.getElementById('audio-el');
                  const slider = document.getElementById('seek-slider');
                  const loopCount = document.getElementById('loop-bar-count').textContent;
                  return {
                    audioTime: audio.currentTime,
                    sliderVal: parseFloat(slider.value),
                    loopCount,
                  };
                }"""
            )
            if wrap_res["audioTime"] > seg0["e"]:
                failures.append(f"Loop did not wrap: audioTime={wrap_res['audioTime']}, seg0.e={seg0['e']}")
            if abs(wrap_res["sliderVal"] - wrap_res["audioTime"]) > 0.06:
                failures.append(
                    f"Stale #seek-slider after loop wrap: slider={wrap_res['sliderVal']}, audio={wrap_res['audioTime']}"
                )
            # Clear loop
            page.click("#btn-loop-clear")

            # --- 5. Track end reaches exact audio.duration ---
            duration = page.evaluate("() => document.getElementById('audio-el').duration")
            page.evaluate(
                f"""() => {{
                  const audio = document.getElementById('audio-el');
                  audio.currentTime = Math.max(0, audio.duration - 0.25);
                  return audio.play();
                }}"""
            )
            page.wait_for_function(
                "() => document.getElementById('audio-el').ended === true",
                timeout=5000,
            )
            page.wait_for_timeout(100)
            end_res = page.evaluate(
                """() => {
                  const audio = document.getElementById('audio-el');
                  const slider = document.getElementById('seek-slider');
                  const tc = document.getElementById('time-current');
                  const tt = document.getElementById('time-total');
                  return {
                    ended: audio.ended,
                    duration: audio.duration,
                    currentTime: audio.currentTime,
                    sliderVal: parseFloat(slider.value),
                    sliderMax: parseFloat(slider.max),
                    timeCurrent: tc.textContent,
                    timeTotal: tt.textContent,
                  };
                }"""
            )
            # step="0.05" means range input rounds to nearest 0.05 (max error 0.05)
            if abs(end_res["sliderVal"] - end_res["duration"]) > 0.055:
                failures.append(
                    f"Stale #seek-slider at track end: slider={end_res['sliderVal']}, duration={end_res['duration']}"
                )
            if end_res["timeCurrent"] != end_res["timeTotal"]:
                failures.append(
                    f"#time-current at track end ({end_res['timeCurrent']}) != #time-total ({end_res['timeTotal']})"
                )

            # --- 6. Keyboard seek (+5s / -5s) and word highlighting still work ---
            page.evaluate("() => { const a = document.getElementById('audio-el'); a.currentTime = 10.0; }")
            page.keyboard.press("ArrowRight")
            page.wait_for_timeout(100)
            kb_res = page.evaluate(
                """() => {
                  const audio = document.getElementById('audio-el');
                  const slider = document.getElementById('seek-slider');
                  const tc = document.getElementById('time-current');
                  const activeWord = document.querySelector('.word.is-active');
                  return {
                    audioTime: audio.currentTime,
                    sliderVal: parseFloat(slider.value),
                    timeText: tc.textContent,
                    hasActiveWord: Boolean(activeWord),
                  };
                }"""
            )
            if abs(kb_res["audioTime"] - 15.0) > 0.2 or abs(kb_res["sliderVal"] - 15.0) > 0.2:
                failures.append(f"Keyboard seek failed: {kb_res}")
            if kb_res["timeText"] != "00:15":
                failures.append(f"Keyboard seek timeCurrent mismatch: {kb_res}")
            if not kb_res["hasActiveWord"]:
                failures.append("Word highlighting missing active word after keyboard seek")

            browser.close()
    finally:
        httpd.shutdown()
        httpd.server_close()

    if failures:
        print("REGRESSION_FAILURES:")
        for f in failures:
            print("  -", f)
        return 1

    print("ALL_REGRESSION_CHECKS_PASSED")
    return 0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--benchmark-only", action="store_true")
    parser.add_argument("--screenshot", type=str, default=None)
    args = parser.parse_args()
    sys.exit(run_suite(benchmark_only=args.benchmark_only, screenshot_path=args.screenshot))


if __name__ == "__main__":
    main()
