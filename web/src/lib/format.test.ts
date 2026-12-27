import { describe, expect, it } from "vitest";
import { byUnit, bytes, duration, num, seconds, text } from "./format";

describe("format", () => {
  it("bytes", () => {
    expect(bytes(0)).toBe("0 B");
    expect(bytes(1023)).toBe("1023 B");
    expect(bytes(1536)).toBe("1.5 KiB");
    expect(bytes(5 * 1024 ** 3)).toBe("5.0 GiB");
    expect(bytes(null)).toBe("—");
    expect(bytes(NaN)).toBe("—");
  });
  it("numbers stay short", () => {
    expect(num(999)).toBe("999");
    expect(num(12345)).toBe("12.3k");
    expect(num(2_500_000)).toBe("2.5M");
    expect(num(3.14159)).toBe("3.14");
  });
  it("durations", () => {
    expect(seconds(0.0000123)).toBe("12 µs");
    expect(seconds(0.0234)).toBe("23.4 ms");
    expect(duration(90061)).toBe("1d 1h");
    expect(duration(61)).toBe("1m 1s");
  });
  it("units from the server", () => {
    expect(byUnit("bytes_per_s", 2048)).toBe("2.0 KiB/s");
    expect(byUnit("ops", 1200)).toBe("1,200/s");
    expect(byUnit("ratio", 0.5)).toBe("50.0%");
  });
  it("binary keys are escaped, text is not", () => {
    expect(text(new TextEncoder().encode("user:1"))).toBe("user:1");
    expect(text(new Uint8Array([0x61, 0xff, 0x00]))).toBe("a\\xff\\x00");
  });
});
