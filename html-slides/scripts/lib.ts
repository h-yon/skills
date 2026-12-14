// html-slides のスクリプトが共通で使う部品
import { chromium, type Browser, type Page } from "playwright";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export type Opened = { browser: Browser; page: Page; deck: string; dir: string; out: string };

/** 引数の deck.html（省略時はカレントの deck.html）の絶対パスと、書き出し先 out/ を返す */
export function deckPath(arg?: string): { deck: string; dir: string; out: string } {
  const deck = resolve(arg ?? "deck.html");
  const dir = dirname(deck);
  return { deck, dir, out: `${dir}/out` };
}

/** 書き出しの日時（YYYY-MM-DD HH:MM 更新） */
export function stamp(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())} 更新`;
}

/**
 * deck.html を印刷の原寸で開き、書体が Google Fonts から読めたことを確かめて返す。
 * 書体が読めていなければ例外を投げる（ローカルに入っている同名の書体では通さない）。
 */
export async function openDeck(arg: string | undefined, opts: { scale?: number; stamp?: string } = {}): Promise<Opened> {
  const { deck, dir, out } = deckPath(arg);
  await Deno.mkdir(out, { recursive: true });
  let browser: Browser;
  try {
    browser = await chromium.launch({ channel: "chrome" });
  } catch (e) {
    throw new Error(`Chrome を起動できない。Google Chrome が入っているか、依存が古くないか（scripts で deno outdated）を確かめる\n${e}`);
  }
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: opts.scale ?? 1 });
  if (opts.stamp) await page.addInitScript((s) => { (window as unknown as { __STAMP__: string }).__STAMP__ = s; }, opts.stamp);
  await page.emulateMedia({ media: "print" });
  await page.goto(pathToFileURL(deck).href, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  const missing = await page.evaluate(() => {
    const family = getComputedStyle(document.body).fontFamily.split(",")[0].replace(/["']/g, "").trim();
    const loaded = [...document.fonts].filter((f) => f.family.replace(/["']/g, "") === family && f.status === "loaded").map((f) => f.weight);
    return ["400", "700"].filter((w) => !loaded.includes(w)).map((w) => `${family} ${w}`);
  });
  if (missing.length) {
    await browser.close();
    throw new Error(`書体が Web フォントとして読めていない: ${missing.join(", ")}。ネットワークと Google Fonts の <link> を確かめる`);
  }
  return { browser, page, deck, dir, out };
}

/** フィルムストリップの複製を除いた、本体のページの locator を返す */
export function mainSlides(page: Page) {
  return page.locator("section.slide:not(.strip section.slide)");
}

/** 外部コマンドを実行し、失敗したら標準エラーを添えて例外にする */
export async function run(cmd: string, args: string[]): Promise<void> {
  const r = await new Deno.Command(cmd, { args, stdout: "null", stderr: "piped" }).output();
  if (!r.success) throw new Error(`${cmd} が失敗した: ${new TextDecoder().decode(r.stderr)}`);
}
