import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_HTML_PATH = path.resolve(__dirname, "..", "index.html");

/**
 * Parses `<link ...>` tags inside `<head>` of an HTML document into
 * an array of attribute maps (lowercased attribute names; boolean attributes
 * map to `""`).
 */
export function parseHeadLinks(html) {
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, "");
  const headMatch = withoutComments.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i);
  if (!headMatch) return [];

  const headContent = headMatch[1];
  const links = [];
  const linkTagRe = /<link\b([^>]*?)\/?\s*>/gi;
  let tagMatch;

  while ((tagMatch = linkTagRe.exec(headContent)) !== null) {
    const attrSource = tagMatch[1];
    const attrs = {};
    const attrRe = /([^\s"'=<>`/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let attrMatch;
    while ((attrMatch = attrRe.exec(attrSource)) !== null) {
      const name = attrMatch[1].toLowerCase();
      const value = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "";
      attrs[name] = value;
    }
    links.push(attrs);
  }

  return links;
}

/**
 * Checks whether the HTML `<head>` contains a fetch preload for
 * `data/transcript.json` with CORS (`crossorigin` / `crossorigin="anonymous"`).
 */
export function hasTranscriptPreload(html) {
  const links = parseHeadLinks(html);
  return links.some((attrs) => {
    const relTokens = (attrs.rel || "").toLowerCase().split(/\s+/).filter(Boolean);
    const hasPreloadRel = relTokens.includes("preload");
    const hasHref = attrs.href === "data/transcript.json";
    const hasAsFetch = (attrs.as || "").toLowerCase() === "fetch";
    const hasCrossorigin =
      Object.prototype.hasOwnProperty.call(attrs, "crossorigin") &&
      (attrs.crossorigin === "" || attrs.crossorigin.toLowerCase() === "anonymous");
    return hasPreloadRel && hasHref && hasAsFetch && hasCrossorigin;
  });
}

test("index.html preloads data/transcript.json as fetch with crossorigin", () => {
  const html = fs.readFileSync(INDEX_HTML_PATH, "utf8");
  assert.equal(
    hasTranscriptPreload(html),
    true,
    'Expected <head> in index.html to include <link rel="preload" href="data/transcript.json" as="fetch" crossorigin>'
  );
});

test("hasTranscriptPreload rejects missing or misconfigured preload links", () => {
  assert.equal(
    hasTranscriptPreload('<head><link rel="stylesheet" href="styles.css"></head>'),
    false,
    "Should fail when preload link is missing"
  );
  assert.equal(
    hasTranscriptPreload('<head><link rel="preload" href="data/transcript.json" as="fetch"></head>'),
    false,
    "Should fail when crossorigin attribute is missing"
  );
  assert.equal(
    hasTranscriptPreload('<head><link rel="preload" href="data/transcript.json" crossorigin></head>'),
    false,
    'Should fail when as="fetch" is missing'
  );
  assert.equal(
    hasTranscriptPreload(
      '<head><link rel="preload" href="data/transcript.json" as="fetch" crossorigin="use-credentials"></head>'
    ),
    false,
    'Should fail when crossorigin="use-credentials" mismatches default fetch credentials'
  );
  assert.equal(
    hasTranscriptPreload(
      '<head><!-- <link rel="preload" href="data/transcript.json" as="fetch" crossorigin> --></head>'
    ),
    false,
    "Should ignore commented-out preload links"
  );
  assert.equal(
    hasTranscriptPreload(
      '<head><link crossorigin="anonymous" as="fetch" href="data/transcript.json" rel="preload"></head>'
    ),
    true,
    'Should accept valid preload link regardless of attribute order or explicit crossorigin="anonymous"'
  );
});
