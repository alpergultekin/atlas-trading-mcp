# Atlas Trading MCP kurulum ve kullanım

Bu paket bir masaüstü kurulum dosyası değildir. macOS üzerinde Node.js ve Chrome ile çalışan geliştirici prototipidir. Windows paketi, imza ve otomatik güncelleme henüz yoktur.

## Neler çalışıyor

- Dashboard, kullanıcının bilgisayarında `127.0.0.1` üzerinde açılır.
- Chrome eklentisi, Atlas sekmesinde kullanıcı Bağlan'a bastıktan sonra görünür pozisyon tablosunu ve desteklenen takip listesi kotasyon tablosunu yerel uygulamaya aktarır.
- Takip listesine ABD veya BIST piyasasından hisse, ETF ya da diğer semboller eklenebilir. Liste seçili tarayıcıda saklanır.
- Uygulamanın yerel takip listesine sembol eklemek Atlas hesabınıza sembol eklemez ve emir göndermez. Kotasyon ancak seçili sembol Atlas'ta görünür takip listesinde bulunduğunda yakalanır.
- Gerçek alım, satım veya emir iptali yoktur. Otomatik canlı işlem özelliği henüz uygulanmadı.

## Geliştirme ortamında çalıştırma

1. Projeyi bir klasöre çıkarın.
2. Node.js 20 veya üzerini kurun.
3. Terminalde proje klasörüne geçip `npm run verify` komutunu çalıştırın.
4. `npm run dev` komutuyla yerel sunucuyu başlatın.
5. Aynı bilgisayardaki tarayıcıdan `http://127.0.0.1:4173` adresini açın. Demo düğmesi sentetik örnekleri gösterir.

Sunucuyu terminal penceresinde çalışır durumda bırakın. Durdurmak için `Ctrl+C` kullanın.

## Atlas köprüsünü elle yükleme

1. Chrome'da `chrome://extensions` adresini açın.
2. Geliştirici modunu açın ve **Paketlenmemiş öğe yükle** seçeneğini kullanın.
3. Proje içindeki `apps/atlas-extension` klasörünü seçin.
4. Chrome'un verdiği eklenti kimliğini kopyalayın.
5. Terminalde proje kökünde şu komutu çalıştırın ve `<eklenti-kimliği>` kısmını Chrome'daki 32 karakterlik kimlikle değiştirin.

   ```sh
   npm run install:native-host -- --extension-id <eklenti-kimliği>
   ```

6. Chrome'u tamamen kapatıp yeniden açın.
7. `https://atlas.getmidas.com` adresini açın ve Atlas'ta portföy pozisyonlarının görünür olduğu sayfaya gidin.
8. Atlas Connect simgesini açıp **Bu Atlas sekmesine bağlan** düğmesine basın.
9. Dashboard'da son tablo okuma zamanını, pozisyonları ve Atlas'ta görünür olan kotasyonları kontrol edin. Kaynak piyasa zaman damgası bu sürümde alınmadığı için bu zamanı borsa kotasyon zamanı olarak yorumlamayın.
10. İşiniz bittiğinde Atlas Connect penceresindeki **Bağlantıyı durdur** düğmesine basın.

## Yeni hisse veya ETF ekleme

Takip listesi formunda sembolü yazın, varlık türünü ve piyasayı seçin, ardından **Ekle** düğmesine basın. Sembol yazım biçimi denetlenir ve aynı piyasa içindeki tekrarlar engellenir. Kod henüz sembolün Atlas'ta işlem gördüğünü doğrulamaz. Kaydedilen takip listesi yerel tarayıcı verisidir. Atlas köprüsü bu sembolü Atlas'a eklemez. Fiyat, yalnızca sembol Atlas'ın görünür takip listesinde yer alıyorsa ve desteklenen tablo ya da erişilebilir satır biçiminde görünüyorsa alınır.

## Verinin saklandığı yer

macOS'ta son portföy görüntüsü `~/Library/Application Support/Atlas Trading/latest-atlas-snapshot.json`, son Atlas kotasyonları ise ayrı olarak `latest-atlas-quotes.json` dosyasında tutulur. Dosya ve klasör izinleri kullanıcıya özel olacak şekilde ayarlanır. Eklenti Midas parolasını veya çerezleri okumaz.

## Bir sorun oluşursa

- Eklenti Atlas alan adı dışında başlamaz. Gerçek Atlas sekmesini seçin.
- "Tablo bulunamadı" uyarısında Atlas'ın görünür pozisyon grid'ine dönüp yeniden bağlanın.
- Yerel köprü hatasında kurulum komutunu Chrome eklenti kimliğiyle tekrar çalıştırın, ardından Chrome'u tamamen yeniden başlatın.
- Eski veri uyarısı görürseniz görünür Atlas sayfasında yeni bir tablo yakalandığını doğrulayın. Ekran kaynak kotasyon zamanını garanti etmez.
- `npm run verify` testleri sentetik verilerle çalışır. Bunlar canlı Atlas bağlantı testi sayılmaz.

## Kaldırma

Chrome'un eklentiler sayfasında Atlas Connect'i kaldırın. Ardından `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.alpergultekin.atlas_trading.json` dosyasını silin. İsterseniz Atlas Trading uygulama destek klasöründeki yerel snapshot dosyasını da kendiniz silebilirsiniz.

