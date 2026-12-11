import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import {
  createReadStream,
  createWriteStream,
} from "node:fs";
import {
  mkdir,
  stat,
  unlink,
  readFile,
  writeFile,
  rename,
  open,
} from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

let client;

const SERVER_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../.."
);

function getStorageMode() {
  const mode = process.env.MEDIA_STORAGE_MODE?.trim().toLowerCase() || "s3";

  if (!["local", "s3"].includes(mode)) {
    throw new Error("MEDIA_STORAGE_MODE must be either local or s3.");
  }

  return mode;
}

function getLocalRoot() {
  return path.resolve(
    process.env.MEDIA_STORAGE_ROOT?.trim() ||
    path.join(SERVER_ROOT, "storage", "objects")
  );
}

function getStorageConfig() {
  const bucket = process.env.S3_BUCKET?.trim();
  const region = process.env.S3_REGION?.trim() || "us-east-1";
  const endpoint = process.env.S3_ENDPOINT?.trim() || undefined;
  const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY?.trim();

  if (!bucket) {
    throw new Error("S3 storage is not configured: S3_BUCKET is missing.");
  }

  if (Boolean(accessKeyId) !== Boolean(secretAccessKey)) {
    throw new Error(
      "S3 configuration is incomplete: configure both access and secret keys, or neither."
    );
  }

  return { bucket, region, endpoint, accessKeyId, secretAccessKey };
}

function getS3Client(config) {
  if (!client) {
    client = new S3Client({
      region: config.region,
      ...(config.endpoint ? { endpoint: config.endpoint } : {}),
      ...(config.accessKeyId && config.secretAccessKey
        ? {
            credentials: {
              accessKeyId: config.accessKeyId,
              secretAccessKey: config.secretAccessKey,
            },
          }
        : {}),
      forcePathStyle:
        (process.env.S3_FORCE_PATH_STYLE || "false").toLowerCase() === "true",
    });
  }

  return client;
}

function validateObjectKey(key) {
  if (
    typeof key !== "string" ||
    !key.trim() ||
    key.startsWith("/") ||
    key.includes("\\") ||
    key.split("/").some(
      (part) => !part || part === "." || part === ".."
    )
  ) {
    throw new Error("Invalid storage object key.");
  }

  return key;
}

function validateContentType(contentType) {
  if (
    typeof contentType !== "string" ||
    !/^[\w.+-]+\/[\w.+-]+$/.test(contentType)
  ) {
    throw new Error("A valid content type is required.");
  }
}

function localObjectPath(key) {
  validateObjectKey(key);

  const root = getLocalRoot();
  const destination = path.resolve(root, ...key.split("/"));

  if (
    destination !== root &&
    !destination.startsWith(`${root}${path.sep}`)
  ) {
    throw new Error("Storage key resolves outside the local storage root.");
  }

  return destination;
}

function localMetadataPath(key) {
  validateObjectKey(key);

  const root = path.join(getLocalRoot(), ".metadata");
  const destination = path.resolve(root, ...key.split("/")) + ".json";

  if (!destination.startsWith(`${root}${path.sep}`)) {
    throw new Error("Storage metadata path is invalid.");
  }

  return destination;
}

function localVersionDirectory(key) {
  validateObjectKey(key);
  const root = getLocalRoot();
  const versionRoot = path.join(
    path.dirname(root),
    `${path.basename(root)}.versions`
  );
  const keyHash = createHash("sha256").update(key).digest("hex");
  return path.join(versionRoot, keyHash);
}

function localVersionPath(key, versionId) {
  if (
    typeof versionId !== "string" ||
    !/^[0-9a-f-]{36}$/i.test(versionId)
  ) {
    throw new Error("Invalid local storage version identifier.");
  }

  return path.join(
    localVersionDirectory(key),
    `${versionId}.blob`
  );
}

async function readLocalMetadata(key) {
  try {
    return JSON.parse(await readFile(localMetadataPath(key), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function resolveLocalObject(key) {
  const metadata = await readLocalMetadata(key);

  if (metadata?.storageFormat === "deleted-v1") {
    throw Object.assign(new Error("Stored object has been deleted."), {
      code: "ENOENT",
    });
  }

  if (metadata?.storageFormat === "versioned-v1") {
    if (
      metadata.schemaVersion !== 1 ||
      !/^[0-9a-f]{64}$/i.test(metadata.checksumSha256 || "")
    ) {
      throw new Error("Local storage manifest is invalid.");
    }

    const source = localVersionPath(key, metadata.versionId);
    const fileInfo = await stat(source);

    if (fileInfo.size !== Number(metadata.sizeBytes)) {
      throw new Error("Versioned object size does not match its manifest.");
    }

    return { source, metadata, fileInfo };
  }

  if (metadata?.storageFormat) {
    throw new Error("Local storage manifest format is unsupported.");
  }

  const source = localObjectPath(key);
  const fileInfo = await stat(source);
  return { source, metadata, fileInfo };
}

async function uploadLocalStream({
  key,
  body,
  sizeBytes,
  contentType,
  metadata,
}) {
  const metadataDestination = localMetadataPath(key);
  const uploadId = randomUUID();
  const versionId = randomUUID();
  const versionDestination = localVersionPath(key, versionId);
  const temporaryObject = `${versionDestination}.${uploadId}.tmp`;
  const temporaryMetadata = `${metadataDestination}.${uploadId}.tmp`;

  await mkdir(path.dirname(versionDestination), { recursive: true });
  await mkdir(path.dirname(metadataDestination), { recursive: true });

  try {
    const objectHandle = await open(temporaryObject, "wx");
    const checksum = createHash("sha256");

    try {
      for await (const chunk of body) {
        const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        checksum.update(data);

        let offset = 0;
        while (offset < data.length) {
          const { bytesWritten } = await objectHandle.write(
            data,
            offset,
            data.length - offset,
            null
          );

          if (bytesWritten === 0) {
            throw new Error("Local upload stopped before all bytes were written.");
          }

          offset += bytesWritten;
        }
      }

      await objectHandle.sync();
    } finally {
      await objectHandle.close();
    }

    const fileInfo = await stat(temporaryObject);
    if (fileInfo.size !== sizeBytes) {
      throw new Error("Local upload size does not match the source file.");
    }

    const checksumSha256 = checksum.digest("hex");
    const manifest = {
      schemaVersion: 1,
      storageFormat: "versioned-v1",
      versionId,
      sizeBytes: fileInfo.size,
      contentType,
      checksumSha256,
      metadata: metadata || {},
    };

    const metadataHandle = await open(temporaryMetadata, "wx");
    try {
      await metadataHandle.writeFile(JSON.stringify(manifest), "utf8");
      await metadataHandle.sync();
    } finally {
      await metadataHandle.close();
    }

    await rename(temporaryObject, versionDestination);

    // This manifest replacement is the upload commit point.
    await rename(temporaryMetadata, metadataDestination);

    return { key, sizeBytes: fileInfo.size, contentType };
  } catch (error) {
    await unlink(temporaryObject).catch(() => {});
    await unlink(temporaryMetadata).catch(() => {});
    throw error;
  }
}
export async function createUploadUrl({
  key,
  contentType,
  expiresInSeconds = 300,
}) {
  validateObjectKey(key);
  validateContentType(contentType);

  if (getStorageMode() !== "s3") {
    throw new Error("Presigned upload URLs are available only in S3 mode.");
  }

  if (
    !Number.isInteger(expiresInSeconds) ||
    expiresInSeconds < 30 ||
    expiresInSeconds > 900
  ) {
    throw new Error("Upload URL expiry must be between 30 and 900 seconds.");
  }

  const config = getStorageConfig();
  const command = new PutObjectCommand({
    Bucket: config.bucket,
    Key: key,
    ContentType: contentType,
  });

  return getSignedUrl(getS3Client(config), command, {
    expiresIn: expiresInSeconds,
  });
}

export async function createDownloadUrl({
  key,
  expiresInSeconds = 300,
}) {
  validateObjectKey(key);

  if (getStorageMode() !== "s3") {
    throw new Error("Presigned download URLs are available only in S3 mode.");
  }

  if (
    !Number.isInteger(expiresInSeconds) ||
    expiresInSeconds < 30 ||
    expiresInSeconds > 900
  ) {
    throw new Error("Download URL expiry must be between 30 and 900 seconds.");
  }

  const config = getStorageConfig();
  const command = new GetObjectCommand({
    Bucket: config.bucket,
    Key: key,
  });

  return getSignedUrl(getS3Client(config), command, {
    expiresIn: expiresInSeconds,
  });
}

export async function uploadStoredFile({
  key,
  filePath,
  contentType,
  metadata,
  partSize = 16 * 1024 * 1024,
  queueSize = 4,
}) {
  validateObjectKey(key);
  validateContentType(contentType);

  if (
    !Number.isInteger(partSize) ||
    partSize < 5 * 1024 * 1024
  ) {
    throw new Error("Multipart part size must be at least 5 MB.");
  }

  if (!Number.isInteger(queueSize) || queueSize < 1 || queueSize > 8) {
    throw new Error("Multipart queue size must be between 1 and 8.");
  }

  const fileInfo = await stat(filePath);

  if (!fileInfo.isFile() || fileInfo.size <= 0) {
    throw new Error("The upload source must be a non-empty regular file.");
  }

  if (getStorageMode() === "local") {
    return uploadLocalStream({
      key,
      body: createReadStream(filePath),
      sizeBytes: fileInfo.size,
      contentType,
      metadata,
    });
  }

  const config = getStorageConfig();

  const upload = new Upload({
    client: getS3Client(config),
    params: {
      Bucket: config.bucket,
      Key: key,
      Body: createReadStream(filePath),
      ContentLength: fileInfo.size,
      ContentType: contentType,
      ...(metadata ? { Metadata: metadata } : {}),
    },
    partSize,
    queueSize,
    leavePartsOnError: false,
  });

  try {
    await upload.done();
  } catch (error) {
    throw new Error(`S3 streaming upload failed: ${error.message}`, {
      cause: error,
    });
  }

  return {
    key,
    sizeBytes: fileInfo.size,
    contentType,
  };
}

export async function uploadStoredBuffer({
  key,
  buffer,
  contentType,
  metadata,
}) {
  validateObjectKey(key);
  validateContentType(contentType);

  if (!Buffer.isBuffer(buffer) || buffer.length <= 0) {
    throw new Error("A non-empty upload buffer is required.");
  }

  if (getStorageMode() === "local") {
    return uploadLocalStream({
      key,
      body: Readable.from(buffer),
      sizeBytes: buffer.length,
      contentType,
      metadata,
    });
  }

  const config = getStorageConfig();

  await getS3Client(config).send(
    new PutObjectCommand({
      Bucket: config.bucket,
      Key: key,
      Body: buffer,
      ContentLength: buffer.length,
      ContentType: contentType,
      ...(metadata ? { Metadata: metadata } : {}),
    })
  );

  return {
    key,
    sizeBytes: buffer.length,
    contentType,
  };
}

export async function downloadStoredObjectToFile({
  key,
  filePath,
  overwrite = false,
}) {
  validateObjectKey(key);

  if (typeof filePath !== "string" || !filePath.trim()) {
    throw new Error("A destination file path is required.");
  }

  const destination = path.resolve(filePath);
  await mkdir(path.dirname(destination), { recursive: true });

  let body;
  let expectedSize;
  let expectedChecksum;
  let contentType;

  if (getStorageMode() === "local") {
    const resolved = await resolveLocalObject(key);
    const { source, metadata, fileInfo } = resolved;

    body = createReadStream(source);
    expectedSize = metadata?.sizeBytes ?? fileInfo.size;
    expectedChecksum =
      metadata?.storageFormat === "versioned-v1"
        ? metadata.checksumSha256
        : undefined;
    contentType = metadata?.contentType ?? null;
  } else {
    const config = getStorageConfig();
    const result = await getS3Client(config).send(
      new GetObjectCommand({
        Bucket: config.bucket,
        Key: key,
      })
    );

    if (!result.Body) {
      throw new Error("S3 returned an empty object body.");
    }

    body = result.Body;
    expectedSize = result.ContentLength;
    contentType = result.ContentType || null;
  }

  let checksum;
  let checksumTransform;

  if (expectedChecksum) {
    checksum = createHash("sha256");
    checksumTransform = new Transform({
      transform(chunk, encoding, callback) {
        checksum.update(chunk);
        callback(null, chunk);
      },
    });
  }

  let destinationCreated = false;
  const output = createWriteStream(destination, {
    flags: overwrite ? "w" : "wx",
  });

  output.once("open", () => {
    destinationCreated = true;
  });

  try {
    if (checksumTransform) {
      await pipeline(body, checksumTransform, output);
    } else {
      await pipeline(body, output);
    }
  } catch (error) {
    if (destinationCreated) {
      await unlink(destination).catch(() => {});
    }

    throw new Error(`Storage download failed: ${error.message}`, {
      cause: error,
    });
  }

  const fileInfo = await stat(destination);

  if (
    expectedSize !== undefined &&
    fileInfo.size !== Number(expectedSize)
  ) {
    await unlink(destination).catch(() => {});
    throw new Error("Downloaded file size does not match storage metadata.");
  }

  if (expectedChecksum && checksum.digest("hex") !== expectedChecksum) {
    await unlink(destination).catch(() => {});
    throw new Error("Downloaded file checksum does not match storage metadata.");
  }

  return {
    key,
    filePath: destination,
    sizeBytes: fileInfo.size,
    contentType,
  };
}
export async function deleteStoredObject({ key }) {
  validateObjectKey(key);

  if (getStorageMode() === "local") {
    const metadataDestination = localMetadataPath(key);
    const temporaryMetadata = `${metadataDestination}.${randomUUID()}.tmp`;

    await mkdir(path.dirname(metadataDestination), { recursive: true });

    try {
      const tombstone = {
        schemaVersion: 1,
        storageFormat: "deleted-v1",
        deletedAt: new Date().toISOString(),
      };

      const metadataHandle = await open(temporaryMetadata, "wx");

      try {
        await metadataHandle.writeFile(JSON.stringify(tombstone), "utf8");
        await metadataHandle.sync();
      } finally {
        await metadataHandle.close();
      }

      // The tombstone rename is the deletion commit point.
      await rename(temporaryMetadata, metadataDestination);
    } catch (error) {
      await unlink(temporaryMetadata).catch(() => {});
      throw error;
    }

    // Keep immutable version files for readers and deferred cleanup.
    await unlink(localObjectPath(key)).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });

    return;
  }

  const config = getStorageConfig();

  await getS3Client(config).send(
    new DeleteObjectCommand({
      Bucket: config.bucket,
      Key: key,
    })
  );
}

export async function verifyStoredObject({
  key,
  expectedSize,
  expectedContentType,
  expectedChecksum,
}) {
  if (expectedChecksum && !/^[0-9a-f]{64}$/i.test(expectedChecksum)) {
    throw new Error("Expected SHA-256 checksum is invalid.");
  }
  validateObjectKey(key);
  validateContentType(expectedContentType);

  if (getStorageMode() === "local") {
    const resolved = await resolveLocalObject(key);
    const { source, metadata, fileInfo } = resolved;
    const actualContentType = metadata?.contentType;

    if (
      fileInfo.size !== Number(expectedSize) ||
      actualContentType !== expectedContentType
    ) {
      throw new Error(
        "Stored object size or content type does not match its metadata."
      );
    }

    if (metadata?.storageFormat === "versioned-v1") {
      const checksum = createHash("sha256");
      const input = createReadStream(source);

      for await (const chunk of input) {
        checksum.update(chunk);
      }

      const actualChecksum = checksum.digest("hex");

      if (actualChecksum !== metadata.checksumSha256) {
        throw new Error(
          "Stored object checksum does not match its manifest."
        );
      }

      if (expectedChecksum && actualChecksum !== expectedChecksum) {
        throw new Error(
          "Stored object checksum does not match the expected checksum."
        );
      }
    }

    return {
      sizeBytes: fileInfo.size,
      contentType: actualContentType,
    };
  }

  const config = getStorageConfig();

  const result = await getS3Client(config).send(
    new HeadObjectCommand({
      Bucket: config.bucket,
      Key: key,
    })
  );

  if (
    result.ContentLength !== Number(expectedSize) ||
    result.ContentType !== expectedContentType
  ) {
    throw new Error(
      "Uploaded object size or content type does not match its metadata."
    );
  }

  if (expectedChecksum && result.Metadata?.sha256 !== expectedChecksum) {
    throw new Error(
      "Uploaded object checksum does not match the expected checksum."
    );
  }

  return {
    sizeBytes: result.ContentLength,
    contentType: result.ContentType,
  };
}
