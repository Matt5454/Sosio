# 🎬 Stremio Sosac.TV Addon

Stremio addon pro **[sosac.tv](https://www.sosac.to)** – tisíce filmů a seriálů s CZ/SK dabingem.

Konvertováno z Kodi doplňku `plugin.video.sosac-2`.  
Streamy přes **[streamuj.tv](https://www.streamuj.tv)** · Plná podpora **TMDB** katalogu.

---

## Požadavky

| Služba | Popis |
|---|---|
| [sosac.to](https://www.sosac.to) | Databáze obsahu + metadata |
| [streamuj.tv](https://www.streamuj.tv) | Platební brána pro streamy |
| [TMDB API klíč](https://www.themoviedb.org/settings/api) | Pro TMDB katalog (volitelné, zdarma) |

---

## 🚀 Nasazení na Fly.io (doporučeno)

### 1. Instalace Fly CLI

```bash
curl -L https://fly.io/install.sh | sh
fly auth login
```

### 2. Deploy

```bash
git clone https://github.com/tvuj-repo/stremio-sosac
cd stremio-sosac

# Změňte název aplikace v fly.toml:
# app = "stremio-sosac-vasejmeno"

fly launch --no-deploy   # Inicializace
fly deploy               # Build + deploy
```

### 3. Konfigurace

Po nasazení otevřete v prohlížeči:
```
https://stremio-sosac-vasejmeno.fly.dev/configure
```

Vyplňte přihlašovací údaje → zkopírujte URL manifestu → vložte do Stremio.

---

## 💻 Lokální spuštění

```bash
npm install
node addon.js
# → http://localhost:7000/configure
```

---

## 📺 Instalace do Stremio

1. Otevřete `/configure` stránku addonu
2. Vyplňte přihlašovací údaje
3. Klikněte **„Vygenerovat instalační odkaz"**
4. Použijte tlačítko **„Otevřít ve Stremio"** nebo zkopírujte URL a vložte do:  
   Stremio → Addons → `⊕` (ikona plus) → vložte URL

---

## 🔌 TMDB katalog

Pokud používáte addon **[TMDB Catalogs](https://stremio-tmdb.netlify.app/)**, tento addon automaticky
najde a přehraje správný obsah ze sosac.tv na základě IMDB/TMDB ID.

Vyžaduje TMDB API klíč (zdarma na [themoviedb.org](https://www.themoviedb.org/settings/api)).

**Tok dat:**
```
TMDB katalog → kliknutí na film → Stremio pošle IMDB ID
→ tento addon přeloží ID na název přes TMDB API
→ hledá v sosac.tv
→ vrátí stream přes streamuj.tv
```

---

## 📋 Dostupné katalogy

| Katalog | Typ |
|---|---|
| 🔥 Oblíbené | filmy + seriály |
| 🆕 Nově přidané | filmy + seriály |
| ⭐ Nejlepší | filmy + seriály |
| 📈 Nové populární | filmy |
| 🎙️ S CZ/SK dabingem | filmy + seriály |
| 💬 S titulky | filmy |
| 🔍 Vyhledávání | filmy + seriály |

---

## 🔐 Bezpečnost

- Hesla se **nikdy neukládají** na serveru
- Jsou **hashována v prohlížeči** (identicky jako Kodi plugin: MD5 chains)
- Konfigurace je zakódována jako **base64url** v URL cestě
- HTTPS vynuceno na Fly.io

---

## 🐛 Řešení problémů

| Problém | Řešení |
|---|---|
| Prázdné katalogy | Zkontrolujte přihlašovací údaje k sosac.to |
| Nefunkční streamy | Ověřte aktivní předplatné streamuj.tv; zkuste location=2 |
| TMDB nefunguje | Ověřte platnost TMDB API klíče |
| Pomalé načítání | Výsledky se cachují 3–10 minut |
