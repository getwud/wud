import { describe, expect, it } from "vitest";
import { getErrorMessage } from "@/utils/error";

describe("getErrorMessage", () => {
  it("returns message for Error instances", () => {
    expect(getErrorMessage(new Error("boom"))).toBe("boom");
  });

  it("returns message for plain objects with string message property", () => {
    expect(getErrorMessage({ message: "server error" })).toBe("server error");
  });

  it("falls back to String(error) for primitives and other values", () => {
    expect(getErrorMessage("raw string")).toBe("raw string");
    expect(getErrorMessage(42)).toBe("42");
    expect(getErrorMessage({ message: 123 })).toBe("[object Object]");
    expect(getErrorMessage(null)).toBe("null");
  });
});
