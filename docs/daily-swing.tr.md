# Daily Swing ve paper stratejileri

Dashboard'da Daily Swing bölümünde 15 dakika veya 60 dakika seçilir. Yalnızca tamamlanmış normal seans mumları kullanılır. 60 dakikalık mumlar 09.30 New York açılışına hizalanır ve son eksik 30 dakika dışarıda bırakılır. Son altı mumun gövdeleri, tepe/dip yönü ve kapanış eğimi EMA20 ve Wilder ADX14/DI ile birlikte değerlendirilir. ADX yönü tek başına göstermez. Dört yönlü mum, beş karşılaştırmadan üçünde aynı yönde tepe/dip, eğim ve EMA yönü ile ADX >=20 koşulları aranır. Veri eskiyse veya teyit yoksa beklenir. Altı mumun en düşük/en yüksek fiyatı aralık sınırıdır. Stop örneği alt sınırın 0,25 ATR14 altındadır.

## Paper karşılaştırması

Her yöntem ayrı sermayeyle 15 dakikalık geçmiş mumlarda değerlendirilir. Uzun pozisyonlar simüle edilir. Açığa satış, kaldıraç ve gerçek emir yoktur.

- VWAP dönüşü, seans başından hacim ağırlıklı tipik fiyat ve ağırlıklı standart sapma kullanır. Önceki kapanış alt 2 sapma bandında veya altında, yeni kapanış yükseliyorsa ve ADX14 25 altında ise dönüş aranır. Hedef VWAP'tır.
- ORB ilk 30 dakikanın üst sınırı üzerinde kapanış, sonraki geri test ve önceki 20 mum ortalamasından düşük olmayan hacim arar. Stop aralık veya geri test dibinin altında, hedef 2R'dir.
- Süpürme önceki tam seansın dibinin altına inip üstünde yükseliş kapanışı arar. Gerçek stop emirlerinin bulunduğunu doğrulamaz.
- RSI/Bollinger önceki mumun alt banda temasını, RSI14 <=35 ve yükseliş yutan veya pin benzeri mumu arar. ADX14 >=25 iken yeni giriş yapmaz. Hedef 20 mum ortalamasıdır.
- Grid en fazla üç kademe kullanır. İlk girişte 20 mum ortalaması ve sapması sabitlenir. Yeni kademe ve giriş için ADX14 <25 gerekir. Stop ilk ortalamanın üç sapma altındadır ve kullanıcı stop sınırı da uygulanır.

Sinyal kapanışta hesaplanır. Varsayımsal giriş sonraki mumun açılışına kayma eklenerek yapılır. Çıkışta kayma ve iki tarafta komisyon uygulanır. Stop ve hedef aynı mumda görülürse stop önce kabul edilir. Açılış boşluğunda stop daha kötü açılıştan gerçekleşebilir. Seans sonunda açık pozisyon kapatılır. 15 dakikalık OHLC gerçek emir sırasını, spread'i veya likiditeyi doğrulamaz. VWAP ve bantlar mumların tipik fiyatından yaklaşık hesaplanır.

Dashboard sermaye, emir üst sınırı, günlük zarar ve stop yüzdeleri oturum kaydedilirken alınır. Pozisyon boyutu nakit, emir ve kalan günlük zarar bütçesiyle sınırlandırılır. Günlük zarar hesabı gerçekleşen zararların toplamını kullanır. Boşluklar ve kayma sınırların aşılmasına yol açabilir. Varsayılan komisyon her yönde 2 baz puan ve kayma 5 baz puandır. Bir baz puan %0,01'dir.

Otomatik paper ayrı bir yerel oturumdur. Kullanıcı bir yöntem seçip etkinleştirir. Ayarı yeniden kaydetmek yeni oturum başlatır. Oturum, başlangıçtan sonraki tamamlanmış mumlar üzerinden tekrar hesaplanır. Kaynak gecikmesi veya geçmişte boşluk varsa sonuç üretilmez. Sunucunun açık olması gerekir. Yaklaşık bir aylık veri penceresi aşılırsa oturumun yeniden başlatılması gerekir. Bu hesap mevcut Paper Trading hesabından ayrıdır. Karşılaştırma gelecekteki kârlılığın kanıtı değildir. Canlı işlem bağlantısı yoktur.
