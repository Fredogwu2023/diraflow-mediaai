import assert from "node:assert/strict";
import test from "node:test";
import {
  createSigningDistributionHandler,
  createSigningDeliveryRetryHandler,
} from "./signing-distribution.routes.js";

function createResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

function createRequest() {
  return {
    organizationId: "org-1",
    user: { id: "admin-1" },
    params: { envelopeId: "envelope-1" },
  };
}

test("distribution handler passes authenticated organisation context to service", async () => {
  const response = createResponse();
  const request = createRequest();
  let received;

  const handler = createSigningDistributionHandler({
    distribute: async (input) => {
      received = input;
      return {
        success: true,
        envelopeId: "envelope-1",
        envelopeStatus: "SIGNED",
        sentCount: 2,
        failedCount: 0,
        pendingCount: 0,
      };
    },
  });

  await handler(request, response);

  assert.deepEqual(received, {
    organizationId: "org-1",
    envelopeId: "envelope-1",
    distributedById: "admin-1",
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.success, true);
});

test("partial distribution returns HTTP 207 without hiding recipient failures", async () => {
  const response = createResponse();

  const handler = createSigningDistributionHandler({
    distribute: async () => ({
      success: false,
      envelopeStatus: "SIGNED",
      sentCount: 1,
      failedCount: 1,
      pendingCount: 0,
    }),
  });

  await handler(createRequest(), response);

  assert.equal(response.statusCode, 207);
  assert.equal(response.body.failedCount, 1);
  assert.equal(response.body.envelopeStatus, "SIGNED");
});

test("known service conflicts retain their HTTP status", async () => {
  const response = createResponse();
  const error = new Error("The agreement is not ready for distribution.");
  error.statusCode = 409;

  const handler = createSigningDistributionHandler({
    distribute: async () => {
      throw error;
    },
  });

  await handler(createRequest(), response);

  assert.equal(response.statusCode, 409);
  assert.equal(response.body.message, error.message);
});

test("unexpected service errors return a safe HTTP 500 response", async () => {
  const response = createResponse();
  const originalError = console.error;
  console.error = () => {};

  try {
    const handler = createSigningDistributionHandler({
      distribute: async () => {
        throw new Error("Sensitive internal database detail.");
      },
    });

    await handler(createRequest(), response);
  } finally {
    console.error = originalError;
  }

  assert.equal(response.statusCode, 500);
  assert.equal(
    response.body.message,
    "The completed agreement distribution could not be processed."
  );
  assert.doesNotMatch(response.body.message, /database detail/i);
});

test("retry handler passes organisation, envelope, delivery and admin context", async () => {
  const response = createResponse();
  const request = createRequest();
  request.params.deliveryId = "delivery-1";
  let received;

  const handler = createSigningDeliveryRetryHandler({
    retry: async (input) => {
      received = input;
      return {
        success: true,
        envelopeId: "envelope-1",
        recipientCount: 1,
        sentCount: 1,
        failedCount: 0,
        pendingCount: 0,
      };
    },
  });

  await handler(request, response);

  assert.deepEqual(received, {
    organizationId: "org-1",
    envelopeId: "envelope-1",
    deliveryId: "delivery-1",
    distributedById: "admin-1",
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.success, true);
});

test("retry handler preserves a known conflict response", async () => {
  const response = createResponse();
  const error = new Error("Only failed deliveries can be retried.");
  error.statusCode = 409;

  const handler = createSigningDeliveryRetryHandler({
    retry: async () => {
      throw error;
    },
  });

  await handler(createRequest(), response);

  assert.equal(response.statusCode, 409);
  assert.equal(response.body.message, error.message);
});

test("retry handler hides unexpected internal errors", async () => {
  const response = createResponse();
  const originalError = console.error;
  console.error = () => {};

  try {
    const handler = createSigningDeliveryRetryHandler({
      retry: async () => {
        throw new Error("Sensitive database detail.");
      },
    });

    await handler(createRequest(), response);
  } finally {
    console.error = originalError;
  }

  assert.equal(response.statusCode, 500);
  assert.equal(
    response.body.message,
    "The failed signing delivery could not be retried."
  );
  assert.doesNotMatch(response.body.message, /database detail/i);
});
