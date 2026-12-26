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

// Daftar singkatan/akronim yang wajib tetap KAPITAL semua
const ACRONYMS = new Set([
  "UGM", "UI", "ITB", "ITS", "UNAIR", "UNDIP", "UNPAD", "UB", "UPI", "UNY", "UNS", "UM", "UIN", "IPB",
  "UKT", "KIP", "LPDP", "SNBP", "SNBT", "UTBK", "PPDB", "SKB", "SKS", "KKN", "PKL", "MBKM", "BEM", "KRS",
  "BMKG", "BNPB", "BPBD", "SAR", "BASARNAS", "WIB", "WITA", "WIT", "TNI", "POLRI", "KPK", "OJK", "BI",
  "DPR", "MPR", "DPD", "MA", "MK", "RI", "NKRI", "DKI", "DIY", "AS", "PBB", "WHO", "UNICEF", "UNESCO",
  "PNS", "ASN", "CPNS", "BUMN", "PLN", "BBM", "BPJS", "KTP", "SIM", "STNK", "UU", "PP", "SK", "SE",
  "AI", "IT", "HR", "PR", "CEO", "CFO", "CTO", "UMKM", "GDP", "USD", "IDR", "RPG", "FPS", "PC", "TV",
  "BTS", "NCT", "SVT", "TWICE", "EXO", "TXT", "IVE", "SKZ", "OST", "MV", "CGV", "XXI", "FIFA", "AFC",
  "S1", "S2", "S3", "D3", "D4", "SD", "SMP", "SMA", "SMK", "PTS", "PTN"
]);

function toSmartTitleCase(str = "") {
  if (!str) return "";
  return str
    .trim()
    .split(/\s+/)
    .map((word) => {
      // Pisahkan tanda baca di awal/akhir kata
      const match = word.match(/^([^A-Za-z0-9]*)([A-Za-z0-9'-]+)([^A-Za-z0-9]*)$/);
      if (!match) return word;

      const [, prefix, core, suffix] = match;
      const upper = core.toUpperCase();

      // 1. Jika ada di daftar singkatan -> KAPITAL SEMUA
      if (ACRONYMS.has(upper)) {
        return `${prefix}${upper}${suffix}`;
      }

      // 2. Tangani kata bertanda hubung (misal K-POP, E-KTP)
      if (core.includes("-")) {
        const parts = core.split("-").map((p) => {
          const pu = p.toUpperCase();
          if (ACRONYMS.has(pu)) return pu;
          return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
        });
        return `${prefix}${parts.join("-")}${suffix}`;
      }

      // 3. Jika kata biasa (termasuk ALL CAPS bukan singkatan seperti "KETIKA") -> Kapital awal saja
      const titled = core.charAt(0).toUpperCase() + core.slice(1).toLowerCase();
      return `${prefix}${titled}${suffix}`;
    })
    .join(" ");
}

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

function stripTags(html = "") {
  return decodeXml(html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function parseRSS(xml) {
  const items = [];
  const matches = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
  for (const m of matches) {
    const title = decodeXml((m.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || "");
    const link = decodeXml((m.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || "");
    const source = decodeXml((m.match(/<source[^>]*>([\s\S]*?)<\/source>/) || [])[1] || "Media");
    const description = stripTags((m.match(/<description>([\s\S]*?)<\/description>/) || [])[1] || "");
    if (title && link) items.push({ title, link, source, description });
  }
  return items;
}

async function fetchTextSafe(url, timeoutMs = 9000) {
  try {
    const res = await fetch(url, {
      redirect: "follow",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36",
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
        "X", "X", 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0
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

// Ambil gambar og:image + potongan isi artikel supaya rangkuman caption bisa tuntas
async function fetchArticleMeta(url) {
  const html = await fetchTextSafe(url, 8000);
  if (!html) return { image: "", content: "" };

  let image = "";
  const match =
    html.match(/property=["']og:image(?::secure_url)?["'][^>]*content=["']([^"']+)["']/i) ||
    html.match(/content=["']([^"']+)["'][^>]*property=["']og:image(?::secure_url)?["']/i) ||
    html.match(/name=["']twitter:image["'][^>]*content=["']([^"']+)["']/i);
  if (match && match[1]) {
    try {
      const full = new URL(decodeXml(match[1]), url).toString();
      const low = full.toLowerCase();
      if (!low.includes("google.com") && !low.includes("googleusercontent.com") && !low.includes("gstatic.com")) {
        image = full;
      }
    } catch {}
  }

  const descMatch =
    html.match(/property=["']og:description["'][^>]*content=["']([^"']+)["']/i) ||
    html.match(/name=["']description["'][^>]*content=["']([^"']+)["']/i);
  const desc = descMatch && descMatch[1] ? stripTags(descMatch[1]) : "";

  const pMatches = [...html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
    .map((m) => stripTags(m[1]))
    .filter((t) => t.length >= 60 && !/baca juga|copyright|iklan|cookie|subscribe|newsletter/i.test(t));

  // Ambil 4 paragraf awal + 2 paragraf akhir agar alur awal & penutup berita terbaca lengkap
  const selected =
    pMatches.length > 6
      ? [...pMatches.slice(0, 4), ...pMatches.slice(-2)]
      : pMatches.slice(0, 6);

  const content = [desc, ...selected].filter(Boolean).join(" ").slice(0, 1800);
  return { image, content };
}

// Fallback pencarian gambar teratas #1 dari Google Images (fallback ke Bing jika diblokir)
async function fetchTopSearchImage(query) {
  const cleanQ = encodeURIComponent(query);
  // 1. Coba Google Images (tbm=isch)
  try {
    const html = await fetchTextSafe(`https://www.google.com/search?tbm=isch&q=${cleanQ}`, 8000);
    if (html) {
      const matches = [...html.matchAll(/\["(https?:\/\/[^"]+\.(?:jpg|jpeg|png|webp)(?:\?[^"]*)?)",\d+,\d+\]/gi)];
      for (const m of matches) {
        const u = m[1].replace(/\\u003d/g, "=").replace(/\\u0026/g, "&");
        const low = u.toLowerCase();
        if (low.includes("gstatic.com") || low.includes("google.com") || low.includes("favicon")) continue;
        return u;
      }
    }
  } catch {}

  // 2. Fallback Bing Images
  try {
    const html = await fetchTextSafe(`https://www.bing.com/images/search?q=${cleanQ}`, 8000);
    if (html) {
      const m = html.match(/murl&quot;:&quot;(https?:\/\/[^&]+)&quot;/i);
      if (m && m[1]) return decodeXml(m[1]);
    }
  } catch {}

  return "";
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

async function runGemini(title, articleText, source, category) {
  if (!GEMINI_API_KEY.trim()) return null;
  const prompt = `Kamu editor media anak muda @mahasiswaumum.id.
Kategori: ${category}
Judul: "${title}"
Sumber: ${source}
Isi/konteks berita: "${articleText || title}"

Tugasmu, tulis tepat 3 baris TANPA nomor, TANPA label, TANPA tanda titik dua (:):
Baris 1: Headline utama gaya Gen Z santai tapi faktual, Title Case (kapital awal tiap kata, singkatan seperti UGM/UKT/BMKG tetap kapital semua, kata biasa tidak boleh ALL CAPS).
Baris 2: Headline alternatif dengan gaya yang sama.
Baris 3: Rangkuman TUNTAS dalam 3-4 kalimat (bukan sekadar info sekilas!) yang menjelaskan awal kejadian, inti/fakta penting, sampai dampak atau penutup beritanya dengan jelas dan selesai.`;

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${GEMINI_API_KEY.trim()}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
        signal: AbortSignal.timeout(15000)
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
    if (lines.length >= 3) {
      return {
        hl1: toSmartTitleCase(lines[0]),
        hl2: toSmartTitleCase(lines[1]),
        summary: lines.slice(2).join(" ")
      };
    }
  } catch {}
  return null;
}

// Format teks Threads tanpa link mentah (supaya tidak muncul link rusak)
function makeThreadsText(headline, summary, source) {
  const base = `${headline}\n\n${summary}\n\nSumber ${source}`;
  if (base.length <= 490) return base;
  const maxSummary = Math.max(80, 465 - headline.length - source.length);
  return `${headline}\n\n${summary.slice(0, maxSummary).trim()}...\n\nSumber ${source}`;
}

async function postToThreads(text, imageUrl = "") {
  if (!THREADS_USER_ID.trim() || !THREADS_ACCESS_TOKEN.trim()) {
    console.log("Threads token belum diatur, melewati auto-post Threads.");
    return false;
  }

  try {
    const params = {
      text: text,
      access_token: THREADS_ACCESS_TOKEN.trim()
    };

    // Prioritaskan post dengan GAMBAR (tanpa link mentah)
    if (imageUrl && imageUrl.startsWith("http")) {
      params.media_type = "IMAGE";
      params.image_url = imageUrl;
    } else {
      params.media_type = "TEXT";
    }

    const createRes = await fetch(
      `https://graph.threads.net/v1.0/${THREADS_USER_ID.trim()}/threads`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(params),
        signal: AbortSignal.timeout(15000)
      }
    );
    const createData = await createRes.json();

    // Jika gagal upload gambar (misal gambar diblokir Meta), fallback ke TEXT saja
    if (!createData.id && params.media_type === "IMAGE") {
      console.log("Gagal buat container IMAGE Threads, fallback ke TEXT:", JSON.stringify(createData));
      const retryRes = await fetch(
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
      const retryData = await retryRes.json();
      if (!retryData.id) {
        console.log("Gagal buat container TEXT Threads:", JSON.stringify(retryData));
        return false;
      }
      createData.id = retryData.id;
    } else if (!createData.id) {
      console.log("Gagal buat container Threads:", JSON.stringify(createData));
      return false;
    }

    // Jeda 6 detik agar server Meta selesai memproses gambar/teks
    await new Promise((r) => setTimeout(r, 6000));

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

function normalizeKey(str = "") {
  return str.toLowerCase().replace(/[^a-z0-9]/g, "");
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
      const rawCleanTitle = e.title.replace(new RegExp(`\\s*[-–|]\\s*${e.source}.*$`, "i"), "").trim() || e.title;
      const key = normalizeKey(rawCleanTitle);
      if (seen.has(key)) continue;
      if (BLACKLIST.some((b) => rawCleanTitle.toLowerCase().includes(b))) continue;
      seen.add(key);
      countCat++;
      candidates.push({ ...e, cleanTitle: toSmartTitleCase(rawCleanTitle), category: feedCfg.cat });
    }
  }

  const results = [];
  let savedThumbs = 0;

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const realUrl = await decodeGoogleNewsUrl(c.link);
    const { image: ogUrl, content } = await fetchArticleMeta(realUrl);

    // Jika og:image kosong, pakai gambar teratas #1 dari pencarian Google/Bing
    let finalImageUrl = ogUrl;
    if (!finalImageUrl) {
      finalImageUrl = await fetchTopSearchImage(c.cleanTitle);
    }

    const localThumb = await saveThumbLocally(finalImageUrl, i, thumbsDir);
    if (localThumb) savedThumbs++;

    const articleContext = content || c.description || c.cleanTitle;
    const ai = await runGemini(c.cleanTitle, articleContext, c.source, c.category);

    const hl1 = toSmartTitleCase((ai?.hl1 || c.cleanTitle).replace(/:/g, ""));
    const hl2 = toSmartTitleCase((ai?.hl2 || `Update ${c.category} Dari ${c.source}`).replace(/:/g, ""));
    const summary = (
      ai?.summary ||
      `${c.description ? c.description + " " : ""}Kabar ini menjadi sorotan hari ini dan masyarakat diminta tetap mengikuti perkembangan resminya dari ${c.source}.`
    ).replace(/:/g, "");

    const threadsText = makeThreadsText(hl1, summary, c.source);

    results.push({
      title: c.cleanTitle,
      headline: hl1,
      headlineAlt: hl2,
      caption: `${hl1}\n\n${summary}\n\nSumber ${c.source}\nFollow @mahasiswaumum.id buat update berita dan pop culture terbaru.\n\n#mahasiswaumum #${c.category.toLowerCase().replace(/[^a-z]/g, "")} #beritahariini`,
      threadsText,
      source: c.source,
      category: c.category,
      score: localThumb || finalImageUrl ? 7 : 5,
      lang: "ID",
      url: realUrl,
      image: localThumb || finalImageUrl || "",
      publicImageUrl: finalImageUrl || ""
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

  // Auto-post Threads dengan memori anti-dobel (cek URL & judul ternormalisasi)
  const postedPath = path.join(dataDir, "posted_threads.json");
  let postedLog = [];
  if (fs.existsSync(postedPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(postedPath, "utf8"));
      if (Array.isArray(parsed)) postedLog = parsed;
    } catch {}
  }

  const isAlreadyPosted = (item) => {
    const tKey = normalizeKey(item.title);
    return postedLog.some((p) => {
      if (typeof p === "string") return p === item.url;
      return p.url === item.url || p.titleKey === tKey;
    });
  };

  const freshForThreads = results.find((item) => !isAlreadyPosted(item));
  if (freshForThreads) {
    const ok = await postToThreads(freshForThreads.threadsText, freshForThreads.publicImageUrl);
    if (ok) {
      postedLog.unshift({
        url: freshForThreads.url,
        titleKey: normalizeKey(freshForThreads.title),
        postedAt: nowWIB
      });
      fs.writeFileSync(postedPath, JSON.stringify(postedLog.slice(0, 100), null, 2));
    }
  } else {
    console.log("Belum ada berita baru untuk di-post ke Threads.");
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
