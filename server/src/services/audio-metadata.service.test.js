import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import ffmpegPath from "ffmpeg-static";
import { inspectAudioFile } from "./audio-metadata.service.js";

test("inspects actual duration and codec from a readable audio file", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "diraflow-audio-test-"));
  try {
    const filePath = path.join(directory, "voice.wav");
    const generated = spawnSync(
      ffmpegPath,
      [
        "-y",
        "-f", "lavfi",
        "-i", "sine=frequency=440:sample_rate=48000",
        "-t", "1",
        "-c:a", "pcm_s16le",
        filePath,
      ],
      { encoding: "utf8", windowsHide: true }
    );
    assert.equal(generated.status, 0, generated.stderr);

    const metadata = inspectAudioFile(filePath);
    assert.equal(metadata.durationInSeconds, 1);
    assert.equal(metadata.audioCodec, "pcm_s16le");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects a file with no readable audio stream", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "diraflow-audio-invalid-"));
  try {
    const filePath = path.join(directory, "not-audio.txt");
    await writeFile(filePath, "not an audio stream");
    assert.throws(
      () => inspectAudioFile(filePath),
      /no readable audio stream or duration/
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects a silent MP4 advertisement", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "diraflow-silent-video-"));
  try {
    const filePath = path.join(directory, "silent-ad.mp4");
    const generated = spawnSync(
      ffmpegPath,
      [
        "-y",
        "-f", "lavfi",
        "-i", "color=c=black:s=160x90:r=30",
        "-t", "1",
        "-an",
        "-c:v", "mpeg4",
        filePath,
      ],
      { encoding: "utf8", windowsHide: true }
    );
    assert.equal(generated.status, 0, generated.stderr);
    assert.throws(
      () => inspectAudioFile(filePath),
      /no readable audio stream or duration/
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
