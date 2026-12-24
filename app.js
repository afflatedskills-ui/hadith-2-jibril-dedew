(() => {
  const audio = document.getElementById("audio-el");
  const segmentsContainer = document.getElementById("segments-container");
  const stickyControls = document.getElementById("sticky-controls");
  const playerDock = document.querySelector(".player-dock");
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
  const toggleVowels = document.getElementById("toggle-vowels");
  const toggleNotes = document.getElementById("toggle-notes");
  const toggleAutoscroll = document.getElementById("toggle-autoscroll");
  const toggleChunkMode = document.getElementById("toggle-chunk-mode");
  const toggleLoop = document.getElementById("toggle-loop");
  const toggleLoopRange = document.getElementById("toggle-loop-range");
  const toggleTheme = document.getElementById("toggle-theme");
  const btnShortcuts = document.getElementById("btn-shortcuts");
  const shortcutsDialog = document.getElementById("shortcuts-dialog");
  const btnCloseShortcuts = document.getElementById("btn-close-shortcuts");

  const loopBar = document.getElementById("loop-bar");
  const loopBarText = document.getElementById("loop-bar-text");
  const loopBarCount = document.getElementById("loop-bar-count");
  const btnLoopRepick = document.getElementById("btn-loop-repick");
  const btnLoopClear = document.getElementById("btn-loop-clear");

  const SPEEDS = [0.75, 1, 1.15, 1.25, 1.5];
  const THEMES = ["auto", "light", "dark"];
  const LOOP_TAIL_PAD = 0.12;

  let data = null;
  let words = []; // Flat sorted array: { idx, segIdx, s, e, el, v }
  let segmentEls = [];
  let chunkPillEls = [];
  let segmentLoopBtns = [];
  let segmentQuoteLoopBtns = [];
  let segmentQuotes = []; // Per-segment array of { startIdx, endIdx, segIdx }
  let activeWordIdx = -1;
  let activeSegIdx = 0;
  let rafId = null;
  let isSeeking = false;
  let lastTimeText = "";
  let lastSliderVal = "";
  let lastStickyHeight = "";
  let lastDockHeight = "";
  let lastLoopWrapAt = 0;
  let pendingSeekHandler = null;
  let pendingSeekTarget = null;
  let pendingSeekToken = 0;

  const state = {
    showMs: true,
    showEn: true,
    fullVowels: false,
    showNotes: false,
    autoScroll: true,
    singleChunk: false,
    loopChunk: false,
    // Word-range (A–B) loop state
    pickMode: "idle", // "idle" | "start" | "end"
    pickStartIdx: null,
    loopRange: null, // { startIdx, endIdx, label? }
    activeQuoteLoop: null, // { segIdx, quotePos }
    loopCount: 1,
    speedIdx: 1,
    themeIdx: 0,
    targetChunkEnd: null,
  };

  function syncChromeOffsets() {
    const rootStyle = document.documentElement.style;
    if (stickyControls) {
      const h = Math.ceil(stickyControls.getBoundingClientRect().height);
      if (Number.isFinite(h) && h > 0) {
        const val = `${h}px`;
        if (val !== lastStickyHeight) {
          lastStickyHeight = val;
          rootStyle.setProperty("--sticky-height", val);
        }
      }
    }
    if (playerDock) {
      const h = Math.ceil(playerDock.getBoundingClientRect().height);
      if (Number.isFinite(h) && h > 0) {
        const val = `${h}px`;
        if (val !== lastDockHeight) {
          lastDockHeight = val;
          rootStyle.setProperty("--dock-height", val);
        }
      }
    }
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "00:00";
    const total = Math.floor(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function announce(msg) {
    liveStatus.textContent = msg;
  }

  function getAudioDuration() {
    if (Number.isFinite(audio.duration) && audio.duration > 0) return audio.duration;
    return data ? data.duration : 0;
  }

  function getActiveLoopBounds() {
    const dur = getAudioDuration();
    if (state.loopRange) {
      const startW = words[state.loopRange.startIdx];
      const endW = words[state.loopRange.endIdx];
      if (!startW || !endW) return null;
      const start = Math.max(0, startW.s);
      const end = dur > 0 ? Math.min(dur, endW.e + LOOP_TAIL_PAD) : endW.e + LOOP_TAIL_PAD;
      return { start, end, kind: "range" };
    }
    if (state.loopChunk && data && data.segments[activeSegIdx]) {
      const seg = data.segments[activeSegIdx];
      const start = Math.max(0, seg.s);
      const end = dur > 0 ? Math.min(dur, seg.e + LOOP_TAIL_PAD) : seg.e + LOOP_TAIL_PAD;
      return { start, end, kind: "chunk" };
    }
    return null;
  }

  function updateLoopVisuals() {
    // Clear existing loop-range classes
    for (let i = 0; i < words.length; i++) {
      const cl = words[i].el.classList;
      if (cl.contains("is-loop-range")) cl.remove("is-loop-range");
      if (cl.contains("is-loop-start")) cl.remove("is-loop-start");
      if (cl.contains("is-loop-end")) cl.remove("is-loop-end");
    }

    if (state.pickMode === "end" && state.pickStartIdx !== null && words[state.pickStartIdx]) {
      words[state.pickStartIdx].el.classList.add("is-loop-range", "is-loop-start");
    } else if (state.loopRange) {
      const { startIdx, endIdx } = state.loopRange;
      for (let i = startIdx; i <= endIdx; i++) {
        if (words[i]) words[i].el.classList.add("is-loop-range");
      }
      if (words[startIdx]) words[startIdx].el.classList.add("is-loop-start");
      if (words[endIdx]) words[endIdx].el.classList.add("is-loop-end");
    }

    document.body.classList.toggle("is-picking-loop", state.pickMode !== "idle");

    // Per-chunk loop buttons
    segmentLoopBtns.forEach((btn, i) => {
      const pressed = state.loopChunk && !state.loopRange && activeSegIdx === i;
      btn.setAttribute("aria-pressed", String(pressed));
    });

    segmentQuoteLoopBtns.forEach((btn, i) => {
      if (!btn) return;
      const pressed = Boolean(state.loopRange && state.activeQuoteLoop && state.activeQuoteLoop.segIdx === i);
      btn.setAttribute("aria-pressed", String(pressed));
    });

    // Toolbar chips
    toggleLoop.setAttribute("aria-pressed", String(state.loopChunk && !state.loopRange));
    toggleLoopRange.setAttribute("aria-pressed", String(state.pickMode !== "idle" || Boolean(state.loopRange)));

    // Loop status bar in player dock
    if (state.pickMode === "start") {
      loopBar.hidden = false;
      loopBarText.textContent = "Tap the start word (A) to loop";
      loopBarCount.hidden = true;
      btnLoopRepick.hidden = true;
      btnLoopClear.textContent = "Cancel";
    } else if (state.pickMode === "end") {
      loopBar.hidden = false;
      const startW = words[state.pickStartIdx];
      loopBarText.textContent = `Start set (${startW ? formatTime(startW.s) : "A"}) · Tap the end word (B)`;
      loopBarCount.hidden = true;
      btnLoopRepick.hidden = true;
      btnLoopClear.textContent = "Cancel";
    } else if (state.loopRange) {
      const startW = words[state.loopRange.startIdx];
      const endW = words[state.loopRange.endIdx];
      const count = state.loopRange.endIdx - state.loopRange.startIdx + 1;
      const prefix = state.loopRange.label ? `${state.loopRange.label} · ` : "";
      loopBar.hidden = false;
      loopBarText.textContent = `${prefix}${formatTime(startW.s)} – ${formatTime(endW.e)} (${count} ${count === 1 ? "word" : "words"})`;
      loopBarCount.hidden = false;
      loopBarCount.textContent = `×${state.loopCount}`;
      btnLoopRepick.hidden = false;
      btnLoopClear.textContent = "Clear";
    } else if (state.loopChunk && data && data.segments[activeSegIdx]) {
      const seg = data.segments[activeSegIdx];
      loopBar.hidden = false;
      loopBarText.textContent = `Looping Chunk ${activeSegIdx + 1} (${formatTime(seg.s)} – ${formatTime(seg.e)})`;
      loopBarCount.hidden = false;
      loopBarCount.textContent = `×${state.loopCount}`;
      btnLoopRepick.hidden = true;
      btnLoopClear.textContent = "Clear";
    } else {
      loopBar.hidden = true;
    }

    const hasLoopBar = !loopBar.hidden;
    document.body.classList.toggle("has-loop-bar", hasLoopBar);
    document.documentElement.classList.toggle("has-loop-bar", hasLoopBar);
    syncChromeOffsets();
  }

  function clearAllLoops(silent = false) {
    state.pickMode = "idle";
    state.pickStartIdx = null;
    state.loopRange = null;
    state.activeQuoteLoop = null;
    state.loopChunk = false;
    state.loopCount = 1;
    updateLoopVisuals();
    if (!silent) announce("Loop cleared");
  }

  function startWordRangePick() {
    if (!words.length) return;
    state.loopChunk = false;
    state.loopRange = null;
    state.activeQuoteLoop = null;
    state.pickMode = "start";
    state.pickStartIdx = null;
    state.loopCount = 1;
    updateLoopVisuals();
    announce("Tap the first Arabic word to start looping");
  }

  function setWordRangeLoop(startIdx, endIdx, label = "", quoteMeta = null) {
    const a = Math.max(0, Math.min(startIdx, endIdx));
    const b = Math.min(words.length - 1, Math.max(startIdx, endIdx));
    if (!words[a] || !words[b]) return;

    state.pickMode = "idle";
    state.pickStartIdx = null;
    state.loopChunk = false;
    state.singleChunk = false;
    state.targetChunkEnd = null;
    state.loopRange = { startIdx: a, endIdx: b, label };
    state.activeQuoteLoop = quoteMeta;
    state.loopCount = 1;
    lastLoopWrapAt = 0;

    applyBodyClasses();
    updateLoopVisuals();
    setActiveSegment(words[a].segIdx, false);
    updateSpokenStyling(a, words[a].segIdx);
    seekTo(words[a].s, true);
    announce(`Looping ${b - a + 1} words from ${formatTime(words[a].s)} to ${formatTime(words[b].e)}`);
  }

  function loopChunkAt(segIdx) {
    if (!data || !data.segments[segIdx]) return;
    // Toggle off if already looping this exact chunk
    if (state.loopChunk && !state.loopRange && activeSegIdx === segIdx) {
      clearAllLoops();
      return;
    }
    state.pickMode = "idle";
    state.pickStartIdx = null;
    state.loopRange = null;
    state.activeQuoteLoop = null;
    state.singleChunk = false;
    state.targetChunkEnd = null;
    state.loopChunk = true;
    state.loopCount = 1;
    lastLoopWrapAt = 0;

    applyBodyClasses();
    setActiveSegment(segIdx, true);
    updateLoopVisuals();
    seekTo(data.segments[segIdx].s, true);
    announce(`Looping Chunk ${segIdx + 1}`);
  }

  function loopQuoteInChunk(segIdx) {
    const quotes = segmentQuotes[segIdx];
    if (!quotes || !quotes.length) {
      announce(`No quote found in Chunk ${segIdx + 1}`);
      return;
    }
    let nextPos = 0;
    if (state.activeQuoteLoop && state.activeQuoteLoop.segIdx === segIdx) {
      if (quotes.length === 1) {
        clearAllLoops();
        return;
      }
      nextPos = (state.activeQuoteLoop.quotePos + 1) % quotes.length;
    }
    const q = quotes[nextPos];
    const label = quotes.length > 1
      ? `Chunk ${segIdx + 1} quote ${nextPos + 1}/${quotes.length}`
      : `Chunk ${segIdx + 1} quote`;
    setWordRangeLoop(q.startIdx, q.endIdx, label, { segIdx, quotePos: nextPos });
  }

  function renderWordContent(span, text) {
    if (text.includes("«") || text.includes("»")) {
      span.textContent = "";
      for (const part of text.split(/([«»])/)) {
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
      span.textContent = text;
    }
  }

  function getWordText(w) {
    return state.fullVowels && w.vf ? w.vf : w.v;
  }

  function applyVowelMode() {
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      renderWordContent(w.el, getWordText(w));
    }
    if (activeWordIdx !== -1 && words[activeWordIdx]) {
      activeWordPreview.textContent = getWordText(words[activeWordIdx]);
    }
    if (toggleVowels) {
      toggleVowels.setAttribute("aria-pressed", String(state.fullVowels));
      toggleVowels.textContent = state.fullVowels ? "Vowels: Full" : "Vowels: Standard";
    }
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
    updateLoopVisuals();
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

  function setSpeedByIndex(idx) {
    const clamped = Math.max(0, Math.min(SPEEDS.length - 1, idx));
    state.speedIdx = clamped;
    const rate = SPEEDS[state.speedIdx];
    audio.defaultPlaybackRate = rate;
    audio.playbackRate = rate;
    btnSpeed.textContent = `${rate}×`;
    btnSpeed.setAttribute("aria-label", `Playback speed ${rate}x`);
    announce(`Playback speed ${rate}x`);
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
    segmentLoopBtns = [];
    segmentQuoteLoopBtns = [];
    segmentQuotes = [];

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
        if (activeSegIdx === segIdx && !audio.paused && !state.loopRange) {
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

      const actions = document.createElement("div");
      actions.className = "segment-actions";

      const loopChunkBtn = document.createElement("button");
      loopChunkBtn.type = "button";
      loopChunkBtn.className = "segment-loop-btn";
      loopChunkBtn.setAttribute("aria-pressed", "false");
      loopChunkBtn.setAttribute("aria-label", `Endlessly loop chunk ${segIdx + 1}`);
      loopChunkBtn.innerHTML = `<span aria-hidden="true">↻</span><span>Loop</span>`;
      loopChunkBtn.addEventListener("click", () => loopChunkAt(segIdx));
      actions.appendChild(loopChunkBtn);
      segmentLoopBtns.push(loopChunkBtn);

      // Build Arabic block first so we know exact quote word ranges for this chunk
      const arBlock = document.createElement("p");
      arBlock.className = "arabic-block";
      arBlock.lang = "ar";
      arBlock.dir = "rtl";

      const quotesInSeg = [];
      let inQuote = false;
      let currentQuoteStart = null;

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
          const wordIndex = words.length;
          const startsQuote = item.v.includes("«");
          const endsQuote = item.v.includes("»");
          if (startsQuote) {
            inQuote = true;
            currentQuoteStart = wordIndex;
          }

          const span = document.createElement("span");
          span.className = inQuote ? "word is-quote" : "word";
          const displayText = state.fullVowels && item.vf ? item.vf : item.v;
          renderWordContent(span, displayText);
          span.dataset.widx = String(wordIndex);
          span.addEventListener("click", () => handleWordClick(wordIndex));
          arBlock.appendChild(span);
          arBlock.appendChild(document.createTextNode(" "));
          words.push({
            idx: wordIndex,
            segIdx,
            s: item.s,
            e: item.e,
            v: item.v,
            vf: item.vf || item.v,
            el: span,
          });
          if (endsQuote) {
            if (currentQuoteStart !== null) {
              quotesInSeg.push({ startIdx: currentQuoteStart, endIdx: wordIndex, segIdx });
              currentQuoteStart = null;
            }
            inQuote = false;
          }
        }
      }

      if (currentQuoteStart !== null && words.length > 0) {
        quotesInSeg.push({ startIdx: currentQuoteStart, endIdx: words.length - 1, segIdx });
      }
      segmentQuotes.push(quotesInSeg);

      if (quotesInSeg.length > 0) {
        const quoteBtn = document.createElement("button");
        quoteBtn.type = "button";
        quoteBtn.className = "segment-loop-btn";
        quoteBtn.setAttribute("aria-pressed", "false");
        const qLabel = quotesInSeg.length > 1 ? `Loop quote (${quotesInSeg.length})` : "Loop quote";
        quoteBtn.setAttribute("aria-label", `Loop Quran or Hadith quote in chunk ${segIdx + 1}`);
        quoteBtn.innerHTML = `<span aria-hidden="true">«↻»</span><span>${qLabel}</span>`;
        quoteBtn.addEventListener("click", () => loopQuoteInChunk(segIdx));
        actions.appendChild(quoteBtn);
        segmentQuoteLoopBtns.push(quoteBtn);
      } else {
        segmentQuoteLoopBtns.push(null);
      }

      const ytLink = document.createElement("a");
      ytLink.className = "yt-jump";
      ytLink.href = `${data.source_youtube_url}&t=${Math.floor(seg.s)}s`;
      ytLink.target = "_blank";
      ytLink.rel = "noopener noreferrer";
      ytLink.textContent = "Video ↗";
      ytLink.setAttribute("aria-label", `Open YouTube video at ${seg.ts}`);
      actions.appendChild(ytLink);

      header.appendChild(meta);
      header.appendChild(actions);
      card.appendChild(header);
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
    updateLoopVisuals();
    setupMediaSession();
  }

  function findWordIndexAtTime(t) {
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

      chunkPillEls[segIdx]?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });

      if (shouldScroll && state.autoScroll) {
        segmentEls[segIdx].scrollIntoView({ behavior: "smooth", block: "center" });
      }
      if (state.loopChunk && !state.loopRange) {
        updateLoopVisuals();
      }
    }
  }

  function updateSpokenStyling(wordIdx, segIdx) {
    if (activeWordIdx !== -1 && words[activeWordIdx]) {
      words[activeWordIdx].el.classList.remove("is-active");
    }
    activeWordIdx = wordIdx;
    if (wordIdx !== -1 && words[wordIdx]) {
      const w = words[wordIdx];
      w.el.classList.add("is-active");
      activeWordPreview.textContent = getWordText(w);

      if (state.autoScroll && !audio.paused) {
        const rect = w.el.getBoundingClientRect();
        const vh = window.innerHeight;
        const topClear = stickyControls ? stickyControls.getBoundingClientRect().bottom + 14 : 70;
        const dockTop = playerDock ? playerDock.getBoundingClientRect().top : 0;
        const bottomClear = dockTop > 0 ? dockTop - 14 : vh - 180;
        if (rect.top < topClear || rect.bottom > bottomClear) {
          w.el.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }
    }
  }

  function wrapLoop(bounds) {
    const now = performance.now();
    if (now - lastLoopWrapAt > 250) {
      state.loopCount += 1;
      lastLoopWrapAt = now;
      loopBarCount.textContent = `×${state.loopCount}`;
    }
    audio.currentTime = bounds.start;
    if (audio.paused) {
      audio.play().catch(() => {});
    }
  }

  function syncUI() {
    if (!data) return;
    const t = audio.currentTime;

    // Handle endless loop (word range takes priority over chunk loop) or single-chunk stop
    if (!audio.paused) {
      const loopBounds = getActiveLoopBounds();
      if (loopBounds) {
        if (t >= loopBounds.end) {
          wrapLoop(loopBounds);
          return;
        }
      } else if (state.singleChunk && state.targetChunkEnd !== null && t >= state.targetChunkEnd) {
        audio.pause();
        state.targetChunkEnd = null;
        return;
      }
    }

    if (!isSeeking) {
      const sliderVal = audio.paused || audio.ended
        ? String(t)
        : String(Math.round(t * 4) / 4);
      if (sliderVal !== lastSliderVal) {
        lastSliderVal = sliderVal;
        seekSlider.value = sliderVal;
      }
    }
    const timeText = formatTime(t);
    if (timeText !== lastTimeText) {
      lastTimeText = timeText;
      timeCurrent.textContent = timeText;
    }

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
    if (pendingSeekHandler) {
      audio.removeEventListener("loadedmetadata", pendingSeekHandler);
      pendingSeekHandler = null;
    }
    const token = ++pendingSeekToken;
    if (audio.readyState >= 1) {
      pendingSeekTarget = null;
      audio.currentTime = clamped;
      syncUI();
      if (autoplay) audio.play().catch(() => {});
      return;
    }
    pendingSeekTarget = clamped;
    const applySeek = () => {
      pendingSeekHandler = null;
      pendingSeekTarget = null;
      audio.currentTime = clamped;
      syncUI();
    };
    pendingSeekHandler = applySeek;
    audio.addEventListener("loadedmetadata", applySeek, { once: true });
    if (autoplay) {
      // Trigger play synchronously inside user gesture for iOS Safari
      audio.play().then(() => {
        if (token === pendingSeekToken && Math.abs(audio.currentTime - clamped) > 0.35) {
          audio.currentTime = clamped;
          syncUI();
        }
      }).catch(() => {});
    } else if (audio.networkState !== HTMLMediaElement.NETWORK_LOADING) {
      audio.load();
    }
  }

  function playChunk(segIdx, autoplay) {
    if (!data) return;
    const clamped = Math.max(0, Math.min(data.segments.length - 1, segIdx));
    const seg = data.segments[clamped];

    if (state.loopRange) {
      state.loopRange = null;
      state.activeQuoteLoop = null;
    }
    if (state.loopChunk) {
      state.loopCount = 1;
      lastLoopWrapAt = 0;
    }

    state.targetChunkEnd = state.singleChunk && !state.loopChunk ? seg.e + 0.15 : null;
    setActiveSegment(clamped, true);
    updateLoopVisuals();
    seekTo(seg.s, autoplay);
  }

  function handleWordClick(wordIdx) {
    if (state.pickMode === "start") {
      state.pickStartIdx = wordIdx;
      state.pickMode = "end";
      updateLoopVisuals();
      announce("Start word set. Now tap the end word to loop.");
      return;
    }
    if (state.pickMode === "end") {
      setWordRangeLoop(state.pickStartIdx, wordIdx);
      return;
    }
    jumpToWord(wordIdx);
  }

  function jumpToWord(wordIdx) {
    const w = words[wordIdx];
    if (!w) return;

    // If tapping outside an active custom word-range loop, exit that range loop naturally
    if (state.loopRange && (wordIdx < state.loopRange.startIdx || wordIdx > state.loopRange.endIdx)) {
      state.loopRange = null;
      state.activeQuoteLoop = null;
      updateLoopVisuals();
    }

    const seg = data.segments[w.segIdx];
    state.targetChunkEnd = state.singleChunk && !state.loopChunk && !state.loopRange ? seg.e + 0.15 : null;
    setActiveSegment(w.segIdx, false);
    updateSpokenStyling(wordIdx, w.segIdx);
    seekTo(w.s, true);
  }

  function togglePlay() {
    if (audio.paused || audio.ended) {
      let seekTarget = null;
      const loopBounds = getActiveLoopBounds();
      if (loopBounds) {
        if (audio.currentTime < loopBounds.start - 0.05 || audio.currentTime >= loopBounds.end) {
          seekTarget = loopBounds.start;
        }
        state.targetChunkEnd = null;
      } else if (state.singleChunk && data) {
        const seg = data.segments[activeSegIdx];
        if (audio.currentTime >= seg.e) {
          seekTarget = seg.s;
        }
        state.targetChunkEnd = seg.e + 0.15;
      } else {
        state.targetChunkEnd = null;
      }
      if (seekTarget !== null) {
        seekTo(seekTarget, true);
      } else {
        audio.play().catch(() => {});
      }
    } else {
      audio.pause();
    }
  }

  function seekRelative(deltaSec) {
    const dur = getAudioDuration();
    const baseTime = audio.readyState < 1 && pendingSeekTarget !== null ? pendingSeekTarget : audio.currentTime;
    const target = Math.max(0, Math.min(dur || Infinity, baseTime + deltaSec));
    seekTo(target, !audio.paused);
  }

  function toggleShortcutsDialog() {
    if (!shortcutsDialog) return;
    if (shortcutsDialog.open) {
      shortcutsDialog.close();
    } else {
      shortcutsDialog.showModal();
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
    navigator.mediaSession.setActionHandler("seekbackward", () => seekRelative(-5));
    navigator.mediaSession.setActionHandler("seekforward", () => seekRelative(5));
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
    const loopBounds = getActiveLoopBounds();
    if (loopBounds) {
      wrapLoop(loopBounds);
      return;
    }
    updatePlayButton();
    stopRafLoop();
    syncUI();
  });
  audio.addEventListener("loadedmetadata", () => {
    audio.playbackRate = SPEEDS[state.speedIdx];
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      seekSlider.max = String(audio.duration);
      timeTotal.textContent = formatTime(audio.duration);
    }
  });
  audio.addEventListener("seeked", syncUI);
  audio.addEventListener("timeupdate", syncUI);

  // Scrubber
  seekSlider.addEventListener("pointerdown", () => { isSeeking = true; });
  seekSlider.addEventListener("pointerup", () => {
    isSeeking = false;
    lastSliderVal = "";
  });
  seekSlider.addEventListener("pointercancel", () => {
    isSeeking = false;
    lastSliderVal = "";
    syncUI();
  });
  seekSlider.addEventListener("input", () => {
    isSeeking = true;
    const t = parseFloat(seekSlider.value);
    const timeText = formatTime(t);
    if (timeText !== lastTimeText) {
      lastTimeText = timeText;
      timeCurrent.textContent = timeText;
    }
    if (audio.readyState >= 1) {
      audio.currentTime = t;
      syncUI();
    }
  });
  seekSlider.addEventListener("change", () => {
    isSeeking = false;
    lastSliderVal = "";
    const t = parseFloat(seekSlider.value);
    if (audio.readyState < 1) {
      const timeText = formatTime(t);
      if (timeText !== lastTimeText) {
        lastTimeText = timeText;
        timeCurrent.textContent = timeText;
      }
      seekTo(t, !audio.paused);
    } else {
      syncUI();
    }
  });

  // Transport controls
  btnPlayPause.addEventListener("click", togglePlay);
  btnPrevChunk.addEventListener("click", () => playChunk(activeSegIdx - 1, !audio.paused));
  btnNextChunk.addEventListener("click", () => playChunk(activeSegIdx + 1, !audio.paused));
  btnBack5.addEventListener("click", () => seekRelative(-5));
  btnFwd5.addEventListener("click", () => seekRelative(5));
  btnSpeed.addEventListener("click", () => setSpeedByIndex((state.speedIdx + 1) % SPEEDS.length));

  // Loop bar buttons
  btnLoopRepick.addEventListener("click", startWordRangePick);
  btnLoopClear.addEventListener("click", () => clearAllLoops());

  // Display & mode toggles
  toggleMs.addEventListener("click", () => { state.showMs = !state.showMs; applyBodyClasses(); });
  toggleEn.addEventListener("click", () => { state.showEn = !state.showEn; applyBodyClasses(); });
  toggleVowels.addEventListener("click", () => { state.fullVowels = !state.fullVowels; applyVowelMode(); announce(state.fullVowels ? "Full Arabic vowels enabled" : "Standard Arabic reader enabled"); });
  toggleNotes.addEventListener("click", () => { state.showNotes = !state.showNotes; applyBodyClasses(); });
  toggleAutoscroll.addEventListener("click", () => { state.autoScroll = !state.autoScroll; applyBodyClasses(); });
  toggleChunkMode.addEventListener("click", () => {
    state.singleChunk = !state.singleChunk;
    if (state.singleChunk && data) {
      clearAllLoops(true);
      state.targetChunkEnd = data.segments[activeSegIdx].e + 0.15;
    } else {
      state.targetChunkEnd = null;
    }
    applyBodyClasses();
  });
  toggleLoop.addEventListener("click", () => {
    if (state.loopChunk && !state.loopRange) {
      clearAllLoops();
    } else {
      loopChunkAt(activeSegIdx);
    }
  });
  toggleLoopRange.addEventListener("click", () => {
    if (state.pickMode !== "idle") {
      clearAllLoops();
    } else {
      startWordRangePick();
    }
  });
  toggleTheme.addEventListener("click", () => {
    state.themeIdx = (state.themeIdx + 1) % THEMES.length;
    applyTheme();
  });
  btnShortcuts.addEventListener("click", toggleShortcutsDialog);
  btnCloseShortcuts.addEventListener("click", () => shortcutsDialog.close());
  shortcutsDialog.addEventListener("click", (e) => {
    if (e.target === shortcutsDialog) shortcutsDialog.close();
  });

  // Standard YouTube & media player keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

    if (e.key === "Escape") {
      if (shortcutsDialog.open) {
        shortcutsDialog.close();
      } else if (state.pickMode !== "idle" || state.loopRange || state.loopChunk) {
        clearAllLoops();
      }
      return;
    }

    if (e.key === "?" || (e.key === "/" && e.shiftKey)) {
      e.preventDefault();
      toggleShortcutsDialog();
      return;
    }

    if (shortcutsDialog.open) return;

    const key = e.key.toLowerCase();

    if ((e.code === "Space" && tag !== "BUTTON") || key === "k") {
      e.preventDefault();
      togglePlay();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      seekRelative(-5);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      seekRelative(5);
    } else if (key === "j") {
      e.preventDefault();
      seekRelative(-10);
    } else if (key === "l") {
      e.preventDefault();
      seekRelative(10);
    } else if (e.key === "<" || (e.key === "," && e.shiftKey)) {
      e.preventDefault();
      setSpeedByIndex(state.speedIdx - 1);
    } else if (e.key === ">" || (e.key === "." && e.shiftKey)) {
      e.preventDefault();
      setSpeedByIndex(state.speedIdx + 1);
    } else if (key === "m") {
      e.preventDefault();
      audio.muted = !audio.muted;
      announce(audio.muted ? "Muted" : "Unmuted");
    } else if (e.key >= "0" && e.key <= "9") {
      const dur = getAudioDuration();
      if (dur > 0) {
        e.preventDefault();
        const pct = Number(e.key) / 10;
        seekTo(dur * pct, !audio.paused);
      }
    } else if (key === "p" || e.key === "[") {
      e.preventDefault();
      playChunk(activeSegIdx - 1, !audio.paused);
    } else if (key === "n" || e.key === "]") {
      e.preventDefault();
      playChunk(activeSegIdx + 1, !audio.paused);
    } else if (key === "r") {
      e.preventDefault();
      if (state.loopChunk && !state.loopRange) {
        clearAllLoops();
      } else {
        loopChunkAt(activeSegIdx);
      }
    } else if (key === "a") {
      e.preventDefault();
      if (state.pickMode !== "idle") {
        clearAllLoops();
      } else {
        startWordRangePick();
      }
    } else if (key === "q") {
      e.preventDefault();
      loopQuoteInChunk(activeSegIdx);
    } else if (key === "v") {
      e.preventDefault();
      state.fullVowels = !state.fullVowels;
      applyVowelMode();
      announce(state.fullVowels ? "Full Arabic vowels enabled" : "Standard Arabic reader enabled");
    }
  });

  // Initialize
  applyBodyClasses();
  applyTheme();
  syncChromeOffsets();

  if (typeof ResizeObserver === "function") {
    const chromeResizeObserver = new ResizeObserver(syncChromeOffsets);
    if (stickyControls) chromeResizeObserver.observe(stickyControls);
    if (playerDock) chromeResizeObserver.observe(playerDock);
  }
  window.addEventListener("resize", syncChromeOffsets, { passive: true });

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
