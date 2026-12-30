# Changelog

## Unreleased

- **Trend Kulübü** modu eklendi (yalnızca paper): direncini hacimle kıran, QQQ'dan güçlü hisseyi ertesi seansta alır, 50 günlük ortalamanın altında kapanana kadar tutar. Test sonucu ve sınırları: [`docs/trend-club-research.tr.md`](docs/trend-club-research.tr.md).
- **Aylık Güçlü 3** modu eklendi (yalnızca paper): ayda bir, 23 fondan son 12 ayda en çok yükselen ve 200 günlük ortalamasının üstündeki 3 fonu tutar. Test sonucu ve sınırları: [`docs/stock-rotation-research.tr.md`](docs/stock-rotation-research.tr.md).
- Paper kovalarda göreli hacim (RVOL) günün saatine göre hesaplanır. Canlı ve Dry-Run kovalarında eski hesap sürer.
- Paper kovalarda art arda zarar freni her New York gününde sıfırlanır. Canlı ve Dry-Run kovalarında değişmez.
- $5 altındaki hisseler artık hiçbir kovada alınmaz (önceden yalnızca canlıda). Elde tutulanlar satılabilir.
- Düzeltme: Atlas kapalıyken Yahoo önce açık pozisyonları fiyatlar. Yahoo turda en çok 24 sembol verdiği için, çok kova çalışırken açık pozisyon fiyatsız ve stop kontrolsüz kalabiliyordu.
- Düzeltme: sembolün kendi fiyatı eskiyse (Yahoo için 12 dakika) alım yapılmaz. Önceden listedeki en yeni fiyat taze ise eski fiyatlı sembol de alınabiliyordu. Satışlar etkilenmez.
- Saatlik Donchian Kanalı araştırması: 54 ayar denendi, Kripto Kırılım'dan farkı çıkmadı, mod eklenmedi. Sonuç: [`docs/crypto-donchian.tr.md`](docs/crypto-donchian.tr.md).
- Gün içi kripto al-sat araştırması: 720 ayar denendi, mod eklenmedi. Sonuç: [`docs/crypto-research.tr.md`](docs/crypto-research.tr.md), altıncı araştırma.
- Tarayıcı emirleri varlık türü taşır (hisse veya kripto). Böylece `BTC` coini aynı adlı ABD fonuyla karışmaz. Kripto emri canlı kuyruğa giremez.
- Kripto için Dry-Run aşaması: botun sanal işlemi Atlas’ta coinin TL çiftindeki “Kolay al/sat” formuna da yazılır, Emir ver’e basılmaz. Dolar tutarı, coinin formda görünen TL ve dolar fiyatıyla çevrilir. Atlas tutarı kendi alt sınırına (₺350 görüldü) yükseltirse deneme reddedilir. Kripto sekmesinden tek deneme de yapılabilir.
- Kripto botunun ilk açılıştaki modu Panik Alımı oldu; diğer üç mod seçilebilir kalır, kayıtlı seçim değişmez.
- Kripto Panik Alımı 18 yerine 55 coin tarar. Eklenen 37 coinin Yahoo kodu adıyla doğrulandı. Sonuç ve sınırları: [`docs/crypto-research.tr.md`](docs/crypto-research.tr.md).
- Kripto araştırması yalnızca Atlas aramasında bulunan coinlerle yapılır (`packages/core/crypto/atlas-coins.json`, 345 coin).
- **Kripto** sekmesi eklendi: hisse kovalarından ayrı defterli, yalnızca paper çalışan bot ve dört mod (Kırılım, Momentum, Trend, Panik Alımı). İlk üçü günde bir kez, Panik Alımı dakikada bir kontrol eder. Canlı kilitlidir. Geçmiş testi ve sınırları: [`docs/crypto-research.tr.md`](docs/crypto-research.tr.md).
- Kripto botu, Bitcoin sert düşerken en az %5 düşen her coini, almasa da nedeniyle ve 24 saat sonraki fiyatıyla `crypto-signals.json` dosyasına yazar. Son 20 kayıt Kripto sekmesinde görünür. Günlük modlar çalışırken de kaydeder; alım kuralı değişmedi.
- Kripto sekmesine **Modların gerçek karnesi** eklendi: her mod için biten paper işlem, kâr faktörü ve en çok üst üste zarar. 20 işlem ve 90 gün dolmadan karar vermez. Dayanağı: [`docs/crypto-x-cards.tr.md`](docs/crypto-x-cards.tr.md).
- İsteğe bağlı Alpaca IEX fiyat kaynağı: sıra Atlas → Alpaca → Yahoo. Anahtar veri klasöründeki `alpaca.json` dosyasından okunur. Canlı alım Atlas veya Alpaca fiyatıyla yapılır.
- Canlı kovada alım yalnızca Atlas’tan okunan güncel fiyatla yapılır; Yahoo’dan tamamlanan sembol alınmaz. Satışlar etkilenmez.
- Canlı alım tutarı, canlı emir sınırını aşıyorsa reddedilmek yerine sınıra küçültülür.
- Canlı kovada $5 altındaki hisseler taranmaz ve alınmaz; elde tutulanlar satılabilir.
- Düzeltme: üstteki “CANLI” rozeti sabit “kilitli” yazıyordu; artık Canlı modda bir kova varken “AÇIK” ve kova adını gösterir.
- Dry-Run kovası emri ancak Atlas formu doldurulunca deneme kaydına işler; reddedilen emir kayda girmez ve 5 dakika boyunca yeniden gönderilmez.
- Canlı ve Dry-Run kayıtlarında alış ve satış ücreti nakitten ve gerçekleşen kâr/zarardan düşülür (eski kayıtlar değişmez).
- Emir başı işlem ücreti Ayarlar’daki canlı limitlerden değiştirilebilir.
- Grafik yoksa eklenti kullanıcının düzenine dokunmadan bir sekme seçer (grafiği olan, yoksa boş, yoksa yeni), grafiği bir kez ekleyip bırakır; canlı emirden sonra kullanıcının görünümüne döner.
- Emir geldiğinde sekmede grafik ve emir formu yoksa eklenti “Modül ekle → Gelişmiş grafik” ile grafiği kendisi açar.
- Düzeltme: açık kalan emir kartı Esc yerine kapatma düğmesiyle kapatılır; Esc çalışmadığı için sonraki emir reddediliyordu.
- Düzeltme: küsuratlı tutar Atlas'a virgülle yazılır; noktayla yazılınca `$99.61` alana `$9.961` olarak giriyordu. Reddedilen emirde tutar alanı temizlenir.
- Taze Atlas portföyünde yeterli adet yoksa canlı satış gönderilmez.
- Canlı emir ancak portföydeki adet değişimi **ve** Atlas bildirimi birlikte görülünce deftere işlenir (ya da elle işaretlenince).
- Gerçekleşme bildirimi 15 dakika yerine gün içinde New York 20:00'ye kadar izlenir: ilk 15 dakika 30 sn'de bir, sonra 5 dk'da bir.
- Canlı emir gönderildikten sonra Atlas tutar alanını boşaltırsa eklenti emir kartını kapatır. Dry-Run kartı açık kalır.
- Canlı ve Dry-Run kovalarında alım, hedefteki beklenen kazanç al-sat ücretini (emir başı `$1,50`, `liveGuardrails.feePerOrderUsd`) aşmıyorsa veya hedef yoksa veto edilir. Paper kovası değişmez; defter kâr/zararı ücret düşmez.
- Canlı emir tutar limiti artık yalnızca alımları keser; değer kazanan pozisyon limit yüzünden satılamaz hâle gelmez. Satış, botun defterindeki adedi aşamaz. Günlük limit de yalnızca alımları sayar ve keser; Kill Switch satışlar için de geçerlidir.
- Emrin sembolü grafikte açık değilse eklenti Atlas aramasında birebir sembollü ABD sonucunu seçer, grafiğin geçtiğini ve Al/Sat düğmesinin enstrüman kimliğinin eşleştiğini doğrulayıp emir formunu açar. Benzer semboller, BIST sonuçları ve belirsiz eşleşmeler reddedilir.
- Sonucu belirsiz canlı emir için eklenti 30 saniyede bir (en fazla 15 dakika) bildirim panelini açıp okur. “… tarihinde $X fiyattan verdiğin SEMBOL limit alış/satış emrin gerçekleşti” kaydı, emrin verilme saati, limit fiyatı, sembol ve yön eşleşirse dolum doğrulanır. Birden fazla Atlas sekmesi açıksa emir, Al/Sat formu görünen sekmeye gönderilir.
- Sonucu belirsiz canlı emir, emirden sonra yakalanan Atlas portföyünde hissenin adedi emir kadar (±%3) değiştiyse kendiliğinden gerçekleşmiş sayılır ve deftere gerçek adetle işlenir. Değişim yoksa veya belirsizse elle onay beklenir; emir hiçbir zaman otomatik “gerçekleşmedi” sayılmaz.
- Fiyat sapması kontrolü artık limit fiyatı alanını değil, görünür grafik piyasa fiyatını okur; kalibrasyon limit alanını fiyat seçicisi olarak kaydetmiş olsa da.
- Tarayıcı Canlı kovada defter yalnızca gerçekleşme doğrulanınca güncellenir. Eklenti Emir ver sonrası açılan bir onay penceresi olursa en fazla 3 sn bekleyip onaylar. Atlas anlık dolum mesajı göstermediği için sonuç her zaman belirsiz sayılır, kova yeni emir göndermez ve dashboard’da elle **Gerçekleşti / Gerçekleşmedi** onayı istenir. Sonuç bildirmeyen alınmış canlı emir artık “süresi doldu” veya “iptal” olmaz. Açık paper pozisyonu olan kova Tarayıcı Canlı’ya alınamaz; Kill Switch canlı kovanın pozisyonlarını defterden kapatmış gibi yazmaz.
- Ayarlar çekmecesi, 2.5 sn arka plan yenilemesinde kullanıcının yazdığı **Maks. Canlı Emir** ve kova **Yürütme Modu** değerlerini geri yazmaz. Canlı limit kaydı `state.policy` içine işlenir; kova `browser_live` kaydı seçili kova durumunda hemen görünür.
- Al/Sat Dry-Run gerçek Chrome’da `querySelectorAll` NodeList’inin `.find` taşımamasından düşmez: `queryAll` / `queryAllFrom` her zaman dizi döner. `priceSelector` yalnızca tam `[data-chart-instrument-price]` eşleşmesini alır; `span:has(+ [data-chart-instrument-price])` sembol span’i ve pozitif sayısal fiyatı olmayan adaylar fiyat seçicisi olmaz.
- Al/Sat fiyat seçimi `$0,00` / `$1,50` özet span’lerini yok sayar: probe `[data-chart-instrument-price]` düğümünü fiyat adayı olarak yazar, şema önce grafik fiyatını sonra `Limit fiyatı` girişini seçer, çalışma anında görünür ama sıfır fiyatlı seçici atlanır. `Adet` → `Tutar` geçişinde `placeholder="0"` değeri `0,00` olsa da tutar alanı panel içinden bulunur; Dry-Run `$5` yazar ve `Emir ver` düğmesine basmaz.
- Al/Sat kalibrasyonu Portföy ve Grafik ekranlarında çalışır: `Gizle` / `feedback-dismiss` sembol sayılmaz, ticker büyük harf ASCII olarak doğrulanır, portföy toplamı fiyat seçilmez, tutar alanı Al ve Sat sekmelerinde `[data-state="active"]` ile çözülür. Dry-Run grafik yokken Limit fiyatı input değerini okur, `$10` yazar ve `Emir ver` düğmesine basmaz.
- Al/Sat paneli taraması `order-panel-schema.json.tmp` ENOENT yarışını keser: atomik yazmalar benzersiz geçici dosya kullanır ve kuyruğa alınır. Probe yanıtı `sendResponse` varken ikinci kez kaydedilmez. Kalibrasyon gerçek Midas Atlas DOM’una göre Al/Sat sekmelerini, `placeholder="0"` tutar/adet alanını (`Limit fiyatı` hariç), `[data-chart-instrument-price]` fiyatını ve `[data-gtm-handle="order-submit"]` gönder düğmesini seçer; `#radix-...` kimlikleri yazılmaz. Dry-Run, `Adet` kipindeki paneli `Tutar` kipine alır, `$10` yazar ve Gönder’e basmaz.
- Atlas Connect, `atlas.getmidas.com` sayfasını boşta da yavaşlatmaz: `document.body` üzerindeki `MutationObserver` kalkar, hücre metni `innerText` yerine `textContent` ile okunur, tam belge `div`/`span` ve çıplak `[aria-label]` taraması yapılmaz. Anlık görüntüler `requestIdleCallback` ile alınır; içerik betiği kendi 10 sn zamanlayıcısını çalıştırmaz. Arka plan kotasyon yoklaması 15 sn, emir yoklaması 4 sn olur. Zaten izlenen Atlas sekmesi yenilenince `ensureCaptureOnTab` ile tüm sekmeler peş peşe zorlanmaz.
- Atlas Connect görünür kotasyon yakalaması sayfayı dondurmaz: takip listesi önce başlık/araç çubuğu işaretlerinden bir kez bulunur, `querySelectorAll("*")` ve 24 katmanlı `div`/`span` ata taraması kalkar. Portföy ızgarası başlık eşleşmesini ucuz metin kontrolünden sonra yapar ve ata yürüyüşü 8 katmanla sınırlıdır. Bir anlık görüntü geçişi süre ve düğüm bütçesiyle kesilir.
- Atlas Connect Al/Sat taraması sayfayı dondurmaz: `probeRequested` tek uçuş ve 10 sn soğuma ile bir kez çalışır, tarama bitince veya düşünce sunucuda kapanır. `content.js` yalnızca alıcı yoksa enjekte edilir. Popup **Al/Sat Panelini Tara** gerçek POST sonucunu ve bulunan seçici sayısını gösterir. Probe genel `div`/`span` taramaz; form/modal içindeki `inputmode="decimal"` tutar alanı ve panel gönder düğmesi `chart-buy` tetikleyicisinden önce seçilir. Görünür kotasyon yakalama 15 sn aralıkla sürer.
- Performans karşılaştırması yerel seri bugün başladı diye `24s` / `1G` / `1H` / `1A` dönemlerini gizlemez. Portföy `24s` getirisi kayıtlı seri (≥ 20 saat), Yahoo saatlik çubuklar veya düzeltilmiş Atlas günlük K/Z (`Son 24s / günlük K/Z`) ile hesaplanır. Bot kovaları seri yoksa paper defter işlemleri ve açık pozisyonlardan dönem getirisi üretir; kova dönem içinde başladıysa başlangıçtan beri gerçek getiri gösterilir ve gün başı özsermaye yanlışlıkla şu anki bakiyeye eşitlendiğinde `%0` yazılmaz.
- Bot vs mevcut USD portföy karşılaştırmasındaki günlük getiri birimi düzeltildi: Midas Atlas `Günlük getiri` sütunu dolar K/Z tutarıdır, yüzde değildir. `1G` / `1H` / `1A` getirileri mevcut USD hisselerin gerçek kapanış fiyatlarından hesaplanır; Yahoo yoksa kayıtlı anlık görüntü veya 1 gün için düzeltilmiş günlük K/Z kullanılır. Öne çıkanlar seçili dönemin yüzde değişimine göre sıralanır. Karşılaştırma kartı portföy ve bot toplamını yan yana, farkı puan olarak gösterir.
- Performans karşılaştırmasına dönem seçici eklendi: **Son 24 saat**, **1 Gün**, **1 Hafta**, **1 Ay** ve **Maliyet bazlı**. Getiri yüzdeleri ve Fark/Alfa rozeti seçili dönemi ve gerçek zaman penceresini gösterir. Yerel zaman serisi bot özsermayesi ile USD portföy anlık görüntülerini kaydeder; yetersiz geçmişte sayı uydurulmaz. Tüm kovalar ve toplam aynı listede, mod etiketiyle gösterilir. `GET /api/bot/performance?period=24h|1d|1w|1m|since_cost` desteklenir.
- Performans sekmesine **Bot vs Mevcut Portföy (Midas Atlas)** karşılaştırması eklendi. Yalnızca USD pozisyonları kullanılır; TRY/BIST ayrı not edilir. Portföy görüntüsü, USD pozisyonu veya maliyet tabanı yoksa uydurma yüzde gösterilmez. `GET /api/bot/status` ve `GET /api/bot/performance` `portfolioComparison` döner. Seçili kova veya tüm kovalar kıyaslanabilir. İki sekme düzeni, localhost koruması ve MCP salt okunur kalır.
- `aggressive_momentum` (**Agresif Trend & Momentum**) 5 dakikalık paper modu eklendi: açık pozisyon varken de yeni giriş arar, kova başına en fazla 5 slot, sık çıkış ve sıkı stop/hedef. Standart `momentum` tek pozisyon kilidi aynı kaldı. Mod seçicide **Yüksek risk · sık işlem** notu vardır; kova ekleme ve Ayarlar kova modundan seçilebilir. Canlı emir yolu kilitli kalır.
- `trend_following` (**Trend takibi**) tam strateji modu olarak açıldı: günlük EMA50/EMA200 hizası, 20 gün Donchian kırılımı, RVOL teyidi, ATR izleyen stop ve geniş trend hedefi. Mod seçicide Yakında rozeti kalktı; tarama, paper backtest ve Türkçe `neden` metinleri eklendi.
- **Paralel Strateji Kovaları**: en fazla 4 kova ayrı bütçe, defter, karar günlüğü ve start/stop ile çalışır. Mevcut tek bot durumu Kova 1’e taşınır. `GET /api/bot/status` eski alanları korur; `sleeves`, `activeSleeveId` ve `combined` eklenir. Kill Switch tüm kovaları durdurur. Canlı emir yolu kilitli, MCP salt okunur kalır.
- Sermaye artırıldığında paper defteri açık pozisyon ve işlem geçmişini koruyarak nakit farkını ekler; yetersiz nakitte sermaye düşürme reddedilir. Ayarlar çekmecesine tek tık **Paper bakiyesini sıfırla** eklendi. Atlas Connect, taze kotasyon varken boş ikinci sekmenin `no-table` durumunu 30 saniye yok sayar.
- Paper tarama artık ABD ile sınırlı iki aşamalı bir huni kullanır: moda özel geniş günlük tarama önbelleğe alınır, sıcak 12–15 aday canlı paper döngüsünde izlenir. Atlas portföy/takip ABD sembolleri önceliklidir; bağlantı yoksa tarama geniş ABD evreninde sürer. Karar Akışı huni özetini, `Portföy` rozetini ve Türkçe nedenleri gösterir.
- Atlas Connect `content.js`, eklenti yeniden yüklenince `Extension context invalidated` hatasını yakalar ve gözlemciyi temiz kapatır.
- Atlas Connect keeps pushing visible quotes from any open `atlas.getmidas.com` tab after the user switches to the dashboard, using a background poll plus `chrome.alarms`. Atlas freshness is 90 seconds so background-tab scheduling does not flip `Atlas Canlı` back to `Yahoo 24/5` while the Atlas tab is still open. The dashboard status line reports quote age when Atlas falls back.
- Turning off `Conviction katmanı` now disables Conviction-only settings in Ayarlar, hides the active threshold badges on Karar Akışı, and keeps Swing/Breakout/Endeks modes on their original rules. Defaults stay unchanged when Conviction is on.
- Mod Seçici shows a short Turkish explanation for Swing, Breakout, Endeks/ETF, Gün İçi, and Momentum.
- Added a lightweight educational layer on the existing paper engine: skeptical reward/risk and stop-sanity checks, deterministic edge/Kelly sizing capped by `riskPerTradePct`, and a shared-engine paper backtest (`GET /api/bot/backtest`) that reuses `runSignalPipeline` → `runRiskGate` → `PaperExecutor` without writing the live ledger.
- Karar Akışı keeps a Turkish `neden` on allow, veto, and hold, now including the one-line sizing rationale. Performans has one compact **Paper Backtest (Aynı Motor)** card. MCP gained read-only `get_paper_backtest_summary`. Defaults stay `minConvictionScore: 65`, `-14%` conviction stop, `maxConcurrentPositions: 1`, `riskPerTradePct: 1`, and `convictionEnabled: true`. Live execution remains locked.
- Added 24/5 paper scanning with a two-tier quote source: fresh Midas Atlas watchlist quotes stay primary, and Yahoo Finance extended-hours 5-minute data is the fallback when Atlas is disconnected or stale. Frozen or missing prices still block new entries.
- Added `extendedHoursEnabled` (default `true`) so Gün İçi and Momentum can evaluate paper signals during pre-market, regular, after-hours, and weekday overnight sessions. Ayarlar has an **Uzatılmış saatler (24/5)** toggle, and Karar Akışı shows `Atlas Canlı` or `Yahoo 24/5`.
- Scanning uses a liquid standalone US equity/ETF universe when Atlas quotes are absent, still respects `allowedSymbols`, and treats a visible Atlas portfolio snapshot as read-only priority rather than a hard dependency.
- Added `convictionEnabled` (default `true`) so the Conviction layer can be turned off from the Ayarlar drawer. When off, Swing, Breakout, and Index/ETF modes keep their pre-Conviction paper rules; base risk guards stay in place. Turkish status text reports whether Conviction is active or bypassed.
- Karar Akışı now explains why a cycle scanned 0 candidates (Atlas disconnected/stale, Kill Switch, daily loss/drawdown halt, or no visible USD symbols) and adds a compact dismissible Buradan başla strip on the Bot tab.

## 0.6.0 — 2026-12-23

- Added a native equity conviction layer (`conviction-filter.mjs`) between candidate screening and the risk gate: data/history, score threshold, trend/setup, RVOL, and market-regime checks with Turkish audit details.
- Defaulted paper entries to a single focused slot (`maxConcurrentPositions: 1`), minimum conviction score `65`, `-14%` conviction stop-loss cap, `1%` risk per trade, and weights `20/20/15/15/10/10/10`. Missing fundamental or news/social inputs stay neutral and are labeled unavailable instead of being fabricated.
- Conviction entries use `stopLoss = max(price * (1 - convictionStopLossPct / 100), atrStop)` so an ATR stop is kept when tighter and never widened past the configured percent cap.
- Recorded conviction metadata on the decision log and surfaced low-score / position-cap blocks in the post-mortem summary. `GET /api/bot/status` and `POST /api/bot/cycle` now return the conviction snapshot.
- Showed a compact conviction and position-slot line on the existing Bot-tab Karar Akışı card, and added Ayarlar drawer inputs for the score threshold and maximum open positions. The two-tab layout stays in place. Live execution remains locked. MCP stays read-only.
- Added a deterministic skeptical veto inside `risk_gate` for overextended, weakly confirmed, or borderline buy signals, and a Turkish `neden` explanation on allow, veto, and hold.
- Added optional `nightlyResearchEnabled: false` and a local-only Sabah Özeti at `GET /api/research/morning-brief`, shown as a compact Performans card. No external paid APIs.

## 0.5.0 — 2026-12-23

- Activated `swing`, `breakout`, and `sector` (Endeks / ETF) as first-class autonomous paper modes alongside `day` and `momentum`. `trend_following` remains coming soon.
- Added a unified paper pipeline: screen candidates, emit a normalized mode signal, apply an auditable `risk_gate`, then execute only through `PaperExecutor`.
- Swing uses SMA20/SMA50 alignment, pullback or tight consolidation, screener readiness, and ATR stops/targets. Breakout uses Qullamaggie-style tightness, RVOL, and 20/50-day high proximity. Index/ETF rotates liquid symbols such as SPY, QQQ, IWM, and sector ETFs with regime-aware selection.
- Exposed pipeline summary on `GET /api/bot/status`, kept Origin-checked `POST /api/bot/mode`, added Origin-checked `POST /api/bot/cycle`, and added the read-only MCP tool `get_mode_signals`.
- Added a compact Bot-tab mode selector and Karar Akışı card. The two-tab layout, Kill Switch, paper ledger, Performans research cards, and Ayarlar drawer stay in place. Live execution remains locked.

## 0.4.0 — 2026-12-22

- Added a paper-only stock candidate screener with market regime (`risk_on` / `neutral` / `risk_off`) and a 0–100 readiness score from tightness, relative strength, RVOL, breakout proximity, and SMA20/SMA50 alignment.
- Added a nightly decision post-mortem over `decision-log.jsonl` and `paper-ledger.json`, including veto counts and hypothetical follow-up when a later price exists.
- Added optional layered risk guards: consecutive-loss circuit breaker (default 3) and a user-toggleable risk-off entry block (default off).
- Exposed `GET /api/research/candidates` and `GET /api/bot/postmortem`, plus read-only MCP tools `get_stock_candidates` and `get_postmortem_summary`.
- Showed candidate research and post-mortem cards on the existing Performans tab, and layered risk controls in the Ayarlar drawer. Live execution remains locked.

## 0.3.0 — 2026-12-22

- Removed unused `risk-engine.mjs`, `TRADING_MODES`, `executeCouncilPaperOrder`, and `POST /api/council`. Research continues through `/api/research/*`.
- Paper cash above starting capital now persists across account reload. Cash still cannot be negative.
- All `/api/*` routes share one Host/Origin check. A second local server cannot bind the same data directory. Shutdown stops every paper and research timer.
- JavaScript and Python resolve the same Atlas data directory. Extension manifest and popup versions follow `package.json`.
- Watchlist quote capture uses a single leaf-element DOM scan.
- Added a server-side `risk-policy.json` source of truth and veto-capable `evaluateRisk` engine, including a hard Kill Switch.
- Consolidated autonomous paper trading onto one `paper-ledger.json` and a structured `decision-log.jsonl`. Legacy paper files are preserved.
- Added a shared strategy-mode contract for `day`, `breakout`, and `momentum`, with `swing`, `trend_following`, and `sector` registered as coming soon.
- Added `PaperExecutor` / disabled `BrokerExecutor` separation and a paper qualification gate. Live execution remains locked.
- Documented the educational paper-first path in `docs/paper-first-gecis.tr.md`.

## 0.2.7 — 2026-12-18

- Added a Council-generated, local SOXL paper-only wait plan with user-configured order and loss thresholds.
- Applying the plan selects Paper Trading and stores the plan locally. It never opens a paper or live position automatically.
- The plan blocks entry while SOXL quote data is stale/missing or usable trend history is unavailable.
- Added tests for the no-entry state under stale quotes and missing trend history.

## 0.2.6 — 2026-12-18

- Display every position row present in the latest Atlas snapshot. The chart remains explicitly limited to the first 12 rows.
- Replaced the inactive AI Council navigation placeholder with a four-lens local rules preview. It sends no account data to external services and does not call an LLM.
- Added a dedicated Real Trading panel and retained mode four as a visible but locked option until an authorized broker adapter and execution safeguards exist.
- Added tests for local council portfolio, concentration, freshness, and mixed-currency handling.
- Live order execution remains disabled.

## 0.2.5 — 2026-12-18

- Added dashboard selection for the four planned operating modes. Live execution remains locked without a broker adapter.
- Added a local paper account with user-configurable capital, order limit, daily loss limit, and per-position stop threshold.
- Added paper order review and confirmation, holdings-aware simulated sells, daily realized-loss checks, and quote-triggered simulated stops.
- Added tests for configurable budgets, order sizing, sell quantities, and simulated stop-loss behavior.
- Verified a live visible Atlas watchlist quote reached the local API. Source market timestamp remains unavailable.

## 0.2.4 — 2026-12-18

- Filter symbol text before the more expensive visible-module scope check to avoid scanning every DOM leaf repeatedly.
- Live portfolio capture is verified. End-to-end quote delivery remains unresolved and is not claimed as complete.

## 0.2.3 — 2026-12-18

- Discover visible Atlas watchlist symbols across leaf element types, including paragraph-based symbol labels.
- Added regression coverage for non-span symbol text and nested watchlist structure.
- Live portfolio transfer is verified. End-to-end live quote delivery remains unresolved.

## 0.2.2 — 2026-12-18

- Increased the visible watchlist module ancestor search depth for nested Atlas layouts.
- Added a regression fixture with deeply nested visible quote rows.
- Revalidated portfolio capture. Live quote capture remains pending.

## 0.2.1 — 2026-12-18

- Fixed live Atlas watchlist capture for the visible `Takip Ettiklerim` widget.
- Match visible symbol and `Son fiyat` cells by row alignment when Atlas renders them in separate columns.
- Added live-layout regression fixtures. End-to-end quote delivery remains pending.
- Source timestamps and market-data freshness remain unavailable.


## 0.2.0 — 2026-12-18

- Added a separate, fail-closed parser for user-visible Atlas watchlist quote tables.
- Added a scoped reader for Atlas's observed accessible watchlist price rows.
- Added isolated local quote storage, a loopback API endpoint, dashboard display, and an MCP read-only quotes tool.
- Added a 10-second local DOM capture check while the user-started bridge is active. This does not establish the source market-data update cadence.
- Kept portfolio and quote schemas and files separate. No quote source timestamp is claimed.
- Added synthetic parser, content-script row adapter, native-host storage, local API, and watchlist-match tests. Live Atlas capture still requires end-to-end validation.

## 0.1.1 — 2026-12-18

- Added typed user watchlists for US and BIST stocks, ETFs, and other symbols.
- Migrated the prior symbol-only local watchlist format.
- Added validation, market-aware duplicate checks, and a 250-entry safety bound.
- Clarified that locally saved app watchlist entries are not automatically added to Atlas.
- Added local DOM-read age reporting and warnings for unknown or mixed currencies.
- Added a Turkish setup and troubleshooting guide.
- Adjusted the rendered-grid adapter for the current Atlas body wrapper, based on a read-only page-structure check.

## 0.1.0 — 2026-12-18

- Created the initial local-first project structure.
- Added an opt-in Chrome Atlas bridge prototype using visible semantic tables and Native Messaging.
- Added a loopback dashboard, strict snapshot parser, risk-rule helpers, and optional read-only MCP adapter.
- Added synthetic demo mode and automated tests.
- No live broker order tools are included.
