import puppeteer from "puppeteer-core";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
// Exercise the exact production artifact. Nothing is sent to third-party sites.
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const publicRoot = path.resolve(
  process.env.BROWSER_PUBLIC_DIR || path.join(repoRoot, "public"),
);
const artifacts = path.resolve(
  process.env.BROWSER_ARTIFACTS_DIR ||
    path.join(repoRoot, "lighthouse-reports/browser-smoke"),
);
await fs.mkdir(artifacts, { recursive: true });
const contentTypes = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};
const server = createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(
      new URL(request.url, "http://localhost").pathname,
    );
    let file = path.resolve(publicRoot, "." + pathname);
    if (!file.startsWith(publicRoot + path.sep) && file !== publicRoot)
      throw new Error("Invalid path");
    if ((await fs.stat(file)).isDirectory())
      file = path.join(file, "index.html");
    response.setHeader(
      "Content-Type",
      contentTypes[path.extname(file)] || "application/octet-stream",
    );
    response.end(await fs.readFile(file));
  } catch {
    response.statusCode = 404;
    response.end("Not found");
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const root = `http://127.0.0.1:${server.address().port}`;
const executablePath =
  process.env.CHROME_PATH ||
  [
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].find(existsSync);
let browser;
let page;
const errors = [];
const projectPreviewIds = ["claudeville", "hobotnica", "pharosville"];
async function go(route) {
  await page.goto(root + route, { waitUntil: "networkidle0" });
}
async function screenshot(name) {
  await page.screenshot({
    path: path.join(artifacts, name + ".png"),
    fullPage: false,
  });
}
async function assertProjectPreviewFits(route, id) {
  const bounds = await page.$eval(`#${id} .project-profile__preview`, async (figure) => {
    const img = figure.querySelector("img");
    img.scrollIntoView();
    await img.decode();
    const edges = (element) => {
      const { left, right, width } = element.getBoundingClientRect();
      return { left, right, width };
    };
    const card = figure.closest(".project-profile");
    const style = getComputedStyle(card);
    const content = edges(card);
    content.left += parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
    content.right -= parseFloat(style.borderRightWidth) + parseFloat(style.paddingRight);
    return {
      content,
      figure: edges(figure),
      picture: edges(figure.querySelector("picture")),
      image: edges(img),
    };
  });
  const fits = (inner, outer) =>
    inner.width > 0 && inner.left >= outer.left - 1 && inner.right <= outer.right + 1;
  assert.ok(
    fits(bounds.figure, bounds.content) &&
      fits(bounds.picture, bounds.figure) &&
      fits(bounds.image, bounds.figure),
    `${id} preview fits ${route} at ${page.viewport().width}px: ${JSON.stringify(bounds)}`,
  );
}
try {
  if (!executablePath)
    throw new Error(
      "Set CHROME_PATH to an installed Chrome or Chromium executable.",
    );
  browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  page = await browser.newPage();
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.setRequestInterception(true);
  page.on("request", (request) =>
    request.url().startsWith(root + "/") || request.url().startsWith("data:")
      ? request.continue()
      : request.abort(),
  );
  await page.emulateMediaFeatures([
    { name: "prefers-color-scheme", value: "light" },
    { name: "prefers-reduced-motion", value: "reduce" },
  ]);
  await page.setViewport({ width: 1440, height: 960 });
  for (const lang of ["", "/fr"]) {
    await go(lang + "/");
    const projects = lang ? "/fr/projets/" : "/projects/";
    assert.deepEqual(
      await page.$$eval(".home-projects__project", (cards) =>
        cards.map((card) => card.dataset.project),
      ),
      ["pharos", "polaris", "claudeville"],
    );
    assert.equal(
      await page.$eval(".home-projects__all", (link) => new URL(link.href).pathname),
      projects,
    );
    assert.deepEqual(
      await page.$$eval("#main-menu > li:not([class*='menu-']) > a", (links) =>
        links.map((link) => new URL(link.href).pathname),
      ),
      [projects, lang + "/archives/", lang + "/guides/", lang ? "/fr/a-propos/" : "/about/"],
    );
    assert.equal(await page.$(".home-projects .disclosure"), null);
    assert.ok(
      await page.$eval('[data-project="claudeville"] .project-mark img', async (img) => {
        await img.decode();
        return img.naturalWidth > 0 && img.src.endsWith("claudeville-mark.svg");
      }),
    );
    const light = await page.$eval(
      '[data-project="pharos"] .project-mark img:not(.project-mark__dark)',
      async (img) => {
        await img.decode();
        return getComputedStyle(img).display !== "none" && img.src.endsWith("pharos-mark-on-light.svg");
      },
    );
    assert.ok(light);
    assert.deepEqual(
      await page.$$eval(".home-projects__intro", (xs) =>
        xs.map((x) => new URL(x.href).pathname),
      ),
      [lang + "/pharos/", lang + "/why-polaris/"],
    );
    const widths = await page.$$eval(".home-projects__project", (xs) =>
      xs.map((x) => x.getBoundingClientRect().width),
    );
    assert.ok(widths.every((width) => Math.abs(width - widths[0]) < 1));
    assert.equal(
      await page.$eval("#sidebar-search-input", (x) =>
        x.labels[0].textContent.trim(),
      ),
      lang ? "Rechercher" : "Search",
    );
    await screenshot(`${lang ? "fr" : "en"}-desktop`);
    await go(projects);
    assert.equal(
      await page.$eval("link[hreflang='" + (lang ? "en" : "fr") + "']", (link) => new URL(link.href).pathname),
      lang ? "/projects/" : "/fr/projets/",
    );
    assert.equal(
      await page.$eval("#main-menu > li.current > a", (link) => link.getAttribute("aria-current")),
      "page",
    );
    assert.deepEqual(
      await page.$$eval(".project-profile", (sections) => sections.map((section) => section.id)),
      ["pharos", ...projectPreviewIds, "polaris"],
    );
    assert.equal(
      await page.$eval("#claudeville .project-profile__links a", (link) => link.href),
      "https://github.com/TokenBrice/claude-ville",
    );
    for (const [id, name, url] of [
      ["hobotnica", "Hobotnica", "https://github.com/TokenBrice/hobotnica"],
      ["pharosville", "PharosVille", "https://pharosville.pharos.watch/"],
    ]) {
      assert.equal(await page.$eval(`#${id}-title`, (heading) => heading.textContent.trim()), name);
      assert.equal(
        await page.$eval(`#${id} .project-profile__links a`, (link) => link.href),
        url,
      );
      assert.ok(await page.$eval(`#${id} .project-mark img`, async (img, projectId) => {
        await img.decode();
        return img.naturalWidth > 0 && img.src.endsWith(`/${projectId}-mark.svg`);
      }, id));
    }
    for (const id of projectPreviewIds) {
      const preview = await page.$eval(`#${id} figure`, async (figure) => {
        const img = figure.querySelector("img");
        img.scrollIntoView();
        await img.decode();
        return {
          alt: img.alt,
          caption: figure.querySelector("figcaption").textContent,
          links: figure.querySelectorAll("figcaption a").length,
          local: new URL(img.currentSrc).origin === location.origin,
          responsive: Boolean(img.srcset && img.width && img.height),
        };
      });
      assert.ok(preview.alt && preview.caption && preview.local && preview.responsive);
      await assertProjectPreviewFits(projects, id);
      if (id === "claudeville") assert.match(preview.caption, /simulat|simulées/i);
      assert.equal(preview.links, 0);
    }
    await screenshot(`${lang ? "fr" : "en"}-projects-preview-desktop`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await screenshot(`${lang ? "fr" : "en"}-projects-desktop`);
    assert.equal(
      await page.$eval("link[rel=canonical]", (link) => new URL(link.href).pathname),
      projects,
    );
    assert.equal(
      await page.$eval('link[rel=alternate][type="application/rss+xml"]', (link) => new URL(link.href).pathname),
      lang + "/index.xml",
    );
    const alternate = lang ? "/projects/" : "/fr/projets/";
    await Promise.all([
      page.waitForNavigation({ waitUntil: "networkidle0" }),
      page.select("#i18n-switch select", alternate),
    ]);
    assert.equal(new URL(page.url()).pathname, alternate);
    await go(lang ? "/fr/a-propos/" : "/about/");
    assert.deepEqual(
      await page.$$eval(".about-project-roles li a", (links) => links.map((link) => link.hash)),
      ["#pharos", "#polaris", "#claudeville"],
    );
    await go(lang + "/shows/");
    assert.ok(await page.$eval("main h1", (heading) => /archive/i.test(heading.textContent)));
    assert.ok(await page.$eval(".site-footer", (footer, prefix) =>
      ["/shows/", "/subscribe/", "/index.xml", "/glossary/"].every((route) =>
        footer.querySelector(`a[href="${prefix + route}"]`),
      ), lang));
  }
  await go("/pharos/");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  assert.equal(
    await page.evaluate(() => document.activeElement.id),
    "main-content",
  );
  await page.keyboard.press("Tab");
  assert.ok(
    await page.evaluate(() =>
      document.querySelector("#main-content").contains(document.activeElement),
    ),
  );
  await page.focus("#TableOfContents a");
  await page.keyboard.press("Enter");
  assert.match(
    await page.evaluate(() => document.activeElement.tagName),
    /^H[2-6]$/,
  );
  for (const height of [600, 768]) {
    await page.setViewport({ width: 1173, height });
    await go("/fr/difficulty/beginner/");
    await page.focus("#dark-mode-toggle button");
    const rect = await page.$eval("#dark-mode-toggle button", (e) => ({
      y: e.getBoundingClientRect().y,
      bottom: e.getBoundingClientRect().bottom,
    }));
    assert.ok(rect.y >= 0 && rect.bottom <= height, JSON.stringify(rect));
  }
  await page.setViewport({ width: 1173, height: 768 });
  await go("/fr/glossary/");
  for (const query of [
    "trésorerie",
    "tresorerie",
    "tre\u0301sorerie",
    "  TRESORERIE  ",
  ]) {
    await page.$eval(
      "#glossary-search",
      (e, q) => {
        e.value = q;
        e.dispatchEvent(new Event("input", { bubbles: true }));
      },
      query,
    );
    assert.equal(
      await page.$eval("#result-count", (e) => Number(e.textContent)),
      2,
      query,
    );
  }
  await page.$eval("#glossary-search", (e) => {
    e.value = "";
    e.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.focus('.alphabet-link[data-letter="T"]');
  await page.keyboard.press("Enter");
  assert.equal(
    await page.evaluate(() => document.activeElement.id),
    "letter-T",
  );
  await page.keyboard.press("Tab");
  assert.ok(
    await page.evaluate(() =>
      document.querySelector("#letter-T").contains(document.activeElement),
    ),
  );
  for (const fragment of ["#cat=%ZZ", "#cat=%22%5D%5B", "#cat=unknown"]) {
    await go("/fr/glossary/" + fragment);
    assert.ok(
      (await page.$eval("#result-count", (e) => Number(e.textContent))) > 0,
    );
  }
  for (const lang of ["", "/fr"]) {
    await go(lang + "/archives/");
    await page.waitForFunction(() =>
      Array.from(
        document.querySelectorAll(
          ".article-list--tile article.has-image .article-details",
        ),
      ).some((x) => x.style.background),
    );
    assert.equal(await page.evaluate(() => typeof Vibrant.from), "function");
  }
  await go("/search/?keyword=stablecoin");
  await page.waitForSelector(".search-result--list article");
  assert.ok(
    !(await page.$eval(".search-result--list", (e) => e.textContent)).includes(
      "&rsquo;",
    ),
  );
  const history = await page.evaluate(() => window.history.length);
  await page.focus(".search-page-form input");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => window.history.length), history);
  await page.setViewport({ width: 390, height: 844 });
  for (const lang of ["", "/fr"]) {
    await go(lang + "/");
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await screenshot(`${lang ? "fr" : "en"}-mobile`);
    await page.click("#toggle-menu");
    assert.equal(
      await page.$eval("#toggle-menu", (e) => e.getAttribute("aria-expanded")),
      "true",
    );
    await page.focus("#dark-mode-toggle button");
    await page.keyboard.press("Enter");
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.scheme),
      "dark",
    );
    const dark = await page.$eval(
      '[data-project="pharos"] .project-mark__dark',
      async (img) => {
        await img.decode();
        return getComputedStyle(img).display !== "none" && img.src.endsWith("pharos-mark-on-dark.svg");
      },
    );
    assert.ok(dark);
    await page.click("#toggle-menu");
    await screenshot(`${lang ? "fr" : "en"}-mobile-dark`);
    await page.click("#toggle-menu");
    await page.click("#dark-mode-toggle button");
    await page.click("#toggle-menu");
  }
  for (const route of [
    "/about/",
    "/fr/a-propos/",
    "/projects/",
    "/fr/projets/",
    "/shows/",
    "/fr/shows/",
    "/static-roots/",
    "/static-edge/",
  ]) {
    await go(route);
    const missing = await page.$$eval(".article-content img", (images) =>
      images
        .filter(
          (img) =>
            !img.getAttribute("width") ||
            !img.getAttribute("height") ||
            img.loading !== "lazy" ||
            (!new URL(img.src).pathname.endsWith('.svg') && !img.srcset),
        )
        .map((img) => img.src),
    );
    assert.deepEqual(missing, [], `Responsive image attributes: ${route}`);
    if (route === "/projects/" || route === "/fr/projets/") {
      for (const id of projectPreviewIds) await assertProjectPreviewFits(route, id);
      await page.evaluate(() => window.scrollTo(0, 0));
    }
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      `No mobile overflow: ${route}`,
    );
    await screenshot(route.replaceAll("/", "") + "-mobile");
  }
  assert.deepEqual(errors, []);
  console.log(
    "PASS: bilingual portfolio, project marks, archive and menu routes, EN/FR links, search labels, keyboard jumps, short sidebars, accent glossary search, malformed fragments, archives palette, entity decoding, search history and mobile dark/menu checks.",
  );
} catch (error) {
  if (page) await screenshot("failure").catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
