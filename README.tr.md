# Atlas Trading MCP

Midas Atlas'ta kullanıcıya görünen portföy verisini yerel olarak okumak, farklı LLM sağlayıcılarıyla piyasa araştırması yapmak ve stratejileri sanal işlemde denemek için açık kaynaklı bir proje.

**Durum: erken prototip.** İlk akış, kullanıcı tarafından başlatılan bir Chrome eklentisinin Atlas'ta çizilmiş pozisyon grid'ini okuyup doğrulanmış anlık görüntüyü yerel Native Messaging uygulamasına aktarmasıdır. Gizli uygulama durumuna, tarayıcı depolamasına veya ağ trafiğine erişmez. Proje gerçek emir göndermez, değiştirmez veya iptal etmez. Midas'ın resmî API'si ve üçüncü taraf otomasyona izin verdiği doğrulanmış değildir.

Herkese açık kaynak kod deposu [github.com/alpergultekin/atlas-trading-mcp](https://github.com/alpergultekin/atlas-trading-mcp) adresindedir.

## Temel ilkeler

- Birincil veri kaynağı Atlas'tır. Köprü sessizce başka bir fiyat kaynağına geçmez.
- Veri yakalama, kullanıcı eklenti penceresinde Bağlan'a bastıktan sonra başlar.
- Eklenti yalnızca Atlas'ın çizdiği pozisyon grid'i hücrelerini okur. Atlas'ın grid içinde çizdiği yatay veya dikey kaydırılabilir satırlar da kapsanabilir. Ağ trafiğini, sayfa depolamasını, çerezleri, kimlik bilgilerini, gizli uygulama durumunu veya al/sat kontrollerini incelemez.
- Eklenti ile yerel uygulama arasındaki iletişim Chrome Native Messaging ile yapılır. Herkese açık sunucu gerekmez.
- Yerel dashboard yalnızca `127.0.0.1` adresinde çalışır.
- Takip listesine ABD veya BIST piyasasından hisse, ETF ya da diğer semboller eklenebilir. Liste bu tarayıcının yerel depolamasında kalır. Atlas köprüsü şu anda yalnızca portföy pozisyonlarını okur. Takip listesi tek başına fiyat akışı sağlamaz.
- `capturedAt`, tarayıcının görünür tabloyu okuduğu yerel zamandır. Kaynak piyasanın veri zamanını göstermez.
- ABD ve BIST değerleri tek para biriminde değilse dashboard toplam veya karşılaştırmalı grafik üretmez. Kaynak satırındaki para birimi belirsizse satırda `?` işareti görülür.
- Bu prototipte LLM sağlayıcıları ve gerçek emir yürütme bağlantısı yoktur. MCP çıktısı, MCP istemcisi tarafından modele gönderilebilir. Gelecekteki entegrasyonları açmadan önce sağlayıcı gizlilik ayarlarını inceleyin.
- Paper trading ile canlı emir yürütme ayrı kalmalıdır. Canlı işlem için izinli ve belgelenmiş aracı kurum arayüzü ve ayrıca etkinleştirilen bir işlem adaptörü gerekir.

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
5. Eklenti anlamlı bir görünür pozisyon tablosu bulmalıdır. Bulamazsa tablo olmadığını bildirir ve portföy verisi göndermez.
6. İşiniz bitince eklenti penceresinden veri yakalamayı durdurun.

Kurulum aracı, bu eklenti kimliği için kullanıcıya özel Native Messaging manifesti yazar. Midas şifresini toplamaz. Çalıştırmadan önce betiği inceleyin. Windows kurulumu ve kod imzalama henüz yapılmadı.

## İsteğe bağlı MCP sunucusu

MCP adaptörü, doğrulanmış son anlık görüntü için salt okunur araçlar sunar. Resmî SDK'yı sanal ortama kurun ve adaptörü stdio ile çalıştırın. MCP istemcisi dönen portföy verisini seçili LLM sağlayıcısına gönderebilir.

```sh
python -m venv .venv
. .venv/bin/activate
python -m pip install -r apps/mcp-server/requirements.txt
python apps/mcp-server/server.py
```

## Sınırlamalar

- Atlas'ın görünür tablo yapısı değişebilir. Prototip yalnızca anlamsal HTML tablolarını ve ARIA grid'lerini destekler.
- Prototip henüz Chrome'a yüklenmedi. Açık Atlas sayfası anlamsal HTML tablosu yerine özel sanal grid kullanıyor. Adaptör bu çizilmiş yapıya göre hazırlandı ancak yerel uçtan uca yakalama testi henüz yapılmadı. Sürekli fiyat akışı, geçmiş mum verileri veya programatik veri kullanım hakları doğrulanmadı.
- [Atlas'ın resmî ürün sayfası](https://www.getmidas.com/atlas/) Atlas kullanıcılarına canlı piyasa verisi sunduğunu belirtir. Bu prototipte belgelenmiş üçüncü taraf fiyat API'si veya değerleri dışarıda gösterme izni doğrulanmamıştır. Görünür fiyatın kaynağa ait zaman damgası da henüz alınmıyor.
- Veri güncelliği son başarılı tablo yakalama zamanına göre hesaplanır. Bu, Atlas'ın borsadan gerçek zamanlı veri aldığına dair kanıt değildir.
- Kimlik bilgisi, emir aracı, emir API'si veya LLM API anahtarı uygulanmadı.
- Yazılım henüz bağımsız denetimden geçmedi ve yatırım tavsiyesi değildir.

## Lisans

MIT. Bu bağımsız bir topluluk projesidir. Midas ile bağlantılı veya Midas tarafından onaylanmış değildir.
