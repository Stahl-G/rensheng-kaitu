import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { expect, test, vi } from "vitest";
import { HometownEditor } from "../src/client/HometownEditor.js";
import { LocaleContext } from "../src/client/i18n.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("English hometown search shows canonical city names and saves the chosen match", async () => {
  const city = {
    name: "Springfield",
    ascii: "Springfield",
    zh: ["斯普林菲尔德"],
    country: "US",
    lat: 39.8,
    lng: -89.6,
    population: 114000,
  };
  const save = vi.fn(async () => {});
  const search = vi.fn(async () => [
    { ...city, geonameid: 1, admin1: "Illinois" },
    { ...city, geonameid: 2, admin1: "Missouri" },
  ]);
  let app!: ReturnType<typeof create>;
  await act(async () => {
    app = create(
      createElement(
        LocaleContext.Provider,
        { value: "en" },
        createElement(HometownEditor, { initial: "Springfield", search, save }),
      ),
    );
  });
  try {
    await act(async () => app.root.findByType("form").props.onSubmit({ preventDefault() {} }));
    const matches = app.root.findAllByType("button").filter((item) => item.props.type === "button");
    expect(matches.map((item) => item.children.join(""))).toEqual([
      "Springfield · Illinois · US",
      "Springfield · Missouri · US",
    ]);
    await act(async () => matches[1]?.props.onClick());
    expect(save).toHaveBeenCalledWith("Springfield", 2);
  } finally {
    await act(async () => app.unmount());
  }
});
