import { spawnSync } from "node:child_process";
import ffmpegPath from "ffmpeg-static";

export function inspectAudioFile(filePath) {
  if (!ffmpegPath) {
    throw new Error("FFmpeg is unavailable for recorded audio inspection.");
  }

  const result = spawnSync(
    ffmpegPath,
    ["-hide_banner", "-i", filePath],
    {
      encoding: "utf8",
      windowsHide: true,
      timeout: 30000,
      maxBuffer: 1024 * 1024,
    }
  );
  if (result.error) throw result.error;
  if (result.signal) {
    throw new Error(`FFmpeg audio inspection timed out (${result.signal}).`);
  }

  const output = `${result.stderr || ""}\n${result.stdout || ""}`;
  const durationMatch =
    /\bDuration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/i.exec(output);
  const audioStreamMatch =
    /\bStream #\d+:\d+(?:\[[^\]]+\])?(?:\([^)]*\))?:\s*Audio:\s*([^,\s]+)/i.exec(output);
  if (!durationMatch || !audioStreamMatch) {
    throw new Error("The file has no readable audio stream or duration.");
  }

  const durationInSeconds =
    Number(durationMatch[1]) * 3600 +
    Number(durationMatch[2]) * 60 +
    Number(durationMatch[3]);
  if (!Number.isFinite(durationInSeconds) || durationInSeconds <= 0) {
    throw new Error("The audio file has an invalid duration.");
  }

  return {
    durationInSeconds,
    audioCodec: audioStreamMatch[1],
  };
}
