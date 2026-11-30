import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import archiveUi from "../site/archive-ui.js";
import createRenderer from "../site/review-renderer.js";
import math from "../site/tex-math.js";

const copy = {
  ja: { archive: "論文を検索", index: "論文索引", reviews: "掲載レビュー", edition: "掲載号を読む", webSearch: "ウェブ検索", xSearch: "Xで検索", provisional: "暫定版", summary: "保存済みの要約", daily: "日次", weekly: "週次", monthly: "月次" },
  en: { archive: "Search papers", index: "Paper index", reviews: "Reviews", edition: "Read the full edition", webSearch: "Search the web", xSearch: "Search X", provisional: "Provisional", summary: "Archived summary", daily: "Daily", weekly: "Weekly", monthly: "Monthly" }
};
const escape = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const read = filename => JSON.parse(readFileSync(filename, "utf8"));
const titleKey = value => String(value).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
// The first hand-edited newsletters used these short labels without an arXiv byline.
const newsletterAliases = new Map([
  [titleKey("Hull–White with Svensson curves"), "2608.12016"],
  [titleKey("OTC order imbalance, skew and width"), "2608.07690"]
]);

export function paperSections(source, papers) {
  const lines = String(source || "").split(/\r?\n/);
  const titles = papers.map(p => titleKey(p.title));
  const sections = new Map();
  let otherPapers = false;
  let current;
  function finish(end) {
    if (current?.paper) sections.set(current.paper.arxivId, lines.slice(current.start, end).join("\n").trim());
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    const other = otherPapers && /^\*\*(.+?)\s+[—–]\s+[^*]+\*\*$/.exec(line);
    if (!heading && !other) continue;
    const level = heading ? heading[1].length : 3;
    if (current && level > current.level) continue;
    finish(i);
    current = null;
    if (heading && level <= 2) otherPapers = /^Other reviewed papers$/i.test(heading[2]);
    const label = (heading ? heading[2] : other[1]).replace(/^\d+[.)]\s+/, "");
    const key = titleKey(label);
    let next = i + 1;
    while (next < lines.length && !lines[next].trim()) next++;
    // Only the byline immediately below a heading can identify this section.
    const byline = /^(?:\*{0,2}\[?)arxiv:/i.test((lines[next] || "").trim()) ? lines[next] : "";
    const idMatch = /arxiv:\s*((?:\d{4}\.\d{4,5}|[a-z][a-z0-9.-]*\/\d{7})(?:v\d+)?)/i.exec(byline);
    const identity = idMatch?.[1] || newsletterAliases.get(key);
    const matches = identity ? papers.filter(p => archiveUi.paperPath(p.arxivId) === archiveUi.paperPath(identity))
      : papers.filter((p, n) => key && (titles[n] === key || titles[n].startsWith(key + " ")));
    if (matches.length === 1) current = { level, start: byline ? next + 1 : i + 1, paper: matches[0] };
  }
  finish(lines.length);
  return sections;
}

function page({ language, home, title, description, url, alternate, body, index = false }) {
  const c = copy[language], en = language === "en";
  const archive = home + "?archive-view=papers" + (en ? "&amp;lang=en" : "") + "#archive";
  const other = en ? "ja" : "en";
  const fullTitle = escape(title) + " | Rates &amp; Execution";
  return `<!doctype html>
<html lang="${language}">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'">
  <meta name="referrer" content="no-referrer">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${fullTitle}</title>
  <meta name="description" content="${escape(description)}">
  <meta property="og:type" content="${index ? "website" : "article"}">
  <meta property="og:title" content="${fullTitle}">
  <meta property="og:description" content="${escape(description)}">
  <meta property="og:url" content="${escape(url)}">
  <link rel="canonical" href="${escape(url)}">
  <link rel="alternate" hreflang="${other}" href="${escape(alternate)}">
  <link rel="alternate" hreflang="${language}" href="${escape(url)}">
  <link rel="icon" href="${home}assets/rates-butterfly-icon-v2.png">
  <link rel="stylesheet" href="${home}styles.css">
  <script defer src="${home}paper-navigation.js"></script>
</head>
<body class="paper-detail">
  <header class="site-header">
    <div class="shell detail-bar">
      <a class="brand" href="${home}${en ? "?lang=en" : ""}">
        <img class="brand-logo" src="${home}assets/rates-butterfly-icon-v2.png" alt="" width="40" height="40">
        <strong>Rates &amp; Execution</strong>
      </a>
      <nav>
        <a href="${archive}">${c.archive}</a>
        <a hreflang="${other}" lang="${other}" href="${en ? "../" : "./en/"}" data-peer-language>${en ? "日本語" : "English"}</a>
      </nav>
    </div>
  </header>
  <main class="detail-main">${body}</main>
</body>
</html>
`;
}

export function generatePaperPages(stage, baseUrl) {
  const data = path.join(stage, "data"), archive = path.join(data, "archive");
  const translations = new Map(read(path.join(data, "i18n/en.json")).editions.map(e => [e.editionId, e]));
  const grouped = new Map();
  for (const edition of read(path.join(archive, "index.json")).editions) {
    if (!/^[\w.-]+\.json$/.test(edition.path) || !/^[\w.-]+$/.test(edition.editionId)) throw new Error("Invalid archived edition");
    const report = read(path.join(archive, edition.path));
    const overlay = translations.get(edition.editionId);
    const jaSections = paperSections(report.sourceText, report.papers), enSections = paperSections(overlay?.sourceText, report.papers);
    const translated = new Map((overlay?.papers || []).map(p => [p.arxivId, p]));
    for (const paper of report.papers) {
      const dir = archiveUi.paperPath(paper.arxivId);
      if (!dir) throw new Error("Invalid archived paper ID in " + edition.path);
      if (!grouped.has(dir)) grouped.set(dir, []);
      grouped.get(dir).push({ edition, paper, translated: translated.get(paper.arxivId), ja: jaSections.get(paper.arxivId), en: enSections.get(paper.arxivId) });
    }
  }
  const doc = new JSDOM("").window.document;
  function save(dir, html) {
    const dest = path.join(stage, dir);
    mkdirSync(dest, { recursive: true });
    writeFileSync(path.join(dest, "index.html"), html);
  }

  for (const language of ["ja", "en"]) {
    const c = copy[language], en = language === "en";
    const home = en ? "../../../" : "../../";
    const renderer = createRenderer(doc, math, () => language, 0);
    const listing = [];

    function pageLinks(dir, otherDir) {
      return {
        url: baseUrl ? new URL(dir, baseUrl).href : "./",
        alternate: baseUrl ? new URL(otherDir, baseUrl).href : en ? "../" : "./en/"
      };
    }

    for (const reviews of grouped.values()) {
      const { paper, translated } = reviews[0];
      const dir = archiveUi.paperPath(paper.arxivId, language);
      const authors = (paper.authors || []).join(", ");
      const sections = reviews.map(review => {
        const { edition, paper: reviewed } = review;
        const label = edition.date + " · " + c[edition.kind] + (edition.status === "PROVISIONAL_REVIEW" ? " · " + c.provisional : "");
        const score = reviewed.schedulerRating != null && reviewed.schedulerRatingScale ? reviewed.schedulerRating + "/" + reviewed.schedulerRatingScale : "";
        const summary = (en ? review.translated?.schedulerSummary : reviewed.schedulerSummary) || reviewed.schedulerSummary;
        const content = doc.createElement("div");
        content.className = "source-document";
        if (en && !review.en && !review.translated?.schedulerSummary) content.lang = "ja";
        content.appendChild(renderer.renderMarkdownLite(review[language] || summary));
        const anchor = archiveUi.versionlessArxivId(reviewed.arxivId).toLowerCase().replace("/", "-");
        const issue = home + "?edition=" + encodeURIComponent(edition.editionId) + (en ? "&amp;lang=en" : "") + "#review-" + anchor;
        return {
          id: edition.editionId, label,
          html: `<section class="detail-review" id="${escape(edition.editionId)}">
            <h2>${escape(label)}</h2>
            ${score ? `<p class="detail-score">${escape(score)}</p>` : ""}
            ${review[language] ? "" : `<p class="detail-meta">${c.summary}</p>`}
            ${content.outerHTML}
            <a class="detail-edition-link" href="${issue}">${c.edition} →</a>
          </section>`
        };
      });
      const reviewLinks = sections.map(s => `<a href="#${escape(s.id)}">${escape(s.label)}</a>`).join("\n");
      const nav = sections.length > 1 ? `<nav class="detail-appearances" aria-label="${c.reviews}">${reviewLinks}</nav>` : "";
      const body = `<a class="detail-back" href="${en ? "../../en/" : "../"}">← ${c.index}</a>
        <h1 lang="en">${escape(paper.title)}</h1>
        <p class="detail-authors">${escape(authors)}</p>
        <p class="detail-sources">
          <a href="${renderer.canonicalArxivUrl(paper.arxivId, "abs")}">arXiv:${escape(paper.arxivId)}</a>
          <a href="${renderer.canonicalArxivUrl(paper.arxivId, "pdf")}">PDF</a>
          <a href="${escape(archiveUi.webSearchUrl(paper))}">${c.webSearch}</a>
          <a href="${escape(archiveUi.xSearchUrl(paper))}">${c.xSearch}</a>
        </p>
        ${nav}
        ${sections.map(s => s.html).join("\n")}`;
      const otherDir = archiveUi.paperPath(paper.arxivId, en ? "ja" : "en");
      const description = (en ? translated?.schedulerSummary : paper.schedulerSummary) || paper.title;
      save(dir, page({ language, home, title: paper.title, description: description.split(/\n/)[0].slice(0, 240),
        ...pageLinks(dir, otherDir), body }));
      listing.push({ title: paper.title, href: (en ? "../" : "./") + dir.slice("./papers/".length) });
    }
    const directory = en ? "./papers/en/" : "./papers/";
    listing.sort((a, b) => a.title.localeCompare(b.title, "en"));
    const items = listing.map(p => `<li><a href="${escape(p.href)}">${escape(p.title)}</a></li>`).join("\n");
    save(directory, page({ language, home: en ? "../../" : "../", title: c.index, description: c.index + " · Rates & Execution",
      ...pageLinks(directory, en ? "./papers/" : "./papers/en/"), index: true,
      body: `<h1>${c.index}</h1><ul class="detail-index">${items}</ul>` }));
  }
  doc.defaultView.close();
  return grouped.size;
}
