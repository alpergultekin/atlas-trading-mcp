export function isLocalHost(request, port) {
  return [`127.0.0.1:${port}`, `localhost:${port}`].includes(request.headers.host);
}

export function isExtensionOrigin(origin) {
  return /^chrome-extension:\/\/[a-p]{32}$/.test(String(origin || ""));
}

export function isLocalMutation(request, port) {
  return isLocalHost(request, port) && request.headers.origin === `http://${request.headers.host}`;
}

export function isAtlasBridgeMutation(request, port) {
  if (!isLocalHost(request, port)) return false;
  const origin = request.headers.origin;
  return origin === `http://${request.headers.host}` || isExtensionOrigin(origin);
}

function send(response, status, body) {
  if (response.headersSent) return;
  response.writeHead(status).end(typeof body === "string" ? body : JSON.stringify(body));
}

export async function handleBotApi({ request, response, url, port, bot, readJson }) {
  const { pathname } = url;
  const atlasOrderPath = pathname === "/api/atlas/order-panel-schema"
    || pathname === "/api/atlas/orders"
    || pathname === "/api/atlas/orders/claim"
    || pathname === "/api/atlas/orders/test-dry-run"
    || /^\/api\/atlas\/orders\/[^/]+\/(result|notifications)$/.test(pathname);
  const botPath = pathname === "/api/risk-policy" || pathname.startsWith("/api/bot/") || pathname.startsWith("/api/paper/") || atlasOrderPath;
  if (!botPath) return false;

  const mutating = ["POST", "PUT", "PATCH", "DELETE"].includes(request.method);
  const originOk = atlasOrderPath ? (!mutating || isAtlasBridgeMutation(request, port)) : (!mutating || isLocalMutation(request, port));
  if (!isLocalHost(request, port) || !originOk) {
    send(response, 403, "{}");
    return true;
  }

  try {
    const resolveMatch = pathname.match(/^\/api\/bot\/orders\/([^/]+)\/resolve$/);
    if (request.method === "POST" && resolveMatch) {
      send(response, 200, await bot.resolveBrowserOrder(decodeURIComponent(resolveMatch[1]), await readJson(request)));
      return true;
    }
    if (request.method === "GET" && pathname === "/api/risk-policy") {
      send(response, 200, await bot.getPolicy());
      return true;
    }
    if (request.method === "PUT" && pathname === "/api/risk-policy") {
      send(response, 200, await bot.putPolicy(await readJson(request)));
      return true;
    }
    if (request.method === "GET" && pathname === "/api/bot/status") {
      send(response, 200, await bot.status());
      return true;
    }
    if (request.method === "GET" && pathname === "/api/bot/performance") {
      send(response, 200, await bot.performance(url.searchParams.get("period")));
      return true;
    }
    if (request.method === "POST" && pathname === "/api/bot/start") {
      send(response, 200, await bot.start(await readJson(request)));
      return true;
    }
    if (request.method === "POST" && pathname === "/api/bot/stop") {
      send(response, 200, await bot.stop(await readJson(request)));
      return true;
    }
    if (request.method === "POST" && (pathname === "/api/bot/kill" || pathname === "/api/bot/kill-switch")) {
      const body = await readJson(request);
      const enabled = body.enabled === undefined ? true : body.enabled;
      send(response, 200, await bot.setKillSwitch({ enabled, closePositions: body.closePositions === true }));
      return true;
    }
    if (request.method === "GET" && pathname === "/api/bot/kill-switch") {
      const status = await bot.status();
      send(response, 200, { killSwitch: status.killSwitch, liveLocked: true });
      return true;
    }
    if (request.method === "POST" && pathname === "/api/bot/mode") {
      const body = await readJson(request);
      send(response, 200, await bot.setMode(body.mode || body.id, body.sleeveId));
      return true;
    }
    if (request.method === "POST" && pathname === "/api/bot/cycle") {
      send(response, 200, await bot.runCycle(await readJson(request)));
      return true;
    }
    if (request.method === "GET" && pathname === "/api/bot/decisions") {
      const limit = Number(url.searchParams.get("limit") || 100);
      send(response, 200, await bot.decisions(limit, url.searchParams.get("sleeveId") || undefined));
      return true;
    }
    if (request.method === "GET" && pathname === "/api/bot/sleeves") {
      send(response, 200, await bot.listSleeves());
      return true;
    }
    if (request.method === "POST" && pathname === "/api/bot/sleeves") {
      send(response, 200, await bot.createSleeve(await readJson(request)));
      return true;
    }
    const sleeveMatch = pathname.match(/^\/api\/bot\/sleeves\/([^/]+)(?:\/(start|stop|reset-paper|select))?$/);
    if (sleeveMatch) {
      const sleeveId = decodeURIComponent(sleeveMatch[1]);
      const action = sleeveMatch[2] || null;
      if (request.method === "PATCH" && !action) {
        send(response, 200, await bot.updateSleeve(sleeveId, await readJson(request)));
        return true;
      }
      if (request.method === "DELETE" && !action) {
        send(response, 200, await bot.deleteSleeve(sleeveId));
        return true;
      }
      if (request.method === "POST" && action === "start") {
        send(response, 200, await bot.startSleeveById(sleeveId));
        return true;
      }
      if (request.method === "POST" && action === "stop") {
        send(response, 200, await bot.stopSleeveById(sleeveId));
        return true;
      }
      if (request.method === "POST" && action === "reset-paper") {
        send(response, 200, await bot.resetSleevePaperById(sleeveId));
        return true;
      }
      if (request.method === "POST" && action === "select") {
        send(response, 200, await bot.selectSleeve(sleeveId));
        return true;
      }
    }
    if (request.method === "GET" && pathname === "/api/bot/postmortem") {
      send(response, 200, await bot.postmortem());
      return true;
    }
    if (request.method === "GET" && pathname === "/api/bot/backtest") {
      send(response, 200, await bot.backtest({
        mode: url.searchParams.get("mode") || undefined,
        symbol: url.searchParams.get("symbol") || undefined
      }));
      return true;
    }
    if (request.method === "GET" && (pathname === "/api/bot/ledger" || pathname === "/api/paper/ledger")) {
      send(response, 200, await bot.getLedger(url.searchParams.get("sleeveId") || undefined));
      return true;
    }
    if (request.method === "POST" && pathname === "/api/bot/reset-paper") {
      send(response, 200, await bot.resetPaper(await readJson(request)));
      return true;
    }
    if (request.method === "GET" && pathname === "/api/paper/qualification") {
      send(response, 200, await bot.qualification());
      return true;
    }
    if (request.method === "PUT" && pathname === "/api/paper/qualification") {
      send(response, 200, await bot.setQualificationThresholds(await readJson(request)));
      return true;
    }
    if (request.method === "POST" && pathname === "/api/bot/executor") {
      const body = await readJson(request);
      send(response, 200, await bot.selectExecutor(body.executor || body.id));
      return true;
    }
    if (request.method === "GET" && pathname === "/api/atlas/order-panel-schema") {
      send(response, 200, await bot.getOrderPanelSchema());
      return true;
    }
    if (request.method === "POST" && pathname === "/api/atlas/order-panel-schema") {
      send(response, 200, await bot.saveOrderPanelSchema(await readJson(request)));
      return true;
    }
    if (request.method === "GET" && pathname === "/api/atlas/orders") {
      send(response, 200, await bot.listBrowserOrders(Number(url.searchParams.get("limit") || 40)));
      return true;
    }
    if (request.method === "POST" && pathname === "/api/atlas/orders/claim") {
      send(response, 200, await bot.claimBrowserOrder());
      return true;
    }
    if (request.method === "POST" && pathname === "/api/atlas/orders/test-dry-run") {
      send(response, 200, await bot.testDryRun(await readJson(request)));
      return true;
    }
    const resultMatch = pathname.match(/^\/api\/atlas\/orders\/([^/]+)\/result$/);
    if (request.method === "POST" && resultMatch) {
      send(response, 200, await bot.reportBrowserOrder(decodeURIComponent(resultMatch[1]), await readJson(request)));
      return true;
    }
    const notificationMatch = pathname.match(/^\/api\/atlas\/orders\/([^/]+)\/notifications$/);
    if (request.method === "POST" && notificationMatch) {
      send(response, 200, await bot.confirmFromNotifications(decodeURIComponent(notificationMatch[1]), await readJson(request)));
      return true;
    }
    send(response, 404, { error: "Not found" });
    return true;
  } catch (error) {
    const message = String(error.message || "İstek reddedildi").slice(0, 180);
    const status = /devre dışı|kilitli|BrokerExecutor/.test(message) ? 409 : 400;
    send(response, status, { error: message, liveLocked: true, execution: "paper" });
    return true;
  }
}
