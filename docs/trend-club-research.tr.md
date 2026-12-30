# Kırılım kuralları araştırması (Trend Kulübü yöntemi)

Tarih: 30 Aralık 2026. Veri: Yahoo günlük, temettü ve bölünmeye göre düzeltilmiş. Kurallar sonuçlara bakılmadan yazıldı. Betik: `research/trend_club_test.mjs`.

## Kural

- QQQ SMA 50 üstünde; hisse SMA 50 ve SMA 200 üstünde ve son 63 günde QQQ'dan güçlü.
- Son 20 günün derinliği en çok %15. Kapanış bu 20 günün zirvesini ilk kez aşıyor, en çok %5 üstünde; hacim önceki 10 gün ortalamasının en az 1,2 katı.
- Stop kırılım gününün dibi; en çok %2 altında SMA 50/100/200 varsa o. Stop yalnızca kapanışla çalışır.
- Hedef zirve + derinlik; risk/ödül en az 2. QQQ SMA 50 altında kapanırsa hepsi satılır.
- Sinyal kapanıştan, işlem ertesi açılıştan; yön başına %0,05 kayma.

## Sonuç (işlem başına, ücretsiz)

| Sürüm | 2005-2016 | 2017-2026 | Aynı günlerde QQQ (2017-2026) |
|---|---|---|---|
| Hedefte satan | %0,20 | %0,79 | %0,61 |
| Stopu SMA 50 ile yükselten, hedefsiz | %0,27 | %1,51 | %1,01 |

1000 $, 3 pozisyon, emir başına 1,50 $, 2017-2026, aynı gün sinyalleri 200 kez karıştırılarak: hedefte satan 0,25 kat, hedefsiz 3,62 kat (sonuçların %80'i 1,89-5,25), QQQ 6,09 kat. En büyük düşüş %80, %18 ve %35.

## Sınırlar

- Bugün bilinen hisselerle test edildi; kapanan ve küçülen hisseler yok, sonuç olduğundan iyi görünür.
- Bilanço tarihleri bilinmiyor. Formasyonu gözle seçme ölçülmedi.
- Hacim, göreceli güç veya piyasa koşulunu kaldırmak ve derinliği %25 yapmak hedefte satan sürümü ücretin üstüne çıkarmadı.
- Düşüşler açık pozisyonlar maliyetinden sayılarak ölçüldü, gerçekte daha büyüktür.

## Eklenen mod

**Trend Kulübü** modu (`packages/core/modes/trend-club.mjs`) yalnızca paper kovada çalışır ve hedefsiz sürümü uygular. 131 hisseyi tarar, dün kapanan günün sinyaliyle ertesi seansta işlem yapar, en çok 3 eşit pozisyon tutar. Stop gün içinde değil, kapanışta sınanır. `tests/trend-club.test.mjs`, modun alım ve satım günlerini betiğinkilerle karşılaştırır.

Testten farkları: bir günde 3'ten çok sinyal varsa QQQ'dan en güçlü olan önce alınır (testte sıra rastgeleydi). Emir seans açılışında değil, botun açılıştan sonraki ilk turunda, güncel fiyatla dolar. Botun azami düşüş sınırı yeni alımı durdurabilir. Paper kovada emir ücreti düşülmez.
