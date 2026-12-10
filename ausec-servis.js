// AUSEC Kick Yayın Paketi - Tek Servis (Kick + Streamlabs/ByNoGame + Liderlik + OBS + Güncelleyici)
const http = require("http");
const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");

const DIZIN = __dirname;
const AYAR_YOL = path.join(DIZIN, "ayarlar.json");
const LIDERLIK_YOL = path.join(DIZIN, "liderlik.json");
const VARSAYILAN_AYAR = {
  surum: "1.3.0",
  port: 8787,
  kanal_adi: "ausec",
  chatroom_id: "25980531",
  kanal_id: "26268843",
  guncelleme_url: "",
  streamlabs_token: ""
};

function ayarOku() {
  try {
    if (fs.existsSync(AYAR_YOL)) {
      return Object.assign({}, VARSAYILAN_AYAR, JSON.parse(fs.readFileSync(AYAR_YOL, "utf8")));
    }
  } catch (e) {
    console.log("! ayarlar.json okunamadı, varsayılan kullanılıyor:", e.message);
  }
  fs.writeFileSync(AYAR_YOL, JSON.stringify(VARSAYILAN_AYAR, null, 2), "utf8");
  return Object.assign({}, VARSAYILAN_AYAR);
}

function ayarKaydet(yeni) {
  const birlesik = Object.assign({}, ayarOku(), yeni);
  fs.writeFileSync(AYAR_YOL, JSON.stringify(birlesik, null, 2), "utf8");
  return birlesik;
}

let AYAR = ayarOku();

// ============================================================================
// GÜNCELLEME MOTORU (ayarlar.json ve liderlik.json dosyalarına asla dokunmaz)
// ============================================================================
async function guncellemeCalistir(logFn = console.log) {
  const base = String(AYAR.guncelleme_url || "").trim().replace(/\/+$/, "");
  if (!base) {
    return { ok: false, mesaj: "ayarlar.json içinde 'guncelleme_url' tanımlı değil." };
  }
  logFn("Güncelleme kontrol ediliyor: " + base + "/surum.json");
  const r = await fetch(base + "/surum.json?t=" + Date.now());
  if (!r.ok) throw new Error("surum.json indirilemedi (HTTP " + r.status + ")");
  const manifest = await r.json();
  const uzakSurum = String(manifest.surum || "");
  const dosyalar = Array.isArray(manifest.dosyalar) ? manifest.dosyalar : [];

  if (!dosyalar.length) {
    return { ok: false, mesaj: "surum.json içinde güncellenecek dosya listesi boş." };
  }

  let indirilen = 0;
  for (const dosya of dosyalar) {
    const temiz = path.normalize(String(dosya)).replace(/^(\.\.(\/|\\|$))+/, "");
    const alt = temiz.toLowerCase();
    if (!temiz || alt === "ayarlar.json" || alt === "liderlik.json") continue;
    const hedef = path.join(DIZIN, temiz);
    if (!hedef.startsWith(DIZIN)) continue;

    const url = base + "/" + temiz.split(path.sep).map(encodeURIComponent).join("/") + "?t=" + Date.now();
    const res = await fetch(url);
    if (!res.ok) throw new Error(temiz + " indirilemedi (HTTP " + res.status + ")");
    const buf = Buffer.from(await res.arrayBuffer());
    fs.mkdirSync(path.dirname(hedef), { recursive: true });
    fs.writeFileSync(hedef, buf);
    indirilen++;
    logFn("  + Güncellendi: " + temiz);
  }

  if (uzakSurum) {
    AYAR = ayarKaydet({ surum: uzakSurum });
  }
  return {
    ok: true,
    surum: uzakSurum || AYAR.surum,
    not: manifest.not || "",
    indirilen,
    mesaj: `${indirilen} dosya güncellendi (Sürüm: ${uzakSurum || AYAR.surum}).`
  };
}

// CLI'dan --guncelle parametresi ile çalıştırıldıysa sadece güncelle ve çık
if (process.argv.includes("--guncelle")) {
  guncellemeCalistir(console.log)
    .then((res) => {
      console.log(res.ok ? "OK: " + res.mesaj : "UYARI: " + res.mesaj);
      if (res.not) console.log("Not: " + res.not);
      process.exit(res.ok ? 0 : 1);
    })
    .catch((err) => {
      console.error("Güncelleme hatası:", err.message);
      process.exit(1);
    });
  return;
}

const WebSocket = require("ws");

// Komut satırından geçici Chatroom/Kanal ID verildiyse üzerine yaz
const cliArgs = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (cliArgs[0] && /^\d+$/.test(cliArgs[0])) AYAR.chatroom_id = cliArgs[0];
if (cliArgs[1] && /^\d+$/.test(cliArgs[1])) AYAR.kanal_id = cliArgs[1];

// ============================================================================
// LİDERLİK TABLOSU DEPOSU (KICKs / Bağış / Abonelik - Kalıcı)
// ============================================================================
function bosLiderlik() {
  return { kicks: {}, bagis: {}, abone: {} };
}

function liderlikOku() {
  try {
    if (fs.existsSync(LIDERLIK_YOL)) {
      const ham = JSON.parse(fs.readFileSync(LIDERLIK_YOL, "utf8"));
      return {
        kicks: ham.kicks && typeof ham.kicks === "object" ? ham.kicks : {},
        bagis: ham.bagis && typeof ham.bagis === "object" ? ham.bagis : {},
        abone: ham.abone && typeof ham.abone === "object" ? ham.abone : {}
      };
    }
  } catch (e) {
    console.log("! liderlik.json okunamadı, sıfırdan başlatılıyor:", e.message);
  }
  const bos = bosLiderlik();
  fs.writeFileSync(LIDERLIK_YOL, JSON.stringify(bos, null, 2), "utf8");
  return bos;
}

let LIDERLIK = liderlikOku();
const sonLiderlikOlay = new Map();

function liderlikKaydet() {
  try {
    fs.writeFileSync(LIDERLIK_YOL, JSON.stringify(LIDERLIK, null, 2), "utf8");
  } catch (e) {
    logEkle("HATA", "liderlik.json kaydedilemedi: " + e.message);
  }
}

function liderlikOzet(limit = 3) {
  const sirala = (obj) =>
    Object.values(obj || {})
      .filter((x) => x && x.ad && Number(x.deger) > 0)
      .sort((a, b) => Number(b.deger) - Number(a.deger))
      .slice(0, limit);
  return {
    kicks: sirala(LIDERLIK.kicks),
    bagis: sirala(LIDERLIK.bagis),
    abone: sirala(LIDERLIK.abone)
  };
}

function liderlikYay(degisen = null) {
  yay({ tip: "liderlik", veri: liderlikOzet(3), degisen });
}

function liderlikEkle(kat, ad, miktar, manuel = false) {
  if (!LIDERLIK[kat]) return false;
  const temizAd = String(ad || "").replace(/^@/, "").trim().slice(0, 32);
  const deger = Number(miktar) || 0;
  if (!temizAd || deger === 0) return false;

  const key = temizAd.toLowerCase();
  if (!manuel) {
    const tekilKey = `${kat}:${key}`;
    const simdi = Date.now();
    if (simdi - (sonLiderlikOlay.get(tekilKey) || 0) < 25000) return false;
    sonLiderlikOlay.set(tekilKey, simdi);
    if (sonLiderlikOlay.size > 150) {
      for (const [k, t] of sonLiderlikOlay) if (simdi - t > 30000) sonLiderlikOlay.delete(k);
    }
  }

  const mevcut = Number(LIDERLIK[kat][key]?.deger) || 0;
  const yeniToplam = Math.round((mevcut + deger) * 100) / 100;
  if (yeniToplam <= 0) {
    delete LIDERLIK[kat][key];
  } else {
    LIDERLIK[kat][key] = { ad: temizAd, deger: yeniToplam };
  }
  liderlikKaydet();
  liderlikYay(deger > 0 ? { kat, ad: temizAd, artis: deger } : null);
  logEkle("LIDERLIK", `${kat.toUpperCase()} güncellendi: ${temizAd} (${deger > 0 ? "+" : ""}${deger} -> ${Math.max(0, yeniToplam)})`);
  return true;
}

// Botrix sohbet duyurusu Kick direkt olayından bağımsız gelirse liderliğe yedek olarak işle
const BOT_ADLARI = ["botrix", "kickbot", "streamlabs", "streamelements"];
function botrixLiderlikDene(user, text) {
  if (!BOT_ADLARI.includes(String(user || "").toLowerCase())) return;
  const t = String(text || "").trim();
  let name = (t.match(/@([A-Za-z0-9_ğüşıöçĞÜŞİÖÇ.-]{2,25})/) || [])[1];
  if (!name) {
    const words = t.replace(/[!.,:;()\[\]]/g, " ").split(/\s+/).filter(Boolean);
    name = words.find(
      (w) =>
        w.length >= 2 &&
        !/^\d+$/.test(w) &&
        !/^(yeni|new|abone|oldu|hediye|etti|gönderdi|gonderdi|attı|atti|verdi|bağış|bagis|sub|subs|subscribed|gifted|gift|donated|donation|kicks|tl|takip|followed|thank|thanks|teşekkürler|tesekkurler|kanala|kanalına)$/i.test(w)
    ) || "";
  }
  if (!name) return;
  const num = Number((t.replace(/@\S+/g, "").match(/(\d+)/) || [])[1]) || 0;
  if (/kicks/i.test(t) && !/abone|subscri/i.test(t) && num > 0) {
    liderlikEkle("kicks", name, num);
  } else if (/hediye|gift/i.test(t)) {
    liderlikEkle("abone", name, num || 1);
  } else if (/abone|subscri/i.test(t)) {
    liderlikEkle("abone", name, 1);
  } else if (/bağış|bagis|donat|tip/i.test(t) && num > 0) {
    liderlikEkle("bagis", name, num);
  }
}

// ============================================================================
// DURUM VE LOG YÖNETİMİ
// ============================================================================
const loglar = [];
let sonDurum = { durum: "Başlatılıyor...", hata: false };
let aktifKickWs = null;
let yenidenBaglanTimer = null;
let baglantiDeniyor = false;
const ist = { sohbet: 0, olay: 0 };
let kanalSorgulandi = "";
let tanimsizSayac = 0;
let slDurum = "Kapalı";

function logEkle(tur, metin) {
  const saat = new Date().toLocaleTimeString("tr-TR");
  const satir = { saat, tur, metin };
  loglar.push(satir);
  if (loglar.length > 80) loglar.shift();
  console.log(`[${saat}] [${tur}] ${metin}`);
}

function mevcutDosyaBul(adaylar) {
  for (const ad of adaylar) {
    const tam = path.join(DIZIN, ad);
    if (fs.existsSync(tam)) return tam;
  }
  return null;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav"
};

function govdeOku(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on("end", () => { try { resolve(JSON.parse(data || "{}")); } catch { resolve({}); } });
  });
}

// ============================================================================
// HTTP + WEBSOCKET SUNUCUSU (TEK PORT: 8787)
// ============================================================================
const YEREL = /^(localhost|127\.0\.0\.1)(:\d+)?$/i;
const server = http.createServer(async (req, res) => {
  const kaynak = req.headers.origin;
  if (!YEREL.test(req.headers.host || "") || (kaynak && !YEREL.test(kaynak.replace(/^https?:\/\//, "")))) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Yasak");
  }
  const parsed = new URL(req.url, "http://localhost");
  const p = decodeURIComponent(parsed.pathname);

  // --- API Uçları ---
  if (p === "/api/durum" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    return res.end(JSON.stringify({
      ayar: AYAR,
      durum: sonDurum,
      streamlabsDurum: slDurum,
      bagliIstemci: wss ? wss.clients.size : 0,
      istatistik: ist,
      liderlik: liderlikOzet(3),
      loglar: loglar.slice(-30)
    }));
  }

  if (p === "/api/liderlik" && req.method === "POST") {
    const b = await govdeOku(req);
    const islem = String(b.islem || "");
    if (islem === "ekle") {
      const kat = String(b.kat || "");
      const ok = liderlikEkle(kat, b.ad, b.miktar, true);
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ ok, liderlik: liderlikOzet(3) }));
    }
    if (islem === "sifirla") {
      const kat = String(b.kat || "hepsi");
      if (kat === "hepsi") LIDERLIK = bosLiderlik();
      else if (LIDERLIK[kat]) LIDERLIK[kat] = {};
      liderlikKaydet();
      liderlikYay(null);
      logEkle("LIDERLIK", `Tablo sıfırlandı: ${kat}`);
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ ok: true, liderlik: liderlikOzet(3) }));
    }
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
    return res.end(JSON.stringify({ ok: false }));
  }

  if (p === "/api/ayar" && req.method === "POST") {
    const b = await govdeOku(req);
    AYAR = ayarKaydet({
      kanal_adi: String(b.kanal_adi || "").trim(),
      chatroom_id: String(b.chatroom_id || "").trim(),
      kanal_id: String(b.kanal_id || "").trim(),
      guncelleme_url: String(b.guncelleme_url || "").trim(),
      streamlabs_token: String(b.streamlabs_token !== undefined ? b.streamlabs_token : (AYAR.streamlabs_token || "")).trim()
    });
    logEkle("AYAR", `Ayarlar kaydedildi (Oda: ${AYAR.chatroom_id || "-"}, Kanal: ${AYAR.kanal_adi || "-"})`);
    kickYenidenBaglan();
    streamlabsBaglan();
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    return res.end(JSON.stringify({ ok: true, ayar: AYAR }));
  }

  if (p === "/api/test" && req.method === "POST") {
    const b = await govdeOku(req);
    const tur = String(b.tur || "");
    const isim = String(b.isim || "TestIzleyici").trim() || "TestIzleyici";
    const miktar = Number(b.miktar) || 0;

    if (tur === "abone") yay({ tip: "abone", kullanici: isim, ay: miktar || 1, _test: true });
    else if (tur === "hediye") yay({ tip: "hediye", kullanici: isim, adet: miktar || 5, _test: true });
    else if (tur === "kicks") yay({ tip: "kicks", kullanici: isim, miktar: miktar || 250, _test: true });
    else if (tur === "bagis") yay({ tip: "bagis", kullanici: isim, miktar: miktar || 100, tutarMetin: (miktar || 100) + " TL", mesaj: "İyi yayınlar kral!", _test: true });
    else if (tur === "takip") yay({ tip: "takip", kullanici: isim, _test: true });
    else if (tur === "halay") yay({ u: isim, m: "!halay", r: true, b: ["subscriber"], isMod: false });
    else if (tur === "topik") yay({ u: isim, m: "!topik", r: false, b: [], isMod: false });
    else if (tur === "topik_baslat") yay({ u: "Ausec", m: "!başlat", r: true, b: ["broadcaster"], isMod: true });

    logEkle("TEST", `Test tetiklendi: ${tur} (${isim})`);
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    return res.end(JSON.stringify({ ok: true }));
  }

  if (p === "/api/guncelle" && req.method === "POST") {
    try {
      const sonuc = await guncellemeCalistir((m) => logEkle("GUNCELLE", m));
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(sonuc));
      if (sonuc.ok && sonuc.indirilen > 0) {
        logEkle("SISTEM", "Güncelleme tamamlandı, servis 2 sn içinde yeniden başlatılıyor...");
        setTimeout(() => process.exit(42), 1800);
      }
    } catch (e) {
      logEkle("HATA", "Güncelleme hatası: " + e.message);
      res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, mesaj: e.message }));
    }
    return;
  }

  // --- Kontrol Paneli ---
  if (p === "/" || p === "/panel") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(PANEL_HTML);
  }

  // --- Kısa Overlay Rotaları ---
  let dosyaYolu = null;
  if (p === "/halay") dosyaYolu = mevcutDosyaBul(["halay.html", "kick_halay_3.html", "kick_halay_2.html"]);
  else if (p === "/topik") dosyaYolu = mevcutDosyaBul(["topik.html", "ausec-topik.html"]);
  else if (p === "/para" || p === "/yagmur") dosyaYolu = mevcutDosyaBul(["para-yagmuru.html", "sosis-yagmuru.html"]);
  else if (p === "/liderlik" || p === "/top3") dosyaYolu = mevcutDosyaBul(["liderlik.html", "top3.html"]);
  else {
    const temiz = path.normalize(p.replace(/^\/+/, "")).replace(/^(\.\.(\/|\\|$))+/, "");
    const aday = path.join(DIZIN, temiz);
    if (
      aday.startsWith(DIZIN) &&
      fs.existsSync(aday) &&
      fs.statSync(aday).isFile() &&
      !temiz.endsWith(".js") &&
      temiz !== "ayarlar.json" &&
      temiz !== "liderlik.json"
    ) {
      dosyaYolu = aday;
    }
  }

  if (!dosyaYolu) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Dosya bulunamadı: " + p);
  }

  const ext = path.extname(dosyaYolu).toLowerCase();
  res.writeHead(200, {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Cache-Control": "no-store"
  });
  fs.createReadStream(dosyaYolu).pipe(res);
});

const wss = new WebSocket.Server({ server });

// Çift-Bildirim Koruması + Liderlik Otomatik Güncelleme
const ALERT_TIPLERI = new Set(["abone", "hediye", "kicks", "bagis", "takip"]);
const sonOlaylar = new Map();
function yay(obj) {
  if (obj.tip && ALERT_TIPLERI.has(obj.tip) && !obj._test) {
    const anahtar = `${obj.tip}:${String(obj.kullanici || "").toLowerCase()}`;
    const simdi = Date.now();
    if (simdi - (sonOlaylar.get(anahtar) || 0) < 25000) return;
    sonOlaylar.set(anahtar, simdi);
    if (sonOlaylar.size > 100) {
      for (const [k, t] of sonOlaylar) if (simdi - t > 30000) sonOlaylar.delete(k);
    }

    // Gerçek olayları otomatik liderlik tablosuna işle
    if (obj.tip === "kicks") liderlikEkle("kicks", obj.kullanici, Number(obj.miktar) || 0);
    else if (obj.tip === "bagis") liderlikEkle("bagis", obj.kullanici, Number(obj.miktar) || 0);
    else if (obj.tip === "hediye") liderlikEkle("abone", obj.kullanici, Number(obj.adet) || 1);
    else if (obj.tip === "abone") liderlikEkle("abone", obj.kullanici, 1);
  }

  const str = JSON.stringify(obj);
  wss.clients.forEach((c) => {
    if (c.readyState === WebSocket.OPEN) c.send(str);
  });
}

function durumGuncelle(metin, hata = false) {
  sonDurum = { durum: metin, hata };
  logEkle(hata ? "HATA" : "KICK", metin);
  yay(sonDurum);
}
wss.on("connection", (c) => {
  if (sonDurum) c.send(JSON.stringify(sonDurum));
  c.send(JSON.stringify({ tip: "liderlik", veri: liderlikOzet(3) }));
});

// ============================================================================
// KICK CANLI BAĞLANTI (SOHBET + DİREKT ABONE / HEDİYE / KICKS / TAKİP)
// ============================================================================
const ORIGIN = "https://kick.com";
const BASE = "https://web.kick.com/api/v1/realtime";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BASLIK = { "Content-Type": "application/json", Origin: ORIGIN, Referer: ORIGIN + "/", "User-Agent": UA };
const WS_SEC = { headers: { Origin: ORIGIN, "User-Agent": UA } };

async function post(yol, govde) {
  const r = await fetch(BASE + yol, { method: "POST", headers: BASLIK, body: JSON.stringify(govde) });
  if (!r.ok) throw new Error(`${yol} -> HTTP ${r.status}`);
  return (await r.json()).data;
}

async function kanalBilgisiDene() {
  if (!AYAR.kanal_adi || kanalSorgulandi === AYAR.kanal_adi) return;
  kanalSorgulandi = AYAR.kanal_adi;
  try {
    const r = await fetch("https://kick.com/api/v2/channels/" + encodeURIComponent(AYAR.kanal_adi), {
      headers: { "User-Agent": UA, Accept: "application/json" }
    });
    if (!r.ok) {
      logEkle("UYARI", `Kanal bilgisi otomatik alınamadı (HTTP ${r.status}). Chatroom/Kanal ID'yi panelden kontrol edin.`);
      return;
    }
    const j = await r.json();
    const gercekOda = j.chatroom?.id ? String(j.chatroom.id) : "";
    const gercekKanal = j.id ? String(j.id) : "";
    const guncel = {};
    if (gercekOda && gercekOda !== AYAR.chatroom_id) {
      logEkle("UYARI", `Chatroom ID güncellendi: ${gercekOda}`);
      guncel.chatroom_id = gercekOda;
    }
    if (gercekKanal && gercekKanal !== AYAR.kanal_id) guncel.kanal_id = gercekKanal;
    if (Object.keys(guncel).length) {
      AYAR = ayarKaydet(guncel);
      logEkle("KICK", `Kanal bilgileri güncellendi (Chatroom: ${AYAR.chatroom_id}, Kanal: ${AYAR.kanal_id})`);
    }
  } catch (e) {
    logEkle("UYARI", "Kanal bilgisi alınamadı: " + e.message);
  }
}

function olayIsle(rawEvent, rawData) {
  try {
    const evName = String(rawEvent || "");
    let v = typeof rawData === "string" ? JSON.parse(rawData) : rawData;
    if (v && v.data && typeof v.data === "object" && !v.sender && !v.content) v = v.data;
    if (!v || typeof v !== "object") return false;

    // 1. Sohbet Mesajı
    if ((!evName || evName.includes("ChatMessageEvent")) && v.content != null && v.sender) {
      const badges = v.sender.identity?.badges || [];
      const b = badges.map((x) => String(x.type || x.text || "").toLowerCase());
      const isMod = b.some((t) => t === "broadcaster" || t === "moderator" || t === "owner");
      const r = badges.length > 0;
      const u = v.sender.username;
      const m = String(v.content);
      yay({ u, m, r, b, isMod });
      botrixLiderlikDene(u, m);
      if (++ist.sohbet === 1) {
        logEkle("KICK", "✓ İlk sohbet mesajı alındı: Halay, Topik, Liderlik ve Botrix hattı aktif.");
      }
      return true;
    }

    if (evName) {
      ist.olay++;
      logEkle("OLAY", evName + " -> " + JSON.stringify(v).slice(0, 220));
    }

    // Liderlik tablosu, hedef çubuğu ve sistem paketlerini bildirim yapma
    if (/leaderboard|goal|progress|pinned|deleted|ban|timeout|slowmode|poll|luckyusers/i.test(evName)) {
      return false;
    }

    // 2. Hediye Abonelik
    if (/gift.*sub/i.test(evName)) {
      const isim = v.gifter_username || v.gifter?.username || v.username || v.sender?.username || "";
      if (!isim) return false;
      const adet = Array.isArray(v.gifted_usernames)
        ? v.gifted_usernames.length
        : (Number(v.gifted_total || v.count || v.quantity || v.amount) || 1);
      yay({ tip: "hediye", kullanici: isim, adet });
      return true;
    }

    // 3. KICKs / Hediye Puanı
    if (/kicks/i.test(evName)) {
      const isim = v.sender?.username || v.gifter?.username || v.gifter_username || v.username || v.user?.username || "";
      const miktar = Number(v.gift?.amount || v.amount || v.kicks || v.value) || 0;
      if (!isim || miktar <= 0) return false;
      yay({ tip: "kicks", kullanici: isim, miktar });
      return true;
    }

    // 4. Tekil Abonelik / Yenileme
    if (/subscription/i.test(evName)) {
      const isim = v.username || v.subscriber_username || v.user?.username || v.sender?.username || "";
      if (!isim) return false;
      const ay = Number(v.months || v.duration || 1) || 1;
      yay({ tip: "abone", kullanici: isim, ay });
      return true;
    }

    // 5. Takipçi
    if (/follow/i.test(evName)) {
      const isim = v.username || v.follower?.username || v.user?.username || "";
      if (isim) yay({ tip: "takip", kullanici: isim });
      return true;
    }

    // 6. Diğer Bağış / Tip
    if (/donat|tipped/i.test(evName)) {
      const isim = v.sender?.username || v.username || v.name || "";
      const miktar = Number(v.amount || v.value) || 0;
      if (!isim) return false;
      yay({ tip: "bagis", kullanici: isim, miktar });
      return true;
    }
  } catch (e) {
    logEkle("HATA", "Olay işleme hatası: " + e.message);
  }
  return false;
}

function paketCoz(d) {
  try {
    if (typeof d === "string") d = JSON.parse(d);
    if (d.push?.pub) {
      const pub = d.push.pub;
      let inner = pub.data;
      if (typeof inner === "string") inner = JSON.parse(inner);
      const evAd = inner?.event || pub.event || d.push.channel || "";
      const payload = inner?.data !== undefined ? inner.data : inner;
      if (olayIsle(evAd, payload)) return;
      if (!inner?.event && !pub.event && tanimsizSayac++ < 15) {
        logEkle("PAKET", `Tanınmayan paket (${d.push.channel}): ` + JSON.stringify(pub.data).slice(0, 200));
      }
      return;
    }
    olayIsle(d.event || d.channel || "", d.data !== undefined ? d.data : d);
  } catch {}
}

function kickYenidenBaglan() {
  clearTimeout(yenidenBaglanTimer);
  baglantiDeniyor = false;
  if (aktifKickWs) {
    try { aktifKickWs.removeAllListeners(); aktifKickWs.on("error", () => {}); aktifKickWs.close(); } catch {}
    aktifKickWs = null;
  }
  kickBaglan();
}

async function kickBaglan() {
  if (baglantiDeniyor) return;
  await kanalBilgisiDene();

  const ODA = String(AYAR.chatroom_id || "").trim();
  const KANAL = String(AYAR.kanal_id || "").trim();
  if (!ODA) {
    durumGuncelle("Chatroom ID boş! http://localhost:" + AYAR.port + " panelinden ID girin.", true);
    return;
  }

  baglantiDeniyor = true;
  const id = randomUUID();
  let bitti = false;
  let pusherPing = null;

  const bitir = (neden) => {
    if (bitti) return;
    bitti = true;
    baglantiDeniyor = false;
    if (pusherPing) clearInterval(pusherPing);
    aktifKickWs = null;
    durumGuncelle(neden + " - 4 sn sonra tekrar bağlanılacak", true);
    clearTimeout(yenidenBaglanTimer);
    yenidenBaglanTimer = setTimeout(kickBaglan, 4000);
  };

  try {
    durumGuncelle("Kick realtime bağlantısı kuruluyor...");
    const istek = {
      client: { id, type: "web" },
      capabilities: { accepted_providers: [{ provider: "centrifugo" }, { provider: "pusher" }] }
    };
    let cevap;
    try {
      cevap = await post(KANAL ? `/channels/${KANAL}/chat/connection` : "/connection", istek);
    } catch (e) {
      if (!KANAL) throw e;
      logEkle("UYARI", `Kanala özel bağlantı alınamadı (${e.message}), genel bağlantı deneniyor`);
      cevap = await post("/connection", istek);
    }
    const c = cevap.connections?.[0];
    if (!c) throw new Error("Kick bağlantı bilgisi vermedi");

    const kanallar = [`chatrooms.${ODA}.v2`, `chatroom_${ODA}`];
    if (KANAL) kanallar.push(`channel.${KANAL}`, `channel_${KANAL}`);

    let ws;
    if (c.provider === "centrifugo") {
      const { token } = await post("/auth/connection", { client_id: id });
      ws = new WebSocket(c.credentials.url, WS_SEC);
      aktifKickWs = ws;

      ws.on("open", () => {
        ws.send(JSON.stringify({ id: 1, connect: { token, name: "js" } }));
      });

      ws.on("message", (ham) => {
        ham.toString().split("\n").filter(Boolean).forEach((satir) => {
          let m;
          try { m = JSON.parse(satir); } catch { return; }

          if (Object.keys(m).length === 0 || m.ping !== undefined) {
            if (ws.readyState === WebSocket.OPEN) ws.send("{}");
            return;
          }
          if (m.error) {
            logEkle("UYARI", `Kick mesajı (#${m.id} ${kanallar[m.id - 2] || "bağlantı"}): ${m.error.code} ${m.error.message}`);
            if (m.id === 2) durumGuncelle("Sohbet akışına abone olunamadı: " + m.error.message, true);
            return;
          }
          if (m.connect) {
            kanallar.forEach((ch, idx) => {
              ws.send(JSON.stringify({ id: 2 + idx, subscribe: { channel: ch } }));
            });
            return;
          }
          if (m.id === 2 && m.subscribe) {
            durumGuncelle(`Bağlandı, chatroom #${ODA} dinleniyor`);
            return;
          }
          if (m.id > 2 && m.subscribe) {
            logEkle("KICK", `Akış aktif: ${kanallar[m.id - 2]}`);
            return;
          }
          if (m.push?.pub) paketCoz(m);
        });
      });
    } else if (c.provider === "pusher") {
      const { app_key, cluster } = c.credentials;
      ws = new WebSocket(`wss://ws-${cluster}.pusher.com/app/${app_key}?protocol=7&client=js&version=8.4.0&flash=false`, WS_SEC);
      aktifKickWs = ws;

      ws.on("open", () => {
        pusherPing = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ event: "pusher:ping", data: {} }));
        }, 25000);
      });

      ws.on("message", (ham) => {
        let m;
        try { m = JSON.parse(ham); } catch { return; }
        if (m.event === "pusher:connection_established") {
          kanallar.forEach((ch) => {
            ws.send(JSON.stringify({ event: "pusher:subscribe", data: { auth: "", channel: ch } }));
          });
        } else if (m.event === "pusher_internal:subscription_succeeded" && m.channel === `chatrooms.${ODA}.v2`) {
          durumGuncelle(`Bağlandı (Pusher), chatroom #${ODA} dinleniyor`);
        } else if (m.event === "pusher:ping") {
          ws.send(JSON.stringify({ event: "pusher:pong", data: {} }));
        } else if (m.event === "pusher:error") {
          logEkle("UYARI", "Pusher hatası: " + JSON.stringify(m.data));
        } else {
          paketCoz(m);
        }
      });
    } else {
      throw new Error("Bilinmeyen sağlayıcı: " + c.provider);
    }

    ws.on("close", (kod) => bitir(`Kick bağlantısı kapandı (${kod})`));
    ws.on("error", (e) => bitir("Kick bağlantı hatası: " + e.message));
  } catch (e) {
    bitir(e.message);
  }
}

// ============================================================================
// STREAMLABS / BYNOGAME BAĞIŞ & YEDEK BİLDİRİM HATTI
// ============================================================================
let slWs = null;
let slPing = null;
let slTimer = null;
const sonTopluHediye = new Map();

function streamlabsBaglan() {
  clearTimeout(slTimer);
  clearInterval(slPing);
  if (slWs) {
    try { slWs.removeAllListeners(); slWs.on("error", () => {}); slWs.close(); } catch {}
    slWs = null;
  }

  const token = String(AYAR.streamlabs_token || "").trim();
  if (!token) {
    slDurum = "Token yok";
    return;
  }

  slDurum = "Bağlanıyor...";
  const url = `wss://sockets.streamlabs.com/socket.io/?token=${encodeURIComponent(token)}&EIO=3&transport=websocket`;
  const ws = new WebSocket(url);
  slWs = ws;
  let kapandi = false;

  const yenidenDene = (neden) => {
    if (kapandi) return;
    kapandi = true;
    clearInterval(slPing);
    if (slWs === ws) slWs = null;
    slDurum = "Koptu";
    logEkle("BYNOGAME", neden + " - 5 sn sonra tekrar bağlanılacak");
    slTimer = setTimeout(streamlabsBaglan, 5000);
  };

  ws.on("open", () => {
    slDurum = "Bağlı";
    logEkle("BYNOGAME", "✓ Streamlabs / ByNoGame bağış hattı bağlandı");
  });

  ws.on("message", (raw) => {
    const s = raw.toString();
    if (s.startsWith("0")) {
      try {
        const info = JSON.parse(s.slice(1));
        clearInterval(slPing);
        slPing = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send("2");
        }, info.pingInterval || 25000);
      } catch {}
      return;
    }
    if (s.startsWith("44")) {
      slDurum = "Token Hatalı";
      logEkle("HATA", "Streamlabs token reddedildi: " + s.slice(2, 140));
      return;
    }
    if (!s.startsWith("42")) return;

    try {
      const [ev, payload] = JSON.parse(s.slice(2));
      if (ev !== "event" || !payload) return;

      const tur = String(payload.type || "").toLowerCase();
      const liste = Array.isArray(payload.message) ? payload.message : [payload.message];

      liste.forEach((d) => {
        if (!d) return;
        const isim = d.from || d.name || d.username || "Anonim";
        const mesaj = String(d.message || "").trim();

        if (tur === "donation") {
          const miktar = Number(d.amount) || 0;
          const tutarMetin = d.formatted_amount || (miktar ? miktar + " TL" : "");
          ist.olay++;
          logEkle("BYNOGAME", `Bağış geldi: ${isim} - ${tutarMetin}${mesaj ? " (" + mesaj.slice(0, 50) + ")" : ""}`);
          yay({ tip: "bagis", kullanici: isim, miktar, tutarMetin, mesaj });
        } else if (tur === "follow" || /follow/i.test(tur)) {
          ist.olay++;
          logEkle("STREAMLABS", `Takip: ${isim}`);
          yay({ tip: "takip", kullanici: isim });
        } else if (tur === "submysterygift" || /community.*gift|mass.*gift/i.test(tur)) {
          const gonderen = d.gifter || d.gifter_display_name || d.from || d.name || "Biri";
          const adet = Number(d.amount || d.count || d.quantity || d.total) || 1;
          sonTopluHediye.set(gonderen.toLowerCase(), Date.now());
          ist.olay++;
          logEkle("STREAMLABS", `Hediye Abone: ${gonderen} (${adet} adet)`);
          yay({ tip: "hediye", kullanici: gonderen, adet, mesaj });
        } else if (/sub/i.test(tur)) {
          const gonderen = d.gifter || d.gifter_display_name || "";
          const hediyeMi = Boolean(gonderen) || d.sub_type === "subgift" || /gift/i.test(tur);
          if (hediyeMi) {
            const hediyeVeren = gonderen || isim;
            const adet = Number(d.amount || d.count || d.quantity) || 1;
            const sonZaman = sonTopluHediye.get(hediyeVeren.toLowerCase()) || 0;
            if (adet === 1 && Date.now() - sonZaman < 6000) return;
            ist.olay++;
            logEkle("STREAMLABS", `Hediye Abone: ${hediyeVeren} (${adet} adet)`);
            yay({ tip: "hediye", kullanici: hediyeVeren, adet, mesaj });
          } else {
            const ay = Number(d.months || d.streak_months || 1) || 1;
            ist.olay++;
            logEkle("STREAMLABS", `Abone: ${isim} (${ay}. ay)`);
            yay({ tip: "abone", kullanici: isim, ay, mesaj });
          }
        } else if (/kicks|bits|superchat/i.test(tur)) {
          const miktar = Number(d.amount || d.kicks || d.value) || 0;
          if (miktar <= 0) return;
          ist.olay++;
          logEkle("STREAMLABS", `KICKs (${tur}): ${isim} - ${miktar}`);
          yay({ tip: "kicks", kullanici: isim, miktar, mesaj });
        }
      });
    } catch (e) {
      logEkle("HATA", "Streamlabs paketi çözülemedi: " + e.message);
    }
  });

  ws.on("close", (kod) => yenidenDene(`Bağış hattı kapandı (${kod})`));
  ws.on("error", (e) => yenidenDene("Bağış hattı hatası: " + e.message));
}

// ============================================================================
// WEB KONTROL PANELİ (http://localhost:8787)
// ============================================================================
const PANEL_HTML = `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8">
<title>AUSEC Yayın Kontrol Paneli</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:"Segoe UI",Arial,sans-serif;background:#0b0f14;color:#eef2f6;padding:22px;max-width:1020px;margin:0 auto}
  h1{font-size:22px;color:#53fc18;display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;gap:10px;flex-wrap:wrap}
  .pill{font-size:12px;padding:4px 10px;border-radius:999px;background:#1e293b;color:#cbd5e1;font-weight:700}
  .pill.ok{background:#14532d;color:#4ade80}
  .pill.err{background:#7f1d1d;color:#fca5a5}
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:14px}
  .grid3{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:10px}
  @media(max-width:760px){.grid,.grid3{grid-template-columns:1fr}}
  .card{background:#131922;border:1px solid #243042;border-radius:14px;padding:16px;margin-bottom:14px}
  .grid .card{margin-bottom:0}
  .card h2{font-size:14px;color:#94a3b8;text-transform:uppercase;letter-spacing:.08em;margin-bottom:12px}
  .obs-item{display:flex;align-items:center;justify-content:space-between;gap:8px;background:#0c1118;border:1px solid #1e293b;padding:10px 12px;border-radius:10px;margin-bottom:8px}
  .obs-item b{display:block;font-size:14px;color:#fff}
  .obs-item small{color:#94a3b8;font-size:12px}
  .obs-url{font-family:Consolas,monospace;font-size:12px;color:#53fc18;display:block;margin-top:3px;word-break:break-all}
  button{background:#53fc18;color:#071108;border:none;border-radius:8px;padding:8px 12px;font-weight:800;font-size:12px;cursor:pointer}
  button:hover{filter:brightness(1.08)}
  button.sec{background:#1e293b;color:#e2e8f0;border:1px solid #334155}
  button.danger{background:#7f1d1d;color:#fecaca;border:1px solid #991b1b}
  .btns{display:flex;flex-wrap:wrap;gap:8px}
  label{display:block;font-size:12px;color:#94a3b8;margin-bottom:4px;margin-top:8px}
  input,select{width:100%;padding:8px 10px;border-radius:8px;border:1px solid #334155;background:#0c1118;color:#fff;font-size:13px}
  .rowForm{display:grid;grid-template-columns:130px 1fr 110px auto;gap:8px;align-items:end}
  @media(max-width:760px){.rowForm{grid-template-columns:1fr}}
  .lbBox{background:#0c1118;border:1px solid #1e293b;border-radius:10px;padding:10px}
  .lbBox h3{font-size:12px;color:#94a3b8;margin-bottom:6px;text-transform:uppercase}
  .lbLine{display:flex;justify-content:space-between;font-size:13px;padding:3px 0;border-bottom:1px solid rgba(255,255,255,.05)}
  .lbLine:last-child{border-bottom:none}
  #logs{background:#080b10;border:1px solid #1e293b;border-radius:10px;padding:10px;height:265px;overflow-y:auto;font:12px/1.5 Consolas,monospace;color:#cbd5e1}
  .msg{font-size:12px;color:#53fc18;margin-top:8px;min-height:16px}
</style>
</head>
<body>
  <h1>
    <span>AUSEC Kick Yayın Paketi <small id="ver" style="color:#94a3b8;font-size:13px"></small></span>
    <span id="durumPill" class="pill">Yükleniyor...</span>
  </h1>

  <div class="grid">
    <div class="card">
      <h2>OBS Tarayıcı (Browser) Linkleri</h2>
      <div class="obs-item">
        <div>
          <b>1. Halay &amp; Orkestra</b>
          <small>OBS Boyutu: 500 x 230</small>
          <span class="obs-url" id="uHalay"></span>
        </div>
        <button onclick="kopyala('uHalay')">Kopyala</button>
      </div>
      <div class="obs-item">
        <div>
          <b>2. Topik Yarışı (6 Harita)</b>
          <small>OBS Boyutu: 420 x 720</small>
          <span class="obs-url" id="uTopik"></span>
        </div>
        <button onclick="kopyala('uTopik')">Kopyala</button>
      </div>
      <div class="obs-item">
        <div>
          <b>3. 100 AUSEC Para Yağmuru</b>
          <small>OBS Boyutu: 1920 x 1080 (En Üste Koy)</small>
          <span class="obs-url" id="uPara"></span>
        </div>
        <button onclick="kopyala('uPara')">Kopyala</button>
      </div>
      <div class="obs-item">
        <div>
          <b>4. Canlı Top 3 Liderlik Tablosu</b>
          <small>OBS Boyutu: 360 x 235 (Tek kategori için: ?tur=kicks / bagis / abone)</small>
          <span class="obs-url" id="uLider"></span>
        </div>
        <button onclick="kopyala('uLider')">Kopyala</button>
      </div>
    </div>

    <div class="card">
      <h2>Canlı Test (OBS'te Anında Dene)</h2>
      <label>Test Kullanıcı Adı</label>
      <input id="tIsim" value="AusecFan_01">
      <div class="btns" style="margin-top:10px">
        <button onclick="testAt('abone',1)">Abone</button>
        <button onclick="testAt('hediye',5)">5 Hediye</button>
        <button onclick="testAt('kicks',250)">250 KICKs</button>
        <button onclick="testAt('bagis',100)">100 TL Bağış</button>
        <button onclick="testAt('takip',0)">Takip</button>
        <button class="sec" onclick="testAt('halay',0)">Halay +1</button>
        <button class="sec" onclick="testAt('topik',0)">Topik +1</button>
        <button class="sec" onclick="testAt('topik_baslat',0)">Topik Başlat</button>
      </div>
      <div id="testMsg" class="msg"></div>
    </div>
  </div>

  <div class="card">
    <h2>Canlı Top 3 Liderlik Yönetimi (Anında OBS'e Yansır)</h2>
    <div class="rowForm">
      <div>
        <label>Kategori</label>
        <select id="lbKat">
          <option value="kicks">KICKs</option>
          <option value="bagis">Bağış (TL)</option>
          <option value="abone">Abonelik</option>
        </select>
      </div>
      <div>
        <label>Kullanıcı Adı</label>
        <input id="lbAd" placeholder="örn: Amigo1453">
      </div>
      <div>
        <label>Ekle / Çıkar</label>
        <input id="lbMiktar" type="number" value="100" placeholder="100 veya -50">
      </div>
      <button onclick="lbEkleUI()">Skor Güncelle</button>
    </div>
    <div class="btns" style="margin-top:10px">
      <button class="sec" onclick="lbSifirlaUI('kicks')">KICKs Sıfırla</button>
      <button class="sec" onclick="lbSifirlaUI('bagis')">Bağış Sıfırla</button>
      <button class="sec" onclick="lbSifirlaUI('abone')">Abone Sıfırla</button>
      <button class="danger" onclick="lbSifirlaUI('hepsi')">Tüm Tabloyu Sıfırla</button>
    </div>
    <div id="lbMsg" class="msg"></div>
    <div class="grid3">
      <div class="lbBox"><h3>💚 En Çok KICKs</h3><div id="lbKicks">-</div></div>
      <div class="lbBox"><h3>💰 En Çok Bağış</h3><div id="lbBagis">-</div></div>
      <div class="lbBox"><h3>👑 En Çok Abonelik</h3><div id="lbAbone">-</div></div>
    </div>
  </div>

  <div class="grid">
    <div class="card">
      <h2>Kanal, Bağış &amp; Güncelleme Ayarları</h2>
      <label>Kick Kanal Adı</label>
      <input id="aKanal">
      <label>Chatroom ID</label>
      <input id="aOda">
      <label>Kanal ID (KICKs için gerekli)</label>
      <input id="aKanalId">
      <label>ByNoGame / Streamlabs Socket Token</label>
      <input id="aSl" type="password" placeholder="Streamlabs API Settings > Socket API Token">
      <label>Uzaktan Güncelleme Linki (GitHub Raw Klasörü)</label>
      <input id="aGuncel" placeholder="https://raw.githubusercontent.com/kullanici/repo/main">
      <div class="btns" style="margin-top:12px">
        <button onclick="ayarKaydetUI()">Kaydet &amp; Yeniden Bağlan</button>
        <button class="sec" onclick="guncelleUI()">Güncellemeleri Yükle</button>
      </div>
      <div id="ayarMsg" class="msg"></div>
    </div>

    <div class="card">
      <h2>Canlı Olay &amp; Bağlantı Kaydı</h2>
      <div id="logs"></div>
    </div>
  </div>

<script>
  var base = location.origin;
  document.getElementById('uHalay').textContent = base + '/halay?temiz=1';
  document.getElementById('uTopik').textContent = base + '/topik';
  document.getElementById('uPara').textContent  = base + '/para?ses=1';
  document.getElementById('uLider').textContent = base + '/liderlik';

  var formYuklendi = false;
  function kopyala(id) {
    var txt = document.getElementById(id).textContent;
    navigator.clipboard.writeText(txt).then(function() {
      document.getElementById('testMsg').textContent = 'Kopyalandı: ' + txt;
    });
  }
  function testAt(tur, miktar) {
    var isim = document.getElementById('tIsim').value || 'TestIzleyici';
    fetch('/api/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tur: tur, isim: isim, miktar: miktar })
    }).then(function() {
      document.getElementById('testMsg').textContent = 'OBS ekranına gönderildi: ' + tur + ' (' + isim + ')';
    });
  }
  function lbEkleUI() {
    var kat = document.getElementById('lbKat').value;
    var ad = document.getElementById('lbAd').value.trim();
    var miktar = Number(document.getElementById('lbMiktar').value);
    if (!ad || !miktar) { document.getElementById('lbMsg').textContent = 'Kullanıcı adı ve geçerli miktar girin.'; return; }
    fetch('/api/liderlik', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ islem: 'ekle', kat: kat, ad: ad, miktar: miktar })
    }).then(function(r) { return r.json(); }).then(function(d) {
      document.getElementById('lbMsg').textContent = d.ok ? ('Güncellendi: ' + ad + ' (' + miktar + ')') : 'Güncellenemedi.';
      if (d.liderlik) lbCiz(d.liderlik);
    });
  }
  function lbSifirlaUI(kat) {
    if (!confirm('Seçili liderlik tablosu (' + kat + ') sıfırlansın mı?')) return;
    fetch('/api/liderlik', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ islem: 'sifirla', kat: kat })
    }).then(function(r) { return r.json(); }).then(function(d) {
      document.getElementById('lbMsg').textContent = 'Sıfırlandı: ' + kat;
      if (d.liderlik) lbCiz(d.liderlik);
    });
  }
  function lbCiz(lb) {
    var yaz = function(id, arr, birim) {
      var el = document.getElementById(id);
      if (!arr || !arr.length) { el.innerHTML = '<div class="lbLine" style="color:#64748b">Henüz kayıt yok</div>'; return; }
      el.innerHTML = arr.map(function(x, i) {
        return '<div class="lbLine"><span>' + (i + 1) + '. ' + String(x.ad).replace(/</g, '&lt;') + '</span><b>' + x.deger + ' ' + birim + '</b></div>';
      }).join('');
    };
    yaz('lbKicks', lb.kicks, 'KICKS');
    yaz('lbBagis', lb.bagis, 'TL');
    yaz('lbAbone', lb.abone, 'ABONE');
  }
  function ayarKaydetUI() {
    var body = {
      kanal_adi: document.getElementById('aKanal').value,
      chatroom_id: document.getElementById('aOda').value,
      kanal_id: document.getElementById('aKanalId').value,
      streamlabs_token: document.getElementById('aSl').value,
      guncelleme_url: document.getElementById('aGuncel').value
    };
    fetch('/api/ayar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function(r) { return r.json(); }).then(function() {
      document.getElementById('ayarMsg').textContent = 'Ayarlar kaydedildi, Kick ve ByNoGame bağlantıları yenilendi.';
    });
  }
  function guncelleUI() {
    document.getElementById('ayarMsg').textContent = 'Güncelleme kontrol ediliyor...';
    fetch('/api/guncelle', { method: 'POST' })
      .then(function(r) { return r.json(); })
      .then(function(d) {
        document.getElementById('ayarMsg').textContent = d.mesaj || 'İşlem bitti.';
      })
      .catch(function() {
        document.getElementById('ayarMsg').textContent = 'Güncelleme sırasında bağlantı hatası oluştu.';
      });
  }
  function yenile() {
    fetch('/api/durum').then(function(r) { return r.json(); }).then(function(d) {
      var st = d.istatistik || {};
      document.getElementById('ver').textContent =
        'v' + (d.ayar.surum || '1.3.0') +
        ' · OBS: ' + d.bagliIstemci +
        ' · sohbet: ' + (st.sohbet || 0) +
        ' · olay: ' + (st.olay || 0) +
        ' · ByNoGame: ' + (d.streamlabsDurum || '-');
      var pill = document.getElementById('durumPill');
      pill.textContent = d.durum.durum || 'Bekleniyor';
      pill.className = 'pill ' + (d.durum.hata ? 'err' : (/bağlandı|dinleniyor/i.test(d.durum.durum || '') ? 'ok' : ''));
      if (d.liderlik) lbCiz(d.liderlik);
      if (!formYuklendi) {
        document.getElementById('aKanal').value = d.ayar.kanal_adi || '';
        document.getElementById('aOda').value = d.ayar.chatroom_id || '';
        document.getElementById('aKanalId').value = d.ayar.kanal_id || '';
        document.getElementById('aSl').value = d.ayar.streamlabs_token || '';
        document.getElementById('aGuncel').value = d.ayar.guncelleme_url || '';
        formYuklendi = true;
      }
      var box = document.getElementById('logs');
      box.innerHTML = (d.loglar || []).map(function(l) {
        return '<div>[' + l.saat + '] <b>' + l.tur + '</b>: ' + String(l.metin).replace(/</g, '&lt;') + '</div>';
      }).join('');
      box.scrollTop = box.scrollHeight;
    }).catch(function() {});
  }
  yenile();
  setInterval(yenile, 2000);
</script>
</body>
</html>`;

// ============================================================================
// SERVİSİ BAŞLAT
// ============================================================================
const PORT = Number(AYAR.port) || 8787;
server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`HATA: ${PORT} portu zaten kullanılıyor! Arka planda açık başka bir başlatma penceresi varsa kapatın.`);
  } else {
    console.error("Sunucu hatası:", err.message);
  }
  process.exit(1);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log("====================================================");
  console.log(` AUSEC Yayın Paketi v${AYAR.surum} çalışıyor!`);
  console.log(` Kontrol Paneli : http://localhost:${PORT}`);
  console.log(` Halay OBS      : http://localhost:${PORT}/halay?temiz=1`);
  console.log(` Topik OBS      : http://localhost:${PORT}/topik`);
  console.log(` Para Yağmuru   : http://localhost:${PORT}/para?ses=1`);
  console.log(` Top 3 Liderlik : http://localhost:${PORT}/liderlik`);
  console.log("====================================================");
  kickBaglan();
  streamlabsBaglan();
});