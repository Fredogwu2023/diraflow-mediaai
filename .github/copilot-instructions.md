# DiraFlow MediaAI workspace instructions

## Repository layout
- The frontend is a Vite/React 19 app at the repository root (`src/`; entry point `src/main.jsx`). It currently contains most UI behavior in `src/App.jsx`.
- The backend is an Express 5 API under `server/src/`. Route modules live in `server/src/routes`, reusable logic in `server/src/services`, middleware in `server/src/middleware`, and polling jobs in `server/src/workers`.
- Prisma schema and migrations live in `server/prisma/`; the generated Prisma client is in `server/generated/prisma/`.
- Run frontend commands from the repository root and server commands from `server/`.

## Commands
- Frontend: `npm run dev`, `npm run build`, and `npm run lint`.
- Backend: `npm run dev`, `npm start`, and `npm run documents:worker` from `server/`.
- Run server tests with `npm test` from `server/`. For one test file, use `npm test -- src/services/<name>.test.js`.
- Do not edit `node_modules/`, generated output, `dist/`, storage backups, or model/virtual-environment directories.

## Backend conventions
- Use native ES modules and Node built-ins with `node:` imports. Follow the semicolon and quote style used by the nearest file.
- Express routes should keep authentication/permission checks explicit. Tenant-scoped endpoints must validate organization and workspace context and use the permission middleware.
- Use `server/src/lib/prisma.js` for database access. Update `server/prisma/schema.prisma` and add a migration for data-model changes; do not hand-edit `server/generated/prisma/`.
- Preserve `success`, status-code, and public DTO conventions used by neighboring route modules. Never return internal secrets or raw storage credentials.
- Use `server/src/services/storage.service.js` for local/S3 object operations and never construct storage keys or inspect object paths directly in routes/workers.
- Keep `BigInt` values, especially media sizes, from being passed as JSON directly; convert public values to strings.

## Document extraction
- Supported script/document formats are `.docx`, `.pdf`, and `.txt`, with a 50 MB extraction limit.
- The reusable implementation is `server/src/services/document-extraction.service.js`. Changes to format validation, limits, normalization, or error codes must stay consistent with `server/src/routes/script-upload.routes.js` and `server/src/workers/document-processing.worker.js`.
- Preserve stable error codes such as `UNSUPPORTED_DOCUMENT_FORMAT`, `DOCUMENT_EXCEEDS_EXTRACTION_LIMIT`, `INVALID_PDF_DOCUMENT`, `INVALID_DOCX_DOCUMENT`, `INVALID_TEXT_DOCUMENT`, `NO_SELECTABLE_PDF_TEXT`, and `NO_READABLE_DOCUMENT_TEXT`.
- PDF range extraction is batched through `openPdfDocument()` and must not exceed 50 pages per batch. Always close an opened PDF document in a `finally` block.
- Normalize CRLF/CR to LF, remove NUL characters, trim extracted text, and reject text with no readable content.
- Document worker changes must preserve lease ownership, heartbeat behavior, retry status, cleanup, and library lineage (`ORIGINAL` to `EXTRACTED`).

## Testing and validation
- Backend unit tests use `node:test` and `node:assert/strict`, normally beside the implementation as `*.test.js`. Mock Prisma transactions and external services with small test doubles.
- Add or update focused tests for behavior changes. Tests should cover lease ownership/staleness, document format/limit failures, and state transitions where affected.
- Run the smallest relevant test first, then `npm run build` and `npm run lint` for frontend changes. Run `npm test` from `server/` after backend behavior changes.
