# Swing araştırması

AI Council ekranında tek ABD sembolünü inceleyebilir veya Atlas pozisyon listesini değerlendirebilirsiniz. İki akış da yalnızca araştırma raporu üretir. Emir göndermez ve paper hesabını değiştirmez.

## Teknik yöntem

Tamamlanmış günlük mumlar Yahoo Finance grafik kaynağından alınır. Görünür Atlas fiyatı son 30 saniyede yakalandıysa önceliklidir. Aksi halde Yahoo fiyatı ve kaynak zamanı gösterilir. Ekran yakalama zamanı borsa işlem zamanı değildir.

SMA50 ve SMA200 ile son beş günlük SMA50 yönü trendi sınıflandırır. Üç önceki ve üç sonraki mumla doğrulanan dip ve tepeler destek ve direnç adaylarıdır. ATR14 örnek stop uzaklığı için kullanılır. Son tamamlanan günün hacmi önceki 20 tamamlanmış günün ortalamasıyla karşılaştırılır. Gün içi hacim karşılaştırması yapılmaz.

Berk'in Trend projesindeki SMA50, kapanış teyidi, dirençten desteğe dönüş ve risk/ödül yaklaşımından esinlenilmiştir. Otomatik pivot ve ATR kuralları uygulamanın kendi hesaplamalarıdır. Berk'in birebir hesaplamaları veya güncel görüşleri olarak yorumlanmamalıdır.

Koşullu girişte trend, destek yakınlığı, hacim ve en az 2R direnç mesafesi aranır. Kırılım senaryosu ayrıca günlük kapanış ve 1,2 kat hacim teyidi ister. 2R hedefi fiyat tahmini değildir. Stop fiyatı gerçekleşmeyi garanti etmez.

## Council

Aynı teknik veri yapılandırılmış ücretsiz sağlayıcılara gönderilir. En az üç sağlayıcı yapılandırılmışsa en az üç geçerli oy ve geçerli oyların üçte ikisinde uyum gerekir. İki sağlayıcı varsa ikisi de gerekir. Eksik veya geçersiz yanıtlar raporda gösterilir. AL kararı teknik giriş koşulunu da sağlamalıdır. Her modelin gerekçesi ayrı görülebilir.

İsteğe bağlı yerel Ollama modeli için sunucuyu başlatmadan önce ATLAS_OLLAMA_MODEL değişkenini önceden kurulu model adıyla ayarlayın. Yalnızca 127.0.0.1:11434 üzerindeki mevcut model kullanılır. Model indirilmez. Birden fazla model aynı sağlayıcıya bağımsız oy kazandırmaz.

## Zamanlama

Yerel sunucu çalışırken ABD işlem günlerinde New York saatiyle 10.15 ve seçilirse 15.30 çalışır. Kısa seanslarda ikinci saat 12.30 olur. Standart tatiller ve hafta sonları atlanır. Özel piyasa kapanmaları otomatik bilinmeyebilir. Zamanlama dashboard'dan kapatılabilir. Geçmiş çalışmayı kaçırırsa geriye dönük çağrı yapılmaz.

Portföy listesi son yerel Atlas yakalamasından alınır. Eski liste raporda işaretlenir. Otomatik çalışma mevcut sembol listesini yenilemez. Güncel liste için Atlas Connect bağlantısını yenileyin. Raporlar yerel uygulama destek klasöründe saklanır.

## Kısa geçmiş, seanslar ve haberler

50 günlük mumdan az geçmişte analiz mevcut günlük mumlarla sürer. SMA5 ve SMA20 yalnızca yeterli veri varsa gösterilir. Geçici seviyeler önceki günlük aralıktan alınır ve uzun trend teyidi olmadan alım senaryosu etkinleşmez. 200 günlük ortalama için 200 tamamlanmış gün gerekir.

Yahoo Finance 15 dakikalık mumlarından son beş günün normal, seans öncesi ve seans sonrası hareketleri özetlenir. Hacim ve fiyat gecikebilir veya seans verisi eksik olabilir. Google News RSS üzerinden son yedi günün ilgili başlıkları alınır. Tam makale metinleri incelenmez ve başlıklar nedensellik kanıtı değildir. Her iki kaynak erişilemezse durum gösterilir.

Takip listesinde bağlantısı güncel Atlas ekran fiyatı önceliklidir. Tarihsel referanslar Yahoo Finance üzerinden alınır. Atlas ekranının okunma zamanı borsa kotasyonunun zamanını doğrulamaz. Atlas eklentisi yalnızca görünür satırları aktarır.

## Yakın seviyeler ve maliyet

Günlük pivotlar fiyata uzaklığa göre sıralanır. Fiyatın yüzde 25'inden uzak ve üç ATR/yüzde 12 yakınlık sınırının dışındaki seviyeler elenir. Yakın pivot yoksa son beş günün uçlarından bulunan seviye geçici olarak işaretlenir. Destek senaryosundaki stop desteğin yarım ATR altındadır. Günlük kapanışın destek altında kalması senaryoyu geçersizleştirir. Kırılım senaryosu ayrı değerlendirilir. Bu kurallar Berk yaklaşımından esinlenir ve özgün yöntemin birebir uygulaması olarak doğrulanmamıştır.

15 dakikalık pivotlar ayrı gösterilir. Atlas ortalama maliyeti varsa son yakalanan kayıttan yerel getiri ve stop mesafesi hesaplanır. Maliyet teknik seviyeleri değiştirmez ve model sağlayıcılarına gönderilmez. Eski Atlas kaydı güncel maliyet olarak doğrulanamaz.
