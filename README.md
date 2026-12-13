# Antigravity Doğrudan Sağlayıcı Köprüsü (`agy-supplier-models`)

> **Upstream / Kaynak:** [holoiallo/agy-supplier-models](https://github.com/holoiallo/agy-supplier-models) temel alınarak geliştirilmiş, Türkçe arayüzlü, yüksek kapasiteli araç yürütücülü ve Antigravity `2.40.0` / Windows uyumlu sürüm (`v1.7.5`).

`agy-powertools` (`ai-providers.json`) veya yerel `config.json` içinde tanımlı üçüncü parti modelleri (OmniRouter, OpenAI, Anthropic, Gemini, Responses API) doğrudan **Antigravity sohbet kutusundaki model seçicisine** ekler; hibrit MCP alt ajanlarını ve yan kontrol panelini yönetir.

---

## Bu Çataldaki (Fork) Öne Çıkan İyileştirmeler

- **Tam Türkçe Arayüz & Modern Zaman Çizelgesi Görünümü:** Model menüsü, düşünme süreci, dosya/diff/komut rozetli zaman çizelgesi (`Analiz edildi`, `Düzenlendi +N -M`, `Çalıştırıldı exit=0`) ve Sağlayıcı Kontrol Paneli tamamen Türkçe ve kaydırılabilir kompakt yapıda.
- **Protokol Seviyesinde Checkpoint & Yerinde `Devam Et`:** Uzun araç zincirleri (`100+` adım) kesilirse, durdurulursa veya üst akış hatası verirse tüm `protocolMessages` bağlamı, dosya okumaları ve ara düşünce diske (`*.cp-<turnId>.json`) atomik kaydedilir; tek tıkla **`Devam Et`** ile baştan tarama yapmadan aynı kart üzerinde kaldığı adımdan sürdürür.
- **Genişletilmiş Okuma/Yazma & Araç Kapasiteleri (`200` Adım / `60 dk`):**
  - `read_file`: Varsayılan **400 satır** (tek çağrıda maks. **800 satır** / **64 KB**).
  - `edit_file`: Tek çağrıda birden fazla noktayı güncelleyen **atomik çoklu düzenleme (`edits[]`)** ve net satır farkı (`+added -removed`) takibi.
  - `write_file`: Büyük çıktılar için `append: true` parça ekleme desteği; varsayılan `maxOutputTokens` (`32768` fallback) artırımı.
  - `run_command`: Windows'ta `stdin` EOF kilitlemelerini (`findstr` vb.) önleyen otomatik stdin kapatma, **48 KB** çıktı tamponu ve `60–300 sn` komut süresi; toplam yanıt zaman aşımı **`10–60 dk`**, maksimum araç turu **`15–200 Adım`**.
- **Multimodal `Ctrl+V` Görsel İletimi & Kalıcı `Akıl Yürütme`:** Antigravity `2.40.0` `MediaSchema` (`Uint8Array` inlineData) ekran görüntüleri doğrudan Base64 multimodal veri olarak iletilir; seçtiğin `Akıl Yürütme` seviyesi (`agySupplierLastReasoning`) sohbet ve yeniden açılışlar boyunca korunur.
- **Antigravity Proje & Kaydırma Uyumluluğu:**
  - `localhost` / `127.0.0.1` loopback uyumu, boş/gizli `listbox` & Lexical temizleme, `Esc` editör/terminal koruması.
  - Akış sırasında yukarı kaydırmayı kilitlemeyen akıllı scroll koruması (`isNearBottom` + kullanıcı kaydırma kilidi).
  - Açılan yeni sohbetlerin yan menüde seçili proje klasörü (`Projeler`) altında doğru gruplanması için `projectId` Redux + annotation eşleştirmesi.
  - Proje dışı dosya ve klasörlerde çalışma (`Proje Dışında Tam Araç Yetkisi`), `AGENTS.md` otomatik enjeksiyonu ve özel `Ana Sistem Promptu`.
- **Kararlı `web_search` ve `web_fetch`:** `Bing` (`&setlang=en` + `ck/a` yönlendirme URL çözümü) → `DuckDuckGo HTML` (`/l/?uddg=` URL çözümü) → `Wikipedia OpenSearch` çoklu motor zinciri ile güvenilir web araması.
- **Disk Üzerinde Kalıcı Sohbet & Seçim Geçmişi:** Sohbet yanıtları, düşünce izleri ve model seçimleri `~/.gemini/antigravity/plugin_data/agy-supplier-models/chat-history/` altında kalıcı saklanır ve yeniden açılışta geri yüklenir.

---

## Kurulum

### Windows (PowerShell)
```powershell
$plugins = Join-Path $HOME '.gemini\config\plugins'
git clone https://github.com/GreenCD/agy-supplier-models.git (Join-Path $plugins 'agy-supplier-models')
```

### macOS / Linux / WSL
```sh
git clone https://github.com/GreenCD/agy-supplier-models.git "$HOME/.gemini/config/plugins/agy-supplier-models"
```

Ardından Antigravity eklenti yöneticisinden `agy-supplier-models` eklentisini etkinleştirip pencereyi yenileyin / yeniden başlatın.

---

## Kullanım

1. **Sağlayıcı Seçimi:** Sohbet kutusu altındaki model seçiciyi açıp **Harici Sağlayıcı Modelleri** bölümünden `Akıl Yürütme` seviyesini ve modelinizi seçin.
2. **Araç Yetkisi:** Aynı menüden veya sağ üstteki **Sağlayıcı Kontrol Paneli** üzerinden `Kapalı`, `Web + Salt Okunur` veya `Web + Okuma/Yazma` modunu seçin.
3. **Kontrol Paneli (`Sağlayıcı Kontrol Paneli`):**
   - `Maksimum Araç Adımı` (`15 / 30 / 60 / 100 / 150 / 200`) ve `Yanıt Zaman Aşımı` (`10 / 20 / 30 / 45 / 60 dk`) ayarlarını anlık değiştirin.
   - `Ana Sistem Promptu`, `AGENTS.md` ve `Proje Dışında Tam Araç Yetkisi` seçeneklerini yönetin.
   - `Tümünü Test Et` ile sağlayıcı/model gecikme ve sağlık durumunu kontrol edin.
4. **Kesinti / Hata Durumunda `Devam Et`:** Üretim yarım kalırsa kart üzerindeki `Devam Et` butonuna basarak modelin o ana kadarki tool çıktıları ve düşünme sürecinden devam etmesini sağlayın.

---

## Model Yapılandırması & Testler

Modeller şu iki dosyadan sırayla okunur (yerel ayar ortak ayarı geçersiz kılar):
- `~/.gemini/antigravity/plugin_data/agy-powertools/ai-providers.json`
- `~/.gemini/antigravity/plugin_data/agy-supplier-models/config.json`

Test paketini çalıştırmak için:
```sh
cd sidecars/supplier_models
npm test
```

---

## Kaynak ve Atıf

Bu depo, [holoiallo/agy-supplier-models](https://github.com/holoiallo/agy-supplier-models) projesinin forkudur (`upstream` remote olarak korunmaktadır). Tüm özgün mimari katkı upstream geliştiricisine aittir.
