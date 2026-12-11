import "dotenv/config";
import { lstat, readdir, unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(SCRIPT_DIR, "../..");
const STORAGE_ROOT = path.resolve(
  process.env.MEDIA_STORAGE_ROOT?.trim() ||
  path.join(SERVER_ROOT, "storage", "objects")
);
const METADATA_ROOT = path.join(STORAGE_ROOT, ".metadata");
const MIN_AGE_MS = 24 * 60 * 60 * 1000;
const CUTOFF = Date.now() - MIN_AGE_MS;

const args = new Set(process.argv.slice(2));
const allowedArgs = new Set(["--apply", "--confirm-stopped"]);

for (const arg of args) {
  if (!allowedArgs.has(arg)) {
    throw new Error(`Unknown argument: ${arg}`);
  }
}

const apply = args.has("--apply");

if (process.env.MEDIA_STORAGE_MODE?.trim().toLowerCase() !== "local") {
  throw new Error("Refusing to run: MEDIA_STORAGE_MODE must be local.");
}

if (apply && !args.has("--confirm-stopped")) {
  throw new Error(
    "Deletion requires both --apply and --confirm-stopped."
  );
}

if (STORAGE_ROOT === path.parse(STORAGE_ROOT).root) {
  throw new Error("Refusing to scan a filesystem root.");
}

const TEMP_PATTERN =
  /\.[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/i;

const candidates = [];

async function scanDirectory(directory, excludeMetadata = false) {
  let entries;

  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }

  for (const entry of entries) {
    if (excludeMetadata && entry.name === ".metadata") continue;

    const fullPath = path.join(directory, entry.name);

    if (entry.isSymbolicLink()) continue;

    if (entry.isDirectory()) {
      await scanDirectory(fullPath);
      continue;
    }

    if (!entry.isFile() || !TEMP_PATTERN.test(entry.name)) continue;

    const info = await lstat(fullPath);

    if (!info.isFile() || info.isSymbolicLink()) continue;
    if (info.mtimeMs > CUTOFF) continue;

    candidates.push({
      path: fullPath,
      size: info.size,
      modified: info.mtime,
    });
  }
}

async function validateRoot(directory) {
  try {
    const info = await lstat(directory);

    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error(`Refusing to scan unsafe directory: ${directory}`);
    }

    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

if (!(await validateRoot(STORAGE_ROOT))) {
  throw new Error(`Storage root does not exist: ${STORAGE_ROOT}`);
}

console.log(`Storage root: ${STORAGE_ROOT}`);
console.log("Age threshold: 24 hours");
console.log(apply ? "Mode: APPLY" : "Mode: DRY RUN");

await scanDirectory(STORAGE_ROOT, true);

if (await validateRoot(METADATA_ROOT)) {
  await scanDirectory(METADATA_ROOT);
}

let totalBytes = 0;

for (const item of candidates) {
  totalBytes += item.size;
  console.log(
    `${apply ? "DELETE" : "WOULD DELETE"} | ${item.size} bytes | ${item.modified.toISOString()} | ${item.path}`
  );
}

if (apply) {
  for (const item of candidates) {
    const current = await lstat(item.path);

    if (
      !current.isFile() ||
      current.isSymbolicLink() ||
      current.mtimeMs > CUTOFF
    ) {
      throw new Error(`Candidate changed; refusing deletion: ${item.path}`);
    }

    await unlink(item.path);
  }
}

console.log(`Candidates: ${candidates.length}`);
console.log(`Total size: ${totalBytes} bytes`);
console.log(apply ? "Cleanup completed." : "Dry run completed. Nothing deleted.");

