// deck.html を検査する。リンク切れ、はみ出し、画像、構造の規則、各テキストの行末を報告し、
// 最後にタイトルとリードの一覧を出す
// 使い方: deno run -A <skill>/scripts/check.ts [deck.html]
// 終了コード: error があれば 1
import { openDeck } from "./lib.ts";

type Issue = { page: number; level: "error" | "warn" | "info"; rule: string; msg: string };
type Report = {
  issues: Issue[];
  lines: { page: number; text: string[] }[];
  outline: { page: number; title: string; lead: string }[];
  images: { page: number; src: string }[];
};

const { browser, page, dir } = await openDeck(Deno.args[0]);
const report: Report = await page.evaluate(() => {
  const issues: Issue[] = [];
  const lines: Report["lines"] = [];
  const outline: Report["outline"] = [];
  const images: Report["images"] = [];
  const slides = [...document.querySelectorAll<HTMLElement>("section.slide")].filter((s) => !s.closest(".strip"));
  const ids = new Set(slides.map((s) => s.id).filter(Boolean));
  const push = (page: number, level: Issue["level"], rule: string, msg: string) => issues.push({ page, level, rule, msg });
  const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
  const zen = (s: string) => [...s].reduce((n, c) => n + (/[\x20-\x7e]/.test(c) ? 0.5 : 1), 0);
  const label = (el: Element) => `<${el.tagName.toLowerCase()}${el.className ? "." + String(el.className).trim().split(/\s+/).join(".") : ""}>「${text(el).slice(0, 20)}」`;
  const titles = new Map<string, number>();
  const shapes: { sig: string; group: string; page: number }[] = [];

  slides.forEach((s, i) => {
    const p = i + 1;
    const sr = s.getBoundingClientRect();
    const isCover = s.classList.contains("cover");

    // ページ間リンク
    for (const a of s.querySelectorAll("a.pref")) {
      const href = a.getAttribute("href") ?? "";
      if (!href.startsWith("#") || !ids.has(href.slice(1))) push(p, "error", "link", `リンク先が無い: ${href}`);
    }

    // はみ出し：箱の中身が箱より大きい、ページの外に出ている
    for (const el of s.querySelectorAll<HTMLElement>("*")) {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.display === "inline" || cs.display === "contents") continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (cs.overflow === "visible" && (el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2) && el.clientWidth > 0 && text(el))
        push(p, "error", "overflow", `中身が箱からはみ出している: ${label(el)}（${el.scrollWidth}×${el.scrollHeight} > ${el.clientWidth}×${el.clientHeight}）`);
      else if (cs.overflow !== "visible" && (el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2) && el.clientWidth > 0 && text(el))
        push(p, "error", "overflow", `箱に収まらず文字が切れている: ${label(el)}（${el.scrollWidth}×${el.scrollHeight} > ${el.clientWidth}×${el.clientHeight}）`);
      if (r.right > sr.right + 2 || r.bottom > sr.bottom + 2 || r.left < sr.left - 2 || r.top < sr.top - 2) {
        if (!el.closest(".face")) push(p, "error", "overflow", `ページの外に出ている: ${label(el)}`);
      }
      if (cs.fontStyle === "italic" && text(el)) push(p, "warn", "italic", `斜体を使っている（日本語に斜体は使わない）: ${label(el)}`);
      if (/url\(/.test(cs.backgroundImage)) push(p, "warn", "bg-image", `CSS の背景画像（Google スライドで消える。img を後ろに置く）: ${label(el)}`);
    }

    // 各テキストの行末（語の途中の改行を目で拾うため、2 行以上のものを出す）
    const walker = document.createTreeWalker(s, NodeFilter.SHOW_TEXT);
    const byBlock = new Map<Element, { top: number; bottom: number; ch: string }[]>();
    const range = document.createRange();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      let blk = n.parentElement!;
      while (blk !== s && getComputedStyle(blk).display === "inline") blk = blk.parentElement!;
      const arr = byBlock.get(blk) ?? [];
      const t = n.textContent ?? "";
      for (let k = 0; k < t.length; k++) {
        range.setStart(n, k); range.setEnd(n, k + 1);
        const rc = range.getClientRects()[0];
        if (rc && rc.width > 0) arr.push({ top: rc.top, bottom: rc.bottom, ch: t[k] });
      }
      byBlock.set(blk, arr);
    }
    for (const arr of byBlock.values()) {
      const out: string[] = [];
      // 前の文字の下端より下から始まる文字で、行が変わったとみなす（大きさの違う文字が同じ行に並んでも分けない）
      let lineBottom: number | null = null;
      for (const { top, bottom, ch } of arr) {
        if (lineBottom === null || top >= lineBottom - 2) { out.push(""); lineBottom = bottom; }
        out[out.length - 1] += ch;
        lineBottom = Math.max(lineBottom, bottom);
      }
      const ls = out.map((l) => l.trim()).filter(Boolean);
      if (ls.length >= 2) lines.push({ page: p, text: ls });
    }

    // 画像
    for (const img of s.querySelectorAll<HTMLImageElement>("img")) {
      const src = img.getAttribute("src") ?? "";
      const r = img.getBoundingClientRect();
      if (/^https?:/.test(src)) { push(p, "error", "image", `外部 URL の画像（img/ に保存して参照する）: ${src}`); continue; }
      if (!img.complete || img.naturalWidth === 0) { push(p, "error", "image", `画像が読めない: ${src}`); continue; }
      images.push({ page: p, src });
      if (getComputedStyle(img).objectFit === "fill" && Math.abs(r.width / r.height - img.naturalWidth / img.naturalHeight) / (img.naturalWidth / img.naturalHeight) > 0.02)
        push(p, "error", "image", `縦横比がゆがんでいる: ${src}（表示 ${Math.round(r.width)}×${Math.round(r.height)}、元 ${img.naturalWidth}×${img.naturalHeight}）`);
      if (img.naturalWidth < r.width * 1.5) push(p, "warn", "image", `画素数が足りない（表示幅の 1.5 倍未満）: ${src}（表示 ${Math.round(r.width)}px、元 ${img.naturalWidth}px）`);
      if (img.naturalWidth > r.width * 4) push(p, "warn", "image", `画素数が大きすぎる（表示幅の 4 倍超）: ${src}（表示 ${Math.round(r.width)}px、元 ${img.naturalWidth}px）`);
    }

    // 和文と英数字の間の半角スペース（英単語どうしの間とコードの中は対象外。製品名の一部なら残してよい）
    const J = "[\\u3040-\\u30ff\\u3400-\\u9fff\\uff01-\\uff60々〆ー]";
    // 前後を消費しない書き方にして、「で 1 行」のように続くスペースを両方拾う。ソースの改行も表示では空白になるので含める
    const spaced = new RegExp(`(?<=${J})[ \\t\\n\\r\\f]+(?=[A-Za-z0-9(\\[])|(?<=[A-Za-z0-9%)\\]])[ \\t\\n\\r\\f]+(?=${J})`, "g");
    // 要素の境目（<b>AI</b> 台帳）をまたいで拾うため、文字をブロックごとにつなげて照合する。<br> は区切りの | にする
    const flow = new Map<Element, string>();
    const tw = document.createTreeWalker(s, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      const host = n.nodeType === 1 ? n as Element : n.parentElement!;
      if (n.nodeType === 1 && host.tagName !== "BR") continue;
      if (host.closest("code, pre, [data-stamp]")) continue;
      let blk = n.nodeType === 1 ? host.parentElement! : host;
      while (blk !== s && getComputedStyle(blk).display === "inline") blk = blk.parentElement!;
      flow.set(blk, (flow.get(blk) ?? "") + (n.nodeType === 1 ? "|" : n.textContent ?? ""));
    }
    for (const t of flow.values()) {
      for (const m of t.matchAll(spaced)) {
        const at = m.index ?? 0;
        push(p, "warn", "spacing", `和文と英数字の間に半角スペース: 「${t.slice(Math.max(0, at - 4), at + m[0].length + 4)}」（製品名の一部でなければ詰める）`);
      }
    }

    // タイトル
    const h1 = s.querySelector(".head h1, .cover h1");
    const title = text(h1);
    if (h1 && !isCover) {
      if (/[、。，．]/.test(title)) push(p, "warn", "title", `タイトルに句読点: ${title}`);
      if (zen(title) > 14) push(p, "warn", "title", `タイトルが全角 14 字を超える（${zen(title)} 字）: ${title}`);
      if (/^(0\d|STEP\s?\d|第\d+章)/i.test(title)) push(p, "warn", "serial", `タイトルに飾りの通し番号: ${title}`);
      if (titles.has(title)) push(p, "info", "title", `p${titles.get(title)} と同じタイトル: ${title}`);
      else titles.set(title, p);
    }

    // リード
    const lead = s.querySelector<HTMLElement>(".lead");
    if (lead) {
      const n = Math.round(lead.getBoundingClientRect().height / parseFloat(getComputedStyle(lead).lineHeight));
      if (n >= 4) push(p, "warn", "lead", `リードが ${n} 行`);
    }
    outline.push({ page: p, title, lead: text(lead) });

    // マーカーは強のページのリードに 1 か所まで
    const marks = s.querySelectorAll(".mk").length;
    if (marks && s.dataset.strength !== "strong") push(p, "warn", "marker", `強のページ以外にマーカーがある（${marks} か所）`);
    if (marks > 1) push(p, "warn", "marker", `マーカーが ${marks} か所（1 ページ 1 か所まで）`);

    // 同じ大きさの大きな数字を 2 つ以上並べない
    const bigs = [...s.querySelectorAll<HTMLElement>("*")].filter((e) => parseFloat(getComputedStyle(e).fontSize) >= 120 && /\d/.test([...e.childNodes].filter((c) => c.nodeType === 3).map((c) => c.textContent).join("")));
    const sizes = bigs.map((e) => getComputedStyle(e).fontSize);
    if (sizes.length >= 2 && new Set(sizes).size < sizes.length) push(p, "warn", "big-number", `同じ大きさの大きな数字が ${sizes.length} つ`);

    // ページの形（主役の領域の直下の要素の種類と数）
    const main = s.querySelector(".main");
    if (main) {
      const sig = [...main.children].map((c) => c.tagName.toLowerCase() + "." + [...c.classList].sort().join(".")).join("|");
      shapes.push({ sig, group: s.dataset.group ?? "", page: p });
    }
  });

  // 同じ形のページの連続。data-group が同じページの連続（手順の続き）は 1 つに数える
  const units: { sig: string; page: number }[] = [];
  shapes.forEach((x, k) => {
    const prev = shapes[k - 1];
    if (prev && x.group && x.group === prev.group && x.page === prev.page + 1) return;
    units.push(x);
  });
  let run = 1;
  for (let k = 1; k < units.length; k++) {
    run = units[k].sig === units[k - 1].sig ? run + 1 : 1;
    if (run === 3) push(units[k].page, "warn", "same-shape", "同じ形のページが 3 つ続いている（手順の続きなら data-group を揃える）");
  }
  return { issues, lines, outline, images };
});
await browser.close();

// 画像のファイルの大きさ
for (const { page: p, src } of report.images) {
  const st = await Deno.stat(`${dir}/${src}`).catch(() => null);
  if (st && st.size > 2 * 1024 * 1024) report.issues.push({ page: p, level: "warn", rule: "image", msg: `画像が 2 MB を超える: ${src}（${(st.size / 1024 / 1024).toFixed(1)} MB）` });
}

const order = { error: 0, warn: 1, info: 2 };
report.issues.sort((a, b) => a.page - b.page || order[a.level] - order[b.level]);
console.log("## 検査");
if (!report.issues.length) console.log("問題なし");
for (const x of report.issues) console.log(`p${x.page} ${x.level} [${x.rule}] ${x.msg}`);
console.log("\n## 行末（語の途中で改行していないか見る）");
for (const l of report.lines) console.log(`p${l.page} ${l.text.join(" ／ ")}`);
console.log("\n## タイトルとリード（通して読む）");
for (const o of report.outline) console.log(`p${o.page} ${o.title}${o.lead ? " ｜ " + o.lead : ""}`);
const errors = report.issues.filter((x) => x.level === "error").length;
console.log(`\nerror ${errors}、warn ${report.issues.filter((x) => x.level === "warn").length}、info ${report.issues.filter((x) => x.level === "info").length}`);
if (errors) Deno.exit(1);
