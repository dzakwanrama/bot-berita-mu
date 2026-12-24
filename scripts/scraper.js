const fs = require("fs");
const path = require("path");

const NTFY_TOPIC = process.env.NTFY_TOPIC || "mu-newsroom-dzakwan-2026";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const THREADS_USER_ID = process.env.THREADS_USER_ID || "";
const THREADS_ACCESS_TOKEN = process.env.THREADS_ACCESS_TOKEN || "";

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

// --- DECODER GOOGLE NEWS DARI PERBAIKAN TEMANMU ---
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

async function saveThumbLocally(imgUrl, index, thumbsDir) {
  if (!imgUrl) return "";
  try {
    const res = await fetch(imgUrl, {
      redirect: "follow",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0.0.0",
        "Referer": new URL(imgUrl).origin + "/"
      },
      signal: AbortSignal.timeout(9000)
    });
    if (!res.ok) return "";
    const ctype = (res.headers.get("content-type") || "").toLowerCase();
    if (!ctype.startsWith("image/")) return "";
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 2000 || buf.length > 2_500_000) return "";
    const ext = ctype.includes("png") ? "png" : ctype.includes("webp") ? "webp" : "jpg";
    const filename = `item_${index}.${ext}`;
    fs.writeFileSync(path.join(thumbsDir, filename), buf);
    return `data/thumbs/${filename}`;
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

function makeThreadsText(headline, summary, source, url) {
  const base = `${headline}\n\n${summary}\n\nSumber: ${source}\n${url}`;
  if (base.length <= 490) return base;
  const maxSummary = Math.max(0, 460 - headline.length - source.length - url.length);
  return `${headline}\n\n${summary.slice(0, maxSummary)}...\n\nSumber: ${source}\n${url}`;
}

async function postToThreads(text) {
  if (!THREADS_USER_ID.trim() || !THREADS_ACCESS_TOKEN.trim()) {
    console.log("Threads token belum diatur, melewati auto-post Threads.");
    return false;
  }
  try {
    const createRes = await fetch(
      `https://graph.threads.net/v1.0/${THREADS_USER_ID.trim()}/threads`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          media_type: "TEXT",
          text: text,
          access_token: THREADS_ACCESS_TOKEN.trim()
        }),
        signal: AbortSignal.timeout(15000)
      }
    );
    const createData = await createRes.json();
    if (!createData.id) {
      console.log("Gagal buat container Threads:", JSON.stringify(createData));
      return false;
    }

    // Jeda 5 detik agar container selesai diproses oleh server Meta
    await new Promise((r) => setTimeout(r, 5000));

    const pubRes = await fetch(
      `https://graph.threads.net/v1.0/${THREADS_USER_ID.trim()}/threads_publish`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          creation_id: createData.id,
          access_token: THREADS_ACCESS_TOKEN.trim()
        }),
        signal: AbortSignal.timeout(15000)
      }
    );
    const pubData = await pubRes.json();
    if (pubData.id) {
      console.log("Auto-post Threads sukses! ID:", pubData.id);
      return true;
    } else {
      console.log("Gagal publish Threads:", JSON.stringify(pubData));
      return false;
    }
  } catch (err) {
    console.log("Error Threads API:", err.message);
    return false;
  }
}

async function main() {
  const dataDir = path.join(process.cwd(), "data");
  const thumbsDir = path.join(dataDir, "thumbs");
  fs.mkdirSync(thumbsDir, { recursive: true });

  const candidates = [];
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
      candidates.push({ ...e, cleanTitle, category: feedCfg.cat });
    }
  }

  const results = [];
  let savedThumbs = 0;

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const realUrl = await decodeGoogleNewsUrl(c.link);
    const ogUrl = await fetchOgImage(realUrl);
    const localThumb = await saveThumbLocally(ogUrl, i, thumbsDir);
    if (localThumb) savedThumbs++;

    const ai = await runGemini(c.cleanTitle, c.source, c.category);
    const hl1 = (ai?.hl1 || c.cleanTitle).replace(/:/g, "");
    const hl2 = (ai?.hl2 || `Update ${c.category.toLowerCase()} dari ${c.source}`).replace(/:/g, "");
    const summary = (ai?.summary || `Dilansir dari ${c.source}, kabar ini sedang ramai dibahas.`).replace(/:/g, "");
    const threadsText = makeThreadsText(hl1, summary, c.source, realUrl);

    results.push({
      title: c.cleanTitle,
      headline: hl1,
      headlineAlt: hl2,
      caption: `${hl1}\n\n${summary}\n\nSumber ${c.source}\nFollow @mahasiswaumum.id buat update berita dan pop culture terbaru.\n\n#mahasiswaumum #${c.category.toLowerCase().replace(/[^a-z]/g, "")} #beritahariini`,
      threadsText,
      source: c.source,
      category: c.category,
      score: localThumb || ogUrl ? 7 : 5,
      lang: "ID",
      url: realUrl,
      image: localThumb || ogUrl || ""
    });
  }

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

   // Baca riwayat link yang sudah pernah di-post ke Threads
  const postedPath = path.join(dataDir, "posted_threads.json");
  let postedUrls = [];
  if (fs.existsSync(postedPath)) {
    try {
      postedUrls = JSON.parse(fs.readFileSync(postedPath, "utf8"));
    } catch {}
  }

  // Cari 1 berita terbaru yang BELUM pernah di-post ke Threads
  const freshForThreads = results.find((item) => !postedUrls.includes(item.url));

  if (freshForThreads) {
    const ok = await postToThreads(freshForThreads.threadsText);
    if (ok) {
      postedUrls.unshift(freshForThreads.url);
      // Simpan maksimal 100 riwayat terakhir agar file tetap ringan
      fs.writeFileSync(postedPath, JSON.stringify(postedUrls.slice(0, 100), null, 2));
    }
  } else {
    console.log("Belum ada berita baru untuk di-post ke Threads.");
  }

  // Auto-post 1 berita teratas ke Threads
  if (results[0]) {
    await postToThreads(results[0].threadsText);
  }

  // Kirim notifikasi ke ntfy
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

  console.log(`Selesai! ${results.length} berita, ${savedThumbs} thumbnail tersimpan di data/thumbs/`);
}

main();
