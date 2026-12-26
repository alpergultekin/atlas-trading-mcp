# Kripto modları: araştırma ve sınırlar

26 Aralık 2026. Paneldeki **Kripto** sekmesi hisse kovalarından ayrı, yalnızca sanal parayla çalışan bir bottur. Emir göndermez.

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
2. **Dry-Run:** kilitli. Eklenti aramada yalnızca ABD hisse sonucunu kabul ediyor. Atlas'ın kripto arama sonucu, emir formu, adet alanı ve para birimi açık bir Atlas oturumunda tanıtılmalı. `COIN` gibi hisse adları coinlerle karışmamalı.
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
- Bot 18 coini tarar. Bunların tamamı test edilmedi. Yahoo'nun 5 dakikalık fiyatı panik anında gecikebilir.

## Daha çok coin

Günlük modlar yalnızca en yüksek hacimli coinlerle denendi (Ocak 2022 – Mart 2024). Kırılım 6 coinle yılda +%38, ilk 10 coinle +%30, ilk 20 ile +%16, ilk 40 ile −%40 getirdi. Hacim filtresi zararı azaltıyor ama 6 büyük coini geçmiyor. Bu yüzden günlük modlar 13 coinde kaldı.

## X paylaşımları

Gönderilerin içi okunamadı, yalnızca arama başlıkları görüldü. Öne çıkanlar yeni çıkan mini coinleri ilk saniyelerde alan botlar. Bunlar zincir üstünde cüzdan ister ve Atlas'ta yapılamaz. Sahte kazanç paylaşımlarının Telegram botuna yönlendirip cüzdan boşalttığını anlatan [bir inceleme](https://dev.to/__747bb5a1521/the-ai-quant-bot-mirage-inside-the-polymarket-copytrade-scam-network-flooding-crypto-twitter-1856) var. X'ten hiçbir bot kurulmadı.

## Tekrar çalıştırma

`python research/crypto_intraday_test.py --help`. Mart 2024 sonrası için [crypto-dataset](https://github.com/Speirsy11/crypto-dataset) (CC0) kullanıldı.
