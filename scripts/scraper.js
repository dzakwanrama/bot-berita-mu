const fs = require("fs");
const path = require("path");

const NTFY_TOPIC = process.env.NTFY_TOPIC || "mu-newsroom-dzakwan-2026";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";

const KEYWORDS = ["mahasiswa", "kampus", "UKT", "beasiswa", "Kemdiktisaintek", "skripsi", "gempa", "banjir", "konser", "anime", "k-pop", "netflix"];
const BLACKLIST = ["judi", "slot", "togel", "sinetron", "jadwal bola", "top 3", "berita hari ini", "rangkuman", "vaksin covid"];
const NATIONAL = ["kompas", "detik", "cnn", "tempo", "kumparan", "tirto", "cnbc", "antara", "liputan6", "tribun", "republika", "idntimes", "jawapos"];

function detectCategory(text) {
  const t = text.toLowerCase();
  if (/gempa|banjir|erupsi|tsunami|bmkg/.test(t)) return "BENCANA";
  if (/mahasiswa|kampus|ukt|beasiswa|kemdiktisaintek|skripsi|kip|lpdp/.test(t)) return "KAMPUS";
  if (/konser|album|musisi|band|lagu|tur/.test(t)) return "MUSIK";
  if (/anime|manga|crunchyroll|ghibli/.test(t)) return "ANIME";
  return "K-POP & POP";
}

function parseRSS(xml) {
  const items = [];
  const matches = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
  for (const m of matches) {
    const title = (m.match(/<title>(.*?)<\/title>/) || [])[1]?.replace(/<!\[CDATA\[|\]\]>/g, "").trim() || "";
    const link = (m.match(/<link>(.*?)<\/link>/) || [])[1]?.trim() || "";
    const source = (m.match(/<source[^>]*>(.*?)<\/source>/) || [])[1]?.trim() || "Media";
    if (title && link) items.push({ title, link, source });
  }
  return items;
}

async function fetchOgImage(url) {
  try {
    const res = await fetch(url, {
      redirect: "follow",
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0.0.0" },
      signal: AbortSignal.timeout(7000),
    });
    const html = await res.text();
    const match = html.match(/property=["']og:image["']\s+content=["']([^"']+)["']/i) ||
                  html.match(/content=["']([^"']+)["']\s+property=["']og:image["']/i);
    if (match && match[1] && !match[1].includes("google")) return match[1];
  } catch {}
  return "";
}

async function runGemini(title, source, category) {
  if (!GEMINI_API_KEY) return null;
  const prompt = `Kamu editor media anak muda @mahasiswaumum.id. Kategori: ${category}. Judul: "${title}". Sumber: ${source}.
Buat 3 baris tanpa nomor/label/tanda titik dua (:):
Baris 1: Headline utama gaya Gen Z santai tapi faktual (sentence case)
Baris 2: Headline alternatif
Baris 3: Ringkasan singkat 2 kalimat untuk caption IG.`;
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${GEMINI_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
      }
    );
    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    const lines = text.split("\n").map((l) => l.trim().replace(/^[-*\d.]+\s*/, "").replace(/:/g, "")).filter(Boolean);
    if (lines.length >= 3) return { hl1: lines[0], hl2: lines[1], summary: lines[2] };
  } catch {}
  return null;
}

async function main() {
  const q = encodeURIComponent(KEYWORDS.join(" OR "));
  const rssUrl = `https://news.google.com/rss/search?q=${q}&hl=id&gl=ID&ceid=ID:id`;
  const rssText = await (await fetch(rssUrl)).text();
  const entries = parseRSS(rssText);

  const filtered = entries
    .filter((e) => NATIONAL.some((n) => e.source.toLowerCase().includes(n)))
    .filter((e) => !BLACKLIST.some((b) => e.title.toLowerCase().includes(b)))
    .slice(0, 10);

  const results = [];
  for (const e of filtered) {
    const cleanTitle = e.title.replace(new RegExp(`\\s*[-–|]\\s*${e.source}.*$`, "i"), "").trim();
    const category = detectCategory(cleanTitle);
    const image = await fetchOgImage(e.link);
    const ai = await runGemini(cleanTitle, e.source, category);
    const hl1 = ai?.hl1 || cleanTitle;
    const hl2 = ai?.hl2 || `Kabar terbaru dari ${e.source}: ${cleanTitle}`;
    const summary = ai?.summary || `Dilansir dari ${e.source}, kabar ini sedang ramai jadi perhatian hari ini.`;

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

  fs.mkdirSync(path.join(process.cwd(), "data"), { recursive: true });
  const nowWIB = new Date().toLocaleString("id-ID", { timeZone: "Asia/Jakarta" });
  fs.writeFileSync("data/news.json", JSON.stringify({ updatedAt: nowWIB, items: results }, null, 2));

  if (results[0]) {
    await fetch(`https://ntfy.sh/${NTFY_TOPIC}`, {
      method: "POST",
      headers: {
        Title: `MU Newsroom - ${results.length} Berita Baru`,
        Tags: "newspaper,zap",
        Click: results[0].url,
      },
      body: `[${results[0].category}] ${results[0].headline}`,
    });
  }
  console.log(`Selesai! ${results.length} berita tersimpan ke data/news.json`);
}

main();
