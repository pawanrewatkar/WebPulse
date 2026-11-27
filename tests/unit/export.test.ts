import { describe, expect, it } from "vitest";
import { pageDisplayName, planFolders, safeName } from "../../core/export/screenshots";
import { pixelScale } from "../../core/devices";
import type { PageCapture } from "../../core/types";

const cap = (url: string, device: "desktop" | "mobile", title: string | null): PageCapture => ({
  id: Math.random(),
  runId: 1,
  url,
  urlKey: url,
  device,
  status: "captured",
  httpStatus: 200,
  finalUrl: url,
  error: null,
  title,
  screenshotPath: "x.png",
  thumbPath: null,
  domPath: null,
  dataPath: null,
  screenshotWidth: device === "desktop" ? 2880 : 780,
  screenshotHeight: 3000,
  contentHash: null,
  loadMs: 1,
  attempts: 1,
  capturedAt: "2026-11-26T15:12:00Z",
});

describe("export naming", () => {
  it("makes Windows-safe names", () => {
    expect(safeName('Our Homes: "Best" <Charleston>/SC?*')).toBe("Our Homes Best Charleston SC");
    expect(safeName("trailing dots...")).toBe("trailing dots");
  });
  it("derives readable page names from titles and URLs", () => {
    expect(pageDisplayName("Revival Street Properties | Charleston SC", "https://x.com/")).toBe("Home – Revival Street Properties");
    expect(pageDisplayName("Our Homes in Charleston SC | Revival Street", "https://x.com/our-homes")).toBe("Our Homes in Charleston SC");
    expect(pageDisplayName(null, "https://x.com/experience-chs")).toBe("Experience Chs");
  });
  it("plans one numbered folder per URL, home first, unique names, devices grouped", () => {
    const plan = planFolders([
      cap("https://x.com/our-story", "desktop", "Our Story | Site"),
      cap("https://x.com/", "mobile", "Site"),
      cap("https://x.com/", "desktop", "Site"),
      cap("https://x.com/a", "desktop", "Same | Site"),
      cap("https://x.com/b", "desktop", "Same | Site"),
    ]);
    expect(plan.map((p) => p.folder)).toEqual(["01 Home – Site", "02 Same", "03 Same", "04 Our Story"]);
    expect(plan[0].captures.map((c) => c.device)).toEqual(["desktop", "mobile"]);
  });
});

describe("pixelScale", () => {
  it("detects 2× captures and keeps old 1× captures at 1", () => {
    expect(pixelScale(2880, "desktop")).toBe(2);
    expect(pixelScale(780, "mobile")).toBe(2);
    expect(pixelScale(1440, "desktop")).toBe(1);
    expect(pixelScale(null, "desktop")).toBe(1);
  });
});
