const CAT_ACCENT = {
  "KAMPUS": { color: "#34D399", tag: "#BeritaKampus" },
  "BENCANA": { color: "#F87171", tag: "#BeritaHariIni" },
  "MUSIK": { color: "#FBBF24", tag: "#InfoMusik" },
  "ANIME": { color: "#60A5FA", tag: "#AnimePop" },
  "K-POP & POP": { color: "#C084FC", tag: "#PopCulture" },
};

let allNews = [];
let activeCat = "SEMUA";

function formatHeadline(text = "") {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 5) {
    return `<strong>${words.slice(0, 3).join(" ")}</strong> <span class="light">${words.slice(3).join(" ")}</span>`;
  }
  return `<strong>${text}</strong>`;
}

function copyText(id, btn) {
  const el = document.getElementById(id);
  navigator.clipboard.writeText(el.value);
  const old = btn.textContent;
  btn.textContent = "Tersalin ✓";
  setTimeout(() => (btn.textContent = old), 1500);
}

function renderNews() {
  const grid = document.getElementById("news-grid");
  const q = document.getElementById("search-input").value.toLowerCase();
  const filtered = allNews.filter((item) => {
    const matchCat = activeCat === "SEMUA" || item.category === activeCat;
    const matchQ =
      (item.headline || "").toLowerCase().includes(q) ||
      (item.source || "").toLowerCase().includes(q) ||
      (item.title || "").toLowerCase().includes(q);
    return matchCat && matchQ;
  });

  if (!filtered.length) {
    grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:3rem;color:#8A909B;border:1px dashed #252830;border-radius:8px;">Belum ada berita yang cocok dengan filter ini.</div>`;
    return;
  }

  grid.innerHTML = filtered
    .map((item, idx) => {
      const cat = CAT_ACCENT[item.category] || { color: "#FFF", tag: "#BeritaHariIni" };
      const check = Number(item.score) > 5 ? "✓ " : "";
      const waText = encodeURIComponent(
        `*${check}[MU NEWSROOM - ${item.category}]*\n\n${item.headline}\nSumber: ${item.source}\nLink: ${item.url}\n\n${item.caption}`
      );
      const thText = encodeURIComponent(item.threadsText || `${item.headline}\n\n${item.url}`);
      const imgSearch = `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(item.title || "")}`;

      return `
      <article class="card">
        <div class="ig-preview">
          ${item.image ? `<img src="${item.image}" referrerpolicy="no-referrer" alt="preview" onerror="this.remove()" />` : ""}
          <div class="scrim-top"></div>
          <div class="scrim-bot"></div>
          <div class="ig-topbar">
            <span style="font-weight:900;font-size:0.78rem;letter-spacing:0.05em;">MU</span>
            <span class="ig-wm">MAHASISWA UMUM</span>
          </div>
          <div class="ig-bottom">
            <p class="ig-hl">${formatHeadline(item.headline)}</p>
            <div class="ig-footer">
              <span class="ig-src">${item.source}</span>
              <span class="ig-hash" style="border-bottom:2px solid ${cat.color}">${cat.tag}</span>
            </div>
          </div>
        </div>

        <div class="meta-row">
          <span class="chip" style="border-left:2px solid ${cat.color};color:#FFF">${item.category}</span>
          <span class="chip">${check}★ ${item.score}</span>
          ${item.lang === "EN→ID" ? `<span class="chip">EN→ID</span>` : ""}
        </div>

        <div class="detail-only">
          <div class="alt-hl"><span>Headline Alternatif</span>${item.headlineAlt || "-"}</div>
          <div class="actions">
            <a class="btn btn-primary" href="https://wa.me/?text=${waText}" target="_blank" rel="noopener">Kirim WA ↗</a>
            <a class="btn" href="https://www.threads.net/intent/post?text=${thText}" target="_blank" rel="noopener">Threads ↗</a>
            <a class="btn" href="${item.url}" target="_blank" rel="noopener">Artikel ↗</a>
            ${item.image ? `<a class="btn" href="${item.image}" target="_blank" rel="noopener">Buka Gambar</a>` : ""}
            <a class="btn" href="${imgSearch}" target="_blank" rel="noopener">Cari Foto ↗</a>
            <button class="btn" onclick="copyText('cap-${idx}', this)">Copy Caption</button>
          </div>
          <textarea id="cap-${idx}" class="caption-box">${item.caption || ""}</textarea>
        </div>
      </article>`;
    })
    .join("");
}

document.querySelectorAll(".pill").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".pill").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    activeCat = btn.dataset.cat;
    renderNews();
  });
});

document.getElementById("search-input").addEventListener("input", renderNews);
document.getElementById("view-mode").addEventListener("change", (e) => {
  document.getElementById("news-grid").className =
    e.target.value === "feed" ? "news-grid feed-mode" : "news-grid detail-mode";
});

fetch("data/news.json?t=" + Date.now())
  .then((r) => r.json())
  .then((data) => {
    allNews = data.items || [];
    document.getElementById("last-updated").textContent = `Update: ${data.updatedAt || "-"}`;
    renderNews();
  })
  .catch(() => {
    document.getElementById("last-updated").textContent = "Menunggu data pertama";
  });
