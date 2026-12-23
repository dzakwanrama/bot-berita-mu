const fs = require("fs");
const path = require("path");

const NTFY_TOPIC = process.env.NTFY_TOPIC || "mu-newsroom-dzakwan-2026";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";

const KEYWORDS = [
  "mahasiswa", "kampus", "UKT", "beasiswa", "Kemdiktisaintek",
  "skripsi", "gempa", "banjir", "erupsi", "BMKG",
  "konser", "album baru", "musisi", "anime", "k-pop", "netflix"
];

const BLACKLIST = [
  "judi", "slot", "togel", "sinetron", "jadwal bola",
  "top 3", "top 5", "berita hari ini", "rangkuman", "terpopuler", "vaksin covid"
];

const NATIONAL = [
  "kompas", "detik", "cnn", "tempo", "kumparan", "tirto", "cnbc",
  "antara", "liputan6", "tribun", "republika", "idntimes", "jawapos", "bbc"
];

function detectCategory(text) {
  const t = text.toLowerCase();
  if (/gempa|banjir|erupsi|tsunami|bmkg|longsor/.test(t)) return "BENCANA";
  if (/mahasiswa|kampus|ukt|beasiswa|kemdiktisaintek|skripsi|kip|lpdp/.test(t)) return "KAMPUS";
  if (/konser|album|musisi|band|lagu|tur/.test(t)) return "MUSIK";
  if (/anime|manga|crunchyroll|ghibli/.test(t)) return "ANIME";
  return "K-POP & POP";
}

function decodeXml(str = "") {
  return str
    .replace(/<![CDATA[|]]>/g, "")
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
    const rawTitle = (m.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || "";
    const rawLink = (m.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || "";
    const rawSource = (m.match(/<source[^>]*>([\s\S]*?)<\/source>/) || [])[1] || "Media";
    const title = decodeXml(rawTitle);
    const link = decodeXml(rawLink);
    const source = decodeXml(rawSource);
    if (title && link) items.push({ title, link, source });
  }
  return items;
}

async function fetchTextSafe(url, timeoutMs = 8000) {
  try {
    const res = await fetch(url, {
      redirect: "follow",
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0.0.0" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return "";
    return await res.text();
  } catch {
    return "";
  }
}

async function fetchOgImage(url) {
  const html = await fetchTextSafe(url, 7000);
  if (!html) return "";
  const match =
    html.match(/property=["']og:image["']\s+content=["']([^"']+)["']/i) ||
    html.match(/content=["']([^"']+)["']\s+property=["']og:image["']/i);
  if (match && match[1] && !match[1].includes("google")) return match[1];
  return "";
}

async function runGemini(title, source, category) {
  if (!GEMINI_API_KEY.trim()) return null;
  const prompt = `Kamu editor media anak muda @mahasiswaumum.id. Kategori: ${category}. Judul: "${title}". Sumber: ${source}.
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
    const text = parts
      .filter((p) => !p.thought && p.text)
      .map((p) => p.text)
      .join("\n");
    const lines = text
      .split("\n")
      .map((l) => l.trim().replace(/^[-*\d.)]+\s*/, "").replace(/:/g, ""))
      .filter(Boolean);
    if (lines.length >= 3) {
      return { hl1: lines[0], hl2: lines[1], summary: lines[2] };
    }
  } catch {
    return null;
  }
  return null;
}

async function main() {
  const q = encodeURIComponent(KEYWORDS.join(" OR "));
  const rssUrl = `https://news.google.com/rss/search?q=${q}&hl=id&gl=ID&ceid=ID:id`;
  const rssText = await fetchTextSafe(rssUrl, 10000);
  const entries = parseRSS(rssText);

  let filtered = entries
    .filter((e) => NATIONAL.some((n) => e.source.toLowerCase().includes(n)))
    .filter((e) => !BLACKLIST.some((b) => e.title.toLowerCase().includes(b)))
    .slice(0, 10);

  if (!filtered.length && entries.length) {
    filtered = entries.slice(0, 5);
  }

  const results = [];
  for (const e of filtered) {
    const cleanTitle = e.title.replace(new RegExp(`\\s*[-–|]\\s*${e.source}.*$`, "i"), "").trim() || e.title;
    const category = detectCategory(cleanTitle);
    const image = await fetchOgImage(e.link);
    const ai = await runGemini(cleanTitle, e.source, category);

    const hl1 = (ai?.hl1 || cleanTitle).replace(/:/g, "");
    const hl2 = (ai?.hl2 || `Kabar terbaru dari ${e.source} tentang ${cleanTitle}`).replace(/:/g, "");
    const summary = (ai?.summary || `Dilansir dari ${e.source}, kabar ini sedang ramai jadi perhatian hari ini.`).replace(/:/g, "");

    results.push({
      title: cleanTitle,
      headline: hl1,
      headlineAlt: hl2,
      caption: `${hl1}\n\n${summary}\n\nSumber ${e.source}\nFollow @mahasiswaumum.id buat update berita dan pop culture terbaru.\n\n#mahasiswaumum #${category.toLowerCase().replace(/[^a-z]/g, "")} #beritahariini`,
      source: e.source,
      category,
      score: image ? 7 : 5,
      lang: "ID",
      url: e.link,
      image,
    });
  }

  const dataDir = path.join(process.cwd(), "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const nowWIB = new Date().toLocaleString("id-ID", { timeZone: "Asia/Jakarta" });

  const outPath = path.join(dataDir, "news.json");
  const existing = fs.existsSync(outPath) ? JSON.parse(fs.readFileSync(outPath, "utf8") || "{}") : {};
  const finalItems = results.length ? results : (existing.items || []);

  fs.writeFileSync(
    outPath,
    JSON.stringify({ updatedAt: nowWIB, items: finalItems }, null, 2)
  );

  if (finalItems[0] && NTFY_TOPIC.trim()) {
    try {
      const safeTitle = `[MU Newsroom] ${finalItems.length} Berita`.replace(/[^\x20-\x7E]/g, "");
      await fetch(`https://ntfy.sh/${NTFY_TOPIC.trim()}`, {
        method: "POST",
        headers: {
          Title: safeTitle || "MU Newsroom",
          Tags: "newspaper,zap",
          Click: finalItems[0].url,
        },
        body: `[${finalItems[0].category}] ${finalItems[0].headline}`,
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      // Abaikan error ntfy agar workflow tetap sukses
    }
  }

  console.log(`Selesai! ${finalItems.length} berita tersimpan di data/news.json`);
}

main();
