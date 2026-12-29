# Aylık Güçlü 3 ve gün içi hacim araştırması

Tarih: 29 Aralık 2026. Veri: Yahoo günlük, temettüye göre düzeltilmiş kapanışlar. Kurallar sonuçlara bakılmadan yazıldı, ayar aranmadı.

## Kural

23 fon (`packages/core/modes/monthly-strength.mjs`) arasından, ay sonu kapanışında:

1. fiyatı 200 günlük ortalamasının üstünde ve son 252 işlem günündeki getirisi pozitif olanlar kalır;
2. getirisi en yüksek 3 fon alınır, her birine hesabın üçte biri ayrılır;
3. listeden çıkan satılır, listede kalan elde tutulur; koşulu sağlayan fon azsa kalan para nakitte bekler.

Stop yoktur, çünkü test stopsuz yapıldı.

## Sonuç

1000 $, emir başına 1,50 $ ücret ve yön başına %0,05 kayma dahil, Temmuz 2007 - Aralık 2026:

| | Aylık Güçlü 3 | SPY |
|---|---|---|
| Yıllık getiri | %8,8 | %10,4 |
| 2007-2016 yıllık | %3,7 | %6,4 |
| 2017-2026 yıllık | %13,9 | %14,4 |
| En büyük düşüş | %33 | %55 |
| 9 Ekim 2007 - 9 Mart 2009 | %1 | -%55 |
| 19 Şubat - 23 Mart 2020 | -%22 | -%34 |
| 3 Ocak - 12 Ekim 2022 | %19 | -%24 |
| 19 Şubat - 8 Nisan 2025 | -%7 | -%19 |
| 2026 | %1 | %9 |

## Sınırlar

- Endeksten az kazandırdı. Yararı düşüşlerde daha az kaybetmek; ani düşüşte o da kaybediyor.
- Aynı kuralın 3 ve 6 aylık halleri yılda %1,5 ve %4,0 getirdi. 12 ay, denenen üç süre içinde en iyi çıkandı; sonucunun bir kısmı şans olabilir.
- Ters fon (SH, PSQ) eklemek işe yaramadı.
- Bu nedenle mod yalnızca paper kovada çalışır. Botun %10 azami düşüş sınırı bu modda da geçerlidir: sınır aşılınca yeni alım durur, listeden çıkan fon yine satılır. Testte bu sınır yoktu.

## Gün içi hacim eğrisi

RVOL, bugünün bitmemiş hacmini geçmiş tam günlerle kıyasladığı için seans boyunca düşük görünüyordu. Paper kovalarda bugünün hacmi, o saate kadar normalde gerçekleşen paya bölünür. Pay, 18 büyük ABD hissesinin 57 seansındaki 5 dakikalık hacimlerin günlük hacme oranının ortancasıdır (`packages/core/intraday-volume.mjs`). İlk 30 dakikada düzeltme yapılmaz. Tahmin tek bir gün için kabadır: saat 12:30'da pay, günlerin %80'inde 0,29 ile 0,53 arasındaydı.
