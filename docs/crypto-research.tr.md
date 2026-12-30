# Kripto modları: araştırma ve sınırlar

26 Aralık 2026. Paneldeki **Kripto** sekmesi hisse kovalarından ayrı, yalnızca sanal parayla çalışan bir bottur. Emir göndermez.

X'teki "10 AI trades" kartlarının sınavı ayrı dosyada: [yedinci araştırma](crypto-x-cards.tr.md).
Makine öğrenmesiyle süzme ve oynaklığa göre tutar denemesi: [sekizinci araştırma](crypto-ml-cards.tr.md).
Saatlik Donchian Kanalı: [dokuzuncu araştırma](crypto-donchian.tr.md).

## Yöntem

- Veri: [Coin Metrics topluluk verisi](https://github.com/coinmetrics/data), günlük USD kapanış, 1 Ocak 2018 – 24 Mayıs 2026. Lisansı ticari olmayan kullanım içindir, bu yüzden veri depoya eklenmedi.
- Coinler: BTC, ETH, XRP, ADA, DOGE, LTC. SOL ve AVAX için kaynakta geçmiş yoktu. Botun taradığı diğer coinler test edilmedi.
- Karar günlük kapanışla verilir, işlem **bir sonraki günün** kapanışından yapılır. En fazla 3 coin, her birine sermayenin üçte biri.
- Maliyet: yön başına %0,30. Bunun %0,15'i [bir inceleme sitesinin](https://kriptoborsalari.com/borsalar/midas) bildirdiği Midas başlangıç komisyonu, %0,15'i alış-satış farkı varsayımıdır. Gerçek oranı Midas'ta doğrulayın.
- Her mod için 9 ayar 2018-2021'de denendi, en iyisi seçildi ve 2022-2026'da bir kez sınandı.

## Sonuç (1 Ocak 2022 – 24 Mayıs 2026)

| Mod | Seçilen ayar | 2018-2021 yıllık | Test yıllık | Test toplam | En derin düşüş | İşlem |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Kripto Kırılım | 55 gün giriş, 20 gün çıkış, BTC EMA50 | %103,4 | %12,2 | %66 | %41 | 118 |
| Kripto Momentum | 14 gün, BTC EMA50 | %197,9 | −%4,0 | −%16 | %63 | 796 |
| Kripto Trend | EMA30 / EMA50 | %108,4 | −%8,6 | −%33 | %64 | 374 |
| Yalnızca BTC tutmak | | %33,0 | %11,5 | %61 | %67 | 1 |

- Yalnızca Kırılım ayakta kaldı. Getirisi BTC tutmakla neredeyse aynı, en derin düşüşü daha küçük. 2022, 2025 ve 2026'da yine de kaybetti.
- Momentum maliyetsiz halde yılda %14,9 kazanırken %0,30 maliyetle zarara döndü. Sık işlem yapan kripto modları komisyona çok duyarlı.
- İlk dönemin sonuçları çok parlaktı ve büyük ölçüde tekrarlanmadı. Bu test bir kâr kanıtı değildir.
- Bugün hâlâ büyük olan coinler seçildi. Batan coinler testte yok, bu da sonuçları olduğundan iyi gösterebilir.

## Botun testten farkı

- Fiyat Yahoo Finance'ten gelir (`BTC-USD` gibi). Atlas fiyatından farklı olabilir.
- İşlem ertesi günün kapanışında değil, UTC gün kapanışından sonraki ilk döngüde yapılır.
- 13 coin taranır. Zirveden %30 düşüşte veya Kill Switch açıkken yeni alım durur, satış sürer. Bu fren testte yoktu; devreye girerse defter sıfırlanana kadar alım yapılmaz.
- Gün içi stop yoktur, çünkü test edilmedi. Sert bir gün içi düşüşte çıkış ancak ertesi kapanışta olur.

## Aşamalar

1. **Paper:** açık.
2. **Dry-Run:** açık. Sanal işlem Atlas'ta coinin TL çiftindeki "Kolay al/sat" formuna yazılır, gönderilmez. 27 Aralık 2026'da Atlas ekranından okunanlar:
   - Arama sonucu `BTC/TL`, `BTC/USD`, `BTC/USDT` diye çıkar ve üçü aynı enstrüman kimliğini taşır. Hisselerin ikinci satırı borsa adıyla başlar. Al/Sat ve Emir ver düğmeleri coini `data-gtm-asset-vertical="crypto"` ile belirtir.
   - TL çiftinde en az tutar ₺350. Daha küçük tutar, alandan çıkınca kendiliğinden ₺350 olur. Bu yüzden tutar alandan çıkıldıktan sonra tekrar okunur.
   - Komisyon tutarın %0,15'i. Bir okumada BTC/TL alış ve satış fiyatı arasında yaklaşık %0,27 fark vardı.
   - Yalnızca TL çifti olan coinin dolar fiyatı okunamadığı için Dry-Run reddedilir.
3. **Canlı:** kilitli. Dry-Run doğrulanmadan ve paper sonuçları görülmeden açılmaz.

# İkinci araştırma: açık kaynak botlar ve kısa süreli sinyaller

26 Aralık 2026. Soru: depolardaki botların anlık yükselişi yakalama kuralları kazandırıyor mu?

## İncelenen depolar

Yıldız sayıları Ekim-Aralık 2026 tarihli sayfalardan. Atlas MIT lisanslı olduğu için GPL kod kopyalanmadı. "Kural" test edilen giriş kuralını, "belge" yalnızca belgesi okunanı gösterir.

| Depo | Yıldız | Lisans | Ne alındı |
| --- | ---: | --- | --- |
| [freqtrade](https://github.com/freqtrade/freqtrade) | 58.374 | GPL-3.0 | Belge |
| [Vibe-Trading](https://github.com/HKUDS/Vibe-Trading) | 43.763 | MIT | Belge |
| [hummingbot](https://github.com/hummingbot/hummingbot) | 21.889 | Apache-2.0 | Belge. Piyasa yapıcılığı, Atlas'a uymuyor |
| [jesse](https://github.com/jesse-ai/jesse) | 8.947 | MIT | Belge |
| [OctoBot](https://github.com/Drakkar-Software/OctoBot) | 7.073 | GPL-3.0 | Belge |
| [Superalgos](https://github.com/Superalgos/Superalgos) | 5.874 | Apache-2.0 | Belge |
| [Crypto-Signal](https://github.com/CryptoSignal/Crypto-Signal) | 5.700 | MIT | Belge |
| [freqtrade-strategies](https://github.com/freqtrade/freqtrade-strategies) | 5.700 | GPL-3.0 | Kural: ClucMay dip alımı, fikir yeniden yazıldı |
| [NostalgiaForInfinity](https://github.com/iterativv/NostalgiaForInfinity) | 3.500 | GPL-3.0 | Belge |
| [Binance-volatility-trading-bot](https://github.com/CyberPunkMetalHead/Binance-volatility-trading-bot) | 3.500 | MIT | Kural: 5 dakikada +%3 |
| [claude-trading-skills](https://github.com/agiprolabs/claude-trading-skills) | 510 | MIT | İki skill: ileriye doğru test ve çıkış yöntemleri |
| [PumpBot](https://github.com/fj317/PumpBot) | 189 | — | Belge. Geliştirme durmuş |
| [crypto-pump-scanner](https://github.com/stefanoviana/crypto-pump-scanner) | 10 | MIT | Kural: 5 kat hacim, kademeli satış |
| [pump-dump-finder](https://github.com/pronag723/pump-dump-finder) | — | MIT | Kural: 1 saatte +%20. Kendi testi 12 saatlik |
| [pump-and-dump-dataset](https://github.com/SystemsLab-Sapienza/pump-and-dump-dataset) | — | MIT | Belge |

## Sonuç

219 coin, 5 dakikalık mum, yön başına %0,40 maliyet, son 24 saatte en az 5 milyon USD hacim, 1 Ocak 2023 – 13 Mart 2024. Sinyalden sonraki mumun açılışından alınır.

| Kural | İşlem | İşlem başına | Gün ortalaması, %95 aralık |
| --- | ---: | ---: | --- |
| 5 dakikada +%3 | 7.354 | −%0,64 | −0,95 / −0,65 |
| 5 kat hacim, kademeli satış | 2.274 | −%0,96 | −1,12 / −0,70 |
| 1 saatte +%20 | 330 | −%1,06 | −2,48 / +0,06 |
| 24 saatlik zirve kırılımı | 8.893 | −%0,80 | −1,01 / −0,81 |
| ClucMay dip alımı | 6.281 | −%0,71 | −0,82 / −0,59 |
| **Panik alımı** | 510 | **+%6,32** | **+0,67 / +5,54** |

Sıçrama kovalayan 160 ayardan 2021-2022'de yalnızca 5'i maliyetten sonra artıdaydı. En iyisi sonraki dönemde sıfıra yakın çıktı.

## Panik alımı

Kural: BTC son 1 saatte en az %2, coin en az %10 düşmüş ve ilk yükselen 5 dakikalık mum kapanmış olmalı. 24 saat sonra veya %30 zararda satılır.

| Dönem | Coin | Panik günü | İşlem | İşlem başına | Gün ortalaması, %95 aralık |
| --- | ---: | ---: | ---: | ---: | --- |
| 2021-2022 | 219 | 91 | 1.550 | +%6,7 | +0,9 / +7,2 |
| 2023 – Mart 2024 | 219 | 17 | 505 | +%6,4 | +0,8 / +5,6 |
| Mart 2024 – Aralık 2026 | 10 büyük | 9 | 24 | +%11,4 | +4,8 / +18,3 |

- En iyi gün çıkarılınca üç dönem de artıda kaldı. 15 dakika gecikmeyle de artıda.
- Yalnızca tek coin düştüğünde aynı kural ilk iki dönemde zarar etti. Fark, bütün piyasanın birlikte düşmesi.
- **Zayıf yanlar:** Eşikler (%2 ve %10) üç dönemin sonuçları görüldükten sonra seçildi, yani bağımsız bir sınavı yok. Son dönemde yalnızca 9 gün var. LUNA gibi bazı batan coinler veride eksik, bu da sonucu olduğundan iyi gösterir. %1 maliyetle ilk iki dönemin aralığı sıfırı içeriyor. 2021-2022'de en kötü gün −%31, on eşit parçayla en derin düşüş %49 oldu.
- Bot bu araştırma sırasında 18 coin tarıyordu, bugünkü liste beşinci araştırmada. Bunların tamamı test edilmedi. Yahoo'nun 5 dakikalık fiyatı panik anında gecikebilir.

## Daha çok coin

Günlük modlar yalnızca en yüksek hacimli coinlerle denendi (Ocak 2022 – Mart 2024). Kırılım 6 coinle yılda +%38, ilk 10 coinle +%30, ilk 20 ile +%16, ilk 40 ile −%40 getirdi. Hacim filtresi zararı azaltıyor ama 6 büyük coini geçmiyor. Bu yüzden günlük modlar 13 coinde kaldı.

## X paylaşımları

Gönderilerin içi okunamadı, yalnızca arama başlıkları görüldü. Öne çıkanlar yeni çıkan mini coinleri ilk saniyelerde alan botlar. Bunlar zincir üstünde cüzdan ister ve Atlas'ta yapılamaz. Sahte kazanç paylaşımlarının Telegram botuna yönlendirip cüzdan boşalttığını anlatan [bir inceleme](https://dev.to/__747bb5a1521/the-ai-quant-bot-mirage-inside-the-polymarket-copytrade-scam-network-flooding-crypto-twitter-1856) var. X'ten hiçbir bot kurulmadı.

## Tekrar çalıştırma

`python research/crypto_intraday_test.py --help`. Mart 2024 sonrası için [crypto-dataset](https://github.com/Speirsy11/crypto-dataset) (CC0) kullanıldı.

# Üçüncü araştırma: sonucu ölçülmüş depolar ve kullanıcı yorumları

26 Aralık 2026. Bu kez yıldız sayısına değil, yayınlanan sonuca ve başarısızlığını da yazan projelere bakıldı. Mod eklenmedi.

| Kaynak | Kendi sonucu | Not |
| --- | --- | --- |
| [overreact](https://github.com/DanielGodriNeto/overreact) | Çöküş sonrası alım, 4 saat sonra satış: işlem başına +%1,36, aralık +0,28 / +2,29, 293 işlem | Kural sonuç görülmeden yazıldı. Asıl hedefi olan 1 saat tutmayı geçemedi, ikinci hedefi geçti. En iyi 3 gün çıkınca aralık sıfırı içeriyor |
| [crypto-edge](https://github.com/cmd-lopez/crypto-edge) | Üç trend kuralı 2021-2026'da BTC tutmayı geçemedi | Kapanan 77 coin dahil, yön başına %0,8 maliyet |
| [walk-forward-crypto](https://github.com/AKzar1el/walk-forward-crypto) | 2024 – Haziran 2026: +%144,5, düşüş %28 | Açığa satış kullanıyor. Paper. 2026 geliştirme dönemi |
| [validated-crypto-strategies](https://github.com/miighty/validated-crypto-strategies) | RSI 30 altı alım −%92,5. 4 saatlik kırılım 2024-2026'da +%28 | Kırılım aşağıda sınandı |
| [crypto-momentum-reversion](https://github.com/dannylin314/crypto-momentum-reversion) | 4 saatte +%30 yükseleni açığa satma: üç paper hesabı −%0,5, +%1,1, +%3,8 | Yazarı "sonuçsuz" diyor |
| [Cascade fade](https://curupira.dev/blog/cascade-fade-scalper-fading-liquidation-overshoots/) | Geriye dönük testte çok iyi, canlıda 45 işlemde net zarar | Test hatası sonradan bulundu |
| [41 Freqtrade stratejisi](https://freqtradestrategy.com/guides/freqtrade-strategies-github/) | 15'i kârda, hiçbiri BTC tutmayı geçemedi | Site borsa ortaklığından gelir elde ediyor |
| [Passivbot #2519](https://github.com/enarjord/passivbot/issues/2519) | Kullanıcı: %96,8 kazanma oranı, −%13,33 net | Yüksek kazanma oranı kâr demek değil |

## Bizim sınavımız

5 dakikalık fiyat verisi, yön başına %0,30 maliyet, 5 eşit parça. 10 büyük coin.

| Kural | Haziran 2023 – Mayıs 2025 | Haziran 2025 – 21 Aralık 2026 | Aynısı, ZEC hariç |
| --- | ---: | ---: | ---: |
| ReinforcedAverage (41 stratejinin birincisi) | +%53 | +%28 | −%7 |
| 4 saatlik kırılım | +%80 | +%2 | −%17 |

- İkisi de tek coine (ZEC) dayandı. ReinforcedAverage, dönem başında en hacimli 10 coinle 2021-2022'de −%41, 2022-2023'te −%12 yaptı. Yükselen piyasada kazanıp düşende kaybediyor. **Eklenmedi.**
- `overreact` kuralı açık pozisyon verisi olmadan denendi: 15 dakikada −%4, BTC 1 saatte −%2, 24 saat tut. Ocak 2024 – Eylül 2025'te gün ortalaması +%4,5 (aralık +2,2 / +7,0). Ekim 2025 – Aralık 2026'da +%0,4 (aralık −5,0 / +6,0, 15 gün).

## Botun kendi kodunun geçmiş fiyatlarla denemesi

9 coin, 1.000 USD, 15 Mart 2024 – 21 Aralık 2026: Panik Alımı +%20,7 (20 işlem, 18'i kârda, düşüş %5,4), Kırılım −%27,5, Momentum −%24,5, Trend −%28,4, BTC tutmak −%36,9. Son üç mod %30 frenine takılıp durdu. Panik Alımı kârının çoğu 10 Ekim 2025'ten geldi. Son 3 ayda −%0,6.

**Karar:** Panik alımı fikrini bağımsız bir proje de destekliyor, ama son bir yılda etkisi zayıflamış olabilir. Eşikler değiştirilmedi. Yeni kanıt yalnızca canlı paper'dan gelebilir.

# Dördüncü araştırma: yalnızca Atlas'ta bulunan coinler

28 Aralık 2026. Araştırma artık yalnızca Atlas'ta listeli coinlere bakar.

## Liste

- Kaynak: açık bir Atlas oturumunda arama penceresinin **Kripto** filtresi. 345 coin, 573 işlem çifti (TL, USD, USDT). Dosya: `packages/core/crypto/atlas-coins.json`.
- 1.190 aramanın 95'i yanıtsız kaldı. Bunların 87'si coin kodu (XMR, RUNE, STORJ, WBTC gibi) ve dosyada `unanswered` altında duruyor. Atlas'ta olup olmadıkları bilinmiyor.
- Atlas bir aramada en çok 10 çift gösteriyor. Kod ve iki harfli aramalarla çıkmayan birkaç coin eksik kalmış olabilir. Midas 400'den fazla coin sunduğunu yazıyor.
- Midas'ın herkese açık [Canlı Kripto](https://www.getmidas.com/canli-kripto/) sayfası Atlas'la aynı değil: oradaki 355 coinin 298'i Atlas'ta bulundu, 35'i bulunamadı (MKR, EOS, OM gibi), 22'si yanıtsız kaldı. XAUT, XTZ ve MON gibi 47 coin yalnızca Atlas'ta çıktı.
- Bazı coinlerin kodu Atlas'ta farklı: BTTC, BEAMX, RONIN, 1000CAT, A (eski EOS), MANTRA (eski OM).
- Botun taradığı 18 coinin hepsi Atlas'ta var. QNT'nin USD çifti yok, diğerlerinin üç çifti de var. Üçüncü araştırmada iki kuralın kârını taşıyan ZEC Atlas'ta çıkmadı.

## Sonuç

5 dakikalık mum, yön başına %0,30 maliyet, son 24 saatte en az 5 milyon USD hacim. Panik Alımı kuralı ve eşikleri değiştirilmedi.

| Dönem | Coin | Panik günü | İşlem | İşlem başına | Gün ortalaması, %95 aralık | %1 maliyetle aralık |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| 2021-2022 | 89 | 68 | 749 | +%7,5 | +1,9 / +7,7 | +0,4 / +6,2 |
| 2023 – Mart 2024 | 105 | 16 | 264 | +%6,5 | +1,0 / +6,1 | −0,5 / +4,6 |
| Mart 2024 – 21 Aralık 2026 | 9 | 8 | 20 | +%9,8 | +3,7 / +18,2 | +2,3 / +16,6 |
| Yalnızca son 1 yıl | 9 | 2 | 6 | +%2,6 | −1,2 / +21,1 | −2,5 / +19,4 |

- Panik Alımı Atlas'taki coinlerle de üç dönemde artıda kaldı. Her dönemin en iyi günü çıkarılınca da artıda. Son 1 yılda ise en iyi gün çıkınca kalan 5 işlem −%1,2.
- Sıçrama kovalayan kurallar ve ClucMay dip alımı 2021 – Mart 2024'te yine zarar etti. Tek istisna 1 saatte +%20 kuralı: 2023 – Mart 2024'te +%0,7, ama aralık sıfırı içeriyor ve 2021-2022'de −%2,1.

## Sınırlar

- Bu yeni bir sınav değil: dönemler ve eşikler önceki araştırmayla aynı.
- Bugünkü listeyi geçmişe uygulamak batan ve listeden çıkan coinleri dışarıda bırakır. Dip alımını olduğundan iyi gösterir.
- Atlas'taki 345 coinin yalnızca 105'inin Mart 2024'e kadar, 9'unun bugüne yakın 5 dakikalık verisi bulundu. Yeni coinlerin çoğu test edilmedi.
- LIT verisi Litentry'ye ait, Atlas'taki LIT ise Lighter. Bu yüzden teste girmedi.

**Karar:** Botun coin listesi bu araştırmada değişmedi. Panik Alımı'na coin eklemeden önce her coinin Yahoo'daki doğru kodu doğrulanmalı. Sonucu beşinci araştırmada.

# Beşinci araştırma: Panik Alımı'na yeni coinler

28 Aralık 2026. Panik Alımı artık 55 coin tarar (önceden 18). Diğer modlar 13 coinde kaldı.

## Coinler nasıl seçildi

- Atlas'taki 345 coin, dolar coinleri hariç, Yahoo'da adı ve koduyla arandı. Kod yetmedi, Yahoo'daki adın Atlas'taki adla aynı olması istendi. Örneğin SUI'nin kodu `SUI20947-USD`.
- Dört coinin adı farklı yazılıyor ama aynı coin: XRP (Ripple), CRV (Curve DAO), [AERO (eski Aerodrome)](https://theblock.co/news/defi/2026-10-21-aerodrome-velodrome-merge-aero-421514), [GRAM (eski Toncoin)](https://coinmarketcap.com/academy/article/toncoin-rebrands-to-gram).
- Sonuçtan önce konan eşikler: son 30 günün ortanca hacmi en az 20 milyon USD ve en az 365 günlük fiyat. Altın coinleri (PAXG, XAUT) saatte %10 düşmediği için alınmadı.
- **Sonuç görüldükten sonra** süre iki tam yıla çıkarıldı. EVAA art arda beş kez %30 stop'a takıldı. İki yıldan genç 18 coin (EVAA, TRUMP, PENGU, ASTER, GRAM gibi) listeye girmedi. Bu yüzden aşağıdaki sonuç yeni liste için iyimserdir.

## Sonuç

Yahoo fiyatı, yön başına %0,30 maliyet, 24 saat sonra veya %30 zararda satış.

Saatlik mum, 29 Aralık 2024 – 28 Aralık 2026. İlk yükselen 5 dakikalık mum görülemediği için bir sonraki saatin açılışından alındı:

| Coinler | Gün | İşlem | İşlem başına | %1 maliyetle | En iyi gün çıkınca |
| --- | ---: | ---: | ---: | ---: | ---: |
| Eski 18 | 2 | 14 | +%20,3 | +%18,6 | −%7,3 |
| Eklenen 37 | 5 | 23 | +%11,5 | +%10,0 | +%1,4 |
| Elenen genç coinler | 8 | 15 | −%3,6 | −%4,9 | −%7,2 |

5 dakikalık mum, botun kendi kuralı, son 60 gün:

| Coinler | Gün | İşlem | İşlem başına | %1 maliyetle |
| --- | ---: | ---: | ---: | ---: |
| Eski 18 | 1 | 8 | +%1,7 | +%0,2 |
| Eklenen 37 | 1 | 29 | +%1,0 | −%0,4 |
| Elenen genç coinler | 4 | 21 | −%6,2 | −%7,5 |

10 eşit parçayla sermaye: saatlik testte eski liste +%22,3, yeni liste +%25,4. 5 dakikalık testte +%1,3 ve +%2,4.

## Sınırlar

- Kârın çoğu tek günden, 3 Şubat 2025'ten geliyor. Son 1 yılda eklenen coinlerin 10 işlemi ortalama −%0,1.
- Yeni coinler çoğunlukla aynı panik günlerinde işlem açar. İşlem sayısını artırır, bağımsız gün sayısını az artırır. Güven aralığı bu kadar az günle anlamlı olmadığı için yazılmadı.
- Saatlik test saat içinde olup biten çöküşü göremez. 10 Ekim 2025'te BTC bir saat içinde %8 düşüp geri döndü, saatlik kapanışta fark %0,5 kaldı. O gün bu tabloda yok.
- Yahoo'nun saatlik BTC verisinde 28 Ekim ve 28 Kasım 2025'te 12 ve 21 saatlik boşluk var. Böyle bir boşlukta bot da sinyal göremez.
- Yalnızca bugün hâlâ hacimli olan coinler denendi. Batanlar yok, bu da sonucu olduğundan iyi gösterir.
- 5 ve 15 dakika gecikme bu testte denenmedi.

**Karar:** 37 coin yalnızca sanal parayla izlenmek için eklendi. Daha çok kazandırdığına dair kanıt zayıf. Eşikler değişmedi.

Tekrar: `node research/crypto_yahoo_check.mjs`. Yahoo'ya erişen bir bilgisayarda yaklaşık 15 dakika sürer.

# Altıncı araştırma: gün içi al-sat

28 Aralık 2026. Soru: gün içindeki küçük iniş çıkışlardan kazanan bir kural var mı? **Küçük dalgalanmalarda yok.** Yalnızca sert düşüşten sonraki tepki maliyeti aşıyor. O kural da Yahoo'nun son 60 gününde zarar etti. **Mod eklenmedi.**

## Yöntem

- 5 dakikalık mum, yön başına %0,30 maliyet, son 24 saatte en az 5 milyon USD hacim, yalnızca Atlas'taki coinler. Alım sonraki mumun açılışından, en uzun tutma 24 saat.
- 7 kural ailesi, 720 ayar: düşüşten dönüş, yalnız düşen coin, hafif panik, RSI/Bollinger dibi, yatay bandın dibi, 24 saatlik hacimli ortalamadan (VWAP) sapma, güçlü coinde geri çekilme.
- Her ailenin en iyi ayarı 2021-2022'de seçildi (105 coine kadar), sonra değiştirilmeden Ocak 2023 – Mart 2024'te (aynı coinler) ve Mart 2024 – 21 Aralık 2026'da (9 büyük coin) sınandı.

## Sonuç

İşlem başına, maliyetten sonra. Aralık gün bazında, %95. "Hesap" 10 eşit parçayla toplam getiri.

| Kural (2021-2022'nin en iyisi) | 2021-2022 | 2023 – Mart 2024 | Mart 2024 – Aralık 2026 | Son dönemde gün aralığı | Son dönemde hesap |
| --- | ---: | ---: | ---: | --- | ---: |
| Yalnız düşen coin (1 saatte −%3, hedef %2) | −%0,56 | −%0,38 | −%0,41 | −0,8 / +0,0 | −%8 |
| Güçlü coinde geri çekilme (hedef %2, 1 saat) | −%0,45 | −%0,50 | −%0,53 | −0,9 / −0,3 | −%10 |
| Yatay bandın dibi | −%0,70 | −%0,34 | −%0,50 | −0,7 / +0,1 | −%41 |
| RSI/Bollinger dibi | −%0,26 | +%0,30 | −%0,60 | −0,2 / +0,2 | −%96 |
| Hafif panik (BTC −%1, coin −%3) | +%0,12 | +%1,51 | +%0,10 | −0,4 / +0,9 | −%39 |
| 4 saatte −%8 düşüşten dönüş | +%1,17 | +%2,55 | +%2,24 | +0,7 / +4,2 | +%25 |
| **24 saatlik VWAP'ın %8 altı** | +%1,32 | +%2,81 | +%4,49 | +1,1 / +5,8 | +%57 |

- Hızlı al-sat kurallarının maliyetsiz kazancı işlem başına %0,04 ile %0,22 arasında. Al-sat maliyeti %0,60 olduğu için hepsi zarar etti.
- Geçen iki kuralın kazancı küçük hareketten değil, sert düşüşten geliyor. BTC'nin son 24 saatte panik yaşamadığı günlerde etkisi çoğunlukla kayboluyor.

## Dip Tepkisi (denendi, eklenmedi)

Kural: 24 saatlik ortalamanın en az %8 altındaki coin ilk yükselen mumda alınır, 24 saat sonra veya %10 zararda satılır.

Yahoo'nun 5 dakikalık kripto hacmine güvenilmediği için VWAP yerine 24 saatlik düz fiyat ortalaması kullanıldı. Bu değişiklik sonuçlar görüldükten sonra yapıldı, aynı dönemlerle denendi:

| Dönem | Coin | Gün | İşlem | İşlem başına | Gün ortalaması, %95 aralık | Hesap | En derin düşüş |
| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| 2021 | 105'e kadar | 245 | 4.778 | +%2,0 | +2,1 / +4,3 | +%151 | %44 |
| 2022 | 105'e kadar | 211 | 2.764 | −%0,3 | −0,1 / +1,7 | −%53 | %62 |
| 2023 – Mart 2024 | 105'e kadar | 203 | 1.369 | +%3,0 | +0,5 / +2,8 | +%124 | %19 |
| Mart 2024 – Aralık 2026 | 9 | 69 | 235 | +%1,6 | +0,6 / +3,3 | +%1 | %9 |
| Yalnızca son 1 yıl | 9 | 17 | 50 | +%0,6 | −2,0 / +4,4 | −%8 | %8 |

**Yahoo'nun son 60 günü, 55 coin (28 Aralık 2026):** 33 günde 221 işlem, işlem başına −%0,06, hesap **−%15,5**. 4 Aralık'ta 64 işlem ortalama −%4,6 kaybetti, 5 Aralık'ta 18 işlem ortalama +%10,5 kazandı. BLUR, 26-30 Kasım'da art arda sekiz kez %10 stop'a takıldı. Bu deneme kural seçildikten sonra yapıldı ve kuralı desteklemedi.

- 15 dakika gecikmeyle dört dönemin işaretleri aynı kaldı. En iyi gün çıkarılınca ilk dört dönem artıda.
- Panik Alımı'ndan sık işlem açar: 9 coinle Mart 2024'ten beri 69 gün, Panik Alımı 8 gün.

## Sınırlar

- **Uzun düşen piyasada kaybettirir.** 2022'de hesabın yarısı gitti.
- Dayanağı ince: gün ortalaması artıda olduğu halde hesap 2024-2026'da yerinde saydı. Son 1 yılda ve son 60 günde hesap zarar etti.
- Maliyete çok duyarlı: yön başına %1 maliyetle hesap dört dönemde de zarar ediyor (−%51, −%85, −%13, −%25). Panik anında alış-satış farkı açılabilir.
- Son dönemde yalnızca 9 büyük coin var, 55 coinin tamamı yalnızca son 60 günde denendi. Batan coinler eksik, bu da dip alımını iyi gösterir.
- Tabloda stop'tan hemen sonra yeni alım serbestti, Yahoo denemesinde 30 dakika beklendi.

**Karar:** Alper modu eklememeyi seçti. Botun modları değişmedi.

Tekrar: `python research/crypto_daytrade_test.py --help`. Yahoo'ya erişen bir bilgisayarda son 60 gün: `node research/crypto_dip_yahoo.mjs`.
