import type { Device } from "./types";

/** Device emulation profiles (kept free of Playwright imports so the web app can use them). */
/**
 * Screenshots may be captured at 2× resolution. Element positions are always recorded in CSS pixels,
 * so this returns the factor between a screenshot of `pixelWidth` and the device viewport (1 or 2).
 */
export function pixelScale(pixelWidth: number | null | undefined, device: Device): number {
  const css = DEVICE_PROFILES[device]?.viewport.width;
  if (!pixelWidth || !css) return 1;
  return Math.max(1, Math.round((pixelWidth / css) * 100) / 100);
}

export const DEVICE_PROFILES: Record<Device, { viewport: { width: number; height: number }; isMobile: boolean; hasTouch: boolean; userAgent?: string; label: string }> = {
  desktop: { viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, label: "Desktop 1440×900" },
  mobile: {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    label: "Mobile 390×844",
  },
};
