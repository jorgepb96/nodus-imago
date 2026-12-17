// HTML and XHTML (web pages, the chapters of an EPUB) as clean Markdown:
// headings, paragraphs, lists, quotes, emphasis and line breaks. Scripts,
// styles, images and links are left out; the words stay. Nothing is executed
// or loaded: the markup is only read.
import { escapeBlockStart, escapeInline, normalizeText } from "./documentMarkdown";

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", shy: "", laquo: "«", raquo: "»",
  ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", mdash: "—", ndash: "–", hellip: "…", middot: "·",
  iexcl: "¡", iquest: "¿", copy: "©", deg: "°", ordm: "º", ordf: "ª", eacute: "é", aacute: "á",
  iacute: "í", oacute: "ó", uacute: "ú", ntilde: "ñ", Eacute: "É", Aacute: "Á", Iacute: "Í",
  Oacute: "Ó", Uacute: "Ú", Ntilde: "Ñ", uuml: "ü", ccedil: "ç", egrave: "è", agrave: "à",
  ecirc: "ê", ocirc: "ô", acirc: "â", icirc: "î", ucirc: "û", euml: "ë", iuml: "ï", ouml: "ö", auml: "ä", szlig: "ß",
};
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : match;
    }
    return NAMED[code] ?? match;
  });
}

const SKIP = new Set(["script", "style", "head", "title", "svg", "math", "nav", "noscript", "template", "iframe", "object"]);
const BLOCK = new Set([
  "p", "div", "section", "article", "aside", "header", "footer", "main", "figure", "figcaption",
  "li", "dd", "dt", "tr", "table", "pre", "address", "center", "body", "html", "hr", "caption",
]);
const HEADINGS: Record<string, number> = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 };

/** Markdown of an HTML document or fragment. */
export function htmlToMarkdown(html: string): string {
  const blocks: { text: string; item: boolean }[] = [];
  let text = "";
  let heading = 0;
  let quote = 0;
  const lists: ("ul" | "ol")[] = [];
  const counters: number[] = [];
  let item: string | null = null;
  let skip = 0;
  let pre = 0;
  /** The marker just opened, so a space after it moves before it. */
  let opened = "";
  const mark = (marker: string, closing: boolean) => {
    if (closing && opened === marker && text.endsWith(marker)) {
      // Emphasis around nothing.
      text = text.slice(0, -marker.length);
      opened = "";
    } else if (closing) {
      const trailing = /\s*$/.exec(text)![0];
      text = text.slice(0, text.length - trailing.length) + marker + trailing;
      opened = "";
    } else {
      text += marker;
      opened = marker;
    }
  };
  const flush = () => {
    const lines = text
      .split("\n")
      .map((line) => (pre ? line.replace(/\s+$/, "") : normalizeText(line)))
      .filter((line, i, all) => line || (i > 0 && i < all.length - 1));
    text = "";
    const body = lines.join(pre ? "\n" : "\\\n").replace(/(\\\n)+$/, "").trim();
    if (!body) {
      item = null;
      return;
    }
    let block = heading
      ? "#".repeat(Math.min(heading, 6)) + " " + body.replace(/\\\n/g, " ")
      : item !== null
        ? "  ".repeat(Math.max(0, lists.length - 1)) + item + " " + body
        : pre
          ? "```\n" + body + "\n```"
          : escapeBlockStart(body);
    if (quote) block = block.split("\n").map((line) => "> " + line).join("\n");
    blocks.push({ text: block, item: item !== null });
    item = null;
  };
  const pattern = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[^>]*>|<\?[\s\S]*?\?>|<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)|</g;
  for (const match of html.matchAll(pattern)) {
    const [, cdata, closing, rawName, , selfClosing, words] = match;
    if (words !== undefined || cdata !== undefined) {
      if (skip) continue;
      let value = decodeEntities(words ?? cdata ?? "");
      if (!pre) value = escapeInline(value.replace(/\s+/g, " "));
      if (opened && !pre && /^\s/.test(value) && text.endsWith(opened)) {
        text = text.slice(0, -opened.length) + " " + opened;
        value = value.trimStart();
      }
      if (value) opened = "";
      text += value;
      continue;
    }
    if (!rawName) continue;
    const name = rawName.toLowerCase().replace(/^.*:/, "");
    if (SKIP.has(name)) {
      if (selfClosing) continue;
      skip += closing ? -1 : 1;
      skip = Math.max(0, skip);
      continue;
    }
    if (skip) continue;
    if (name === "br") {
      text += "\n";
      continue;
    }
    if (name === "em" || name === "i" || name === "cite") {
      mark("*", !!closing);
      continue;
    }
    if (name === "strong" || name === "b") {
      mark("**", !!closing);
      continue;
    }
    if (name === "td" || name === "th") {
      if (closing) text += " · ";
      continue;
    }
    if (HEADINGS[name]) {
      flush();
      heading = closing ? 0 : HEADINGS[name];
      continue;
    }
    if (name === "blockquote") {
      flush();
      quote = Math.max(0, quote + (closing ? -1 : 1));
      continue;
    }
    if (name === "pre") {
      flush();
      pre = Math.max(0, pre + (closing ? -1 : 1));
      continue;
    }
    if (name === "ul" || name === "ol") {
      flush();
      if (closing) {
        lists.pop();
        counters.pop();
      } else {
        lists.push(name);
        counters.push(0);
      }
      continue;
    }
    if (name === "li") {
      flush();
      if (!closing) {
        const depth = lists.length - 1;
        if (depth >= 0 && lists[depth] === "ol") item = `${++counters[depth]}.`;
        else item = "-";
      }
      continue;
    }
    if (BLOCK.has(name)) flush();
  }
  flush();
  // List items stay together; other blocks are separated by a blank line.
  return tidy(blocks.map((b, i) => (i && !(b.item && blocks[i - 1].item) ? "\n\n" : i ? "\n" : "") + b.text).join(""));
}

/** Emphasis left empty or doubled by the markup, and spacing. */
function tidy(markdown: string): string {
  return (
    markdown
      .replace(/ {2,}/g, " ")
      .replace(/ +\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim() + "\n"
  );
}
