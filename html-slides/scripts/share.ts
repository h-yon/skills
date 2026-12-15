// 共有用の 1 ファイル版を作る。img/ の画像を data URI に埋め込み、書き出した日時を入れる
// 使い方: deno run -A <skill>/scripts/share.ts [deck.html] [出力のファイル名]
// 出力: out/<出力のファイル名>（省略時は <title> の資料名.html）
import { deckPath, stamp } from "./lib.ts";
import { extname } from "node:path";

const MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml",
};

const { deck, dir, out } = deckPath(Deno.args[0]);
let html = await Deno.readTextFile(deck);

// 外部 URL の画像は埋め込めないので止める（img/ に保存して参照する）
const external = [...html.matchAll(/<img[^>]+src="(https?:[^"]+)"/g)].map((m) => m[1]);
if (external.length) throw new Error(`外部 URL の画像がある。img/ に保存して参照する: ${external.join(", ")}`);

const toData = (p: string) => {
  const mime = MIME[extname(p).toLowerCase()];
  if (!mime) throw new Error(`埋め込めない形式の画像: ${p}`);
  const bytes = Deno.readFileSync(`${dir}/${p}`);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(bin)}`;
};
html = html.replace(/src=(["'])(?:\.\/)?(img\/[^"']+)\1/g, (_, _q, p) => `src="${toData(decodeURI(p))}"`);
const left = [...html.matchAll(/<img[^>]+src=["']?(?!data:)([^"'\s>]+)/g)].map((m) => m[1]);
if (left.length) throw new Error(`埋め込めていない画像が残っている（img/ に置いて参照する）: ${left.join(", ")}`);

// 更新日時を window.__STAMP__ に入れる。表紙と <title> はこの値で描かれる。
// <html> の data-stamp 属性では渡さない（[data-stamp] を書き換える資料側の処理が <html> に当たり、本文が消える）
const s = stamp();
html = html.replace("</head>", `<script>window.__STAMP__ = "${s}"</script>\n</head>`);

const entities: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
// ファイル名に使えない文字は - にする
const title = html.match(/<title>([^<]*)<\/title>/)?.[1].replace(/（[^（）]*更新）$/, "")
  .replace(/&(amp|lt|gt|quot|#39);/g, (e) => entities[e]).replace(/[\/\\:*?"<>|]/g, "-").trim() || "deck";
const name = Deno.args[1] ?? `${title}.html`;
await Deno.mkdir(out, { recursive: true });
await Deno.writeTextFile(`${out}/${name}`, html);
console.log(`${out}/${name}（${(html.length / 1024).toFixed(0)} KB、${s}）`);
