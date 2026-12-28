# Yedinci araştırma: X'teki "10 AI trades" kartları

28 Aralık 2026. Kaynak: [@DaviddDotTech gönderisi](https://x.com/DaviddDotTech/status/2137145009770307713). **Al-sat kuralı eklenmedi.** Kartlardan alınan tek parça, panelde her modun kendi paper karnesi.

## Kartlarda ne var

- 10 örnek işlemin 6'sı açığa satış, çoğu 10-15 kat kaldıraçla gösterilmiş. Atlas'taki bot yalnızca alıp satar, bu yüzden açığa satışlar kullanılamaz.
- Göstergelerin yalnızca adı var (JP TrendForce, Ergo-Flex, Super FVMA gibi), formülü yok. Gönderinin devamı ücretli bir topluluğa yönlendiriyor. Gösterilenler yazarın seçtiği kazançlı işlemler; bağımsız doğrulaması yok.
- Büyük yüzdeler kaldıraçtan geliyor. Kartın kendisi de yazıyor: "+%23,21" hesapta +%0,70.

| Karttaki fikir | Bizde durum |
| --- | --- |
| Kapanan mumu bekle, sonraki açılıştan al (1) | Zaten böyle |
| Hesabın eşit payı, zarardan sonra da aynı kural (5, 6, 10) | Zaten böyle |
| Dört sinyal birlikte onaylasın, stop ve hedef sabit kalsın (1, 3, 9) | Aşağıda sınandı, geçemedi |
| Stop'u başabaşa çekme (4) | Aşağıda sınandı, sonucu değiştirmedi |
| Her coine ayrı ayar (7) | Aşağıda sınandı, zararlı |
| Geçmiş testi gerçek sonuçtan ayır: ayarları kilitle, 3 ay ve 20 işlem bekle, kâr faktörüne bak (2, 8, 9) | Panele eklendi |

## Yöntem

- Formüller gizli olduğu için kendi karşılığımız yazıldı: fiyat hızlı ortalamanın üstünde, hızlı ortalama yavaşın üstünde, MACD çizgisinin üstünde, hacim ortalamasının üstünde. Dördü ilk kez birlikte sağlanınca sonraki mumun açılışından alınır, yalnızca stop veya hedefte satılır.
- 72 ayar: 1, 2, 4 saatlik mum; EMA 20/50 veya 50/200; BTC de yükselsin veya şart olmasın; stop 2 veya 3 ATR; hedef stop'un 1,5, 2 veya 3 katı. En iyisi 2021-2022'de seçildi, sonra değiştirilmedi.
- Yön başına %0,30 maliyet, son 24 saatte en az 5 milyon USD hacim, yalnızca Atlas'taki coinler, 10 eşit parça.

## Sonuç

Seçilen ayar: 4 saatlik mum, EMA 50/200, BTC şartı var, stop 3 ATR, hedef 3 katı.

| Dönem | Coin | İşlem | İşlem başına | Kâr faktörü | Gün ortalaması, %95 aralık | Hesap | En derin düşüş | Artıda kalan ayar |
| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| 2021-2022 (seçim) | 105'e kadar | 1.251 | +%8,3 | 1,82 | +4,6 / +11,2 | +%303 | %65 | 45 / 72 |
| 2023 – Mart 2024 | 105'e kadar | 1.283 | +%6,1 | 1,84 | +2,5 / +7,2 | +%335 | %29 | 46 / 72 |
| Mart 2024 – 21 Aralık 2026 | 9 büyük | 248 | +%0,3 | 1,06 | −2,2 / +2,2 | −%1 | %27 | 1 / 72 |
| Yalnızca son 1 yıl | 9 büyük | 88 | −%0,6 | 0,85 | −2,7 / +1,2 | −%6 | %12 | 0 / 72 |

- Aynı saatlerde BTC tutmak 2023 – Mart 2024'te işlem başına +%5,0 getirdi (maliyetsiz; kural +%6,7). Yani o dönemin kazancının çoğu yükselen piyasadan.
- Mart 2024'ten sonra %1 maliyetle hesap −%30. 5 ve 15 dakika gecikme sonucu değiştirmedi.
- **Coin başına ayrı ayar:** 9 büyük coinde 2021-2022'nin en iyi ayarlarının kâr faktörü ortancası 2,13'ten 0,96'ya indi, hesap −%11. 86 coinde 2023 – Mart 2024'te hesap +%74 oldu, tek ortak ayar +%335 yaptı. Coin başına ayar geçmişe uydurma riskini artırıyor.
- **Stop'u başabaşa çekmek:** 2023 – Mart 2024'te işlem başına kazancı +%6,1'den +%2,7'ye düşürdü, son dönemde fark yok (+%0,3). Hesap ilk dönemde +%384 ile daha iyi, ikincisinde +%137 ile daha kötü.
- **Uzun zarar serisi:** 105 coinde üst üste 78, 9 coinde 25 zararlı işlem görüldü. Kartlardaki "en çok 7" tek coin ve 82-340 işlem için.

## Panele eklenen karne

"Modların gerçek karnesi" yalnızca bottaki sanal işlemleri sayar: biten işlem, satış günü, kâr faktörü, en çok üst üste zarar. 20 biten işlem ve ilk alıştan sonra 90 gün dolmadan "Kayıt yetersiz" yazar. Sonra kâr faktörü en az 1,1 ise "Geçti" der. Bu eşikler karttan alındı ve düşük bir çıtadır: "Geçti" kâr kanıtı değildir ve hiçbir kilidi açmaz. Panik Alımı bir günde 10 işlem açabildiği için satış günü sayısı ayrıca gösterilir. Defter sıfırlanınca karne de sıfırlanır.

## Sınırlar

- Yazarın kendi göstergeleri sınanmadı, çünkü kuralları açık değil. Sonuç yalnızca bizim yazdığımız karşılık içindir.
- Son dönemde yalnızca 9 büyük coin var. Batan coinler eksik.
- "Hesap" sütunu hangi sinyalin 10 yerden birini kaptığına çok bağlı: 2023 – Mart 2024 sonucu 5 dakika gecikmeyle +%335 yerine +%162 çıktı.
- En derin düşüş yalnızca kapanan işlemlerle hesaplandı, gerçekte daha derin olabilir.

Tekrar: `python research/crypto_votes_test.py --help`.
