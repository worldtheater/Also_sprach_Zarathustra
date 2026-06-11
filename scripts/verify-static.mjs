import { existsSync, statSync, readFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const bookPath = path.join(root, "public", "data", "book.json");

if (!existsSync(bookPath)) {
  throw new Error("Missing public/data/book.json.");
}

const book = JSON.parse(readFileSync(bookPath, "utf8"));
const playable = book.chapters.filter((chapter) => chapter.audio);
const missing = [];
const tooLarge = [];
const syncProblems = [];
const syncWarnings = [];
const virtualWarnings = [];
let virtualCues = 0;
let acousticCues = 0;
let acousticSnappedCues = 0;
let fallbackVirtualCues = 0;
let totalCues = 0;
let maxCueChars = 0;
let maxCueDuration = 0;
const punctuationLeadingGapThresholdSec = 0.1;
const punctuationLeadingLongDurationThresholdSec = 0.75;

function isSyncTextChar(value) {
  return /^[\w\u4e00-\u9fff]$/u.test(value || "");
}

function isSyncPunctuation(value) {
  return /^[，、。！？；：,.!?;:…—\-“”‘’"'（）()《》〈〉【】\[\]]$/u.test(value || "");
}

function punctuationBetween(previous, current, rawText) {
  const previousText = previous.rawText ?? previous.text;
  if (isSyncPunctuation(previousText) && previous.rawIndex + 1 === current.rawIndex) {
    return previousText;
  }

  if (!rawText || !Number.isInteger(previous.rawIndex) || !Number.isInteger(current.rawIndex)) {
    return "";
  }

  if (current.rawIndex <= previous.rawIndex + 1) {
    return "";
  }

  const skipped = rawText.slice(previous.rawIndex + 1, current.rawIndex);
  if (!skipped || !Array.from(skipped).every(isSyncPunctuation)) {
    return "";
  }
  return skipped;
}

function punctuationLeadingTimingProblems(timeline, rawText) {
  const problems = [];
  for (let index = 1; index < timeline.length - 1; index += 1) {
    const previous = timeline[index - 1];
    const current = timeline[index];
    const next = timeline[index + 1];
    const currentText = current.rawText ?? current.text;
    const nextText = next.rawText ?? next.text;
    const punctuation = punctuationBetween(previous, current, rawText);

    if (!punctuation) continue;
    if (!isSyncTextChar(currentText) || !isSyncTextChar(nextText)) continue;
    if (current.rawIndex + 1 !== next.rawIndex) continue;
    if (!Number.isFinite(current.startSec) || !Number.isFinite(current.endSec) || !Number.isFinite(next.startSec)) continue;

    const gap = next.startSec - current.endSec;
    if (gap >= punctuationLeadingGapThresholdSec) {
      problems.push(`${current.rawIndex}:${currentText} gap ${gap.toFixed(3)}s before ${nextText}`);
    }

    const duration = current.endSec - current.startSec;
    if (Math.abs(gap) <= 0.03 && duration >= punctuationLeadingLongDurationThresholdSec) {
      problems.push(`${current.rawIndex}:${currentText} long leading duration ${duration.toFixed(3)}s after ${punctuation}`);
    }
  }
  return problems;
}

for (const chapter of book.chapters) {
  for (const key of ["text", "audio"]) {
    if (!chapter[key]) continue;
    const filePath = path.join(root, chapter[key]);
    if (!existsSync(filePath)) {
      missing.push(`${chapter.id}: ${key} -> ${chapter[key]}`);
      continue;
    }
    if (key === "audio") {
      const size = statSync(filePath).size;
      if (size > 50 * 1024 * 1024) {
        tooLarge.push(`${chapter.id}: ${(size / 1024 / 1024).toFixed(1)}MiB`);
      }
    }
  }

  if (!chapter.audio) continue;

  if (!chapter.sync) {
    syncProblems.push(`${chapter.id}: missing sync path`);
    continue;
  }

  const syncPath = path.join(root, chapter.sync);
  if (!existsSync(syncPath)) {
    syncProblems.push(`${chapter.id}: missing sync file -> ${chapter.sync}`);
    continue;
  }

  const sync = JSON.parse(readFileSync(syncPath, "utf8"));
  const hiddenTimeline = sync.hiddenTimeline || [];
  const timeline = sync.timeline || [];
  const isAligned = sync.source === "elevenlabs-forced-alignment";

  if (!Array.isArray(hiddenTimeline) || !hiddenTimeline.length) {
    syncProblems.push(`${chapter.id}: missing hiddenTimeline`);
  }

  if (!Array.isArray(timeline) || !timeline.length) {
    syncProblems.push(`${chapter.id}: missing visible raw timeline`);
  }

  if (!isAligned && hiddenTimeline.length && timeline.length) {
    const hiddenEnd = Math.max(...hiddenTimeline.map((entry) => entry.endSec || 0));
    const firstVisible = timeline[0].startSec || 0;
    if (firstVisible < hiddenEnd) {
      syncProblems.push(`${chapter.id}: visible timeline starts before hidden metadata ends`);
    }
  }

  if (!isAligned && timeline.some((entry) => typeof entry.rawStart !== "number" || typeof entry.rawEnd !== "number" || entry.rawEnd < entry.rawStart)) {
    syncProblems.push(`${chapter.id}: invalid raw timeline ranges`);
  }

  if (isAligned && timeline.some((entry) => typeof entry.rawIndex !== "number" || !Number.isFinite(entry.startSec))) {
    syncProblems.push(`${chapter.id}: invalid aligned character timeline`);
  }

  if (isAligned) {
  const rawPath = path.join(root, chapter.text);
  const rawText = existsSync(rawPath) ? readFileSync(rawPath, "utf8") : "";
  const punctuationProblems = punctuationLeadingTimingProblems(timeline, rawText);
    if (punctuationProblems.length) {
      syncProblems.push(`${chapter.id}: punctuation-leading character timing gaps -> ${punctuationProblems.slice(0, 8).join("; ")}`);
    }
  }

  for (const entry of timeline) {
    totalCues += 1;
    if (entry.virtual) virtualCues += 1;
    if (entry.acoustic) acousticCues += 1;
    if (entry.acousticSnapped) acousticSnappedCues += 1;
    if (entry.virtual && !entry.acoustic) fallbackVirtualCues += 1;
    const chars = isAligned ? 1 : Math.max(0, (entry.rawEnd || 0) - (entry.rawStart || 0));
    const duration = Math.max(0, (entry.endSec || 0) - (entry.startSec || 0));
    maxCueChars = Math.max(maxCueChars, chars);
    maxCueDuration = Math.max(maxCueDuration, duration);
    if (!isAligned && (chars > 180 || duration > 32)) {
      virtualWarnings.push(`${chapter.id}: long cue ${chars} chars / ${duration.toFixed(1)}s`);
    }
  }

  if (chapter.syncWarnings?.length) {
    syncWarnings.push(`${chapter.id}: ${chapter.syncWarnings.join("; ")}`);
  }
}

if (missing.length) {
  throw new Error(`Missing assets:\n${missing.join("\n")}`);
}

if (tooLarge.length) {
  throw new Error(`Audio files exceed GitHub's 50MiB warning threshold:\n${tooLarge.join("\n")}`);
}

if (syncProblems.length) {
  throw new Error(`Invalid sync data:\n${syncProblems.join("\n")}`);
}

console.log(JSON.stringify({
  chapters: book.chapters.length,
  playable: playable.length,
  firstPlayableId: book.firstPlayableId,
  audioOver50MiB: tooLarge.length,
  totalCues,
  virtualCues,
  acousticCues,
  acousticSnappedCues,
  fallbackVirtualCues,
  maxCueChars,
  maxCueDuration: Number(maxCueDuration.toFixed(3)),
  virtualWarnings: virtualWarnings.length,
  virtualWarningItems: virtualWarnings.slice(0, 20),
  syncWarnings: syncWarnings.length,
  syncWarningItems: syncWarnings
}, null, 2));
