// deck.html を印刷の原寸で PDF にし、ページごとの画像と、10 枚ずつ並べた確認用の画像を作る
// 使い方: deno run -A <skill>/scripts/render.ts [deck.html]
// 出力: out/deck.pdf、out/pages/p-NN.png、out/contact-N.png
import { openDeck, run, stamp } from "./lib.ts";

const { browser, page, out } = await openDeck(Deno.args[0], { stamp: stamp() });
const pdf = `${out}/deck.pdf`;
await page.pdf({ path: pdf, width: "1920px", height: "1080px", printBackground: true });
await browser.close();

const pages = `${out}/pages`;
await Deno.remove(pages, { recursive: true }).catch(() => {});
await Deno.mkdir(pages, { recursive: true });
await run("pdftoppm", ["-png", "-scale-to-x", "1920", "-scale-to-y", "1080", pdf, `${pages}/p`]);

for await (const e of Deno.readDir(out)) if (/^contact-\d+\.png$/.test(e.name)) await Deno.remove(`${out}/${e.name}`);
const num = (n: string) => Number(n.match(/(\d+)\.png$/)?.[1] ?? 0);
const files = [...Deno.readDirSync(pages)].map((e) => e.name).filter((n) => n.endsWith(".png")).sort((a, b) => num(a) - num(b));
for (let i = 0; i < files.length; i += 10) {
  const chunk = files.slice(i, i + 10).map((n) => `${pages}/${n}`);
  await run("montage", [...chunk, "-tile", "2x", "-geometry", "960x540+12+12", "-background", "#D9D7D2", `${out}/contact-${i / 10 + 1}.png`]);
}
console.log(`${files.length} ページ: ${pdf}、${pages}/、contact-1〜${Math.ceil(files.length / 10)}.png`);
