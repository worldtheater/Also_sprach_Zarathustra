const audio = document.querySelector("#audio");
const root = document.documentElement;
const work = document.querySelector(".work");
const chapterTitle = document.querySelector("#chapterTitle");
const chapterEn = document.querySelector("#chapterEn");
const bookMark = document.querySelector("#bookMark");
const textStream = document.querySelector("#textStream");
const playToggle = document.querySelector(".play-toggle");
const nextToggle = document.querySelector(".next-toggle");
const timeInput = document.querySelector("#timeInput");
const timeFill = document.querySelector("#timeFill");
const timeNow = document.querySelector("#timeNow");
const timeTotal = document.querySelector("#timeTotal");
const chapterList = document.querySelector("#chapterList");
const chapterIndex = document.querySelector("#chapterIndex");
const workHead = document.querySelector(".work-head");
const indexToggle = document.querySelector(".index-toggle");
const fullscreenToggle = document.querySelector(".fullscreen-toggle");
const themeToggle = document.querySelector(".theme-toggle");
const dataVersion = "chapter-sync-52";
const historyOpacity = 0.36;
const seekToleranceSec = 0.35;
const maxSeekRetries = 2;
const fontWarmupTimeoutMs = 2000;
const fontWarmupSampleChars = 360;
const fontWarmupBatchChars = 420;
const fontWarmupInitialDelayMs = 700;
const fontWarmupBatchDelayMs = 1200;

let book = null;
let current = null;
let currentIndex = 0;
let activeSegment = -1;
let activeRevealChars = -1;
let activeAfterglowFrame = -1;
let raf = null;
let currentRawText = "";
let currentParagraphTimings = new Map();
const rawCache = new Map();
const syncCache = new Map();
const fontWarmupCache = new Map();
let fontWarmupGeneration = 0;
let cursorIdleTimer = null;
let controlsIdleTimer = null;
let indexCloseTimer = null;
let textBrowseTimer = null;
let pendingSeekTime = null;
let pendingSeekRetries = 0;
let pendingPlay = false;
let userBrowsingText = false;

const savedTheme = localStorage.getItem("zarathustra-theme");
if (savedTheme) {
  root.dataset.theme = savedTheme;
} else if (window.matchMedia("(prefers-color-scheme: dark)").matches) {
  root.dataset.theme = "dark";
}

function formatTime(value) {
  if (!Number.isFinite(value)) return "00:00";
  const minutes = Math.floor(value / 60);
  const seconds = Math.floor(value % 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function playableChapters() {
  return book.chapters.filter((chapter) => chapter.audio);
}

function partLabel(chapter) {
  const part = chapter.id.split("/")[0];
  const match = part.match(/^(\d+)_part/i);
  if (!match) return "";
  const number = Number(match[1]);
  return Number.isFinite(number) && number > 0 ? `第${chineseNumber(number)}部` : "";
}

function chineseNumber(value) {
  const digits = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
  if (value <= 10) return digits[value];
  if (value < 20) return `十${digits[value - 10]}`;
  const tens = Math.floor(value / 10);
  const ones = value % 10;
  return `${digits[tens]}十${ones ? digits[ones] : ""}`;
}

function chapterContext(chapter) {
  const part = partLabel(chapter);
  if (chapter.section) return part ? `${part} / ${chapter.section}` : chapter.section;
  return part;
}

function timeout(ms) {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function uniqueFontSample(value) {
  return Array.from(new Set(Array.from(value || "").filter((char) => !/\s/u.test(char)))).join("");
}

function warmFontSample(sample) {
  if (!sample || !document.fonts?.load) return Promise.resolve();
  if (fontWarmupCache.has(sample)) return fontWarmupCache.get(sample);

  const warmup = Promise.race([
    document.fonts.load('400 32px "Noto Serif SC"', sample),
    timeout(fontWarmupTimeoutMs)
  ]).then(() => undefined, () => undefined);

  fontWarmupCache.set(sample, warmup);
  return warmup;
}

function fontWarmupSample(chapter, rawChars, start, length) {
  const prefix = start === 0 ? chapter.title || "" : "";
  return uniqueFontSample(`${prefix}${rawChars.slice(start, start + length).join("")}`);
}

function scheduleFontWarmup(callback, delayMs, generation = fontWarmupGeneration) {
  window.setTimeout(() => {
    if (generation !== fontWarmupGeneration) return;
    const run = () => {
      if (generation === fontWarmupGeneration) callback();
    };
    if (window.requestIdleCallback) {
      window.requestIdleCallback(run, { timeout: fontWarmupTimeoutMs });
      return;
    }
    run();
  }, delayMs);
}

function scheduleOpeningFontWarmup(chapter = current, rawText = currentRawText) {
  if (!chapter || !rawText) return;
  const generation = fontWarmupGeneration;
  const rawChars = Array.from(rawText);
  scheduleFontWarmup(() => {
    warmFontSample(fontWarmupSample(chapter, rawChars, 0, fontWarmupSampleChars));
  }, fontWarmupInitialDelayMs, generation);
}

function schedulePlaybackFontWarmup(chapter = current, rawText = currentRawText) {
  if (!chapter || !rawText) return;
  const generation = fontWarmupGeneration;
  const rawChars = Array.from(rawText);
  let offset = 0;

  const warmNextBatch = () => {
    if (generation !== fontWarmupGeneration || offset >= rawChars.length) return;
    warmFontSample(fontWarmupSample(chapter, rawChars, offset, fontWarmupBatchChars));
    offset += fontWarmupBatchChars;
    scheduleFontWarmup(warmNextBatch, fontWarmupBatchDelayMs, generation);
  };

  scheduleFontWarmup(warmNextBatch, fontWarmupBatchDelayMs, generation);
}

async function loadRawText(chapter) {
  if (rawCache.has(chapter.id)) return rawCache.get(chapter.id);
  const response = await fetch(chapter.text);
  if (!response.ok) {
    throw new Error(`无法载入正文：${chapter.text}`);
  }
  const raw = await response.text();
  const baseOffset = chapter.rawDisplayStart || 0;
  const sliced = raw.slice(baseOffset);
  const displayText = sliced.trimStart();
  chapter._rawBaseOffset = baseOffset + (sliced.length - displayText.length);
  rawCache.set(chapter.id, displayText);
  return displayText;
}

function chapterTimeline(chapter) {
  return chapter._timeline?.length ? chapter._timeline : [];
}

async function loadChapterSync(chapter) {
  if (!chapter.sync) {
    chapter._timeline = [];
    chapter._hiddenTimeline = [];
    chapter._paragraphTimings = new Map();
    currentParagraphTimings = chapter._paragraphTimings;
    return;
  }
  if (syncCache.has(chapter.id)) {
    const cached = syncCache.get(chapter.id);
    chapter._timeline = cached.timeline;
    chapter._hiddenTimeline = cached.hiddenTimeline;
    chapter._paragraphTimings = cached.paragraphTimings;
    currentParagraphTimings = cached.paragraphTimings;
    return;
  }

  const response = await fetch(`${chapter.sync}?v=${dataVersion}`, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`无法载入时间轴：${chapter.sync}`);
  }
  const sync = await response.json();
  const normalized = normalizeSync(sync, chapter);
  normalized.paragraphTimings = buildParagraphTimings(normalized.timeline);
  syncCache.set(chapter.id, normalized);
  chapter._timeline = normalized.timeline;
  chapter._hiddenTimeline = normalized.hiddenTimeline;
  chapter._paragraphTimings = normalized.paragraphTimings;
  currentParagraphTimings = normalized.paragraphTimings;
}

function normalizeSync(sync, chapter) {
  if (sync.source === "elevenlabs-forced-alignment") {
    return {
      timeline: cuesFromAlignedCharacters(sync.timeline || [], chapter),
      hiddenTimeline: sync.hiddenTimeline || []
    };
  }

  return { timeline: [], hiddenTimeline: [] };
}

function cuesFromAlignedCharacters(entries, chapter) {
  const baseOffset = chapter._rawBaseOffset ?? chapter.rawDisplayStart ?? 0;
  const visible = entries
    .filter((entry) => typeof entry.rawIndex === "number" && Number.isFinite(entry.startSec))
    .map((entry) => ({
      ...entry,
      relativeRawIndex: entry.rawIndex - baseOffset
    }))
    .filter((entry) => entry.relativeRawIndex >= 0 && entry.relativeRawIndex < currentRawText.length);

  const cues = [];
  let currentCue = null;

  function finishCue() {
    if (!currentCue || !currentCue.charTimings.length) return;
    currentCue.endSec = Math.max(
      currentCue.endSec,
      ...currentCue.charTimings
        .filter((timing) => !timing.synthetic)
        .map((timing) => timing.endSec ?? timing.startSec)
    );
    cues.push(currentCue);
    currentCue = null;
  }

  for (const entry of visible) {
    const rel = entry.relativeRawIndex;
    if (currentCue) {
      appendAttachedGapTimings(currentCue, rel, entry);
      finishCue();
    }

    currentCue = {
      kind: "raw",
      source: "elevenlabs-forced-alignment",
      rawStart: rel,
      rawEnd: rel + 1,
      lastRawIndex: rel,
      startSec: entry.startSec,
      endSec: entry.endSec ?? entry.startSec,
      charTimings: []
    };

    currentCue.rawEnd = Math.max(currentCue.rawEnd, rel + 1);
    currentCue.lastRawIndex = rel;
    currentCue.endSec = Math.max(currentCue.endSec, entry.endSec ?? entry.startSec);
    currentCue.charTimings.push({
      offsetStart: rel - currentCue.rawStart,
      offsetEnd: rel - currentCue.rawStart + 1,
      startSec: entry.startSec,
      endSec: entry.endSec ?? entry.startSec
    });
  }

  finishCue();
  return cues.map(({ lastRawIndex, ...cue }) => cue);
}

function buildParagraphTimings(timeline) {
  const timings = new Map();
  for (const segment of timeline) {
    if (!Number.isFinite(segment.startSec) || !Number.isFinite(segment.endSec)) continue;
    const paragraphStart = paragraphStartFor(segment.rawStart);
    const currentTiming = timings.get(paragraphStart);
    if (!currentTiming) {
      timings.set(paragraphStart, {
        startSec: segment.startSec,
        endSec: segment.endSec
      });
      continue;
    }
    currentTiming.startSec = Math.min(currentTiming.startSec, segment.startSec);
    currentTiming.endSec = Math.max(currentTiming.endSec, segment.endSec);
  }
  return timings;
}

function appendAttachedGapTimings(cue, nextRawIndex, nextEntry) {
  const gapStart = cue.lastRawIndex + 1;
  if (nextRawIndex <= gapStart) return;

  const gapText = currentRawText.slice(gapStart, nextRawIndex);
  if (!/^[\s，、。！？；：,.!?;:…—\-“”‘’"'（）()《》〈〉【】\[\]]+$/u.test(gapText)) return;

  const previousTiming = cue.charTimings[cue.charTimings.length - 1];
  const attachedTime = previousTiming?.startSec ?? nextEntry.startSec;
  for (let rawIndex = gapStart; rawIndex < nextRawIndex; rawIndex += 1) {
    cue.charTimings.push({
      offsetStart: rawIndex - cue.rawStart,
      offsetEnd: rawIndex - cue.rawStart + 1,
      startSec: attachedTime,
      endSec: attachedTime,
      synthetic: true
    });
  }
  cue.rawEnd = Math.max(cue.rawEnd, nextRawIndex);
}

function cueText(segment) {
  return currentRawText
    .slice(segment.rawStart, segment.rawEnd)
    .replace(/\n{3,}/g, "\n\n");
}

function revealCount(text, segment, time) {
  if (!text) return 0;
  return revealCountFromTimings(text, segment, time);
}

function revealCountFromTimings(text, segment, time) {
  const visualLead = 0.18;
  let offset = 0;
  const displayTimings = punctuationAttachedTimings(text, segment.charTimings);
  for (const timing of displayTimings) {
    if (time + visualLead >= timing.displaySec) {
      offset = Math.max(offset, timing.offsetEnd);
    }
  }
  return Math.min(text.length, offset);
}

function punctuationAttachedTimings(text, timings) {
  let previousSpeechTime = null;
  return timings.map((timing) => {
    const char = text.slice(timing.offsetStart, timing.offsetEnd);
    const isPunctuation = /^[\s，、。！？；：,.!?;:…—\-“”‘’"'（）()《》〈〉【】\[\]]+$/u.test(char);
    const displaySec = isPunctuation && previousSpeechTime !== null
      ? previousSpeechTime
      : timing.startSec;

    if (!isPunctuation) {
      previousSpeechTime = timing.startSec;
    }

    return { ...timing, displaySec };
  });
}

function easeOutCubic(value) {
  return 1 - Math.pow(1 - Math.min(1, Math.max(0, value)), 3);
}

function activeTimelineIndex(timeline, time) {
  if (!timeline.length || time < timeline[0].startSec) return -1;
  let low = 0;
  let high = timeline.length - 1;
  let best = -1;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (timeline[mid].startSec <= time) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return best;
}

function updateStream(force = false, renderTime = null) {
  if (!current) return;
  const timeline = chapterTimeline(current);
  const time = Number.isFinite(renderTime) ? renderTime : audio.currentTime || 0;
  const nextIndex = activeTimelineIndex(timeline, time);
  const activeText = nextIndex >= 0 ? cueText(timeline[nextIndex]) : "";
  const nextRevealChars = nextIndex >= 0 ? revealCount(activeText, timeline[nextIndex], time) : -1;
  const nextAfterglowFrame = streamAfterglowFrame(timeline, nextIndex, time);
  const shouldScroll = !userBrowsingText && (force || nextIndex !== activeSegment || nextRevealChars !== activeRevealChars);

  if (
    !force
    && nextIndex === activeSegment
    && nextRevealChars === activeRevealChars
    && nextAfterglowFrame === activeAfterglowFrame
  ) return;
  activeSegment = nextIndex;
  activeRevealChars = nextRevealChars;
  activeAfterglowFrame = nextAfterglowFrame;

  const previousScrollTop = textStream.scrollTop;
  textStream.innerHTML = "";

  if (activeSegment < 0 || !timeline.length) {
    textStream.innerHTML = `<p class="stream-line is-current waiting-line"><span class="waiting-cursor" aria-hidden="true"></span></p>`;
    return;
  }

  const fragment = renderVisibleParagraphs(timeline, activeSegment, time);

  textStream.append(fragment);
  if (shouldScroll) {
    textStream.querySelector(".stream-line.is-current")?.scrollIntoView({
      block: "center",
      behavior: force ? "auto" : "smooth"
    });
  } else if (userBrowsingText) {
    textStream.scrollTop = previousScrollTop;
  }
}

function renderVisibleParagraphs(timeline, activeIndex, time) {
  const fragment = document.createDocumentFragment();
  const active = timeline[activeIndex];
  if (!active) return fragment;

  const visibleEnd = time < active.endSec
    ? Math.min(active.rawEnd, active.rawStart + Math.max(0, activeRevealChars))
    : active.rawEnd;
  const currentParagraphStart = paragraphStartFor(active.rawStart);
  const ranges = paragraphRangesUntil(visibleEnd);
  const lines = ranges
    .map((range) => {
      const text = currentRawText.slice(range.start, range.end).replace(/\n{3,}/g, "\n\n").trim();
      if (!text) return null;
      const paragraphTiming = currentParagraphTimings.get(range.start);
      return {
        ...range,
        text,
        isCurrent: range.start === currentParagraphStart && time < (paragraphTiming?.endSec ?? active.endSec),
        paragraphEndSec: paragraphTiming?.endSec ?? null
      };
    })
    .filter(Boolean);

  lines.forEach((lineData, index) => {
    const line = document.createElement("p");
    line.className = "stream-line";
    line.style.setProperty("--distance", String(Math.min(10, lines.length - index - 1)));
    const isParagraphCurrent = Number.isFinite(lineData.paragraphEndSec)
      ? time < lineData.paragraphEndSec
      : lineData.isCurrent;
    const lineAfterglow = Number.isFinite(lineData.paragraphEndSec)
      ? paragraphAfterglow(lineData.paragraphEndSec, time)
      : 0;

    if (isParagraphCurrent) {
      line.classList.add("is-current");
      line.style.setProperty("--line-opacity", "1");
    } else if (lineAfterglow > 0) {
      line.classList.add("is-retained");
      line.style.setProperty("--line-opacity", String(lineAfterglow));
    }

    line.textContent = lineData.text;
    if (lineData.isCurrent) {
      const cursor = document.createElement("i");
      cursor.className = "cursor";
      cursor.setAttribute("aria-hidden", "true");
      line.append(cursor);
    }

    fragment.append(line);
  });

  return fragment;
}

function paragraphRangesUntil(endOffset) {
  const ranges = [];
  let start = 0;
  let cursor = 0;
  const limit = Math.max(0, Math.min(currentRawText.length, endOffset));

  while (cursor < limit) {
    if (currentRawText[cursor] === "\n" && currentRawText[cursor + 1] === "\n") {
      if (cursor > start) ranges.push({ start, end: cursor });
      cursor += 2;
      while (currentRawText[cursor] === "\n") cursor += 1;
      start = cursor;
      continue;
    }
    cursor += 1;
  }

  if (limit > start) ranges.push({ start, end: limit });
  return ranges;
}

function paragraphStartFor(index) {
  const before = currentRawText.lastIndexOf("\n\n", Math.max(0, index - 1));
  if (before < 0) return 0;
  let start = before + 2;
  while (currentRawText[start] === "\n") start += 1;
  return start;
}

function cueAfterglow(segment, time) {
  if (!segment) return 0;
  if (time <= segment.endSec) return 1;
  const tail = afterglowTail(segment);
  const elapsed = Math.max(0, time - segment.endSec);
  if (elapsed >= tail) return 0;
  const progress = Math.min(1, elapsed / tail);
  return 1 - easeOutCubic(progress) * (1 - historyOpacity);
}

function paragraphAfterglow(endSec, time) {
  if (!Number.isFinite(endSec)) return 0;
  if (time <= endSec) return 1;
  const tail = afterglowTail();
  const elapsed = Math.max(0, time - endSec);
  if (elapsed >= tail) return 0;
  const progress = Math.min(1, elapsed / tail);
  return 1 - easeOutCubic(progress) * (1 - historyOpacity);
}

function afterglowTail(segment) {
  return 1;
}

function streamAfterglowFrame(timeline, activeIndex, time) {
  if (activeIndex < 0) return -1;
  const start = Math.max(0, activeIndex - 8);
  for (let index = activeIndex; index >= start; index -= 1) {
    const segment = timeline[index];
    if (!segment || time <= segment.endSec) continue;
    if (time - segment.endSec < afterglowTail(segment)) {
      return Math.floor(time * 60);
    }
  }
  return -1;
}

function tick() {
  if (!audio.paused) {
    renderProgress();
    updateStream();
    raf = requestAnimationFrame(tick);
  }
}

function finishEndedAfterglow() {
  const startTime = audio.currentTime || current?.duration || 0;
  const tail = afterglowTail();
  const startedAt = performance.now();

  cancelAnimationFrame(raf);
  const step = (now) => {
    const elapsed = Math.min(tail, (now - startedAt) / 1000);
    updateStream(true, startTime + elapsed);
    if (elapsed < tail) {
      raf = requestAnimationFrame(step);
    }
  };
  raf = requestAnimationFrame(step);
}

function renderProgress() {
  const duration = audio.duration || current?.duration || 0;
  const currentTime = audio.currentTime || 0;
  const ratio = duration ? Math.min(1, currentTime / duration) : 0;

  timeFill.style.width = `${ratio * 100}%`;
  timeInput.value = String(Math.round(ratio * Number(timeInput.max || 1000)));
  timeNow.textContent = formatTime(currentTime);
  timeTotal.textContent = formatTime(duration);
}

function renderIndex() {
  chapterList.innerHTML = "";
  let activePart = "";
  let partChapterIndex = 0;

  playableChapters().forEach((chapter) => {
    const nextPart = partLabel(chapter);
    if (nextPart && nextPart !== activePart) {
      activePart = nextPart;
      partChapterIndex = 0;
      const divider = document.createElement("li");
      divider.className = "part-divider";
      divider.textContent = activePart;
      chapterList.append(divider);
    }

    partChapterIndex += 1;
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = chapter.id === current?.id ? "is-active" : "";
    button.innerHTML = `
      <span class="chapter-number">${String(partChapterIndex).padStart(2, "0")}</span>
      <span class="chapter-labels">
        <span class="chapter-name">${chapter.title}</span>
      </span>
      <span class="chapter-state">听</span>
    `;
    button.addEventListener("click", () => {
      loadChapterById(chapter.id, true);
      closeIndex();
    });
    li.append(button);
    chapterList.append(li);
  });
}

function setPlayState() {
  const isPlaying = !audio.paused;
  playToggle.textContent = isPlaying ? "Ⅱ" : "▶";
  playToggle.setAttribute("aria-label", isPlaying ? "暂停" : "播放");
  work.dataset.state = isPlaying ? "playing" : "idle";
}

function resumeTextFollow() {
  userBrowsingText = false;
  if (textBrowseTimer) {
    clearTimeout(textBrowseTimer);
    textBrowseTimer = null;
  }
  updateStream(true);
}

function resetTextFollow() {
  userBrowsingText = false;
  if (textBrowseTimer) {
    clearTimeout(textBrowseTimer);
    textBrowseTimer = null;
  }
}

function pauseTextFollowBriefly() {
  userBrowsingText = true;
  if (textBrowseTimer) clearTimeout(textBrowseTimer);
  textBrowseTimer = window.setTimeout(() => {
    resumeTextFollow();
  }, 3000);
}

async function loadChapterById(id, autoplay = false) {
  const chapter = book.chapters.find((item) => item.id === id && item.audio);
  if (!chapter) return;

  fontWarmupGeneration += 1;
  current = chapter;
  currentIndex = playableChapters().findIndex((item) => item.id === chapter.id);
  activeSegment = -1;
  activeRevealChars = -1;
  activeAfterglowFrame = -1;
  pendingSeekTime = null;
  pendingSeekRetries = 0;
  resetTextFollow();
  chapterTitle.textContent = chapter.title;
  chapterEn.textContent = chapter.titleEn || "";
  bookMark.textContent = `${book.title} / ${book.author} / 钱春绮(译)`;
  audio.src = chapter.audio;
  audio.currentTime = 0;
  currentRawText = await loadRawText(chapter);
  await loadChapterSync(chapter);
  renderProgress();
  updateStream(true);
  renderIndex();
  scheduleOpeningFontWarmup(chapter, currentRawText);

  if (autoplay) {
    await playCurrentChapter();
  }
}

function nextChapter(autoplay = true) {
  const playable = playableChapters();
  const next = playable[currentIndex + 1] || playable[0];
  loadChapterById(next.id, autoplay);
}

async function playCurrentChapter() {
  if (!current) return;
  if (pendingPlay) return;
  pendingPlay = true;
  try {
    await audio.play();
    schedulePlaybackFontWarmup(current, currentRawText);
  } catch {
    setPlayState();
  } finally {
    pendingPlay = false;
  }
}

function togglePlay() {
  if (!current) return;
  if (audio.paused) {
    playCurrentChapter();
    return;
  }
  audio.pause();
}

function seekByRatio(ratio) {
  const duration = audio.duration || current?.duration || 0;
  if (!Number.isFinite(duration) || duration <= 0) return;
  seekToTime(Math.min(1, Math.max(0, ratio)) * duration);
}

function seekFromInput() {
  const max = Number(timeInput.max) || 1000;
  const value = Number(timeInput.value) || 0;
  seekByRatio(value / max);
}

function seekToTime(targetTime) {
  const duration = audio.duration || current?.duration || 0;
  if (!Number.isFinite(duration) || duration <= 0) return;

  const target = Math.min(duration, Math.max(0, targetTime));
  resetTextFollow();
  pendingSeekTime = target;
  pendingSeekRetries = 0;
  try {
    audio.currentTime = target;
  } catch {
    return;
  }
  renderProgress();
  updateStream(true);
}

function retryPendingSeek() {
  if (pendingSeekTime === null) return;
  if (Math.abs((audio.currentTime || 0) - pendingSeekTime) < seekToleranceSec) {
    pendingSeekTime = null;
    pendingSeekRetries = 0;
    return;
  }
  if (pendingSeekRetries >= maxSeekRetries) {
    pendingSeekTime = null;
    pendingSeekRetries = 0;
    return;
  }
  pendingSeekRetries += 1;
  const target = pendingSeekTime;
  try {
    audio.currentTime = target;
  } catch {
    pendingSeekTime = null;
    pendingSeekRetries = 0;
  }
}

function closeIndex() {
  if (chapterIndex.hidden) return;
  chapterIndex.classList.remove("is-open");
  indexToggle.setAttribute("aria-expanded", "false");
  clearTimeout(indexCloseTimer);
  indexCloseTimer = window.setTimeout(() => {
    if (!chapterIndex.classList.contains("is-open")) {
      chapterIndex.hidden = true;
    }
  }, 360);
}

function openIndex() {
  clearTimeout(indexCloseTimer);
  chapterIndex.hidden = false;
  requestAnimationFrame(() => {
    chapterIndex.classList.add("is-open");
  });
  indexToggle.setAttribute("aria-expanded", "true");
}

function toggleIndex() {
  if (chapterIndex.hidden || !chapterIndex.classList.contains("is-open")) {
    openIndex();
  } else {
    closeIndex();
  }
}

function updateFullscreenState() {
  const isFullscreen = Boolean(document.fullscreenElement);
  document.body.classList.toggle("is-fullscreen", isFullscreen);
  fullscreenToggle.textContent = isFullscreen ? "退出" : "全屏";
  fullscreenToggle.setAttribute("aria-label", isFullscreen ? "退出全屏" : "进入全屏");
  fullscreenToggle.setAttribute("aria-pressed", String(isFullscreen));
  showControlsBriefly();
}

async function toggleFullscreen() {
  if (document.fullscreenElement) {
    await document.exitFullscreen();
    return;
  }
  await document.documentElement.requestFullscreen();
}

function showPointerBriefly() {
  document.body.classList.remove("is-pointer-idle");
  clearTimeout(cursorIdleTimer);
  cursorIdleTimer = window.setTimeout(() => {
    document.body.classList.add("is-pointer-idle");
  }, 1800);
}

function showControlsBriefly() {
  document.body.classList.remove("is-controls-idle");
  clearTimeout(controlsIdleTimer);
  if (!document.fullscreenElement) return;
  controlsIdleTimer = window.setTimeout(() => {
    document.body.classList.add("is-controls-idle");
  }, 2200);
}

async function init() {
  const response = await fetch(`public/data/book.json?v=${dataVersion}`, { cache: "no-store" });
  book = await response.json();
  const first = book.firstPlayableId || book.chapters.find((chapter) => chapter.audio)?.id;
  if (!first) {
    chapterTitle.textContent = "没有可播放章节";
    return;
  }
  renderIndex();
  await loadChapterById(first, false);
}

playToggle.addEventListener("click", togglePlay);
nextToggle.addEventListener("click", () => nextChapter(true));
timeInput.addEventListener("input", seekFromInput);
indexToggle.addEventListener("click", toggleIndex);
chapterIndex.addEventListener("click", (event) => {
  if (!event.target.closest(".index-inner")) closeIndex();
});
fullscreenToggle.addEventListener("click", () => {
  toggleFullscreen().catch(() => updateFullscreenState());
});
themeToggle.addEventListener("click", () => {
  const next = root.dataset.theme === "dark" ? "light" : "dark";
  root.dataset.theme = next;
  localStorage.setItem("zarathustra-theme", next);
});
document.addEventListener("fullscreenchange", updateFullscreenState);
window.addEventListener("mousemove", showPointerBriefly, { passive: true });
window.addEventListener("mousedown", showPointerBriefly, { passive: true });
window.addEventListener("touchstart", showPointerBriefly, { passive: true });
workHead.addEventListener("pointerenter", showControlsBriefly);
workHead.addEventListener("focusin", showControlsBriefly);
textStream.addEventListener("wheel", pauseTextFollowBriefly, { passive: true });
textStream.addEventListener("touchstart", pauseTextFollowBriefly, { passive: true });
textStream.addEventListener("pointerdown", pauseTextFollowBriefly);
showPointerBriefly();
showControlsBriefly();

audio.addEventListener("play", () => {
  setPlayState();
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(tick);
});
audio.addEventListener("pause", setPlayState);
audio.addEventListener("loadedmetadata", renderProgress);
audio.addEventListener("canplay", retryPendingSeek);
audio.addEventListener("seeked", () => {
  if (pendingSeekTime !== null && Math.abs((audio.currentTime || 0) - pendingSeekTime) < seekToleranceSec) {
    pendingSeekTime = null;
    pendingSeekRetries = 0;
  }
});
audio.addEventListener("timeupdate", () => {
  renderProgress();
  updateStream();
});
audio.addEventListener("ended", () => {
  setPlayState();
  renderProgress();
  finishEndedAfterglow();
});

init().catch((error) => {
  chapterTitle.textContent = "无法载入";
  textStream.innerHTML = `<p class="empty-state">${error.message}</p>`;
});
