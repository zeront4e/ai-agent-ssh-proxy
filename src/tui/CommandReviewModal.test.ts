import { describe, expect, it } from "bun:test";
import { wrapCommandText } from "./CommandReviewModal.tsx";

describe("wrapCommandText", () => {
  it("keeps short lines and preserves empty lines", () => {
    expect(wrapCommandText("apt update\n\napt upgrade -y", 20)).toEqual([
      "apt update",
      "",
      "apt upgrade -y",
    ]);
  });

  it("hard-wraps long lines at the display width", () => {
    expect(wrapCommandText("0123456789abcdef", 8)).toEqual([
      "01234567",
      "89abcdef",
    ]);
  });

  it("expands tabs so indentation stays aligned", () => {
    expect(wrapCommandText("\techo hi", 20)).toEqual(["    echo hi"]);
  });

  it("round-trips the command when wrapped lines are joined", () => {
    const command = "find /srv/log -name '*.log' -exec gzip {} +";
    expect(wrapCommandText(command, 10).join("")).toBe(command);
  });
});
