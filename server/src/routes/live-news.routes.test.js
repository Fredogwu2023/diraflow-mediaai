import test from "node:test";
import assert from "node:assert/strict";
import { createNewsStoryStatusPermission, createNewsEditionDecisionPermission } from "./live-news.routes.js";

function invokePermission(status) {
  const requestedPermissions = [];
  let nextCalled = false;

  const middleware = createNewsStoryStatusPermission((permission) => {
    requestedPermissions.push(permission);
    return (_req, _res, next) => next();
  });

  middleware(
    { body: { status } },
    {},
    () => { nextCalled = true; }
  );

  return { requestedPermissions, nextCalled };
}

test("approving a Live News story requires content.approve", () => {
  const result = invokePermission("APPROVED");
  assert.deepEqual(result.requestedPermissions, ["content.approve"]);
  assert.equal(result.nextCalled, true);
});

test("creator submission requires content.create", () => {
  const result = invokePermission("NEEDS_REVIEW");
  assert.deepEqual(result.requestedPermissions, ["content.create"]);
  assert.equal(result.nextCalled, true);
});

test("reviewer transitions require content.review", () => {
  for (const status of ["VERIFYING", "VERIFIED", "REJECTED", "PENDING"]) {
    const result = invokePermission(status);
    assert.deepEqual(result.requestedPermissions, ["content.review"]);
    assert.equal(result.nextCalled, true);
  }
});
function invokeEditionDecisionPermission(decision) {
  const requestedPermissions = [];
  let nextCalled = false;

  const middleware = createNewsEditionDecisionPermission(decision, (permission) => {
    requestedPermissions.push(permission);
    return (_req, _res, next) => next();
  });

  middleware({}, {}, () => { nextCalled = true; });
  return { requestedPermissions, nextCalled };
}

test("edition approval requires content.approve", () => {
  const result = invokeEditionDecisionPermission("APPROVED");
  assert.deepEqual(result.requestedPermissions, ["content.approve"]);
  assert.equal(result.nextCalled, true);
});

test("edition rejection requires content.approve", () => {
  const result = invokeEditionDecisionPermission("REJECTED");
  assert.deepEqual(result.requestedPermissions, ["content.approve"]);
  assert.equal(result.nextCalled, true);
});

test("invalid edition decisions cannot select a permission", () => {
  assert.throws(
    () => createNewsEditionDecisionPermission("PENDING", () => () => {}),
    /Invalid news edition decision/
  );
});


