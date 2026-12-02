import { expect, test } from "vitest";
import { directionTimelineText } from "../src/client/direction-i18n.js";

test("localizes generated direction history without translating the author's words", () => {
  expect(directionTimelineText({ kind: "direction", text: "建立方向" }, "en")).toBe("Created direction");
  expect(directionTimelineText({ kind: "direction_note", text: "建立方向" }, "en")).toBe("建立方向");
  expect(directionTimelineText({ kind: "exploration_experiment", text: "尝试结果：建立方向" }, "en")).toBe(
    "Experiment result: 建立方向",
  );
});
