# Dokuzuncu araştırma: saatlik Donchian Kanalı

30 Aralık 2026. Kaynak: [@MrRakun35 gönderisi](https://x.com/MrRakun35/status/2137942138646110220). **Mod eklenmedi.** Fikir çalışıyor, ama en iyi ayarı bottaki **Kripto Kırılım** ile aynı işi yapıyor ve ondan ayırt edilebilir bir kazancı yok.

Gönderinin yalnızca kısa metni okunabildi: "Donchian Kanalı ... gerçek bir alfa", BTC, ETH ve SOL, 1 saatlik mum, 1 Ocak 2020'den bugüne, farklı parametreler. Metnin devamı ve görseli okunamadı. Bu yüzden yazarın ayarları ve sonuç tablosu burada yok.

## Yöntem

- Kural: saatlik kapanış önceki N saatin en yükseğini aşınca alınır, önceki M saatin en düşüğünün altına inince satılır. İşlem sonraki saatin açılışından.
- 54 ayar, sonuçtan önce sabitlendi: N = 24, 48, 72, 120, 168, 240, 336, 480, 720 saat; M = N'nin tamamı, yarısı, çeyreği; BTC 50 günlük ortalamasının üstünde olsun veya şart olmasın.
- En iyi ayar 2020-2022'de seçildi (yıllık getiri / en derin düşüş), sonra değiştirilmedi.
- Para üç coine eşit bölünür. Yön başına %0,30 maliyet. Düşüş saatlik fiyatla ölçülür, açık pozisyon dahil.
- Veri: Binance'in herkese açık arşivi, 28 Aralık 2026'ya kadar. SOL Ağustos 2020'de başlıyor.

## İddia doğru mu?

2020'den bugüne, BTC şartı olmayan 27 ayardan artıda kalanlar ve ortanca toplam getiri:

| | BTC | ETH | SOL |
| --- | ---: | ---: | ---: |
| Yalnız al, maliyetsiz | 27, +%513 | 27, +%844 | 27, +%2.679 |
| Yalnız al, %0,30 maliyet | 20, +%292 | 22, +%238 | 22, +%1.525 |
| Al ve açığa sat, %0,30 maliyet | 13, −%8 | 14, +%18 | 18, +%109 |
| Alıp tutmak | +%577 | +%1.112 | +%1.997 |

Maliyetsiz bakınca her ayar kazanıyor, ama ortanca ayar üç coinden ikisinde alıp tutmanın gerisinde. Kazancın büyük bölümü 2020-2021 yükselişinden.

## Sonuç

Seçilen ayar: 720 saat (30 gün) giriş, 720 saat çıkış, BTC şartı var.

| Dönem | İşlem | Donchian hesabı | En derin düşüş | Kripto Kırılım hesabı | BTC tutmak | Artıda kalan ayar |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 2020-2022 (seçim) | 32 | +%1.971 | %45 | +%1.585 | +%129 | 48 / 54 |
| 2023-2024 | 30 | +%237 | %41 | +%294 | +%462 | 50 / 54 |
| 2025 – 28 Aralık 2026 | 27 | −%14 | %39 | −%25 | −%48 | 14 / 54 |
| Yalnızca son 1 yıl | 12 | −%5 | %19 | −%11 | −%45 | 19 / 54 |

- **Kırılım'dan farkı yok.** Kırılım kuralı (55 gün giriş, 20 gün çıkış, BTC EMA50) aynı fiyat ve coinlerle 2023 – Aralık 2026'da +%155, Donchian +%153 yaptı. Aylık fark −%0,02, %95 aralık −1,4 / +1,4. 9 büyük coinle +%103 ve +%111, aralık yine sıfırı içeriyor.
- Aynı sürede BTC tutmak +%195 getirdi, ama en derin düşüşü %67. Donchian'ınki %51.
- **Saatlik mumun hızlı ayarları maliyete yeniliyor.** 2023'ten beri 24 saatlik kanalın ortanca ayarı maliyetsiz +%209, maliyetle −%52. 48 saatlik −%18. 5 gün ve üstü kanallar +%190 ile +%293 arasında.
- Her yıl yalnızca o güne kadarki veriyle ayar seçilseydi: 2022 −%31, 2023 +%165, 2024 +%31, 2025 −%8, 2026 +%5. Toplam +%132, BTC tutmak +%5.
- 5 ve 15 dakika gecikme sonucu değiştirmedi. %1 maliyetle 2023-2024 +%192, 2025-2026 −%24.

## Sınırlar

- 2025'ten beri işlem başına −%1,5, gün ortalamasının aralığı −6,4 / +1,5. Son iki yılda kazandırdığına dair kanıt yok. Değeri, düşen piyasada BTC tutmaktan az kaybettirmesi.
- Kazanç az sayıda büyük işlemden geliyor: 2023-2024'te en iyi gün çıkınca gün ortalaması +%18,2'den +%7,1'e iniyor.
- Seçilen ayar denenen en uzun kanal. Daha uzunu denenmedi.
- BTC, ETH ve SOL bugün büyük oldukları için seçilmiş coinler. Bu, sonucu olduğundan iyi gösterir.
- Kırılım karşılaştırması aynı kuralı coin başına eşit parayla çalıştırır. Bot 13 coin tarayıp en çok 3 tanesini tutar, sonucu farklı olur.

**Karar:** Botun modları değişmedi. Bu fikri kullanmak isteyen, Kripto sekmesinde Kripto Kırılım'ı seçebilir.

Tekrar: `python research/crypto_donchian_test.py download`, sonra `test`.
