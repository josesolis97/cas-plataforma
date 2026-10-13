export interface UaBrand {
  brand: string;
  version: string;
}

/** Subset of navigator.userAgentData (with high-entropy values) sent by the frontend. */
export interface UaData {
  brands?: UaBrand[];
  mobile?: boolean;
  platform?: string;
  platformVersion?: string;
  model?: string;
  fullVersionList?: UaBrand[];
}

export type DeviceType = "mobile" | "tablet" | "desktop" | "unknown";

export interface ParsedUa {
  deviceType: DeviceType;
  os: string | null;
  osVersion: string | null;
  browser: string | null;
  browserVersion: string | null;
  model: string | null;
}

export interface ParseOptions {
  /** navigator.maxTouchPoints; lets us tell iPadOS (which sends a macOS UA) from a Mac. */
  maxTouchPoints?: number;
}

const WINDOWS_NT: Record<string, string> = { "10.0": "10", "6.3": "8.1", "6.2": "8", "6.1": "7", "6.0": "Vista", "5.1": "XP" };

const major = (v: string | undefined): string | null => (v ? (v.split(".")[0] ?? null) || null : null);
const dotted = (v: string): string => v.replace(/_/g, ".");
/** "14.0.0" -> "14", "14.5.0" -> "14.5" */
const trimZeros = (v: string): string => v.replace(/(\.0)+$/, "");

function parseBrowser(ua: string): { name: string; version: string | null } | null {
  const table: [RegExp, string][] = [
    [/\b(?:Edg|EdgA|EdgiOS|Edge)\/([\d.]+)/, "Edge"],
    [/\b(?:OPR|OPiOS|Opera)\/([\d.]+)/, "Opera"],
    [/\bSamsungBrowser\/([\d.]+)/, "Samsung Internet"],
    [/\b(?:Firefox|FxiOS)\/([\d.]+)/, "Firefox"],
    [/\b(?:Chrome|CriOS)\/([\d.]+)/, "Chrome"],
    [/\bVersion\/([\d.]+).*\bSafari\//, "Safari"],
  ];
  for (const [re, name] of table) {
    const m = re.exec(ua);
    if (m) return { name, version: major(m[1]) };
  }
  return null;
}

function parseOs(ua: string, touch: number): { name: string; version: string | null; tablet: boolean } | null {
  let m: RegExpExecArray | null;
  if ((m = /\bAndroid[ /]([\d.]+)/.exec(ua))) return { name: "Android", version: m[1] ?? null, tablet: false };
  if (/\b(?:iPhone|iPad|iPod)\b/.test(ua)) {
    const v = /\bOS ([\d_]+)/.exec(ua)?.[1];
    const ipad = /\biPad\b/.test(ua);
    return { name: ipad ? "iPadOS" : "iOS", version: v ? dotted(v) : null, tablet: ipad };
  }
  if ((m = /\bWindows NT ([\d.]+)/.exec(ua))) return { name: "Windows", version: WINDOWS_NT[m[1] ?? ""] ?? m[1] ?? null, tablet: false };
  if (/\bCrOS\b/.test(ua)) return { name: "ChromeOS", version: null, tablet: false };
  if ((m = /\bMac OS X ([\d_.]+)/.exec(ua))) {
    // iPadOS 13+ in "desktop mode" reports a Mac; real Macs have no touch screen
    if (touch > 1) return { name: "iPadOS", version: null, tablet: true };
    return { name: "macOS", version: dotted(m[1] ?? ""), tablet: false };
  }
  if (/\bLinux\b|\bX11\b/.test(ua)) return { name: "Linux", version: null, tablet: false };
  return null;
}

function parseModel(ua: string, os: string | null): string | null {
  if (os === "iOS") return /\biPod\b/.test(ua) ? "iPod" : "iPhone";
  if (os === "iPadOS") return "iPad";
  if (os !== "Android") return null;
  const m = /\bAndroid [\d.]+;\s*([^;)]+?)(?:\s+Build\/[^;)]*)?\s*[;)]/.exec(ua);
  const model = m?.[1]?.trim();
  // Chrome's reduced UA reports the placeholder "K"
  return model && model !== "K" ? model : null;
}

const GREASE = /not.{0,3}a.{0,3}brand/i;
const BRAND_NAMES: Record<string, string> = {
  "google chrome": "Chrome",
  "microsoft edge": "Edge",
  opera: "Opera",
  "opera gx": "Opera",
  "samsung internet": "Samsung Internet",
  brave: "Brave",
  vivaldi: "Vivaldi",
};
const OS_NAMES: Record<string, string> = { "chrome os": "ChromeOS", chromeos: "ChromeOS", macos: "macOS", ios: "iOS" };

function browserFromUaData(data: UaData): { name: string; version: string | null } | null {
  const list = (data.fullVersionList?.length ? data.fullVersionList : data.brands) ?? [];
  const real = list.filter((b) => b && typeof b.brand === "string" && !GREASE.test(b.brand));
  // "Chromium" is every Chromium browser; only trust a more specific brand
  const specific = real.find((b) => b.brand.toLowerCase() !== "chromium");
  if (!specific) return null;
  return { name: BRAND_NAMES[specific.brand.toLowerCase()] ?? specific.brand, version: major(specific.version) };
}

export function parseUserAgent(ua: string, uaData?: UaData | null, opts: ParseOptions = {}): ParsedUa {
  const fromUa = parseOs(ua, opts.maxTouchPoints ?? 0);
  let os = fromUa?.name ?? null;
  let osVersion = fromUa?.version ?? null;
  let browser = parseBrowser(ua);
  let model = parseModel(ua, os);
  let tablet = fromUa?.tablet ?? false;

  if (uaData) {
    const platform = uaData.platform?.trim();
    if (platform) {
      const name = OS_NAMES[platform.toLowerCase()] ?? platform;
      os = name === "iOS" && tablet ? "iPadOS" : name;
      const pv = uaData.platformVersion?.trim();
      if (pv) {
        if (os === "Windows") {
          const mj = Number(major(pv));
          // Windows 11 reports platformVersion 13+, Windows 10 reports 1-10; 0 means pre-10
          osVersion = mj >= 13 ? "11" : mj >= 1 ? "10" : osVersion;
        } else if (os !== "Linux") {
          osVersion = trimZeros(pv) || osVersion;
        }
      }
    }
    const specific = browserFromUaData(uaData);
    if (specific) browser = specific;
    const m = uaData.model?.trim();
    if (m) model = m;
  }

  let deviceType: DeviceType = "unknown";
  if (tablet) deviceType = "tablet";
  else if (os === "Android") deviceType = /\bMobile\b/.test(ua) || uaData?.mobile === true ? "mobile" : "tablet";
  else if (os === "iOS" || uaData?.mobile === true) deviceType = "mobile";
  else if (os) deviceType = "desktop";

  return {
    deviceType,
    os,
    osVersion,
    browser: browser?.name ?? null,
    browserVersion: browser?.version ?? null,
    model,
  };
}
