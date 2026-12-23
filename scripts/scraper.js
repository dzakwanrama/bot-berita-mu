const fs = require("fs");
const path = require("path");

const NTFY_TOPIC = process.env.NTFY_TOPIC || "mu-newsroom-dzakwan-2026";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";

const TOPIC_FEEDS = [
  { cat: "KAMPUS", q: "mahasiswa OR kampus OR UKT OR beasiswa OR Kemdiktisaintek" },
  { cat: "BENCANA", q: "gempa OR banjir OR erupsi OR BMKG OR longsor" },
  { cat: "MUSIK", q: "konser OR album OR musisi OR festival musik" },
  { cat: "ANIME", q: "anime OR manga OR crunchyroll OR ghibli" },
  { cat: "K-POP & POP", q: "k-pop OR drama korea OR film indonesia OR netflix" }
];

const BLACKLIST = [
  "judi", "slot", "togel", "sinetron", "jadwal bola",
  "top 3", "top 5", "berita hari ini", "rangkuman", "terpopuler",
  "vaksin covid", "pengumuman penerima", "pemkab", "bupati"
];

function decodeXml(str = "") {
  return str
    .replace(/<!\[CDATA\[|\]\]>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function parseRSS(xml) {
  const items = [];
  const matches = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
  for (const m of matches) {
    const title = decodeXml((m.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || "");
    const link = decodeXml((m.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || "");
    const source = decodeXml((m.match(/<source[^>]*>([\s\S]*?)<\/source>/) || [])[1] || "Media");
    if (title && link) items.push({ title, link, source });
  }
  return items;
}

async function fetchTextSafe(url, timeoutMs = 9000) {
  try {
    const res = await fetch(url, {
      redirect: "follow",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0.0.0",
        "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8"
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) return "";
    return await res.text();
  } catch {
    return "";
  }
}

async function decodeGoogleNewsUrl(url) {
  if (!url.includes("news.google.com/")) return url;
  try {
    const idMatch = url.match(/\/articles\/([^/?]+)/);
    if (!idMatch) return url;
    const articleId = idMatch[1];

    const html = await fetchTextSafe(`https://news.google.com/articles/${articleId}`, 8000);
    if (!html) return url;

    const sgMatch = html.match(/data-n-a-sg=["']([^"']+)["']/);
    const tsMatch = html.match(/data-n-a-ts=["']([^"']+)["']/);
    if (!sgMatch || !tsMatch) return url;

    const payload = [
      "garturlreq",
      [
        ["X", "X", ["X", "X"], null, null, 1, 1, "US:en", null, 1, null, null, null, null, null, 0, 1],
        "X",
        "X",
        1,
        [1, 1, 1],
        1,
        1,
        null,
        0,
        0,
        null,
        0
      ],
      articleId,
      Number(tsMatch[1]),
      sgMatch[1]
    ];

    const body = `f.req=${encodeURIComponent(JSON.stringify([[["Fbv4je", JSON.stringify(payload)]]]))}`;
    const res = await fetch("https://news.google.com/_/DotsSplashUi/data/batchexecute", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0.0.0"
      },
      body,
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) return url;

    const text = await res.text();
    const resMatch = text.match(/garturlres[\\",]+(https?:\/\/[^"\\]+)/);
    if (resMatch && resMatch[1]) {
      return resMatch[1].replace(/\\u003d/g, "=").replace(/\\u0026/g, "&");
    }
  } catch {}
  return url;
}

async function fetchOgImage(url) {
  const html = await fetchTextSafe(url, 7500);
  if (!html) return "";
  const match =
    html.match(/property=["']og:image(?::secure_url)?["'][^>]*content=["']([^"']+)["']/i) ||
    html.match(/content=["']([^"']+)["'][^>]*property=["']og:image(?::secure_url)?["']/i) ||
    html.match(/name=["']twitter:image["'][^>]*content=["']([^"']+)["']/i);
  if (!match || !match[1]) return "";
  try {
    const full = new URL(decodeXml(match[1]), url).toString();
    const low = full.toLowerCase();
    if (low.includes("google.com") || low.includes("googleusercontent.com") || low.includes("gstatic.com")) {
      return "";
    }
    return full;
  } catch {
    return "";
  }
}

async function runGemini(title, source, category) {
  if (!GEMINI_API_KEY.trim()) return null;
  const prompt = `Kamu editor @mahasiswaumum.id. Kategori: ${category}. Judul: "${title}". Sumber: ${source}.
Tulis 3 baris tanpa nomor, tanpa label, tanpa titik dua (:):
Baris 1: Headline utama gaya Gen Z santai tapi faktual (sentence case)
Baris 2: Headline alternatif
Baris 3: Ringkasan 2 kalimat untuk caption IG`;

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${GEMINI_API_KEY.trim()}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
        signal: AbortSignal.timeout(12000)
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const text = parts.filter((p) => !p.thought && p.text).map((p) => p.text).join("\n");
    const lines = text
      .split("\n")
      .map((l) => l.trim().replace(/^[-*\d.)]+\s*/, "").replace(/:/g, ""))
      .filter(Boolean);
    if (lines.length >= 3) return { hl1: lines[0], hl2: lines[1], summary: lines[2] };
  } catch {}
  return null;
}

async function main() {
  const results = [];
  const seen = new Set();

  for (const feedCfg of TOPIC_FEEDS) {
    const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(feedCfg.q)}&hl=id&gl=ID&ceid=ID:id`;
    const xml = await fetchTextSafe(rssUrl, 10000);
    const entries = parseRSS(xml);

    let countCat = 0;
    for (const e of entries) {
      if (countCat >= 2) break;
      const cleanTitle = e.title.replace(new RegExp(`\\s*[-–|]\\s*${e.source}.*$`, "i"), "").trim() || e.title;
      const key = cleanTitle.toLowerCase();
      if (seen.has(key)) continue;
      if (BLACKLIST.some((b) => key.includes(b))) continue;

      seen.add(key);
      countCat++;

      const realUrl = await decodeGoogleNewsUrl(e.link);
      const image = await fetchOgImage(realUrl);
      const ai = await runGemini(cleanTitle, e.source, feedCfg.cat);
      const hl1 = (ai?.hl1 || cleanTitle).replace(/:/g, "");
      const hl2 = (ai?.hl2 || `Update ${feedCfg.cat.toLowerCase()} dari ${e.source}`).replace(/:/g, "");
      const summary = (ai?.summary || `Dilansir dari ${e.source}, kabar ini sedang ramai dibahas.`).replace(/:/g, "");

      results.push({
        title: cleanTitle,
        headline: hl1,
        headlineAlt: hl2,
        caption: `${hl1}\n\n${summary}\n\nSumber ${e.source}\nFollow @mahasiswaumum.id buat update berita dan pop culture terbaru.\n\n#mahasiswaumum #${feedCfg.cat.toLowerCase().replace(/[^a-z]/g, "")} #beritahariini`,
        source: e.source,
        category: feedCfg.cat,
        score: image ? 7 : 5,
        lang: "ID",
        url: realUrl,
        image
      });
    }
  }

  const dataDir = path.join(process.cwd(), "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const outPath = path.join(dataDir, "news.json");
  const nowWIB = new Date().toLocaleString("id-ID", { timeZone: "Asia/Jakarta" });

  let existingItems = [];
  if (fs.existsSync(outPath)) {
    try {
      existingItems = JSON.parse(fs.readFileSync(outPath, "utf8")).items || [];
    } catch {}
  }

  const finalItems = results.length ? results : existingItems;
  fs.writeFileSync(outPath, JSON.stringify({ updatedAt: nowWIB, items: finalItems }, null, 2));

  if (results[0] && NTFY_TOPIC.trim()) {
    try {
      const safeTitle = `[MU Newsroom] ${results.length} Berita`.replace(/[^\x20-\x7E]/g, "");
      await fetch(`https://ntfy.sh/${NTFY_TOPIC.trim()}`, {
        method: "POST",
        headers: {
          Title: safeTitle || "MU Newsroom",
          Tags: "newspaper,zap",
          Click: results[0].url
        },
        body: `[${results[0].category}] ${results[0].headline}`,
        signal: AbortSignal.timeout(10000)
      });
    } catch {}
  }

  console.log(`Selesai! ${results.length} berita baru (total: ${finalItems.length})`);
}

main();
