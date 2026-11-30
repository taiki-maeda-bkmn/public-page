const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const archiveUi = require("../site/archive-ui.js");

test("paper paths share versions, distinguish papers, and support legacy arXiv IDs", () => {
  assert.equal(archiveUi.paperPath("quant-ph/9708007v2", "en"), "./papers/quant-ph-9708007/en/");
  assert.equal(archiveUi.paperPath("2611.00001v2"), archiveUi.paperPath("2611.00001"));
  for (const invalid of ["../other", "2611.00001?edition=x", "2611.00001#foo", null]) assert.equal(archiveUi.paperPath(invalid), "");
});

test("paper pages survive direct requests and contain only the selected paper's reviews, in both languages", async t => {
  const { generatePaperPages, paperSections } = await import("../scripts/paper_pages.mjs");
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "rates-paper-"));
  t.after(() => fs.rmSync(stage, { recursive: true, force: true }));
  const archive = path.join(stage, "data", "archive");
  fs.mkdirSync(archive, { recursive: true });
  fs.mkdirSync(path.join(stage, "data", "i18n"));
  const write = (name, data) => fs.writeFileSync(path.join(stage, "data", name), JSON.stringify(data));
  const records = [], overlays = [];
  for (const kind of ["weekly", "daily"]) {
    const editionId = "2026-10-01-" + kind;
    const arxivId = kind === "weekly" ? "2610.12345v2" : "2610.12345v1";
    const papers = [{ arxivId, title: "Curve <risk>", authors: ["A & B"], schedulerRating: 8, schedulerRatingScale: 10, schedulerSummary: "日本語の概要" },
      { arxivId: "2610.12346", title: "Another paper", authors: [], schedulerSummary: "別の内容" }];
    const source = lang => ["## 1. Curve", "**[arXiv:" + arxivId + "](https://arxiv.org/abs/" + arxivId + ")**", "### " + (lang === "en" ? "Assessment" : "判定結果"),
      "| Stage | Score |", "| --- | --- |", "| PDF | 8 |", "", "Alpha is $\\alpha$.", "$$", "\\beta^2", "$$", "## 2. Another paper", "Other paper's private phrase"].join("\n");
    const filename = editionId + ".json";
    records.push({ editionId, date: "2026-10-01", path: filename, kind });
    write("archive/" + filename, { papers, sourceText: source("ja") });
    overlays.push({ editionId, papers: papers.map(p => ({ arxivId: p.arxivId, schedulerSummary: "English synopsis" })), sourceText: source("en") });
  }
  write("archive/index.json", { editions: records });
  write("i18n/en.json", { editions: overlays });
  const base = "https://example.test/project/";
  assert.equal(generatePaperPages(stage, base), 2);
  for (const language of ["ja", "en"]) {
    const dir = archiveUi.paperPath("2610.12345", language), url = new URL(dir, base);
    const dom = new JSDOM(fs.readFileSync(path.join(stage, dir, "index.html"), "utf8"), { url: url.href });
    const doc = dom.window.document;
    assert.equal(doc.documentElement.lang, language);
    assert.equal(doc.querySelector("h1").textContent, "Curve <risk>");
    assert.equal(doc.querySelector('link[rel="canonical"]').href, url.href);
    assert.equal(doc.querySelector('link[hreflang="' + (language === "ja" ? "en" : "ja") + '"]').href, new URL(archiveUi.paperPath("2610.12345", language === "ja" ? "en" : "ja"), base).href);
    assert.equal(doc.querySelectorAll("section.detail-review").length, 2);
    for (const r of records) {
      const review = doc.getElementById(r.editionId);
      assert.ok(review.querySelector('math[display="inline"]'));
      assert.ok(review.querySelector('math[display="block"]'));
      assert.ok(review.querySelector("table tbody"));
      assert.equal(review.querySelector("h3").textContent, language === "en" ? "Assessment" : "判定結果");
      const editionLink = new URL(review.querySelector(".detail-edition-link").href);
      assert.equal(editionLink.searchParams.get("edition"), r.editionId);
      assert.equal(editionLink.hash, "#review-2610.12345");
    }
    assert.doesNotMatch(doc.body.textContent, /Other paper's private phrase/);
    dom.window.close();
  }
  assert.equal(paperSections("## Unrelated caption\n\nSomething ambiguous", [{ title: "Another", arxivId: "2601.30001" }]).size, 0);
  const archiveOther = paperSections("## Other reviewed papers\n\n**OTC order imbalance, skew and width — 9/10**\n\nLegacy content\n\n## Weekly conclusion\n\nOutside",
    [{title: "On a Simple Relationship Between Order Imbalance, Skew and Width", arxivId: "2608.07690v1"}]);
  assert.equal(archiveOther.get("2608.07690v1"), "Legacy content");
});
