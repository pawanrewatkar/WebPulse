/**
 * Plain-language wording for detected changes, shared by the web UI and the PDF report.
 * Pure functions with no Node.js imports (safe to use in browser components).
 */
import type { ChangeCategory, ChangeType, Severity } from "../types";

interface ChangeLike {
  category: ChangeCategory;
  changeType: ChangeType;
  description: string;
}

/** Plain title in "compared with baseline" wording, e.g. "Image not matched with baseline". */
export function friendlyTitle(c: ChangeLike): string {
  const t = c.changeType;
  const d = c.description;
  const colour = /^(Background|Text) colour changed/.exec(d);
  if (colour) return `${colour[1]} colour not matched with baseline`;
  const was = (what: string) => `${what} from baseline not found in latest check`;
  const extra = (what: string) => `Extra ${what} appears in latest check (not in baseline)`;
  switch (c.category) {
    case "page":
      if (t === "removed") return was("Page");
      if (t === "added") return /linked from the site returns/.test(d) ? "New link in latest check leads to an error page" : extra("page");
      if (t === "potentially_broken") return /could not be loaded/.test(d) ? "Page could not be loaded in latest check" : "Page shows an error in latest check";
      return "Page status not matched with baseline";
    case "visual":
      return "Page appearance not matched with baseline";
    case "content": {
      const m = /^(Text|Spacing) changed in (.+?):/.exec(d);
      if (t === "modified" && m) return m[1] === "Spacing" ? `Spacing differs from baseline in ${m[2]}` : `Content seems different from baseline in ${m[2]}`;
      return t === "added" ? extra("text") : t === "removed" ? was("Text") : "Content seems different from baseline";
    }
    case "heading":
      return t === "added" ? extra("heading") : t === "removed" ? was("Heading") : "Heading text not matched with baseline";
    case "cta":
      return t === "added" ? extra("button") : t === "removed" ? was("Button") : "Button link not matched with baseline";
    case "image":
      if (t === "potentially_broken") return "Image is broken in latest check";
      if (/size on the page/i.test(d)) return "Image size not matched with baseline";
      if (/file resolution/i.test(d)) return "Same picture as baseline, different file resolution (looks the same)";
      if (/alt text/i.test(d)) return "Hidden image description (alt text) not matched with baseline – the picture is the same";
      return t === "added" ? extra("image") : t === "removed" ? was("Image") : "Image not matched with baseline";
    case "link":
      if (t === "potentially_broken") return "Link leads to an error page in latest check";
      return t === "added" ? extra("link") : t === "removed" ? was("Link") : "Link text not matched with baseline";
    case "metadata":
      if (/title/i.test(d)) return "Page title (Google / browser tab) not matched with baseline";
      if (/description/i.test(d)) return "Google description not matched with baseline";
      if (/noindex/i.test(d)) return "Page hidden from Google in latest check";
      if (/redirect/i.test(d)) return "Page now redirects elsewhere (not in baseline)";
      return "Search/sharing information not matched with baseline";
    case "section":
      if (/^UI section /.test(d)) {
        const m = /^UI section (.+?) (stretched vertically|squeezed vertically|looks different|text changed|image changed|alignment looks different|spacing differs)/.exec(d);
        if (m) {
          const who = m[1] === "header" ? "Header" : `Section ${m[1]}`;
          return /vertically/.test(m[2]) ? `${who} appears ${m[2]} compared with baseline` : m[2] === "looks different" ? `${who} looks different from baseline` : `${who}: ${m[2]} from baseline`;
        }
      }
      return t === "added" ? extra("section") : t === "removed" ? was("Section") : "Section not matched with baseline";
    case "structure":
      return "Page code structure not matched with baseline (technical)";
    case "form":
      return t === "added" ? extra("form") : t === "removed" ? was("Form") : "Form fields not matched with baseline";
    case "responsive":
      return t === "potentially_broken" ? "Page does not fit the screen in latest check" : "Screen-fit problem from baseline is fixed";
    default:
      return d;
  }
}

/** One-line advice on what to do about the change. */
export function whatToDo(c: ChangeLike): string {
  if (c.category === "page" && /could not be loaded/.test(c.description))
    return "Open the page in your browser. If it loads, the site was probably slow or busy – click Retry or run the comparison again.";
  if (c.changeType === "potentially_broken") return "This looks broken for visitors. Check it and ask the website team to fix it.";
  if (c.category === "page" && c.changeType === "removed") return "Check whether the page was removed on purpose. If not, it needs to be restored or redirected.";
  if (c.category === "structure") return "Usually only relevant for developers. Ignore it unless other changes on this page look wrong.";
  if (c.category === "image" && /alt text/i.test(c.description))
    return "Visitors see no difference: only the hidden text used by Google and screen readers changed. Check that the new text describes the picture; otherwise you can ignore it.";
  if (c.changeType === "removed") return "Check whether this was removed on purpose.";
  if (c.changeType === "added") return "Check that this new content is correct and intended.";
  return "Compare before and now. If the change was intended, click Confirm; otherwise report it.";
}

export const SEVERITY_MEANING: Record<Severity, string> = {
  critical: "Critical – a page is broken or gone",
  high: "High – visitors will very likely notice",
  medium: "Medium – worth checking",
  low: "Low – minor detail",
};

/** Colour used to outline the change: green for new things, red otherwise. */
export function highlightColor(c: { changeType: ChangeType }): string {
  return c.changeType === "added" ? "#16a34a" : "#dc2626";
}
