# Antigravity Doğrudan Sağlayıcı Köprüsü (`agy-supplier-models`)

> **Upstream / Kaynak:** [holoiallo/agy-supplier-models](https://github.com/holoiallo/agy-supplier-models) temel alınarak geliştirilmiş, Türkçe arayüzlü ve Windows/Antigravity 2.0 uyumlu geliştirilmiş sürüm (`v1.6.8`).

`agy-powertools` (`ai-providers.json`) veya yerel `config.json` içinde tanımlı üçüncü parti modelleri (OmniRouter, OpenAI, Anthropic, Gemini, Responses API) doğrudan **Antigravity sohbet kutusundaki model seçicisine** ekler; hibrit MCP alt ajanlarını ve yan kontrol panelini yönetir.

---

## Bu Çataldaki (Fork) Öne Çıkan İyileştirmeler

- **Tam Türkçe Arayüz & Araç Özetleri:** Model menüsü, düşünme süreci, araç rozetleri (`web_search`, `read_file`, `write_file`, vb.) ve Sağlayıcı Kontrol Paneli tamamen Türkçe.
- **Kararlı `web_search` ve `web_fetch`:** `Bing` (`&setlang=en` + `ck/a` yönlendirme URL çözümü) → `DuckDuckGo HTML` (`/l/?uddg=` URL çözümü) → `Wikipedia OpenSearch` çoklu motor zinciri ile güvenilir web araması.
- **Antigravity UI / Lexical Düzeltmeleri:**
  - Boş/sıfır boyutlu gizli `[role="listbox"]` elementinin `Enter` ile mesaj göndermeyi engellemesi giderildi.
  - `parseEditorState` olmayan Lexical editörlerde gönderim sonrası kutunun `lex.update(..., { discrete: true })` + `CLEAR_EDITOR_COMMAND` ile temizlenmesi sağlandı.
  - `agy-powertools` ile `sendUserCascadeMessage` üzerinde oluşan `Maximum call stack size exceeded` sarmalama döngüsü giderildi.
  - İlk açılış (`/`) ve aktif çalışma alanı (`detectWorkspaceUri`) algılama iyileştirildi.
- **Disk Üzerinde Kalıcı Sohbet & Seçim Geçmişi:** Antigravity her açılışta farklı yerel port kullansa bile sohbet yanıtları, düşünce izleri ve model seçimleri `~/.gemini/antigravity/plugin_data/agy-supplier-models/chat-history/` altında kalıcı saklanır ve yeniden açılışta geri yüklenir.
- **Genişletilmiş Araç Adımı & Zaman Aşımı (`15 / 30 / 50` Adım, `5 / 10 / 20 dk`):** Sabit 10 adım sınırı kaldırıldı (varsayılan `30`, `1–60` arası); sınır dolsa dahi yarım kalmaması için son özet turu atılır.
- **Özel Ana Sistem Promptu & `AGENTS.md`:** Yan panelden doğrudan özel sistem promptu (32.000 karakter) girilebilir ve `~/.gemini/AGENTS.md` ile proje `AGENTS.md` kuralları otomatik yüklenebilir.
- **Windows / Shell Farkındalığı:** Modele işletim sistemi ve `cmd.exe` / `powershell.exe` kullanımı doğrudan bildirilir; gereksiz `ls`/`pwd` denemeleri engellenir.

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

1. **Sağlayıcı Seçimi:** Sohbet kutusu altındaki model seçiciyi açıp en alttaki **Harici Sağlayıcı Modelleri** bölümünden `Akıl Yürütme` seviyesini ve modelinizi seçin.
2. **Araç Yetkisi:** Aynı menüden veya sağ üstteki **Sağlayıcı Kontrol Paneli** üzerinden `Kapalı`, `Web + Salt Okunur` veya `Web + Okuma/Yazma` modunu seçin.
3. **Kontrol Paneli (`Sağlayıcı Kontrol Paneli`):**
   - `Maksimum Araç Adımı` (`15 / 30 / 50`) ve `Yanıt Zaman Aşımı` (`5 / 10 / 20 dk`) ayarlarını anlık değiştirin.
   - `Ana Sistem Promptu` alanından modele gidecek ana talimatı özelleştirin veya `AGENTS.md Kurallarını Otomatik Yükle` anahtarını açın.
   - `Tümünü Test Et` ile sağlayıcı/model gecikme ve sağlık durumunu kontrol edin.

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
