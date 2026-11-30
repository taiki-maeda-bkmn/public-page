(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) module.exports = factory;
  else root.RatesReviewRenderer = factory;
})(typeof window === "undefined" ? globalThis : window, function (document, math, language, headingOffset) {
  "use strict";
  headingOffset = headingOffset === undefined ? 2 : headingOffset;

  function t(key) {
    if (key === "link.newTabSuffix") return language() === "en" ? "(opens in a new tab)" : "（新しいタブで開きます）";
    return language() === "en" ? "Equation" : "数式";
  }

  function createNode(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clean(value, fallback) {
    if (typeof value !== "string") return fallback || "";
    var result = value.replace(/\s+/g, " ").trim();
    return result || fallback || "";
  }

  function cleanMultiline(value) {
    if (typeof value !== "string") return "";
    return value.replace(/\r\n?/g, "\n").replace(/\u0000/g, "").trim();
  }

  function validArxivId(value) {
    var id = clean(value);
    return /^(?:\d{4}\.\d{4,5}(?:v\d+)?|[a-z][a-z0-9.-]*\/\d{7}(?:v\d+)?)$/i.test(id) ? id : "";
  }

  function idFromArxivUrl(value) {
    try {
      var url = new URL(value);
      if (
        url.protocol !== "https:" ||
        url.hostname !== "arxiv.org" ||
        url.port ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      ) return "";
      var match = url.pathname.match(/^\/(?:abs|pdf)\/(.+?)(?:\.pdf)?$/i);
      return match ? validArxivId(decodeURIComponent(match[1])) : "";
    } catch (_error) {
      return "";
    }
  }

  function canonicalArxivUrl(id, kind) {
    var safeId = validArxivId(id);
    if (!safeId) return "";
    var encodedId = safeId.split("/").map(encodeURIComponent).join("/");
    return "https://arxiv.org/" + (kind === "pdf" ? "pdf" : "abs") + "/" + encodedId + (kind === "pdf" ? ".pdf" : "");
  }

  function safeArxivLink(value) {
    try {
      var url = new URL(value);
      var id = idFromArxivUrl(url.href);
      if (!id) return "";
      var kind = /^\/pdf\//i.test(url.pathname) ? "pdf" : "abs";
      return canonicalArxivUrl(id, kind);
    } catch (_error) {
      return "";
    }
  }

  function stripRawHtml(value) {
    return String(value || "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<\/?[A-Za-z][^>]*>/g, "");
  }

  function sourceLink(url, label) {
    var safe = safeArxivLink(url);
    if (!safe) return null;
    var link = createNode("a", "source-arxiv-link", label);
    link.href = safe;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.setAttribute("aria-label", label + " " + t("link.newTabSuffix"));
    return link;
  }

  function appendInline(parent, value) {
    // Parse delimited TeX before stripping prose markup so x<y<z survives.
    // Consume escaped punctuation as literal text, never as new Markdown.
    // TeX spans and fenced code keep their original backslashes.
    // All output is constructed from text nodes and allowlisted MathML nodes.
    var text = String(value || "");
    var pattern = /\*\*((?:\\.|[^*\\])+)\*\*|\[((?:\\.|[^\]\\])+)\]\(([^)\s]+)\)|(?<![\\$])\$([^$\n]+)\$(?!\$)|(https:\/\/arxiv\.org\/(?:abs|pdf)\/[A-Za-z0-9.\/-]+(?:\.pdf)?)|\\([!-/:-@\[-\x60{-~])/gi;
    var cursor = 0;
    var match;

    while ((match = pattern.exec(text)) !== null) {
      if (match.index > cursor) parent.appendChild(document.createTextNode(stripRawHtml(text.slice(cursor, match.index))));
      if (match[1] !== undefined) {
        var strong = createNode("strong", "");
        appendInline(strong, match[1]);
        parent.appendChild(strong);
      } else if (match[2] !== undefined) {
        var label = stripRawHtml(match[2]).replace(/\\([!-/:-@\[-\x60{-~])/g, "$1");
        var markdownLink = sourceLink(match[3], label);
        parent.appendChild(markdownLink || document.createTextNode(label));
      } else if (match[4] !== undefined) {
        var inlineMath = math && math.render(match[4], false, document);
        parent.appendChild(inlineMath || createNode("code", "source-tex-fallback", match[4]));
      } else if (match[5] !== undefined) {
        var bareLink = sourceLink(match[5], match[5]);
        parent.appendChild(bareLink || document.createTextNode(match[5]));
      } else {
        parent.appendChild(document.createTextNode(match[6]));
      }
      cursor = pattern.lastIndex;
    }
    if (cursor < text.length) parent.appendChild(document.createTextNode(stripRawHtml(text.slice(cursor))));
  }

  function appendSourcePre(parent, value, equation) {
    if (equation) {
      var displayMath = math && math.render(value, true, document);
      if (displayMath) {
        parent.appendChild(displayMath);
        return;
      }
    }
    var pre = createNode("pre", equation ? "source-pre source-equation" : "source-pre");
    if (equation) pre.setAttribute("aria-label", t("equation"));
    pre.appendChild(createNode("code", "", value));
    parent.appendChild(pre);
  }

  function sourceTableCells(line) {
    if (!/^\|.*\|$/.test(line.trim())) return null;
    var cells = line.trim().slice(1, -1).split(/(?<!\\)\|/).map(function (cell) { return cell.trim().replace(/\\\|/g, "|"); });
    return cells.length >= 2 && cells.length <= 12 ? cells : null;
  }

  function sourceTableHeader(lines, position) {
    var cells = sourceTableCells(lines[position] || "");
    var separator = sourceTableCells(lines[position + 1] || "");
    return cells && separator && cells.length === separator.length && separator.every(function (cell) { return /^:?-{3,}:?$/.test(cell); }) ? cells : null;
  }

  function renderMarkdownLite(value) {
    var fragment = document.createDocumentFragment();
    var lines = cleanMultiline(value).split("\n");
    var index = 0;
    var tableLabel = language() === "en" ? "Assessment" : "判定結果";

    while (index < lines.length) {
      var raw = lines[index];
      var trimmed = raw.trim();
      if (!trimmed) {
        index += 1;
        continue;
      }

      var headers = sourceTableHeader(lines, index);
      if (headers) {
        var wrapper = createNode("div", "source-table-scroll");
        wrapper.tabIndex = 0;
        wrapper.setAttribute("role", "region");
        wrapper.setAttribute("aria-label", tableLabel);
        var table = createNode("table", "source-table");
        table.appendChild(createNode("caption", "source-table-caption", tableLabel));
        var thead = document.createElement("thead");
        var headerRow = document.createElement("tr");
        headers.forEach(function (label) {
          var th = document.createElement("th");
          th.scope = "col";
          appendInline(th, label);
          headerRow.appendChild(th);
        });
        thead.appendChild(headerRow);
        table.appendChild(thead);
        var tbody = document.createElement("tbody");
        index += 2;
        var rowCount = 0;
        while (index < lines.length && rowCount < 100) {
          var cells = sourceTableCells(lines[index]);
          if (!cells || cells.length !== headers.length) break;
          var row = document.createElement("tr");
          cells.forEach(function (value) {
            var td = document.createElement("td");
            if (/^[\d,. ()+?\/]+$/.test(value)) td.className = "source-table-number";
            appendInline(td, value);
            row.appendChild(td);
          });
          tbody.appendChild(row);
          index += 1;
          rowCount += 1;
        }
        table.appendChild(tbody);
        wrapper.appendChild(table);
        fragment.appendChild(wrapper);
        continue;
      }

      var fence = trimmed.match(/^\x60{3}([A-Za-z0-9_-]*)\s*$/);
      if (fence) {
        var code = [];
        index += 1;
        while (index < lines.length && !/^\x60{3}\s*$/.test(lines[index].trim())) {
          code.push(lines[index]);
          index += 1;
        }
        if (index < lines.length) index += 1;
        appendSourcePre(fragment, code.join("\n"), /^(?:math|latex|equation)$/i.test(fence[1]));
        continue;
      }

      if (trimmed === "$$" || trimmed === "\\[") {
        var closing = trimmed === "$$" ? "$$" : "\\]";
        var equationLines = [];
        index += 1;
        while (index < lines.length && lines[index].trim() !== closing) {
          equationLines.push(lines[index]);
          index += 1;
        }
        if (index < lines.length) index += 1;
        appendSourcePre(fragment, equationLines.join("\n"), true);
        continue;
      }

      if (/^\$\$[\s\S]+\$\$$/.test(trimmed)) {
        appendSourcePre(fragment, trimmed.slice(2, -2).trim(), true);
        index += 1;
        continue;
      }

      var heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (heading) {
        var headingNode = createNode("h" + Math.min(6, heading[1].length + headingOffset), "source-heading source-heading-" + heading[1].length);
        appendInline(headingNode, heading[2]);
        tableLabel = headingNode.textContent;
        if (heading[1].length === 3 && /^(概要|判定結果|まとめ|Overview|Assessment|Takeaways)$/.test(heading[2])) headingNode.classList.add("source-review-part");
        fragment.appendChild(headingNode);
        index += 1;
        continue;
      }

      if (/^[-*]\s+/.test(trimmed)) {
        var unordered = createNode("ul", "source-list");
        while (index < lines.length) {
          var bullet = lines[index].trim().match(/^[-*]\s+(.+)$/);
          if (!bullet) break;
          var bulletItem = createNode("li", "");
          appendInline(bulletItem, bullet[1]);
          unordered.appendChild(bulletItem);
          index += 1;
        }
        fragment.appendChild(unordered);
        continue;
      }

      if (/^\d+[.)]\s+/.test(trimmed)) {
        var ordered = createNode("ol", "source-list source-list-ordered");
        var firstNumber = Number(trimmed.match(/^(\d+)/)[1]);
        if (firstNumber > 1) ordered.start = firstNumber;
        while (index < lines.length) {
          var numbered = lines[index].trim().match(/^\d+[.)]\s+(.+)$/);
          if (!numbered) break;
          var numberedItem = createNode("li", "");
          appendInline(numberedItem, numbered[1]);
          ordered.appendChild(numberedItem);
          index += 1;
        }
        fragment.appendChild(ordered);
        continue;
      }

      if (/^ {4}/.test(raw)) {
        var preLines = [];
        while (index < lines.length && (/^ {4}/.test(lines[index]) || !lines[index].trim())) {
          preLines.push(lines[index].replace(/^ {4}/, ""));
          index += 1;
        }
        appendSourcePre(fragment, preLines.join("\n").trimEnd(), false);
        continue;
      }

      var paragraphLines = [];
      while (index < lines.length) {
        var candidate = lines[index];
        var candidateTrimmed = candidate.trim();
        if (
          !candidateTrimmed ||
          sourceTableHeader(lines, index) ||
          /^\x60{3}/.test(candidateTrimmed) ||
          candidateTrimmed === "$$" ||
          candidateTrimmed === "\\[" ||
          /^(#{1,4})\s+/.test(candidateTrimmed) ||
          /^[-*]\s+/.test(candidateTrimmed) ||
          /^\d+[.)]\s+/.test(candidateTrimmed) ||
          /^ {4}/.test(candidate)
        ) break;
        var safeLine = stripRawHtml(candidateTrimmed);
        if (safeLine) paragraphLines.push(safeLine);
        index += 1;
      }
      if (paragraphLines.length) {
        var paragraph = createNode("p", "");
        appendInline(paragraph, paragraphLines.join(" "));
        fragment.appendChild(paragraph);
      } else {
        index += 1;
      }
    }

    return fragment;
  }

  return { createNode, clean, cleanMultiline, validArxivId, idFromArxivUrl, canonicalArxivUrl, safeArxivLink, appendInline, renderMarkdownLite };
});
