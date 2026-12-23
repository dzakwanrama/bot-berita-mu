const fs = require("fs");
const path = require("path");

const NTFY_TOPIC = process.env.NTFY_TOPIC || "mu-newsroom-dzakwan-2026";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";

const MAX_ITEMS = 10;
const MAX_PER_CATEGORY = 2;
const MIN_SCORE = 6;
const REQUIRE_IMAGE = true; // Ubah ke false kalau mau tetap simpan berita tanpa gambar

const KEYWORDS = [
  "mahasiswa", "kampus", "UKT", "beasiswa", "Kemdiktisaintek", "KIP Kuliah", "LPDP",
  "gempa", "banjir", "erupsi", "BMKG", "peringatan dini",
  "konser", "album baru", "musisi", "festival musik",
  "anime", "manga", "crunchyroll", "studio ghibli",
  "k-pop", "k-drama", "film indonesia", "netflix", "bioskop"
];

const BLACKLIST = [
  "judi", "slot", "togel", "sinetron", "jadwal bola",
  "top 3", "top 5", "berita hari ini", "rangkuman", "terpopuler",
  "vaksin covid", "covid-19", "pengumuman penerima", "daftar pemenang",
  "pemkab", "bupati", "wali kota"
];

const TIER1_MEDIA = ["kompas", "detik", "cnn", "tempo", "antara", "kumparan", "cnbc", "tirto"];
const NATIONAL_MEDIA = TIER1_MEDIA.concat([
  "liputan6", "tribun", "republika", "katadata", "bisnis",
  "mediaindonesia", "sindonews", "okezone", "suara", "viva", "merdeka",
  "idntimes", "jawapos", "bbc", "narasi", "vice"
]);

const VIRAL_SIGNALS = [
  "resmi", "viral", "heboh", "aturan", "kebijakan", "naik", "turun",
  "gratis", "hapus", "wajib", "baru", "batal", "protes", "demo",
  "ukt", "kip", "lpdp", "snbp", "snbt", "darurat", "waspada",
  "tiket", "lineup", "sold out", "rilis", "tayang", "sekuel", "trending"
];

const CATEGORIES = ["KAMPUS", "BENCANA", "MUSIK", "ANIME", "K-POP & POP"];

function detectCategory(text) {
  const t = text.toLowerCase();
  if (/gempa|banjir|erupsi|tsunami|bmkg|longsor|peringatan dini/.test(t)) return "BENCANA";
  if (/mahasiswa|kampus|ukt|beasiswa|kemdiktisaintek|skripsi|kip|lpdp|snbp|snbt/.test(t)) return "KAMPUS";
  if (/konser|album|musisi|band|lagu|tur|festival musik/.test(t)) return "MUSIK";
  if (/anime|manga|crunchyroll|ghibli|shonen/.test(t)) return "ANIME";
  return "K-POP & POP";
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

function parseRSS(xml) {
  const items = [];
  const matches = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
  for (const m of matches) {
    const title = decodeXml((m.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || "");
    const link = decodeXml((m.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || "");
    const source = decodeXml((m.match(/<source[^>]*>([\s\S]*?)<\/source>/) || [])[1] || "Media");
    const desc = decodeXml((m.match(/<description>([\s\S]*?)<\/description>/) || [])[1] || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (title && link) items.push({ title, link, source, desc });
  }
  return items;
}

function isTrustedMedia(source) {
  const s = source.toLowerCase();
  return NATIONAL_MEDIA.some((m) => s.includes(m));
}

function calcScore(text, source, hasImage) {
  const s = source.toLowerCase();
  let score = isTrustedMedia(source) ? 3 : 0;
  if (TIER1_MEDIA.some((m) => s.includes(m))) score += 2;
  for (const sig of VIRAL_SIGNALS) {
    if (text.includes(sig)) score += 1;
  }
  if (hasImage) score += 2;
  if (text.split(/\s+/).length < 6) score -= 2;
  return Math.max(1, score);
}

async function fetchTextSafe(url, timeoutMs = 8000) {
  try {
    const res = await fetch(url, {
      redirect: "follow",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return "";
    return await res.text();
  } catch {
    return "";
  }
}

function normalizeUrl(raw, baseUrl) {
  try {
    const u = new URL(raw.trim(), baseUrl);
    if (u.protocol === "http:" || u.protocol === "https:") return u.toString();
  } catch {}
  return "";
}

function isBadImage(url) {
  const l = url.toLowerCase();
  return (
    l.includes("google.com") ||
    l.includes("googleusercontent.com") ||
    l.includes("gstatic.com") ||
    l.includes("sprite") ||
    l.includes("logo") ||
    l.includes("icon") ||
    l.includes(".svg")
  );
}

async function fetchOgImage(url) {
  const html = await fetchTextSafe(url, 7500);
  if (!html) return "";
  const patterns = [
    /property=["']og:image(?::secure_url|:url)?["'][^>]*content=["']([^"']+)["']/i,
    /content=["']([^"']+)["'][^>]*property=["']og:image(?::secure_url|:url)?["']/i,
    /name=["']twitter:image(?::src)?["'][^>]*content=["']([^"']+)["']/i,
    /content=["']([^"']+)["'][^>]*name=["']twitter:image(?::src)?["']/i,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m && m[1]) {
      const full = normalizeUrl(decodeXml(m[1]), url);
      if (full && !isBadImage(full)) return full;
    }
  }
  return "";
}

async function runGemini(title, source, category, desc) {
  if (!GEMINI_API_KEY.trim()) return null;
  const prompt = `Kamu editor media anak muda @mahasiswaumum.id. Kategori: ${category}. Judul: "${title}". Ringkasan: "${desc.slice(0, 300)}". Sumber: ${source}.
Buat 3 baris tanpa nomor, tanpa label, dan tanpa titik dua (:):
Baris 1: Headline utama gaya Gen Z santai tapi faktual (sentence case)
Baris 2: Headline alternatif
Baris 3: Ringkasan singkat 2 kalimat untuk caption IG.`;

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${GEMINI_API_KEY.trim()}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
        signal: AbortSignal.timeout(12000),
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
  const q = encodeURIComponent(KEYWORDS.join(" OR "));
  const rssUrl = `https://news.google.com/rss/search?q=${q}&hl=id&gl=ID&ceid=ID:id`;
  const rssText = await fetchTextSafe(rssUrl, 10000);
  const entries = parseRSS(rssText);

  const buckets = Object.fromEntries(CATEGORIES.map((c) => [c, []]));
  const seenTitles = new Set();

  for (const e of entries.slice(0, 45)) {
    const cleanTitle = e.title.replace(new RegExp(`\\s*[-–|]\\s*${e.source}.*$`, "i"), "").trim() || e.title;
    const key = cleanTitle.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (!key || seenTitles.has(key)) continue;

    const combined = `${cleanTitle} ${e.desc}`.toLowerCase();
    if (BLACKLIST.some((b) => combined.includes(b))) continue;
    if (!isTrustedMedia(e.source)) continue;

    const image = await fetchOgImage(e.link);
    if (REQUIRE_IMAGE && !image) continue;

    const category = detectCategory(combined);
    const score = calcScore(combined, e.source, Boolean(image));
    if (score < MIN_SCORE) continue;

    seenTitles.add(key);
    buckets[category].push({ e, cleanTitle, category, image, score });
  }

  const picked = [];
  for (const cat of CATEGORIES) {
    buckets[cat].sort((a, b) => b.score - a.score);
    picked.push(...buckets[cat].slice(0, MAX_PER_CATEGORY));
  }
  picked.sort((a, b) => b.score - a.score);
  const finalPool = picked.slice(0, MAX_ITEMS);

  const results = [];
  for (const item of finalPool) {
    const { e, cleanTitle, category, image, score } = item;
    const ai = await runGemini(cleanTitle, e.source, category, e.desc);
    const hl1 = (ai?.hl1 || cleanTitle).replace(/:/g, "");
    const hl2 = (ai?.hl2 || `Kabar terbaru dari ${e.source} tentang ${cleanTitle}`).replace(/:/g, "");
    const summary = (ai?.summary || e.desc || `Dilansir dari ${e.source}, kabar ini sedang ramai jadi perhatian hari ini.`).replace(/:/g, "");

    results.push({
      title: cleanTitle,
      headline: hl1,
      headlineAlt: hl2,
      caption: `${hl1}\n\n${summary}\n\nSumber ${e.source}\nFollow @mahasiswaumum.id buat update berita dan pop culture terbaru.\n\n#mahasiswaumum #${category.toLowerCase().replace(/[^a-z]/g, "")} #beritahariini`,
      source: e.source,
      category,
      score,
      lang: "ID",
      url: e.link,
      image,
    });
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
      const safeTitle = `[MU Newsroom] ${results.length} Berita Terkurasi`.replace(/[^\x20-\x7E]/g, "");
      await fetch(`https://ntfy.sh/${NTFY_TOPIC.trim()}`, {
        method: "POST",
        headers: {
          Title: safeTitle || "MU Newsroom",
          Tags: "newspaper,zap",
          Click: results[0].url,
        },
        body: `[${results[0].category} | ★${results[0].score}] ${results[0].headline}`,
        signal: AbortSignal.timeout(10000),
      });
    } catch {}
  }

  console.log(`Selesai! ${results.length} berita baru lolos kurasi (total tersimpan: ${finalItems.length}).`);
}

main();
