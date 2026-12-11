import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const originalMode = process.env.MEDIA_STORAGE_MODE;
const originalRoot = process.env.MEDIA_STORAGE_ROOT;
const testRoot = await mkdtemp(path.join(os.tmpdir(), "diraflow-storage-test-"));

process.env.MEDIA_STORAGE_MODE = "local";
process.env.MEDIA_STORAGE_ROOT = testRoot;

async function versionPathFor(key) {
  const manifestPath =
    path.join(testRoot, ".metadata", ...key.split("/")) + ".json";
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const keyHash = createHash("sha256").update(key).digest("hex");
  const versionRoot = path.join(
    path.dirname(testRoot),
    `${path.basename(testRoot)}.versions`
  );

  return path.join(
    versionRoot,
    keyHash,
    `${manifest.versionId}.blob`
  );
}

const {
  uploadStoredBuffer,
  uploadStoredFile,
  downloadStoredObjectToFile,
  verifyStoredObject,
  deleteStoredObject,
} = await import("./storage.service.js");

test("local storage public API", async (t) => {
  const key = "storage-tests/baseline.bin";
  const original = Buffer.from("first complete upload");
  const replacement = Buffer.from("second complete replacement");

  try {
    await t.test("uploads and verifies a buffer", async () => {
      const result = await uploadStoredBuffer({
        key,
        buffer: original,
        contentType: "application/octet-stream",
        metadata: { source: "isolated-test" },
      });

      assert.equal(result.sizeBytes, original.length);

      const verified = await verifyStoredObject({
        key,
        expectedSize: original.length,
        expectedContentType: "application/octet-stream",
      });

      assert.equal(verified.sizeBytes, original.length);
      assert.equal(verified.contentType, "application/octet-stream");
    });

    await t.test("replaces an existing object completely", async () => {
      await uploadStoredBuffer({
        key,
        buffer: replacement,
        contentType: "application/octet-stream",
      });

      const destination = path.join(testRoot, "download", "replacement.bin");

      const result = await downloadStoredObjectToFile({
        key,
        filePath: destination,
      });

      assert.equal(result.sizeBytes, replacement.length);
      assert.deepEqual(await readFile(destination), replacement);
    });

    await t.test("uploads a file and downloads identical bytes", async () => {
      const source = path.join(testRoot, "source", "file.bin");
      const destination = path.join(testRoot, "download", "file.bin");
      const contents = Buffer.from("file upload public API test");

      await mkdir(path.dirname(source), { recursive: true });
      await writeFile(source, contents);

      await uploadStoredFile({
        key: "storage-tests/file.bin",
        filePath: source,
        contentType: "application/octet-stream",
      });

      const result = await downloadStoredObjectToFile({
        key: "storage-tests/file.bin",
        filePath: destination,
      });

      assert.equal(result.sizeBytes, contents.length);
      assert.deepEqual(await readFile(destination), contents);
    });

    await t.test("detects same-size corruption during verification", async () => {
      const key = "storage-tests/verify-corruption.bin";
      const original = Buffer.from("original bytes");

      await uploadStoredBuffer({
        key,
        buffer: original,
        contentType: "application/octet-stream",
      });

      await writeFile(
        await versionPathFor(key),
        Buffer.from("tampered bytes")
      );

      await assert.rejects(
        verifyStoredObject({
          key,
          expectedSize: original.length,
          expectedContentType: "application/octet-stream",
        })
      );
    });

    await t.test("detects same-size corruption during download", async () => {
      const key = "storage-tests/download-corruption.bin";
      const original = Buffer.from("original bytes");

      await uploadStoredBuffer({
        key,
        buffer: original,
        contentType: "application/octet-stream",
      });

      await writeFile(
        await versionPathFor(key),
        Buffer.from("tampered bytes")
      );

      await assert.rejects(
        downloadStoredObjectToFile({
          key,
          filePath: path.join(testRoot, "download", "corrupt.bin"),
        })
      );
    });
    await t.test("rejects invalid object keys", async () => {
      await assert.rejects(
        uploadStoredBuffer({
          key: "../outside.bin",
          buffer: Buffer.from("invalid"),
          contentType: "application/octet-stream",
        }),
        /Invalid storage object key/
      );
    });

    await t.test("deletes an object through the public API", async () => {
      await deleteStoredObject({ key });
      await assert.rejects(
        verifyStoredObject({
          key,
          expectedSize: replacement.length,
          expectedContentType: "application/octet-stream",
        })
      );
    });
  } finally {
    await rm(testRoot, { recursive: true, force: true });
    await rm(
      path.join(path.dirname(testRoot), `${path.basename(testRoot)}.versions`),
      { recursive: true, force: true }
    );

    if (originalMode === undefined) {
      delete process.env.MEDIA_STORAGE_MODE;
    } else {
      process.env.MEDIA_STORAGE_MODE = originalMode;
    }

    if (originalRoot === undefined) {
      delete process.env.MEDIA_STORAGE_ROOT;
    } else {
      process.env.MEDIA_STORAGE_ROOT = originalRoot;
    }
  }
});

