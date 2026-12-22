# Paper-first geçiş kapısı

Bu belge eğitim amaçlıdır. Atlas Trading MCP gerçek emir göndermez. Canlı yürütücü bu sürümde **kapalı ve kilitlidir**.

## İlke

Kullanıcı yalnızca risk limitlerini ve strateji modunu seçer. Bot bu sınırlar içinde paper karar verir. Risk motoru her kararı veto edebilir. Strateji, LLM veya MCP risk limitlerini değiştiremez ve kapıyı atlayamaz.

Tek kaynaklar:

- `risk-policy.json` — sermaye, emir üst sınırı, günlük zarar, stop, azami açık pozisyon, toplam maruziyet, azami düşüş, günlük işlem sayısı, izinli semboller, Kill Switch
- `paper-ledger.json` — tek paper defteri
- `decision-log.jsonl` — her döngünün yapılandırılmış kaydı

Eski paper dosyaları silinmez; ilk açılışta `legacy/` altına kopyalanır. Tarayıcıdaki `atlas-paper-account` otomatik birleştirilmez.

## Varsayılan yeterlilik eşikleri

| Kapı | Varsayılan | Anlam |
|---|---|---|
| İleriye dönük paper seans | 30 | Aynı bot defterinde kaydedilen seans sayısı |
| Risk ihlali | 0 | Limit aşılmış halde gerçekleşmiş işlem olmamalı |
| Azami düşüş | kullanıcının `maxDrawdownPercent` değeri | Özsermaye zirvesinden düşüş limit içinde kalmalı |
| Veri kesintisi | giriş yok | Veri eskiyken yeni paper girişi yapılmaz ve günlüğe yazılır |

Eşikler `PUT /api/paper/qualification` ile değiştirilebilir. Rapor `GET /api/paper/qualification` ile okunur.

Yeterlilik geçilse bile `liveEligible` **false** kalır. Paper sonuç, kâr veya eşik aşımı canlı işlemi açmaz.

## Yürütücü ayrımı

- `PaperExecutor` etkindir ve yalnızca `paper-ledger.json` yazar.
- `BrokerExecutor` yalnızca iskelettir. Seçilmeye çalışıldığında açık bir **devre dışı** hatası döner.

Canlı rozet hedefi: `CANLI · kilitli`.

## İleride sınırlı canlı için gerekenler

Sınırlı canlı, ayrı bir sürüm ve ayrı bir onay olmadan açılmaz. Gerekli kontroller:

1. Yetkili ve belgelenmiş aracı kurum API'si
2. Sembol izin listesi
3. Düşük emir ve günlük zarar tavanı
4. Emir önizleme
5. Tek kullanımlık ve süreli kullanıcı onayı
6. Kill Switch
7. Aracı kurum tarafı limitler
8. Paper yeterlilik kapısının geçilmiş olması
9. MCP'nin salt okunur kalması

Bu maddeler dokümante edilmiştir; v0.3.0 kodunda canlı emir yolu yoktur.

## Kill Switch

Kill Switch risk motorunda sert vetodur. Açıkken hiçbir yeni giriş yapılamaz. Kullanıcı açık paper pozisyonların kapatılmasını isteyebilir. Kill Switch yalnızca kullanıcı tarafından kapatılır.
