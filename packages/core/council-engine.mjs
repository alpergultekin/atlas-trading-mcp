const safePercent = value => Number.isFinite(value) ? `${value.toFixed(1)}%` : "bilinmiyor";

export function buildLocalCouncil({ portfolio, portfolioConnected = false, portfolioStale = false, quotes, quotesConnected = false, quotesStale = false }) {
  const positions = Array.isArray(portfolio?.positions) ? portfolio.positions : [];
  const quotesList = Array.isArray(quotes?.quotes) ? quotes.quotes : [];
  const values = positions.filter(item => Number.isFinite(item.positionValue) && item.positionValue >= 0);
  const currencies = [...new Set(values.map(item => item.currency || null))];
  const comparable = values.length && currencies.length === 1;
  const total = comparable ? values.reduce((sum, item) => sum + item.positionValue, 0) : null;
  const largest = comparable ? [...values].sort((a, b) => b.positionValue - a.positionValue)[0] : null;
  const concentration = largest && total > 0 ? largest.positionValue / total * 100 : null;
  const listFresh = quotesConnected && !quotesStale;
  const portfolioFresh = portfolioConnected && !portfolioStale;

  return [
    {
      role: "Portföy görünümü",
      state: portfolioFresh ? "Güncel Atlas yakalaması" : portfolioStale ? "Yakalama eski" : "Veri bekleniyor",
      detail: positions.length
        ? `${positions.length} pozisyon satırı yakalanmış. Bu sayı Atlas sayfasında yüklenmiş satırları ifade eder. Görünmeyen veya sanal kaydırmada henüz yüklenmemiş satırlar dahil olmayabilir.`
        : "Henüz Atlas pozisyon snapshot'ı yok. Atlas Bridge'den görünür pozisyon tablosunu bağla."
    },
    {
      role: "Konsantrasyon kontrolü",
      state: largest ? `En büyük satır ${safePercent(concentration)}` : "Hesaplanamadı",
      detail: largest ? `${largest.symbol} listelenen pozisyon değerlerinin ${safePercent(concentration)} kadarını oluşturuyor. Bu yalnızca görünür satırlar üzerinden yapılan matematiksel özettir.` : "Karşılaştırılabilir pozisyon değeri veya ortak para birimi bulunmuyor."
    },
    {
      role: "Veri kalitesi",
      state: listFresh ? `${quotesList.length} görünür kotasyon` : quotesStale ? "Kotasyon eski" : "Kotasyon bekleniyor",
      detail: listFresh ? "Fiyatlar Atlas ekranından okunmuştur. Bu an, borsa kaynak zaman damgası değildir." : "Güncel görünür kotasyon yok. Veri gelmeden fiyat yorumu yapılmıyor."
    },
    {
      role: "İşlem ve güvenlik kapısı",
      state: "Canlı emir kapalı",
      detail: "Bu yerel konsey yalnızca görünür veriden kural tabanlı özet üretir. LLM çağrısı, yatırım tavsiyesi veya aracı kuruma emir gönderimi yapmaz."
    }
  ];
}

export function buildPaperStrategyProposal({ quotes, quotesConnected = false, quotesStale = false, capital = 100, maxOrderValue = 100, maxDailyLossPercent = 3, stopLossPercent = 3 }) {
  const soxl = quotesConnected && !quotesStale
    ? quotes?.quotes?.find(item => item.symbol === "SOXL" && item.currency === "USD" && Number.isFinite(item.price) && item.price > 0)
    : null;
  const dailyLoss = capital * maxDailyLossPercent / 100;
  return {
    id: "soxl-wait-for-confirmation-paper-v1",
    name: "SOXL bekleme planı · Paper only",
    symbol: "SOXL",
    mode: "paper",
    state: soxl ? "Güncel fiyat var, sinyal geçmişi yok" : "Bekle · güncel SOXL kotasyonu yok",
    entryPolicy: "SOXL için yeni sanal pozisyon açma. En azından güncel görünür USD kotasyonu ve doğrulanabilir trend geçmişi olmadan yön sinyali üretme.",
    riskPolicy: `Sanal emir üst sınırı ${maxOrderValue} USD. Günlük zarar sınırı ${dailyLoss.toFixed(2)} USD (${maxDailyLossPercent}%). Pozisyon stop eşiği ${stopLossPercent}%.`,
    rationale: soxl
      ? "Tek anlık fiyat trend sinyali oluşturmaz. Bu sürümde güvenilir günlük OHLC geçmişi yok. Plan sanal işlem açmadan bekler."
      : "SOXL için güncel, görünür Atlas USD kotasyonu yok veya eski. Kaynak zaman damgası da bulunmadığından plan hiçbir giriş emri üretmez.",
    canOpenPosition: false,
    price: soxl?.price ?? null
  };
}
