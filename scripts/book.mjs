import { mkdirSync, readFileSync, readdirSync } from "node:fs"
import { chromium } from "playwright-core"

// Use the rendered MOC as the single source of ordering and lesson URLs.
const read = (file) => readFileSync("public/" + file, "utf8")
const moc = read("MOC.html")
const site = new URL(".", moc.match(/<meta property="og:url" content="([^"]+)"/)[1]).href
const images = Object.fromEntries(
  readdirSync("public/images")
    .filter((name) => name.endsWith(".png"))
    .map((name) => [
      "../images/" + name,
      "data:image/png;base64," + readFileSync("public/images/" + name, "base64"),
    ]),
)
function article(html) {
  const body = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/)?.[1]
  if (!body) throw new Error("Quartz article missing or empty")
  return body
}

const browser = await chromium.launch({ channel: "chrome" })
try {
  const page = await browser.newPage()
  // Only print local text. Keep external illustrations as links to their originals.
  await page.route("**/*", (route) => route.abort())
  await page.setContent(`<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
    <title>LearnCpp 中文版</title>
    <body><header id="top"><b>LEARNCPP　 /　 C++</b>
      <h1>LearnCpp 中文版</h1>
      <p>点击章名跳转。课程按站点目录编排，部分课程仍保留英文，插图可点击在线查看。</p>
      <nav></nav>
      <p>英文原作　<a href="https://www.learncpp.com/">Alex · LearnCpp.com</a>　 /　
      <a href="https://github.com/hanxiaomax/Learncpp_CN">中文翻译项目</a>　 /　 <a href="${site}">在线阅读</a></p>
    </header></body></html>`)
  await page.addStyleTag({ path: "scripts/book.css" })

  const chapters = await page.evaluate((html) => {
    const index = new DOMParser().parseFromString(html, "text/html")
    const chapters = []
    for (const item of index.querySelectorAll("h2, li a[data-slug]")) {
      if (item.tagName === "H2") {
        if (item.textContent.includes("弃用文章")) break
        chapters.push({ title: item.textContent.replace("🚧", "").trim(), lessons: [] })
      } else {
        chapters.at(-1).lessons.push({ slug: item.dataset.slug, label: item.textContent })
      }
    }
    return chapters
  }, article(moc))

  const slugs = chapters.flatMap((chapter) => chapter.lessons.map((lesson) => lesson.slug))
  if (!slugs.length || slugs.length !== new Set(slugs).size)
    throw new Error("Empty or duplicate MOC")
  for (const chapter of chapters) {
    for (const lesson of chapter.lessons) {
      if (!/^[^/]+\/[^/]+$/.test(lesson.slug) || lesson.slug.includes("..")) {
        throw new Error("Unresolved MOC entry: " + lesson.slug)
      }
      lesson.html = article(read(lesson.slug + ".html"))
    }

    await page.evaluate(
      ({ chapter, site, slugs, images }) => {
        const link = (label, href) => {
          const a = document.createElement("a")
          a.textContent = label
          a.href = href
          return a
        }
        const ids = new Map(slugs.map((slug, i) => [slug, "lesson-" + i]))
        const first = ids.get(chapter.lessons[0].slug)
        document.querySelector("nav").append(link(chapter.title, "#" + first))
        for (const { slug, label, html } of chapter.lessons) {
          const section = document.createElement("section")
          section.id = ids.get(slug)
          const body = document.createElement("article")
          body.innerHTML = html
          body
            .querySelectorAll("script,style,iframe,object,embed,svg,[role=anchor],button")
            .forEach((el) => el.remove())
          const url = new URL(slug, site).href
          const top = document.createElement("aside")
          top.append(link(chapter.title, "#top"), link("在线阅读 ↗", url))
          const title = document.createElement("h1")
          const original = body.querySelector(":scope > h1")
          title.textContent = original?.textContent || label
          original?.remove()
          for (const a of body.querySelectorAll("a[href]")) {
            const target = ids.get(a.dataset.slug)
            const href = a.getAttribute("href")
            a.href = target && !href.includes("#") ? "#" + target : new URL(href, url).href
          }
          for (const image of body.querySelectorAll("img")) {
            const source = image.getAttribute("src")
            if (Object.hasOwn(images, source)) {
              image.src = images[source]
              image.loading = "eager"
              continue
            }
            const src = new URL(image.dataset.src || source, url)
            image.replaceWith(link("查看插图 ↗ " + image.alt, src.href))
          }
          // Drop syntax-highlighting spans while preserving whitespace and all code lines.
          for (const pre of body.querySelectorAll("pre")) {
            pre.textContent = pre.textContent
            pre.removeAttribute("style")
            if (pre.textContent.split("\n").length < 16) pre.className = "short"
          }
          body.querySelectorAll(".katex-html").forEach((el) => el.remove())
          body.querySelectorAll(".callout").forEach((el) => {
            if (/^"?Key Takeaway"?$/i.test(el.textContent.trim())) el.remove()
          })
          body.querySelectorAll("p").forEach((el) => {
            if (el.textContent.trim() === "COPY") el.remove()
          })
          section.append(top, title, body)
          document.body.append(section)
        }
      },
      { chapter, site, slugs, images },
    )
    for (const lesson of chapter.lessons) delete lesson.html
  }

  console.log(`Printing ${chapters.length} chapters, ${slugs.length} lessons`)
  mkdirSync("output/pdf", { recursive: true })
  await page.pdf({
    path: "output/pdf/LearnCpp-CN.pdf",
    format: "A4",
    margin: { top: "17mm", bottom: "19mm", left: "18mm", right: "18mm" },
    printBackground: true,
    outline: true,
    tagged: true,
    displayHeaderFooter: true,
    headerTemplate: "<span></span>",
    footerTemplate: `<div style="margin:0 18mm;display:flex;justify-content:space-between;width:100%;font:9px sans-serif;color:#436474;letter-spacing:1px">
        <span>LEARNCPP　 /　 C++</span><span><span class="pageNumber"></span>　 /　 <span class="totalPages"></span></span></div>`,
  })
} finally {
  await browser.close()
}
