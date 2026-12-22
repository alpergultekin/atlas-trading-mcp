# Atlas Trading MCP

Midas Atlas'ta kullanıcıya görünen portföy ve takip listesi kotasyon verisini yerel olarak okumak, farklı LLM sağlayıcılarıyla piyasa araştırması yapmak ve stratejileri sanal işlemde denemek için açık kaynaklı bir proje.

**Durum: erken prototip.** Kullanıcının başlattığı Chrome eklentisi Atlas'ta çizilmiş pozisyon grid'ini ve desteklenen görünür takip listesi kotasyon tablolarını okuyup ayrı doğrulanmış anlık görüntüleri yerel Native Messaging uygulamasına aktarır. Gizli uygulama durumuna, tarayıcı depolamasına veya ağ trafiğine erişmez. Canlı portföy ve görünür takip listesi fiyatının yerel API'ye aktarımı doğrulandı. Kaynak piyasa zaman damgası alınmıyor. v0.2.7 son Atlas snapshot'ındaki bütün satırları gösterir ve veri dışarı göndermeyen yerel Council önizlemesine SOXL Paper bekleme planı ekler. Paper Trading simülasyondur. Gerçek Trading seçeneği görünür, ancak yetkili aracı kurum emir adaptörü olmadığı için kilitlidir.

Herkese açık kaynak kod deposu [github.com/alpergultekin/atlas-trading-mcp](https://github.com/alpergultekin/atlas-trading-mcp) adresindedir.

## Temel ilkeler

- Birincil veri kaynağı Atlas'tır. Köprü sessizce başka bir fiyat kaynağına geçmez.
- Veri yakalama, kullanıcı eklenti penceresinde Bağlan'a bastıktan sonra başlar.
- Eklenti Atlas'ın çizdiği pozisyon grid'i hücrelerini ve görünür takip listesi kotasyon satırlarını okur. Pozisyon grid'i içindeki yatay veya dikey kaydırılabilir satırlar da kapsanabilir. Ağ trafiğini, sayfa depolamasını, çerezleri, kimlik bilgilerini, gizli uygulama durumunu veya al/sat kontrollerini incelemez.
- Eklenti ile yerel uygulama arasındaki iletişim Chrome Native Messaging ile yapılır. Herkese açık sunucu gerekmez.
- Yerel dashboard yalnızca `127.0.0.1` adresinde çalışır.
- Uygulamanın yerel takip listesine ABD veya BIST piyasasından hisse, ETF ya da diğer semboller eklenebilir. Liste bu tarayıcının yerel depolamasında kalır ve semboller Atlas'a otomatik eklenmez. Fiyat, yalnızca sembol Atlas'ın kendi görünür takip listesinde yer alırsa alınır.
- `capturedAt`, tarayıcının görünür tabloyu okuduğu yerel zamandır. Kaynak piyasanın veri zamanını göstermez. Köprü aktifken DOM yerel olarak 10 saniyede bir kontrol edilir. Bu, Atlas fiyat güncelleme sıklığını garanti etmez.
- ABD ve BIST değerleri tek para biriminde değilse dashboard toplam veya karşılaştırmalı grafik üretmez. Kaynak satırındaki para birimi belirsizse satırda `?` işareti görülür.
- Araştırma analizi, yapılandırılmış LLM sağlayıcılarına (Gemini, OpenRouter, Groq, Cloudflare ve isteğe bağlı yerel model) piyasa verisi gönderebilir. Gerçek emir yürütme bağlantısı yoktur. MCP çıktısı, MCP istemcisi tarafından modele gönderilebilir. Sağlayıcı gizlilik ayarlarını inceleyin.
- Paper trading ile canlı emir yürütme ayrı kalmalıdır. Canlı işlem için izinli ve belgelenmiş aracı kurum arayüzü ve ayrıca etkinleştirilen bir işlem adaptörü gerekir.
- Dashboard dört mod sunar. Analiz, Paper Trading, Destekli ve Otonom Canlı. Canlı mod seçilebilir ancak aracı kurum adaptörü olmadığı için emir girişi kilitli kalır.
- Paper Trading başlangıçta $100 sanal sermaye kullanır. Sermaye, emir üst sınırı, günlük zarar yüzdesi ve pozisyon başına stop eşiği dashboard'dan değiştirilebilir ve tarayıcının yerel depolamasında tutulur. Destekli modda sanal emir taslağı ayrıca onaylanır.
- Sanal stop eşiği görünür kotasyonla simüle edilir. Fiyat boşlukları, gecikme veya görünür kotasyonun kaybolması sonucu etkileyebilir. Simülatör aracı kuruma emir göndermez.
- AI Council bölümü dört yerel kural kontrolü sunar. LLM çağrısı yapmaz ve portföy verisini dış sağlayıcıya göndermez.
- SOXL bekleme planı Paper Trading'e uygulanabilir. Güncel SOXL kotasyonu veya kullanılabilir trend geçmişi yoksa giriş yapmaz. Planı uygulamak emir göndermez.

## Klasör yapısı

```text
apps/
  atlas-extension/   Kullanıcı başlatmalı Manifest V3 köprüsü
  core/              Yerel dashboard sunucusu
  dashboard/         Bağımlılıksız dashboard arayüzü
  mcp-server/        İsteğe bağlı Python MCP adaptörü
  native-host/       Yerel veriyi doğrulayıp kaydeden uygulama
packages/core/       Veri ayrıştırma, yerel dosya yolu, risk kuralları
tests/               Node testleri
docs/                Mimari, kurulum ve veri sınırlamaları
```

## Gereksinimler

- Node.js 20 veya üzeri
- Paketlenmemiş eklenti prototipi için Google Chrome
- İsteğe bağlı MCP adaptörü için Python 3.11+ ve resmî MCP Python SDK

## Yerel dashboard'u çalıştırma

```sh
npm run dev
```

`http://127.0.0.1:4173` adresini açın. Dashboard bağlantısız başlar. Açıkça sentetik olarak işaretlenmiş örnek veriyi görmek için **Demo veriyi göster** düğmesine basın. Demo veri Atlas anlık görüntü dosyasına yazılmaz.

Kontrolleri çalıştırın:

```sh
npm run verify
```

## macOS veya Linux'ta geliştirme eklentisini bağlama

İlk kurulum ve hata giderme adımları için [kurulum ve kullanım kılavuzuna](docs/kurulum-ve-kullanim.tr.md) bakın.

1. `chrome://extensions` sayfasını açın, Developer mode'u etkinleştirin ve **Load unpacked** seçin.
2. `apps/atlas-extension` klasörünü seçip eklenti kimliğini kopyalayın.
3. Bu proje klasöründe `npm run install:native-host -- --extension-id 32_KARAKTERLİ_EKLENTİ_KİMLİĞİ` komutunu çalıştırın.
4. Chrome'u yeniden başlatın. Midas Atlas'ı açın, eklenti simgesine tıklayın ve **Bu Atlas sekmesine bağlan** seçeneğini seçin.
5. Eklenti desteklenen görünür pozisyon grid'ini, takip listesi kotasyon tablosunu veya Atlas'ta gözlemlenen erişilebilir kotasyon satırlarını bulmalıdır. Bulamazsa desteklenen görünür veri olmadığını bildirir.
6. İşiniz bitince eklenti penceresinden veri yakalamayı durdurun.

Kurulum aracı, bu eklenti kimliği için kullanıcıya özel Native Messaging manifesti yazar. Midas şifresini toplamaz. Çalıştırmadan önce betiği inceleyin. Windows kurulumu ve kod imzalama henüz yapılmadı.

## İsteğe bağlı MCP sunucusu

MCP adaptörü; bağlantı durumu, portföy ve görünür takip listesi kotasyonları için salt okunur araçlar sunar. Resmî SDK'yı sanal ortama kurun ve adaptörü stdio ile çalıştırın. MCP istemcisi dönen finansal veriyi seçili LLM sağlayıcısına gönderebilir.

```sh
python -m venv .venv
. .venv/bin/activate
python -m pip install -r apps/mcp-server/requirements.txt
python apps/mcp-server/server.py
```

## Sınırlamalar

- Atlas'ın görünür arayüz yapısı değişebilir. Pozisyon adaptörü incelenen sanal grid'i destekler. Kotasyon yakalama anlamsal tabloları, ARIA grid'lerini ve görünür takip listesi modülünde gözlemlenen erişilebilir fiyat satırlarını destekler. Adaptör, Atlas sembol ve fiyat hücrelerini ayrı sütunlarda gösterdiğinde görünür satır hizasına göre eşleştirir. Uçtan uca görünür fiyat aktarımı yerel API'ye doğrulandı.
- Paketlenmemiş prototip Chrome'a yüklendi ve canlı portföy aktarımı yerel olarak doğrulandı. Gözlemlenen fiyat etiketi `Son fiyat`; kaynak zaman damgası ve güncelleme sıklığı bilinmiyor. Sürekli fiyat akışı, geçmiş mum verileri veya programatik veri kullanım hakları doğrulanmış değildir.
- [Atlas'ın resmî ürün sayfası](https://www.getmidas.com/atlas/) Atlas kullanıcılarına canlı piyasa verisi sunduğunu belirtir. Bu prototipte belgelenmiş üçüncü taraf fiyat API'si veya değerleri dışarıda gösterme izni doğrulanmamıştır. Görünür fiyatın kaynağa ait zaman damgası da henüz alınmıyor.
- Veri güncelliği son başarılı tablo yakalama zamanına göre hesaplanır. Bu, Atlas'ın borsadan gerçek zamanlı veri aldığına dair kanıt değildir.
- Araştırma için isteğe bağlı LLM API anahtarları yapılandırılabilir. Gerçek emir API adaptörü yoktur. Gerçek Trading modunun etkinleşmesi için yetkilendirilmiş broker API'si ve bağımsız yürütme güvenlik kontrolleri gerekir.
- Yazılım henüz bağımsız denetimden geçmedi ve yatırım tavsiyesi değildir.

## Lisans

MIT. Bu bağımsız bir topluluk projesidir. Midas ile bağlantılı veya Midas tarafından onaylanmış değildir.
