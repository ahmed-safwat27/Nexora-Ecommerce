import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { reportServerError } from "../lib/observability";

describe("server observability", () => {
  it("does not serialize sensitive error messages or stacks", () => {
    const original = console.error;
    const logger = mock.fn();
    console.error = logger;
    try {
      const error = Object.assign(
        new Error("postgresql://secret:password@example.test/nexora"),
        { code: "P1001" },
      );
      reportServerError("commerce.failed", { orderId: "safe-id" }, error);
      assert.equal(logger.mock.calls.length, 1);
      assert.deepEqual(logger.mock.calls[0].arguments, [
        "commerce.failed",
        { orderId: "safe-id", errorName: "Error", errorCode: "P1001" },
      ]);
    } finally {
      console.error = original;
    }
  });
});
