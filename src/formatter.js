(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.ReadingSyncFormatter = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function formatQuote(text) {
    const cleaned = String(text == null ? "" : text).replace(/\r\n/g, "\n").trim();
    if (!cleaned) return "";
    return cleaned
      .split("\n")
      .map((line) => (line.trim() === "" ? ">" : `> ${line}`))
      .join("\n");
  }

  function formatLocatorPrefix(locator) {
    const cleaned = String(locator == null ? "" : locator).trim();
    return cleaned ? `${cleaned} — ` : "";
  }

  function sanitizeWikiLinkText(raw) {
    return String(raw == null ? "" : raw)
      .replace(/\r\n?/g, " ")
      .replace(/\n/g, " ")
      .replace(/\[\[/g, "")
      .replace(/\]\]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function formatEntryBlocks(entry, options = {}) {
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
    const text = String((entry && entry.text) || "").replace(/\r\n/g, "\n").trim();
    const note = String((entry && entry.note) || "").replace(/\r\n/g, "\n").trim();
    const rawLocator = String((entry && entry.locator) || "").trim();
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
   */
  function normalizeBlockTextForCompare(raw) {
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
   */
  function normalizeHeadingText(raw) {
    if (raw == null) return "";
    return String(raw)
      .replace(/\r\n/g, "\n")
      .split("\n")[0]
      .replace(/^#{1,6}\s+/, "")
      .trim()
      .toLowerCase();
  }

  return {
    formatQuote,
    formatLocatorPrefix,
    formatEntryBlocks,
    normalizeBlockTextForCompare,
    normalizeHeadingText
  };
});
