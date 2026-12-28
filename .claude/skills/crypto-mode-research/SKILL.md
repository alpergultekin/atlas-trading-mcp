---
name: crypto-mode-research
description: Use when adding, tuning or judging a crypto trading mode or signal in this repo, including ideas from GitHub bots or X posts. Says which data, costs and tests count and what is already known not to work.
---

# Crypto modu araştırma kuralları

1. Önce `docs/crypto-research.tr.md` dosyasını oku. Orada elenen fikirleri aynı veriyle yeniden deneme.
2. Lisansa bak. Atlas MIT lisanslı: GPL depolardan (Freqtrade, NostalgiaForInfinity, OctoBot) kod kopyalama, yalnızca fikri kendi kodunla yaz. Cüzdan, borsa anahtarı veya uzak betik isteyen botu çalıştırma.
3. X paylaşımı, ekran görüntüsü ve yıldız sayısı kanıt değildir. Kuralı açık değilse test edilemez, geç.
4. Ayarı eski dönemde seç, sonraki dönemde bir kez sına. Kullanılan dönemleri belgeye yaz.
5. Sinyal tamamlanmış mumdan gelir, işlem sonraki mumun açılışından yapılır. Aynı mumda hem stop hem hedef varsa stop önce sayılır.
6. Maliyetsiz, yön başına %0,30 ve %1 maliyetle, ayrıca 5 ve 15 dakika gecikmeyle dene.
7. Aynı günün işlemleri birbirine bağlıdır. Güven aralığını gün bazında hesapla, en iyi günü çıkarınca sonucun sürdüğünü göster.
8. Kapanan coinler eksikse yaz. Bu eksiklik dip alımını olduğundan iyi gösterir.
9. Yeni mod önce yalnızca paper'da açılır. Test sonucu panelde modun yanında görünür, zararda olsa da.
10. Yalnızca `packages/core/crypto/atlas-coins.json` listesindeki coinleri araştır. Aynı kod başka bir coine ait olabilir (LIT gibi), veriyi kullanmadan önce adını kontrol et.

Komut: `python research/crypto_intraday_test.py --help`. İlgili skill'ler: `walk-forward-validation`, `exit-strategies`.
