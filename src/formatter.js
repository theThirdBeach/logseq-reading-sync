// @ts-check

/**
 * @param {unknown} text
 * @returns {string}
 */
export function formatQuote(text) {
    const cleaned = String(text == null ? "" : text).replace(/\r\n/g, "\n").trim();
    if (!cleaned) return "";
    return cleaned
      .split("\n")
      .map((line) => (line.trim() === "" ? ">" : `> ${line}`))
      .join("\n");
  }

/**
 * @param {unknown} locator
 * @returns {string}
 */
export function formatLocatorPrefix(locator) {
    const cleaned = String(locator == null ? "" : locator).trim();
    return cleaned ? `${cleaned} — ` : "";
  }

  function sanitizeWikiLinkText(raw) {
    return sanitizeImportedText(
      String(raw == null ? "" : raw)
        .replace(/\r\n?/g, " ")
        .replace(/\n/g, " ")
        .replace(/\[\[/g, "")
        .replace(/\]\]/g, "")
        .replace(/\s+/g, " ")
        .trim()
    );
  }

const UNSAFE_SCHEME_RE = /^(?:javascript|data|vbscript):/i;
const SAFE_HTTP_URL_RE = /^https?:\/\//i;
const CONTROL_AND_WS_RE = /[\s\u0000-\u0020\u007f]+/g;
const REF_LINK_DEF_RE = /^([ \t]*\[[^\]]+\]:[ \t]*)(<[^>\r\n]+>|[^\s]+)/gm;
const AUTOLINK_RE = /<([^<>\r\n]+)>/g;
const QUERY_DIRECTIVE_RE = /#\+((?:BEGIN|END)_QUERY)\b/gi;

/**
 * Decodes numeric HTML entities (e.g. &#58;, &#x3a;) for scheme inspection.
 *
 * @param {string} value
 * @returns {string}
 */
function decodeNumericEntities(value) {
  return value.replace(/&#(x?[0-9a-f]+);?/gi, (_, code) => {
    const num = code[0] === "x" || code[0] === "X"
      ? Number.parseInt(code.slice(1), 16)
      : Number.parseInt(code, 10);
    if (!Number.isFinite(num) || num < 0 || num > 0x10ffff) return "";
    try {
      return String.fromCodePoint(num);
    } catch (_) {
      return "";
    }
  });
}

/**
 * @param {string} rawTarget
 * @returns {string}
 */
function normalizeTargetForSchemeCheck(rawTarget) {
  let decoded = decodeNumericEntities(rawTarget).replace(CONTROL_AND_WS_RE, "");
  if (decoded.startsWith("<") && decoded.endsWith(">")) {
    decoded = decoded.slice(1, -1).replace(CONTROL_AND_WS_RE, "");
  }
  return decoded;
}

/**
 * @param {string} text
 * @returns {string}
 */
function neutralizeDelimiters(text) {
  return text
    .replace(/\{(?=\{)/g, "{\u200b")
    .replace(/\}(?=\})/g, "}\u200b")
    .replace(/\((?=\()/g, "(\u200b")
    .replace(/\)(?=\))/g, ")\u200b")
    .replace(QUERY_DIRECTIVE_RE, "#\u200b+$1");
}

/**
 * Neutralizes standalone unsafe autolinks (<javascript:...>) and markdown
 * reference-link definitions ([ref]: javascript:...) in linear time.
 *
 * @param {string} text
 * @returns {string}
 */
function neutralizeStandaloneLinks(text) {
  let out = text.replace(REF_LINK_DEF_RE, (full, prefix, rawTarget) => {
    if (UNSAFE_SCHEME_RE.test(normalizeTargetForSchemeCheck(rawTarget))) {
      return `${prefix}#blocked-unsafe-link`;
    }
    return full;
  });
  out = out.replace(AUTOLINK_RE, (full, inner) => {
    if (UNSAFE_SCHEME_RE.test(normalizeTargetForSchemeCheck(inner))) {
      return "#blocked-unsafe-link";
    }
    return full;
  });
  return out;
}

/**
 * Strips executable link targets (javascript:, data:, vbscript:) from markdown links
 * and neutralizes Logseq macros/block-refs outside safe http(s) link targets,
 * in linear time without backtracking risk.
 *
 * @param {string} text
 * @returns {string}
 */
function neutralizeUnsafeMarkdownLinksAndDelimiters(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const openBracket = text.indexOf("[", i);
    if (openBracket === -1) {
      out += neutralizeDelimiters(text.slice(i));
      break;
    }
    const closeBracket = text.indexOf("](", openBracket + 1);
    if (closeBracket === -1) {
      out += neutralizeDelimiters(text.slice(i));
      break;
    }
    const labelStart = text.lastIndexOf("[", closeBracket);
    if (labelStart > openBracket) {
      out += neutralizeDelimiters(text.slice(i, labelStart));
      i = labelStart;
      continue;
    }
    const label = text.slice(openBracket + 1, closeBracket);
    const targetStart = closeBracket + 2;
    let depth = 1;
    let j = targetStart;
    while (j < text.length && depth > 0) {
      const ch = text.charCodeAt(j);
      if (ch === 40) depth += 1;
      else if (ch === 41) depth -= 1;
      j += 1;
    }
    if (depth !== 0) {
      out += neutralizeDelimiters(text.slice(i, targetStart));
      i = targetStart;
      continue;
    }
    const rawTarget = text.slice(targetStart, j - 1);
    const normalizedTarget = normalizeTargetForSchemeCheck(rawTarget);
    const safeLabel = neutralizeDelimiters(label);
    out += neutralizeDelimiters(text.slice(i, openBracket));
    if (UNSAFE_SCHEME_RE.test(normalizedTarget)) {
      out += `[${safeLabel}](#blocked-unsafe-link)`;
    } else if (
      SAFE_HTTP_URL_RE.test(normalizedTarget) &&
      !/\{\{|\}\}|\(\(|\)\)/.test(rawTarget)
    ) {
      out += `[${safeLabel}](${rawTarget})`;
    } else {
      out += `[${safeLabel}](${neutralizeDelimiters(rawTarget)})`;
    }
    i = j;
  }
  return out;
}

/**
 * Neutralizes Logseq macros/embeds ({{...}}), block references ((...)), and
 * unsafe markdown link schemes (javascript:, data:, vbscript:) in imported
 * text while keeping normal reading prose, single braces, single parentheses,
 * [[wikilinks]], and http(s) links intact.
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function sanitizeImportedText(raw) {
  if (raw == null) return "";
  const str = String(raw);
  if (!str) return "";
  return neutralizeUnsafeMarkdownLinksAndDelimiters(neutralizeStandaloneLinks(str));
}

/**
 * @param {Partial<import("./types.js").Entry> | null | undefined} entry
 * @param {import("./types.js").FormatEntryOptions} [options]
 * @returns {import("./types.js").FormattedEntryBlocks}
 */
export function formatEntryBlocks(entry, options = {}) {
    const layout =
      options.entryLayout === "quote-first" || options.entryLayout === "flat"
        ? options.entryLayout
        : "note-first";
    const quoteStyle = options.quoteStyle === "quote-tag" ? "quote-tag" : "blockquote";
    const suppressLocator = Boolean(options.suppressLocator);
    const hasLocationProp = options.hasLocationProp !== false;
    const includeSourceLink = Boolean(options.includeSourceLink);
    const safeSourceTitle = sanitizeWikiLinkText(options.sourceTitle || "");

    const type = String((entry && entry.entryType) || "HIGHLIGHT").toUpperCase();
    const text = sanitizeImportedText(String((entry && entry.text) || "").replace(/\r\n/g, "\n").trim());
    const note = sanitizeImportedText(String((entry && entry.note) || "").replace(/\r\n/g, "\n").trim());
    const rawLocator = sanitizeImportedText(String((entry && entry.locator) || "").trim());
    const effectiveLocator = suppressLocator ? "" : rawLocator;
    const locatorPrefix = formatLocatorPrefix(effectiveLocator);

    function quoteBody(t, allowSourceLink) {
      const cleaned = String(t == null ? "" : t).replace(/\r\n/g, "\n").trim();
      if (!cleaned) return "";
      if (quoteStyle === "quote-tag") {
        return cleaned;
      }
      const q = formatQuote(cleaned);
      if (allowSourceLink && includeSourceLink && safeSourceTitle) {
        return `${q}\n\n— [[${safeSourceTitle}]]`;
      }
      return q;
    }

    function formatStandaloneQuote(t) {
      const cleaned = String(t == null ? "" : t).replace(/\r\n/g, "\n").trim();
      if (quoteStyle === "quote-tag") {
        if (!cleaned) return "";
        if (!hasLocationProp && !suppressLocator && rawLocator) {
          return `${cleaned}\n— ${rawLocator}`;
        }
        return cleaned;
      }
      const q = formatQuote(cleaned);
      const sourceLink =
        includeSourceLink && safeSourceTitle ? `[[${safeSourceTitle}]]` : "";
      if (!q) {
        if (effectiveLocator && sourceLink) return `${effectiveLocator} (${sourceLink})`;
        return effectiveLocator || (sourceLink ? `— ${sourceLink}` : "");
      }
      if (effectiveLocator && sourceLink) {
        return `${q}\n\n— ${effectiveLocator} (${sourceLink})`;
      }
      if (effectiveLocator) {
        return `${q}\n\n— ${effectiveLocator}`;
      }
      if (sourceLink) {
        return `${q}\n\n— ${sourceLink}`;
      }
      return q;
    }

    if (type === "BOOKMARK" && !note) {
      return {
        parentText: `${locatorPrefix}Bookmark${text ? " — " + text : ""}`.trim(),
        childText: null,
        parentIsQuote: false,
        childIsQuote: false,
        locator: rawLocator
      };
    }

    if (layout === "quote-first") {
      if (text) {
        return {
          parentText: formatStandaloneQuote(text),
          childText: note || null,
          parentIsQuote: true,
          childIsQuote: false,
          locator: rawLocator
        };
      }
      return {
        parentText: `${locatorPrefix}${note}`.trim(),
        childText: null,
        parentIsQuote: false,
        childIsQuote: false,
        locator: rawLocator
      };
    }

    if (layout === "flat") {
      if (note && text) {
        return {
          parentText: `${locatorPrefix}${note}\n${quoteBody(text, false)}`.trim(),
          childText: null,
          parentIsQuote: false,
          childIsQuote: false,
          locator: rawLocator
        };
      }
      if (note) {
        return {
          parentText: `${locatorPrefix}${note}`.trim(),
          childText: null,
          parentIsQuote: false,
          childIsQuote: false,
          locator: rawLocator
        };
      }
      return {
        parentText: formatStandaloneQuote(text),
        childText: null,
        parentIsQuote: true,
        childIsQuote: false,
        locator: rawLocator
      };
    }

    // Default: "note-first"
    if (note) {
      return {
        parentText: `${locatorPrefix}${note}`.trim(),
        childText: text ? quoteBody(text, true) : null,
        parentIsQuote: false,
        childIsQuote: Boolean(text),
        locator: rawLocator
      };
    }
    return {
      parentText: formatStandaloneQuote(text),
      childText: null,
      parentIsQuote: true,
      childIsQuote: false,
      locator: rawLocator
    };
  }

  const STRIPPED_COMPARE_PROP_RE =
    /^(?:reading-sync-[a-z0-9-]+|id|collapsed|heading|logseq\.order-list-type)::\s*/i;

/**
 * Normalizes block text for safe local-edit comparison by removing inline
 * plugin tracking property lines (reading-sync-*:: ...) and Logseq system
 * inline properties (id::, collapsed::, heading::, logseq.order-list-type::),
 * and trimming per-line trailing whitespace and CRLF.
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeBlockTextForCompare(raw) {
    if (raw == null) return "";
    return String(raw)
      .replace(/\r\n/g, "\n")
      .split("\n")
      .filter((line) => !STRIPPED_COMPARE_PROP_RE.test(line))
      .map((line) => line.trimEnd())
      .join("\n")
      .trim();
  }

/**
 * Strips leading Markdown heading markers (e.g. "## Reference Jots" -> "Reference Jots")
 * for matching configurable section headings reliably.
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeHeadingText(raw) {
    if (raw == null) return "";
    return String(raw)
      .replace(/\r\n/g, "\n")
      .split("\n")[0]
      .replace(/^#{1,6}\s+/, "")
      .trim()
      .toLowerCase();
  }

export default {
  formatQuote,
  formatLocatorPrefix,
  sanitizeImportedText,
  formatEntryBlocks,
  normalizeBlockTextForCompare,
  normalizeHeadingText
};
