(() => {
  const audio = document.getElementById("audio-el");
  const segmentsContainer = document.getElementById("segments-container");
  const chunkNav = document.getElementById("chunk-nav");
  const seekSlider = document.getElementById("seek-slider");
  const timeCurrent = document.getElementById("time-current");
  const timeTotal = document.getElementById("time-total");
  const activeChunkBadge = document.getElementById("active-chunk-badge");
  const activeWordPreview = document.getElementById("active-word-preview");
  const liveStatus = document.getElementById("live-status");

  const btnPlayPause = document.getElementById("btn-play-pause");
  const iconPlay = document.getElementById("icon-play");
  const iconPause = document.getElementById("icon-pause");
  const btnPrevChunk = document.getElementById("btn-prev-chunk");
  const btnNextChunk = document.getElementById("btn-next-chunk");
  const btnBack5 = document.getElementById("btn-back-5");
  const btnFwd5 = document.getElementById("btn-fwd-5");
  const btnSpeed = document.getElementById("btn-speed");

  const toggleMs = document.getElementById("toggle-ms");
  const toggleEn = document.getElementById("toggle-en");
  const toggleNotes = document.getElementById("toggle-notes");
  const toggleAutoscroll = document.getElementById("toggle-autoscroll");
  const toggleChunkMode = document.getElementById("toggle-chunk-mode");
  const toggleLoop = document.getElementById("toggle-loop");
  const toggleTheme = document.getElementById("toggle-theme");

  const SPEEDS = [0.75, 1, 1.15, 1.25, 1.5];
  const THEMES = ["auto", "light", "dark"];

  let data = null;
  let words = []; // Flat sorted array: { id, segIdx, s, e, el, v }
  let segmentEls = [];
  let chunkPillEls = [];
  let activeWordIdx = -1;
  let activeSegIdx = 0;
  let rafId = null;
  let isSeeking = false;

  const state = {
    showMs: true,
    showEn: true,
    showNotes: false,
    autoScroll: true,
    singleChunk: false,
    loopChunk: false,
    speedIdx: 1,
    themeIdx: 0,
    targetChunkEnd: null,
  };

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "00:00";
    const total = Math.floor(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function applyBodyClasses() {
    document.body.classList.toggle("show-ms", state.showMs);
    document.body.classList.toggle("show-en", state.showEn);
    document.body.classList.toggle("show-notes", state.showNotes);
    toggleMs.setAttribute("aria-pressed", String(state.showMs));
    toggleEn.setAttribute("aria-pressed", String(state.showEn));
    toggleNotes.setAttribute("aria-pressed", String(state.showNotes));
    toggleAutoscroll.setAttribute("aria-pressed", String(state.autoScroll));
    toggleChunkMode.setAttribute("aria-pressed", String(state.singleChunk));
    toggleLoop.setAttribute("aria-pressed", String(state.loopChunk));
  }

  function applyTheme() {
    const mode = THEMES[state.themeIdx];
    if (mode === "auto") {
      document.documentElement.removeAttribute("data-theme");
      toggleTheme.textContent = "Theme: Auto";
    } else if (mode === "light") {
      document.documentElement.setAttribute("data-theme", "light");
      toggleTheme.textContent = "Theme: Light";
    } else {
      document.documentElement.setAttribute("data-theme", "dark");
      toggleTheme.textContent = "Theme: Dark";
    }
  }

  function renderAnnotatedParagraph(items, tagLabel, cssClass, lang) {
    const p = document.createElement("p");
    p.className = `translation-block ${cssClass}`;
    p.lang = lang;
    p.dir = "ltr";

    const tag = document.createElement("span");
    tag.className = "lang-tag";
    tag.textContent = tagLabel;
    p.appendChild(tag);

    for (const item of items) {
      if (item.t === "n") {
        const note = document.createElement("span");
        note.className = "visual-note";
        note.textContent = `[${item.v}]`;
        p.appendChild(note);
        p.appendChild(document.createTextNode(" "));
      } else {
        p.appendChild(document.createTextNode(item.v + " "));
      }
    }
    return p;
  }

  function renderTranscript(transcript) {
    data = transcript;
    words = [];
    segmentEls = [];
    chunkPillEls = [];

    audio.src = data.audio_src;
    seekSlider.max = String(data.duration);
    timeTotal.textContent = formatTime(data.duration);

    const segFrag = document.createDocumentFragment();
    const navFrag = document.createDocumentFragment();

    data.segments.forEach((seg, segIdx) => {
      // Chunk nav pill
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "chunk-pill";
      pill.textContent = seg.ts;
      pill.setAttribute("aria-label", `Jump to chunk ${segIdx + 1} at ${seg.ts}`);
      pill.addEventListener("click", () => playChunk(segIdx, true));
      navFrag.appendChild(pill);
      chunkPillEls.push(pill);

      // Segment card
      const card = document.createElement("article");
      card.className = "segment-card";
      card.id = `chunk-${segIdx}`;

      const header = document.createElement("div");
      header.className = "segment-header";

      const meta = document.createElement("div");
      meta.className = "segment-meta";

      const playChunkBtn = document.createElement("button");
      playChunkBtn.type = "button";
      playChunkBtn.className = "segment-play-btn";
      playChunkBtn.setAttribute("aria-label", `Play chunk ${segIdx + 1} starting at ${seg.ts}`);
      playChunkBtn.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M8 5v14l11-7z"/></svg><span>${seg.ts}</span>`;
      playChunkBtn.addEventListener("click", () => {
        if (activeSegIdx === segIdx && !audio.paused) {
          audio.pause();
        } else {
          playChunk(segIdx, true);
        }
      });

      const durSpan = document.createElement("span");
      durSpan.className = "segment-duration";
      durSpan.textContent = `Chunk ${segIdx + 1} · ${Math.max(1, Math.round(seg.e - seg.s))}s`;

      meta.appendChild(playChunkBtn);
      meta.appendChild(durSpan);

      const ytLink = document.createElement("a");
      ytLink.className = "yt-jump";
      ytLink.href = `${data.source_youtube_url}&t=${Math.floor(seg.s)}s`;
      ytLink.target = "_blank";
      ytLink.rel = "noopener noreferrer";
      ytLink.textContent = "Video ↗";
      ytLink.setAttribute("aria-label", `Open YouTube video at ${seg.ts}`);

      header.appendChild(meta);
      header.appendChild(ytLink);
      card.appendChild(header);

      // Arabic synchronized paragraph
      const arBlock = document.createElement("p");
      arBlock.className = "arabic-block";
      arBlock.lang = "ar";
      arBlock.dir = "rtl";

      let inQuote = false;
      for (const item of seg.ar) {
        if (item.t === "n") {
          const note = document.createElement("span");
          note.className = "visual-note";
          note.textContent = `[${item.v}]`;
          arBlock.appendChild(note);
          arBlock.appendChild(document.createTextNode(" "));
        } else if (item.t === "p") {
          const punct = document.createElement("span");
          punct.className = "sep-punct";
          punct.textContent = item.v;
          arBlock.appendChild(punct);
          arBlock.appendChild(document.createTextNode(" "));
        } else {
          const startsQuote = item.v.includes("«");
          const endsQuote = item.v.includes("»");
          if (startsQuote) inQuote = true;

          const span = document.createElement("span");
          span.className = inQuote ? "word is-quote" : "word";
          if (startsQuote || endsQuote) {
            for (const part of item.v.split(/([«»])/)) {
              if (!part) continue;
              if (part === "«" || part === "»") {
                const gm = document.createElement("span");
                gm.className = "quote-mark";
                gm.textContent = part;
                span.appendChild(gm);
              } else {
                span.appendChild(document.createTextNode(part));
              }
            }
          } else {
            span.textContent = item.v;
          }
          const wordIndex = words.length;
          span.dataset.widx = String(wordIndex);
          span.addEventListener("click", () => jumpToWord(wordIndex));
          arBlock.appendChild(span);
          arBlock.appendChild(document.createTextNode(" "));
          words.push({
            idx: wordIndex,
            segIdx,
            s: item.s,
            e: item.e,
            v: item.v,
            el: span,
          });
          if (endsQuote) inQuote = false;
        }
      }
      card.appendChild(arBlock);

      // Translations
      const trans = document.createElement("div");
      trans.className = "translations";
      trans.appendChild(renderAnnotatedParagraph(seg.ms, "BM", "translation-ms", "ms"));
      trans.appendChild(renderAnnotatedParagraph(seg.en, "EN", "translation-en", "en"));
      card.appendChild(trans);

      segFrag.appendChild(card);
      segmentEls.push(card);
    });

    chunkNav.replaceChildren(navFrag);
    segmentsContainer.replaceChildren(segFrag);
    setActiveSegment(0, false);
    setupMediaSession();
  }

  function findWordIndexAtTime(t) {
    // Binary search for the word whose [s, e] contains t, or if in a tiny inter-word gap
    // within the same chunk, hold the most recently started word up to 0.35s past its end.
    let lo = 0;
    let hi = words.length - 1;
    let best = -1;

    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (words[mid].s <= t) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    if (best === -1) return -1;
    const w = words[best];
    if (t <= w.e + 0.04) return best;

    // If next word is in the same segment and gap is short (< 0.45s), keep previous word lit smoothly
    const next = words[best + 1];
    if (next && next.segIdx === w.segIdx && t < next.s && (next.s - w.e) < 0.45) {
      return best;
    }
    return -1;
  }

  function findSegmentAtTime(t) {
    if (!data) return 0;
    const segs = data.segments;
    for (let i = segs.length - 1; i >= 0; i--) {
      if (t >= segs[i].s - 0.15) return i;
    }
    return 0;
  }

  function setActiveSegment(segIdx, shouldScroll) {
    if (segIdx < 0 || segIdx >= segmentEls.length) return;
    if (activeSegIdx !== segIdx || !segmentEls[segIdx].classList.contains("is-active")) {
      segmentEls.forEach((el, i) => el.classList.toggle("is-active", i === segIdx));
      chunkPillEls.forEach((el, i) => el.classList.toggle("is-active", i === segIdx));
      activeSegIdx = segIdx;
      activeChunkBadge.textContent = `Chunk ${segIdx + 1} / ${data.segments.length}`;

      // Keep active nav pill visible
      chunkPillEls[segIdx]?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });

      if (shouldScroll && state.autoScroll) {
        segmentEls[segIdx].scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
  }

  function updateSpokenStyling(wordIdx, segIdx) {
    // Only touch words inside the active segment (plus clear any previously active word)
    if (activeWordIdx !== -1 && words[activeWordIdx]) {
      words[activeWordIdx].el.classList.remove("is-active");
    }

    // Clear spoken classes when changing segments or jumping backwards
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const shouldBeSpoken = w.segIdx === segIdx && wordIdx !== -1 && i < wordIdx;
      if (w.el.classList.contains("is-spoken") !== shouldBeSpoken) {
        w.el.classList.toggle("is-spoken", shouldBeSpoken);
      }
    }

    activeWordIdx = wordIdx;
    if (wordIdx !== -1 && words[wordIdx]) {
      const w = words[wordIdx];
      w.el.classList.add("is-active");
      activeWordPreview.textContent = w.v;

      if (state.autoScroll && !audio.paused) {
        const rect = w.el.getBoundingClientRect();
        const vh = window.innerHeight;
        if (rect.top < 70 || rect.bottom > vh - 160) {
          w.el.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }
    }
  }

  function syncUI() {
    if (!data) return;
    const t = audio.currentTime;

    // Handle loop or single-chunk boundary
    if (!audio.paused && activeSegIdx >= 0) {
      const seg = data.segments[activeSegIdx];
      if (state.loopChunk && t >= seg.e + 0.12) {
        audio.currentTime = Math.max(0, seg.s);
        return;
      }
      if (state.singleChunk && state.targetChunkEnd !== null && t >= state.targetChunkEnd) {
        audio.pause();
        state.targetChunkEnd = null;
        return;
      }
    }

    if (!isSeeking) {
      seekSlider.value = String(t);
    }
    timeCurrent.textContent = formatTime(t);

    const wIdx = findWordIndexAtTime(t);
    const segIdx = wIdx !== -1 ? words[wIdx].segIdx : findSegmentAtTime(t);

    if (segIdx !== activeSegIdx) {
      setActiveSegment(segIdx, !audio.paused);
    }
    if (wIdx !== activeWordIdx) {
      updateSpokenStyling(wIdx, segIdx);
    }
  }

  function startRafLoop() {
    if (rafId !== null) return;
    const tick = () => {
      syncUI();
      if (!audio.paused && !audio.ended) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = null;
      }
    };
    rafId = requestAnimationFrame(tick);
  }

  function stopRafLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function seekTo(targetSec, autoplay) {
    const clamped = Math.max(0, targetSec);
    if (audio.readyState >= 1) {
      audio.currentTime = clamped;
      syncUI();
      if (autoplay) audio.play().catch(() => {});
      return;
    }
    const applySeek = () => {
      audio.currentTime = clamped;
      syncUI();
    };
    audio.addEventListener("loadedmetadata", applySeek, { once: true });
    if (autoplay) {
      // Trigger play synchronously inside user gesture for iOS Safari
      audio.play().then(() => {
        if (Math.abs(audio.currentTime - clamped) > 0.35) {
          audio.currentTime = clamped;
          syncUI();
        }
      }).catch(() => {});
    } else {
      audio.load();
    }
  }

  function playChunk(segIdx, autoplay) {
    if (!data) return;
    const clamped = Math.max(0, Math.min(data.segments.length - 1, segIdx));
    const seg = data.segments[clamped];
    state.targetChunkEnd = state.singleChunk ? seg.e + 0.15 : null;
    setActiveSegment(clamped, true);
    seekTo(seg.s, autoplay);
  }

  function jumpToWord(wordIdx) {
    const w = words[wordIdx];
    if (!w) return;
    const seg = data.segments[w.segIdx];
    state.targetChunkEnd = state.singleChunk ? seg.e + 0.15 : null;
    setActiveSegment(w.segIdx, false);
    updateSpokenStyling(wordIdx, w.segIdx);
    seekTo(w.s, true);
  }

  function togglePlay() {
    if (audio.paused || audio.ended) {
      if (state.singleChunk && data) {
        const seg = data.segments[activeSegIdx];
        if (audio.currentTime >= seg.e) {
          audio.currentTime = seg.s;
        }
        state.targetChunkEnd = seg.e + 0.15;
      } else {
        state.targetChunkEnd = null;
      }
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  }

  function updatePlayButton() {
    const playing = !audio.paused && !audio.ended;
    iconPlay.hidden = playing;
    iconPause.hidden = !playing;
    btnPlayPause.setAttribute("aria-label", playing ? "Pause audio" : "Play audio");
    btnPlayPause.setAttribute("aria-pressed", String(playing));
    if ("mediaSession" in navigator) {
      navigator.mediaSession.playbackState = playing ? "playing" : "paused";
    }
  }

  function setupMediaSession() {
    if (!("mediaSession" in navigator) || !data) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: `${data.title_ar} — ${data.part_label}`,
      artist: data.speaker_ar,
      album: "شرح الأربعين النووية",
    });
    navigator.mediaSession.setActionHandler("play", () => audio.play());
    navigator.mediaSession.setActionHandler("pause", () => audio.pause());
    navigator.mediaSession.setActionHandler("seekbackward", () => {
      audio.currentTime = Math.max(0, audio.currentTime - 5);
      syncUI();
    });
    navigator.mediaSession.setActionHandler("seekforward", () => {
      audio.currentTime = Math.min(data.duration, audio.currentTime + 5);
      syncUI();
    });
    navigator.mediaSession.setActionHandler("previoustrack", () => playChunk(activeSegIdx - 1, true));
    navigator.mediaSession.setActionHandler("nexttrack", () => playChunk(activeSegIdx + 1, true));
  }

  // Audio events
  audio.addEventListener("play", () => {
    updatePlayButton();
    startRafLoop();
  });
  audio.addEventListener("pause", () => {
    updatePlayButton();
    stopRafLoop();
    syncUI();
  });
  audio.addEventListener("ended", () => {
    updatePlayButton();
    stopRafLoop();
    syncUI();
  });
  audio.addEventListener("loadedmetadata", () => {
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      seekSlider.max = String(audio.duration);
      timeTotal.textContent = formatTime(audio.duration);
    }
  });
  audio.addEventListener("seeked", syncUI);
  audio.addEventListener("timeupdate", syncUI);

  // Scrubber
  seekSlider.addEventListener("pointerdown", () => { isSeeking = true; });
  seekSlider.addEventListener("pointerup", () => { isSeeking = false; });
  seekSlider.addEventListener("input", () => {
    isSeeking = true;
    const t = parseFloat(seekSlider.value);
    timeCurrent.textContent = formatTime(t);
    audio.currentTime = t;
    syncUI();
  });
  seekSlider.addEventListener("change", () => {
    isSeeking = false;
    syncUI();
  });

  // Transport controls
  btnPlayPause.addEventListener("click", togglePlay);
  btnPrevChunk.addEventListener("click", () => playChunk(activeSegIdx - 1, !audio.paused));
  btnNextChunk.addEventListener("click", () => playChunk(activeSegIdx + 1, !audio.paused));
  btnBack5.addEventListener("click", () => {
    audio.currentTime = Math.max(0, audio.currentTime - 5);
    syncUI();
  });
  btnFwd5.addEventListener("click", () => {
    const dur = Number.isFinite(audio.duration) ? audio.duration : (data ? data.duration : 0);
    audio.currentTime = Math.min(dur, audio.currentTime + 5);
    syncUI();
  });
  btnSpeed.addEventListener("click", () => {
    state.speedIdx = (state.speedIdx + 1) % SPEEDS.length;
    const rate = SPEEDS[state.speedIdx];
    audio.playbackRate = rate;
    btnSpeed.textContent = `${rate}×`;
    btnSpeed.setAttribute("aria-label", `Playback speed ${rate}x`);
    liveStatus.textContent = `Playback speed ${rate}x`;
  });

  // Display & mode toggles
  toggleMs.addEventListener("click", () => { state.showMs = !state.showMs; applyBodyClasses(); });
  toggleEn.addEventListener("click", () => { state.showEn = !state.showEn; applyBodyClasses(); });
  toggleNotes.addEventListener("click", () => { state.showNotes = !state.showNotes; applyBodyClasses(); });
  toggleAutoscroll.addEventListener("click", () => { state.autoScroll = !state.autoScroll; applyBodyClasses(); });
  toggleChunkMode.addEventListener("click", () => {
    state.singleChunk = !state.singleChunk;
    if (state.singleChunk && data) {
      state.targetChunkEnd = data.segments[activeSegIdx].e + 0.15;
    } else {
      state.targetChunkEnd = null;
    }
    applyBodyClasses();
  });
  toggleLoop.addEventListener("click", () => { state.loopChunk = !state.loopChunk; applyBodyClasses(); });
  toggleTheme.addEventListener("click", () => {
    state.themeIdx = (state.themeIdx + 1) % THEMES.length;
    applyTheme();
  });

  // Keyboard shortcuts (Space: play/pause, Left/Right: -/+5s)
  document.addEventListener("keydown", (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.code === "Space" && tag !== "BUTTON") {
      e.preventDefault();
      togglePlay();
    } else if (e.key === "ArrowLeft") {
      audio.currentTime = Math.max(0, audio.currentTime - 5);
      syncUI();
    } else if (e.key === "ArrowRight") {
      const dur = Number.isFinite(audio.duration) ? audio.duration : (data ? data.duration : 0);
      audio.currentTime = Math.min(dur, audio.currentTime + 5);
      syncUI();
    }
  });

  // Initialize
  applyBodyClasses();
  applyTheme();

  fetch("data/transcript.json")
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    })
    .then(renderTranscript)
    .catch((err) => {
      segmentsContainer.innerHTML = `<div class="loading-state">Failed to load transcript (${err.message}).</div>`;
    });
})();
