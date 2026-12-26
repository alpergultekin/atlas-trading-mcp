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
