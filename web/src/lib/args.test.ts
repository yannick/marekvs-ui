import { describe, expect, it } from "vitest";
import { splitArgs } from "./args";

describe("splitArgs", () => {
  it("splits like a shell", () => {
    expect(splitArgs("SET  key   value")).toEqual(["SET", "key", "value"]);
    expect(splitArgs('SET k "hello world"')).toEqual(["SET", "k", "hello world"]);
    expect(splitArgs("SET k 'it''s'")).toEqual(["SET", "k", "its"]);
    expect(splitArgs('SET k "a\\"b\\n"')).toEqual(["SET", "k", 'a"b\n']);
    expect(splitArgs('SET k ""')).toEqual(["SET", "k", ""]);
    expect(splitArgs("   ")).toEqual([]);
  });
});
