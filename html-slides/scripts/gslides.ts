// deck.html の各ページを、HTML の要素ごとに図形とテキストボックスに置き換えた .pptx にする（Google スライドに変換する前提）
// 背景色か枠線のある要素は四角形（角丸）、文字は HTML で折り返している位置で改行したテキストボックスにする
// img、svg、疑似要素で描いた部品だけは、3 倍の解像度で撮った画像にする
// 使い方: deno run -A <skill>/scripts/gslides.ts [deck.html]
// 出力: out/deck.pptx（zip -9 で詰め直したもの）、out/gslides-parts/（画像にした部品）
import pptxgenModule from "pptxgenjs";
import { mainSlides, openDeck, run, stamp } from "./lib.ts";

// Google スライドに変換したときの補正。行間は倍率で指定する（pt の固定値だと行が重なる）
// LINE Seed JP では、0.83 で HTML と同じ行の位置になり、字幅も HTML と同じだった（2026-12）。
// 書体を変えたときは、字幅の広がる書体（Noto Sans JP など）でも折り返さないよう、テキストボックスに余裕を残す
const LINE_SPACING = 0.83;
const WIDTH_EXTRA = 0.12;

type Rgba = { hex: string; a: number };
type Run = { style: { color: string; a: number; bold: boolean; size: number; face: string; strike: boolean; underline: string | null; hl: string | null }; text: string; br: boolean };
type Item =
  | { kind: "shape"; x: number; y: number; w: number; h: number; radius: number; fill: Rgba | null; line: (Rgba & { w: number; dash: string }) | null; late?: boolean }
  | { kind: "image"; x: number; y: number; w: number; h: number; late?: boolean }
  | { kind: "text"; x: number; y: number; w: number; h: number; align: "left" | "center" | "right"; lh: number; size: number; runs: Run[] };

const { browser, page, out } = await openDeck(Deno.args[0], { scale: 3, stamp: stamp() });
const parts = `${out}/gslides-parts`;
await Deno.remove(parts, { recursive: true }).catch(() => {});
await Deno.mkdir(parts, { recursive: true });

// Deno は pptxgenjs の型を CommonJS として読み、クラスを default の一段下に見る。実行時の default はクラスそのもの
type Pres = InstanceType<typeof pptxgenModule.default>;
const PptxGenJS = pptxgenModule as unknown as new () => Pres;
const pptx = new PptxGenJS();
pptx.layout = "LAYOUT_WIDE";
const PX = 13.333 / 1920; // 1920px を 13.333 インチに
const PT = 0.5; // 1px を 0.5pt に
const slides = mainSlides(page);
const count = await slides.count();
const warnings: string[] = [];

for (let i = 0; i < count; i++) {
  const sec = slides.nth(i);
  const { items, pseudo } = await sec.evaluate((s): { items: Item[]; pseudo: string[] } => {
    const base = s.getBoundingClientRect();
    // rgb(…) と color(srgb …)（color-mix の結果）の両方を読む
    const rgba = (c: string): Rgba | null => {
      const srgb = c.startsWith("color(srgb");
      const m = c.match(/[\d.]+/g);
      if (!m || c === "transparent") return null;
      const v = m.map(Number);
      const [r, g, b] = (srgb ? v.slice(0, 3).map((x) => x * 255) : v.slice(0, 3));
      const a = c.includes("/") || (!srgb && v.length > 3) ? v[3] : 1;
      return { hex: [r, g, b].map((x) => Math.round(x).toString(16).padStart(2, "0")).join(""), a };
    };
    const opacityOf = (el: Element) => {
      let o = 1;
      for (let e: Element | null = el; e && e !== s.parentElement; e = e.parentElement) o *= Number(getComputedStyle(e).opacity);
      return o;
    };
    type Rect = { l: number; t: number; rr: number; b: number };
    const clipOf = (el: Element): Rect => {
      let r = { l: base.left, t: base.top, rr: base.right, b: base.bottom };
      for (let e = el.parentElement; e && e !== s.parentElement; e = e.parentElement) {
        const cs = getComputedStyle(e);
        if (cs.overflowX !== "visible" || cs.overflowY !== "visible") {
          const er = e.getBoundingClientRect();
          r = { l: Math.max(r.l, er.left), t: Math.max(r.t, er.top), rr: Math.min(r.rr, er.right), b: Math.min(r.b, er.bottom) };
        }
      }
      return r;
    };
    const rel = (r: Rect) => ({ x: r.l - base.left, y: r.t - base.top, w: r.rr - r.l, h: r.b - r.t });
    const intersect = (rect: { left: number; top: number; right: number; bottom: number }, c: Rect): Rect =>
      ({ l: Math.max(rect.left, c.l), t: Math.max(rect.top, c.t), rr: Math.min(rect.right, c.rr), b: Math.min(rect.bottom, c.b) });
    const hidden = (el: Element) => {
      const cs = getComputedStyle(el);
      return cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0;
    };
    const hasPseudo = (el: Element, p: string) => {
      const ps = getComputedStyle(el, p);
      return ps.content !== "none" && ps.content !== "normal" && ps.display !== "none";
    };
    // インラインの背景色か、マーカーのような単色を含むグラデーションを、文字の highlight にする
    const highlightOf = (cs: CSSStyleDeclaration): string | null => {
      const b = rgba(cs.backgroundColor);
      if (b && b.a > 0) return b.hex;
      const g = cs.backgroundImage.match(/(rgba?\([^)]*\)|color\(srgb[^)]*\))/g)?.map(rgba).filter((c) => c && c.a > 0);
      return g?.length ? g[g.length - 1]!.hex : null;
    };
    const items: Item[] = [];
    const pseudo: string[] = [];
    const asImage = new Set<Element>();
    const isInlineEl = (c: Element) => getComputedStyle(c).display === "inline" || c.tagName === "BR";
    const label = (el: Element) => `<${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).join(".") : ""}>`;

    // 画像にする要素：img、svg、流れの中に疑似要素の中身がある要素
    for (const el of s.querySelectorAll("*")) {
      if ([...asImage].some((a) => a.contains(el))) continue;
      if (hidden(el)) continue;
      const inFlow = ["::before", "::after"].some((p) => hasPseudo(el, p) && getComputedStyle(el, p).position !== "absolute");
      if (inFlow) pseudo.push(`${label(el)} は流れの中に疑似要素があるので、要素ごと画像になる（中の文字は直せない）`);
      if (["IMG", "CANVAS"].includes(el.tagName) || el instanceof SVGSVGElement || inFlow) asImage.add(el);
    }

    // outline（注目させる枠）は、線だけの角丸の図形として上に重ねる
    const pushOutline = (el: Element, rect: DOMRect) => {
      const cs = getComputedStyle(el);
      const ow = parseFloat(cs.outlineWidth) || 0;
      if (cs.outlineStyle === "none" || ow <= 0) return;
      const oc = rgba(cs.outlineColor);
      if (!oc || oc.a === 0) return;
      const off = (parseFloat(cs.outlineOffset) || 0) + ow / 2;
      items.push({
        kind: "shape", late: true, radius: (parseFloat(cs.borderTopLeftRadius) || 0) + off, fill: null,
        x: rect.left - base.left - off, y: rect.top - base.top - off, w: rect.width + off * 2, h: rect.height + off * 2,
        line: { hex: oc.hex, a: oc.a * opacityOf(el), w: ow, dash: "solid" },
      });
    };
    const walk = (el: Element, consumed = false) => {
      if (hidden(el)) return;
      const rect = el.getBoundingClientRect();
      const clip = clipOf(el);
      const r = intersect(rect, clip);
      if (asImage.has(el)) {
        if (r.rr - r.l > 0.5 && r.b - r.t > 0.5) items.push({ kind: "image", ...rel(r) });
        pushOutline(el, rect);
        return;
      }
      const cs = getComputedStyle(el);
      const op = opacityOf(el);
      if (el !== s && !consumed && r.rr - r.l > 0.5 && r.b - r.t > 0.5 && cs.display !== "inline") {
        const bg = rgba(cs.backgroundColor);
        const sides = (["Top", "Right", "Bottom", "Left"] as const).map((k) => {
          const w = parseFloat(cs.getPropertyValue(`border-${k.toLowerCase()}-width`)) || 0;
          const c = rgba(cs.getPropertyValue(`border-${k.toLowerCase()}-color`));
          const st = cs.getPropertyValue(`border-${k.toLowerCase()}-style`);
          return { k, c, st, w: st === "none" || !c || c.a === 0 ? 0 : w };
        });
        const uniform = sides.every((b) => b.w === sides[0].w && b.c?.hex === sides[0].c?.hex && b.st === sides[0].st);
        const radius = parseFloat(cs.borderTopLeftRadius) || 0;
        const hasFill = !!bg && bg.a > 0;
        if (hasFill || (uniform && sides[0].w > 0)) {
          items.push({
            kind: "shape", ...rel(r), radius,
            fill: hasFill ? { hex: bg!.hex, a: bg!.a * op } : null,
            line: uniform && sides[0].w > 0 ? { hex: sides[0].c!.hex, a: sides[0].c!.a * op, w: sides[0].w, dash: sides[0].st === "dashed" ? "dash" : sides[0].st === "dotted" ? "sysDot" : "solid" } : null,
          });
        }
        if (!uniform) {
          for (const b of sides) {
            if (b.w <= 0) continue;
            const R = rel(r);
            const bar = b.k === "Top" ? { x: R.x, y: R.y, w: R.w, h: b.w } : b.k === "Bottom" ? { x: R.x, y: R.y + R.h - b.w, w: R.w, h: b.w } : b.k === "Left" ? { x: R.x, y: R.y, w: b.w, h: R.h } : { x: R.x + R.w - b.w, y: R.y, w: b.w, h: R.h };
            items.push({ kind: "shape", ...bar, radius: 0, fill: { hex: b.c!.hex, a: b.c!.a * op }, line: null });
          }
        }
      }
      // 文字：直下にテキストがある要素を 1 つのテキストボックスにし、インラインの子は同じ箱の run にする
      const directText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim());
      if (directText && !consumed) {
        const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
        const runs: (Run & { key: string })[] = [];
        let lineBottom: number | null = null;
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
          acceptNode: (n) => n.nodeType === 1 && n !== el && (asImage.has(n as Element) || !isInlineEl(n as Element)) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
        });
        const cr = document.createRange();
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          if (n.nodeType === 1) {
            if ((n as Element).tagName === "BR" && runs.length) { runs[runs.length - 1].br = true; lineBottom = null; }
            continue;
          }
          // ページ間リンクは押せないので、下線を外したただの文字にする
          const p = n.parentElement!;
          const inPref = !!p.closest("a.pref");
          const ps = getComputedStyle(p);
          const col = rgba(ps.color)!;
          const deco = inPref ? "none" : ps.textDecorationLine;
          let hl: string | null = null;
          for (let e: Element | null = p; e && e !== el.parentElement; e = e.parentElement) {
            if (getComputedStyle(e).display !== "inline") break;
            hl = highlightOf(getComputedStyle(e));
            if (hl) break;
          }
          const style = {
            color: col.hex, a: col.a * op, bold: Number(ps.fontWeight) >= 600, size: parseFloat(ps.fontSize),
            face: ps.fontFamily.split(",")[0].replace(/["']/g, "").trim(),
            strike: deco.includes("line-through"), underline: deco.includes("underline") ? rgba(ps.textDecorationColor)?.hex ?? null : null, hl,
          };
          const key = JSON.stringify(style);
          const txt = n.textContent!;
          for (let k = 0; k < txt.length; k++) {
            cr.setStart(n, k);
            cr.setEnd(n, k + 1);
            const c = cr.getClientRects()[0];
            if (!c || c.width === 0) continue;
            box.left = Math.min(box.left, c.left); box.top = Math.min(box.top, c.top); box.right = Math.max(box.right, c.right); box.bottom = Math.max(box.bottom, c.bottom);
            // HTML で詰められる空白（全角スペースは含まない）だけを 1 つの半角スペースにする
            const ch = /[ \t\n\r\f]/.test(txt[k]) ? " " : txt[k];
            // 前の文字の下端より下から始まる文字で、HTML が折り返した位置とみなして改行を入れる
            const newLine: boolean = lineBottom !== null && c.top >= lineBottom - 2;
            lineBottom = newLine || lineBottom === null ? c.bottom : Math.max(lineBottom, c.bottom);
            if (newLine && runs.length) runs[runs.length - 1].br = true;
            const last = runs[runs.length - 1];
            if (last && !last.br && last.key === key) last.text += ch;
            else runs.push({ key, style, text: ch, br: false });
          }
        }
        for (const r2 of runs) r2.text = r2.text.replace(/ +/g, " ");
        runs.forEach((r2, k) => {
          if (k === 0 || runs[k - 1].br) r2.text = r2.text.replace(/^ +/, "");
          if (r2.br || k === runs.length - 1) r2.text = r2.text.replace(/ +$/, "");
        });
        const kept = runs.filter((r2) => r2.text || r2.br);
        const t = intersect(box, clip);
        if (kept.some((r2) => r2.text) && t.rr - t.l > 0 && t.b - t.t > 0) {
          const centered = Math.abs((box.left - rect.left) - (rect.right - box.right)) < 3 && rect.width - (box.right - box.left) > 4;
          const align = cs.textAlign === "center" || centered ? "center" : cs.textAlign === "right" || cs.textAlign === "end" ? "right" : "left";
          const lh = cs.lineHeight === "normal" ? parseFloat(cs.fontSize) * 1.4 : parseFloat(cs.lineHeight);
          items.push({ kind: "text", ...rel(t), align, lh, size: parseFloat(cs.fontSize), runs: kept.map(({ style, text, br }) => ({ style, text, br })) });
        }
      }
      const holder = directText && !consumed;
      for (const c of el.children) walk(c, consumed || (holder && isInlineEl(c)));
      pushOutline(el, rect);
      // 絶対配置の疑似要素（矢じり、カーソル、トグルのつまみ）は、あとで画像にする
      for (const p of ["::before", "::after"]) {
        if (!hasPseudo(el, p)) continue;
        const ps = getComputedStyle(el, p);
        if (ps.position !== "absolute") continue;
        const pr = { left: rect.left + parseFloat(ps.left), top: rect.top + parseFloat(ps.top) };
        const pw = parseFloat(ps.width) + parseFloat(ps.borderLeftWidth) + parseFloat(ps.borderRightWidth);
        const ph = parseFloat(ps.height) + parseFloat(ps.borderTopWidth) + parseFloat(ps.borderBottomWidth);
        const q = intersect({ left: pr.left, top: pr.top, right: pr.left + pw, bottom: pr.top + ph }, clip);
        if (q.rr - q.l > 0.5 && q.b - q.t > 0.5) items.push({ kind: "image", late: true, ...rel(q) });
      }
    };
    walk(s);
    return { items, pseudo };
  });
  for (const w of pseudo) warnings.push(`p${i + 1}: ${w}`);

  const origin = await sec.evaluate((s) => { const r = s.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY }; });
  const slide = pptx.addSlide();
  let n = 0;
  const ordered = [...items.filter((it) => !("late" in it && it.late)), ...items.filter((it) => "late" in it && it.late)];
  for (const it of ordered) {
    const pos = { x: it.x * PX, y: it.y * PX, w: it.w * PX, h: it.h * PX };
    if (it.kind === "shape") {
      const r = Math.min(it.radius, it.w / 2, it.h / 2);
      slide.addShape(r > 0.5 ? pptx.ShapeType.roundRect : pptx.ShapeType.rect, {
        ...pos,
        ...(r > 0.5 ? { rectRadius: r * PX } : {}),
        fill: it.fill ? { color: it.fill.hex, transparency: Math.round((1 - it.fill.a) * 100) } : { type: "none" },
        line: it.line ? { color: it.line.hex, width: it.line.w * PT, dashType: it.line.dash as "solid", transparency: Math.round((1 - it.line.a) * 100) } : { type: "none" },
      });
    } else if (it.kind === "image") {
      const file = `${parts}/p${String(i + 1).padStart(2, "0")}-${String(++n).padStart(3, "0")}.png`;
      await page.screenshot({ path: file, fullPage: true, clip: { x: origin.x + it.x, y: origin.y + it.y, width: it.w, height: it.h } });
      slide.addImage({ path: file, ...pos });
    } else {
      // 字幅が広がる書体に変えても折り返さないよう、揃えと反対の側に余裕を取る。余裕はスライドの外に出さない
      const room = it.align === "right" ? it.x : it.align === "center" ? 2 * Math.min(it.x, 1920 - it.x - it.w) : 1920 - it.x - it.w;
      const extra = Math.max(0, Math.min(Math.max(it.w * WIDTH_EXTRA, 24), room));
      const x = it.align === "right" ? it.x - extra : it.align === "center" ? it.x - extra / 2 : it.x;
      const textRuns = it.runs.map((r) => ({
        text: r.text,
        options: {
          color: r.style.color, transparency: Math.round((1 - r.style.a) * 100), bold: r.style.bold, fontSize: r.style.size * PT, fontFace: r.style.face,
          ...(r.style.strike ? { strike: "sngStrike" as const } : {}),
          ...(r.style.underline ? { underline: { style: "sng" as const, color: r.style.underline } } : {}),
          ...(r.style.hl ? { highlight: r.style.hl } : {}),
          ...(r.br ? { breakLine: true } : {}),
        },
      }));
      slide.addText(textRuns, {
        x: x * PX, y: it.y * PX, w: (it.w + extra) * PX, h: it.h * PX,
        align: it.align, valign: "top", margin: 0, fit: "none", wrap: true,
        lineSpacingMultiple: Math.max(1, (it.lh / it.size) * LINE_SPACING), paraSpaceAfter: 0, paraSpaceBefore: 0,
      });
    }
  }
  console.log(`p${i + 1}: 図形 ${items.filter((x) => x.kind === "shape").length}、文字 ${items.filter((x) => x.kind === "text").length}、画像 ${n}`);
}
await browser.close();

// pptxgenjs の .pptx は無圧縮なので、zip -9 で詰め直す
const raw = `${out}/deck.raw.pptx`;
await pptx.writeFile({ fileName: raw });
const tmp = await Deno.makeTempDir();
await run("unzip", ["-q", raw, "-d", tmp]);
const dest = `${out}/deck.pptx`;
await Deno.remove(dest).catch(() => {});
await new Deno.Command("zip", { args: ["-q", "-X", "-9", "-r", dest, "."], cwd: tmp }).output();
await Deno.remove(tmp, { recursive: true });
await Deno.remove(raw);
for (const w of warnings) console.warn(`warn ${w}`);
const kb = (p: string) => (Deno.statSync(p).size / 1024).toFixed(0);
console.log(`${dest}（${kb(dest)} KB）`);
