# Sekizinci araştırma: makine öğrenmesiyle bot eğitme kartları

28 Aralık 2026. Kaynak: [@RetroValix gönderisi](https://x.com/RetroValix/status/2137320208830226536), 10 kart. **Alım satım kuralları değişmedi.** Rehberin yöntemi sağlam, ama iki uygulanabilir fikri bizim sinyallerde kazancı güvenilir biçimde artırmadı.

## Kartlarda ne var

- Kârlı bir strateji iddiası yok. Örnek model BTC'nin yönünü değil, sonraki 10 günün oynaklığını tahmin ediyor. Ortalama hatası, geçmiş 10 günü aynen kullanmaya göre 0,836'dan 0,669 puana iniyor.
- Kuralları bizimkilerle aynı: geleceği görme, zamana göre ayır, son dönemi bir kez kullan, maliyeti düş, basit bir kıyasla yarıştır.

| Karttaki fikir | Bizde durum |
| --- | --- |
| Zamana göre ayırma, sızıntı önleme, maliyet, güven aralığı (4, 6, 8) | Zaten yapılıyor |
| Eldeki sinyalleri eğitilmiş modelle süzmek (1, 7) | Aşağıda sınandı, tutarsız |
| Oynaklık tahminiyle risk ayarı (1, 3, 8) | Aşağıda sınandı, sabit küçük paydan iyi değil |
| Süzülmeden önceki bütün sinyalleri ve atlanma nedenini kaydetmek (2) | Eklendi: "Panik sinyali kaydı" |
| Emir defteri, açık pozisyon, fonlama oranı (2) | Elimizde bu veri yok |

## Sinyali modelle süzmek

Panik Alımı'nın kendi sinyali eğitim için çok az, bu yüzden daha sık sinyal veren iki kural kullanıldı: 24 saatlik ortalamanın %8 altı (5.153 sinyal) ve yedinci araştırmadaki dört sinyalli trend (3.288 sinyal). Model alımdan önce bilinen 17 değeri görür: coin ve BTC'nin 1 saat - 7 gün getirisi ile oynaklığı, hacim ve düşen coinlerin oranı. Her çeyrekte yalnızca o güne kadar kapanmış işlemlerle yeniden eğitilir. Kazanma olasılığı başabaş noktasını aşmayan sinyal alınmaz. Ayarlar sonuçtan önce sabitlendi. Yön başına %0,30 maliyet.

İşlem başına net sonuç. "Fark" alınan ile elenen arasındaki farkın gün bazında %95 aralığı.

| Kural, model | Dönem | Hepsi alınsa | Modelin aldığı | Elediği | Fark | Hesap: hepsi / model |
| --- | --- | ---: | ---: | ---: | --- | ---: |
| Dip, lojistik | 2021-2022 | +%0,8 | +%1,0 | −%0,7 | −3,1 / +5,2 | +%49 / +%58 |
| Dip, lojistik | 2023 – Mart 2024 | +%3,1 | +%3,3 | +%0,9 | −2,0 / +6,2 | +%51 / +%48 |
| Dip, ağaçlar | 2021-2022 | +%0,8 | +%0,7 | +%1,2 | −2,8 / +1,9 | +%49 / +%82 |
| Dip, ağaçlar | 2023 – Mart 2024 | +%3,1 | +%3,8 | −%1,1 | +1,4 / +8,2 | +%51 / +%68 |
| Trend, lojistik | 2021-2022 | +%7,8 | +%1,1 | +%29,5 | −36,6 / −20,4 | +%353 / +%23 |
| Trend, lojistik | 2023 – Mart 2024 | +%6,1 | +%6,1 | +%5,5 | −6,9 / +8,0 | +%335 / +%321 |
| Trend, lojistik | Mart 2024 – Aralık 2026 | +%0,4 | +%0,6 | −%1,9 | −1,3 / +6,1 | +%2 / +%6 |
| Trend, ağaçlar | 2021-2022 | +%7,8 | +%4,2 | +%12,9 | −13,6 / −3,8 | +%353 / +%204 |
| Trend, ağaçlar | 2023 – Mart 2024 | +%6,1 | +%6,0 | +%6,3 | −3,7 / +3,3 | +%335 / +%236 |
| Trend, ağaçlar | Mart 2024 – Aralık 2026 | +%0,4 | +%1,5 | −%3,4 | +0,1 / +9,0 | +%2 / +%25 |

- Dip kuralında Mart 2024'ten sonra model 84 sinyalin yalnızca 1'ini eledi, yani hiçbir şey öğretmiyor.
- Trend kuralında ağaç modeli son dönemde iyi görünüyor (düşüş de %27'den %18'e indi). Ama aynı model 2021-2022'de en iyi işlemleri eledi, 2023'te fark yaratmadı. Bu kadar çok karşılaştırmada birinin sınırı kıl payı geçmesi şansla da olur. Son 1 yılda aldığı 44 işlem ortalama +%0,2, aralık sıfırı içeriyor.
- Modelin kazananı kaybedenin önüne koyma oranı dönemlere göre 0,37 ile 0,67 arasında gezdi. 0,50 yazı turadır.

## Tutarı oynaklığa göre ayarlamak

Botun günlük modları aynı kodla yeniden oynatıldı. Coin son 20 günde ne kadar oynaksa o kadar az alındı. Hedef oynaklık 2019-2021'de seçildi. Az almak kaybeden modda zaten zararı küçültür, bu yüzden "her zaman aynı küçük pay" ile de karşılaştırıldı. 9 büyük coin.

| Mod | Dönem | Şimdiki | Oynaklığa göre | Hep aynı küçük pay | Yıllık fark, %95 aralık |
| --- | --- | ---: | ---: | ---: | --- |
| Kırılım | 2022 – Mart 2024 | +%281 | +%150 | +%178 | −15,1 / +3,0 |
| Kırılım | Mart 2024 – Aralık 2026 | −%27 | −%14 | −%18 | −5,7 / +7,2 |
| Momentum | 2022 – Mart 2024 | +%85 | +%48 | +%61 | −16,7 / +6,2 |
| Momentum | Mart 2024 – Aralık 2026 | −%29 | +%17 | +%6 | −13,4 / +12,7 |
| Trend | 2022 – Mart 2024 | −%13 | −%1 | −%8 | −3,6 / +9,2 |
| Trend | Mart 2024 – Aralık 2026 | −%12 | −%1 | −%8 | −3,2 / +6,7 |

- Fark, sabit küçük paya karşı hiçbir satırda sıfırdan ayrılmıyor. Son dönemdeki iyileşme çoğunlukla daha az alım yapmaktan geliyor.
- Momentum'un −%29'dan +%17'ye çıkması cazip görünüyor, ama yalnızca payı küçültmek de +%6 yapıyor ve son 1 yılda mod yine −%15.

## Sınırlar

- Son dönem (Mart 2024 – Aralık 2026) önceki araştırmalarda da kullanıldı, artık el değmemiş bir sınav değil. 9 büyük coin içeriyor.
- Batan coinler eksik. Yalnızca iki basit model denendi; daha karmaşığı için bağımsız gün sayısı az.
- Panik Alımı'na model bağlanmadı: üç dönemde Atlas coinleriyle toplam 92 panik günü var ve bunların yalnızca 8'i Mart 2024'ten sonra.

**Karar:** İki fikir de eklenmedi. Alper'in onayıyla yalnızca sinyal kaydı eklendi.

## Panik sinyali kaydı

Bot çalışırken BTC 1 saatte en az %2 düşünce, taranan 55 coinden en az %5 düşen her biri `crypto-signals.json` dosyasına yazılır: zaman, coin ve BTC düşüşü, fiyat, alındı mı, alınmadıysa neden, 24 saat sonraki değişim ve bu süredeki en düşük nokta (maliyetsiz). Bir coinin bir saat içindeki düşüşü tek kayıttır. Başka mod seçiliyken de yazılır. Elde tutulan coin yeniden yazılmaz. Bilgisayar veya sunucu kapalıyken görülen düşüşler kaçar. En çok 5.000 kayıt tutulur.

Bu kayıtla kuralı değiştirmeden önce farklı günlerden yeterince panik gerekir: aynı günün kayıtları birbirine bağlıdır.

Tekrar: `python research/crypto_ml_filter_test.py`, `python research/crypto_sizing_test.py`.
