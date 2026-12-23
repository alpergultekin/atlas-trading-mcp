# Atlas bridge prototype

## Supported capture shape

The extension searches the current Atlas page for visible `<table>` elements or `[role=grid]` / `[role=table]` elements. For watchlist quotes, it also supports the accessible row pattern observed in the visible Atlas watchlist module. That pattern uses rendered, role-less rows and an accessible `Son fiyat` label. The quote reader is scoped to that module, requires a symbol at the start of the first visible cell, and only forwards symbol and price. If the expected structure is absent or ambiguous, it sends no quote snapshot. For portfolio positions, the adapter matches the displayed headers, fixed symbol column, and row-aligned values in Atlas's rendered grid. It does not inspect hidden app state, page storage, or network requests.

The Atlas asset board is also supported when its visible symbol, price, and daily, weekly, and monthly headers are present. Only rendered USD rows are captured. The multi-symbol ORB paper service shares one dashboard-configured account across those symbols. It waits for a 15-minute regular-session opening range, then requires a breakout, retest, and rising visible prices. Volume is unavailable in this view, so no volume confirmation is claimed. Stale quotes pause paper decisions. A stop or daily-loss limit is applied, but price gaps can make a simulated stop loss exceed the intended threshold.

The current Atlas view places the fixed symbol column and scrolling value columns inside an extra rendered body wrapper. The adapter accounts for that wrapper. If Atlas changes to an unsupported structure, the bridge fails closed and sends no snapshot. Do not broaden access to hidden state or reverse-engineered endpoints as a workaround.

## Trust and freshness

Captured values are a representation of the browser-visible page. They may be delayed, rounded, incomplete, or affected by the Atlas UI. A `captured_at` timestamp records when the DOM was read. It does not prove the exchange timestamp or data entitlement. Midas describes Atlas as offering live data to Atlas users on its [official product page](https://www.getmidas.com/atlas/), but this prototype has not verified a documented third-party market-data API or permission to redistribute values.

The adapter parses the visible positions table and, separately, semantic watchlist tables, ARIA grids, or the observed accessible quote-row layout. The quote parser requires symbol and price fields and rejects position, quantity, and average-cost columns. Optional market, currency, and change fields are retained only when the visible table provides them. A symbol in the local app watchlist is not automatically added to Atlas's own watchlist.

During a user-approved Atlas UI inspection on 2026-12-18, a visible Atlas watchlist quote reached the local quote API. The API reported a connected, fresh snapshot with a local DOM capture time and no source market timestamp. The visible Atlas layout can change. This check does not establish upstream market-data cadence or redistribution rights.

While the bridge is active, the extension checks the already-rendered DOM every 10 seconds and also reacts to DOM changes. After the user starts capture, the background worker keeps requesting visible snapshots from every open `https://atlas.getmidas.com/*` tab, including when the dashboard tab is in front. Chrome may throttle timers in a background tab, so the local Atlas freshness window is 90 seconds. If the Atlas tab is closed or visible quotes stop arriving, the snapshot goes stale and paper scanning fails closed or falls back to Yahoo 24/5. This is the local inspection interval. It is not a claim about Atlas's source update cadence. Captured quote snapshots are stored in `latest-atlas-quotes.json`, separately from portfolio positions. `sourceTimestamp` remains `null` until a source-provided timestamp is visibly and reliably identified.

## Setup

See the macOS/Linux developer setup in `README.md`. The 0.2.4 adapter supports a populated visible Atlas watchlist and matches symbol and price cells by row alignment when Atlas renders them in separate columns. Synthetic fixtures cover split columns, non-span symbol labels, and deeply nested module layouts. End-to-end quote delivery has been verified once. Live captures do not establish source timestamp, exchange cadence, data-use rights, or investment suitability.

## Görünür 5 dk grafik aktarımı

Atlas Connect, gelişmiş grafikteki USD fiyat başlığı ve görünür A/Y/D/K/H değerlerini yerel olarak okuyabilir. Grafiği 5 dk aralığına alın ve seans dışı gözlem için grafik ayarlarından uzatılmış saatleri açın. Eklentiyi yeniden yükledikten sonra Atlas sekmesinde bağlantıyı yeniden başlatın. Grafik üzerinde imleçle geçmiş mum seçiliyken aktarım atlanır. Başlık ve kapanış fiyatı uyuşmazsa kayıt reddedilir.

`atlas-chart-history.json` yerel yakalama zamanına göre 5 dk gözlemler tutar. Borsa zaman damgası doğrulanmaz. Paper servisi yalnızca son dakikada yakalanan ve sürekliliği doğrulanan gözlemleri kullanır. Eksik veri olduğunda bekler. Eski mum geçmişi otomatik üretilmez. Normal seans ve seans dışı sanal hesaplar ayrıdır. Seans dışı modeller fiyat temelli kırılım ve ortalamaya dönüş kullanır. Kayma varsayımsaldır. Gerçek emir adaptörü kullanılmaz.

## Legacy research services

Daily swing, strategy comparisons, 5-minute paper, premarket summaries, and intraday context now read completed candles from the local Atlas visible-chart archive. These services do not request intraday Yahoo candles. The Atlas chart must remain connected and on the intended symbol at 5-minute USD interval. Aggregation rejects incomplete or stale observations and reports insufficient history instead of substituting another provider.

Historical daily watchlist references remain explicitly labelled as Yahoo historical data. They are not presented as a current live quote when Atlas is unavailable. A chart archive only covers symbols that were visibly selected in Atlas, while the Atlas watchlist quote bridge covers the rows visible in its watchlist module.

## Paper alerts and manual live review

The dashboard stores a rolling, local alert list for newly observed paper fills and for a visible Atlas quote within 0.5% of a paper stop or target. The browser notification permission is requested only after the user presses the enable button. If permission is denied, alerts remain in the dashboard while it is open. Polling runs in the dashboard page, so closing the page stops monitoring.

There is no broker adapter or order-status feed. The dashboard cannot detect real Midas orders, fills, or a live stop. Paper alerts are labelled as paper and do not imply that a real order was sent.
