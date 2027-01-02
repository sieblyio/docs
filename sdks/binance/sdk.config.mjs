export default {
  referenceDescriptions: {
    "MainClient.getAlphaTokenList": "Get the Alpha token list. See the [official Alpha market-data reference](https://developers.binance.com/en/docs/catalog/advanced-trading-alpha-trading/api/rest-api/market-data#token-list).",
    "MainClient.submitAutoInvestOneTimeTransaction": "Send POST /sapi/v1/lending/auto-invest/one-off for the legacy Auto-Invest one-time transaction contract. The SDK flattens details into indexed targetAsset and percentage fields. Binance [retired the remaining Index-Linked Plans](https://www.binance.com/en/support/faq/detail/def2bec73692450b84fe24aacd35b55f) on 27 November 2025, after closing new subscriptions on 25 September 2025. The product retirement notice does not establish the current behavior of this legacy API route.",
    "MainClient.updateAutoCompoundStatus": {"deprecated": "Binance no longer manages Dual Investment auto-compound through the API; change the setting in the Binance web UI. The [official connector](https://github.com/binance/binance-connector-js/blob/master/clients/dual-investment/src/rest-api/rest-api.ts) documents this requirement and removed the method in v6.0.0. The older binance-api-swagger specification still lists the legacy route."},
    "WebsocketAPIClient.clearUserDataStreamTimers": "Clear the tracked user-data resubscription timer for the selected connection.",
    "MainClient.addBSwapLiquidity": {"deprecated": "Binance closed Liquid Swap on 19 January 2024 and retired its APIs on 26 January 2024 at 04:00 UTC. See the [retirement announcement](https://www.binance.com/en/square/post/2649942814785)."},
    "MainClient.getBSwapLiquidity": {"deprecated": "Binance closed Liquid Swap on 19 January 2024 and retired its APIs on 26 January 2024 at 04:00 UTC. See the [retirement announcement](https://www.binance.com/en/square/post/2649942814785)."},
    "MainClient.getBSwapOperations": {"deprecated": "Binance closed Liquid Swap on 19 January 2024 and retired its APIs on 26 January 2024 at 04:00 UTC. See the [retirement announcement](https://www.binance.com/en/square/post/2649942814785)."},
    "MainClient.getPersonalLeftQuotaOfStakingProduct": {"deprecated": "Removed from Binance’s official Swagger specification in [release 1.21.0](https://github.com/binance/binance-api-swagger/blob/master/CHANGELOG.md#1210---2024-06-06), dated 6 June 2024."},
    "MainClient.getStakingHistory": {"deprecated": "Removed from Binance’s official Swagger specification in [release 1.21.0](https://github.com/binance/binance-api-swagger/blob/master/CHANGELOG.md#1210---2024-06-06), dated 6 June 2024."},
    "MainClient.getStakingProductPosition": {"deprecated": "Removed from Binance’s official Swagger specification in [release 1.21.0](https://github.com/binance/binance-api-swagger/blob/master/CHANGELOG.md#1210---2024-06-06), dated 6 June 2024."},
    "MainClient.getStakingProducts": {"deprecated": "Removed from Binance’s official Swagger specification in [release 1.21.0](https://github.com/binance/binance-api-swagger/blob/master/CHANGELOG.md#1210---2024-06-06), dated 6 June 2024."},
    "MainClient.removeBSwapLiquidity": {"deprecated": "Binance closed Liquid Swap on 19 January 2024 and retired its APIs on 26 January 2024 at 04:00 UTC. See the [retirement announcement](https://www.binance.com/en/square/post/2649942814785)."},
    "MainClient.changeFixedAndActivityPositionToDailyPosition": {"deprecated": "Binance retired this legacy Savings route on [31 October 2023](https://www.binance.com/en/support/announcement/detail/8060cafe466b4d2c87c79a37a0757aeb). Use Simple Earn instead."},
    "MainClient.getFixedAndActivityProductPosition": {"deprecated": "Binance retired this legacy Savings route on [31 October 2023](https://www.binance.com/en/support/announcement/detail/8060cafe466b4d2c87c79a37a0757aeb). Use Simple Earn instead."},
    "MainClient.getFixedAndActivityProjects": {"deprecated": "Binance retired this legacy Savings route on [31 October 2023](https://www.binance.com/en/support/announcement/detail/8060cafe466b4d2c87c79a37a0757aeb). Use Simple Earn instead."},
    "MainClient.getInterestHistory": {"deprecated": "Binance retired this legacy Savings route on [31 October 2023](https://www.binance.com/en/support/announcement/detail/8060cafe466b4d2c87c79a37a0757aeb). Use Simple Earn instead."},
    "MainClient.getLeftDailyPurchaseQuotaFlexibleProduct": {"deprecated": "Binance retired this legacy Savings route on [31 October 2023](https://www.binance.com/en/support/announcement/detail/8060cafe466b4d2c87c79a37a0757aeb). Use Simple Earn instead."},
    "MainClient.getLeftDailyRedemptionQuotaFlexibleProduct": {"deprecated": "Binance retired this legacy Savings route on [31 October 2023](https://www.binance.com/en/support/announcement/detail/8060cafe466b4d2c87c79a37a0757aeb). Use Simple Earn instead."},
    "MainClient.getLendingAccount": {"deprecated": "Binance retired this legacy Savings route on [31 October 2023](https://www.binance.com/en/support/announcement/detail/8060cafe466b4d2c87c79a37a0757aeb). Use Simple Earn instead."},
    "MainClient.getPurchaseRecord": {"deprecated": "Binance retired this legacy Savings route on [31 October 2023](https://www.binance.com/en/support/announcement/detail/8060cafe466b4d2c87c79a37a0757aeb). Use Simple Earn instead."},
    "MainClient.getRedemptionRecord": {"deprecated": "Binance retired this legacy Savings route on [31 October 2023](https://www.binance.com/en/support/announcement/detail/8060cafe466b4d2c87c79a37a0757aeb). Use Simple Earn instead."},
    "MainClient.purchaseFixedAndActivityProject": {"deprecated": "Binance retired this legacy Savings route on [31 October 2023](https://www.binance.com/en/support/announcement/detail/8060cafe466b4d2c87c79a37a0757aeb). Use Simple Earn instead."},
    "MainClient.getAdjustCrossCollateralLTVHistory": {"deprecated": "Removed from Binance’s official Swagger specification in [release 1.18.0](https://github.com/binance/binance-api-swagger/blob/master/CHANGELOG.md#1180---2023-09-27), dated 27 September 2023."},
    "MainClient.getCrossCollateralBorrowHistory": {"deprecated": "Removed from Binance’s official Swagger specification in [release 1.18.0](https://github.com/binance/binance-api-swagger/blob/master/CHANGELOG.md#1180---2023-09-27), dated 27 September 2023."},
    "MainClient.getCrossCollateralInterestHistory": {"deprecated": "Removed from Binance’s official Swagger specification in [release 1.18.0](https://github.com/binance/binance-api-swagger/blob/master/CHANGELOG.md#1180---2023-09-27), dated 27 September 2023."},
    "MainClient.getCrossCollateralLiquidationHistory": {"deprecated": "Removed from Binance’s official Swagger specification in [release 1.18.0](https://github.com/binance/binance-api-swagger/blob/master/CHANGELOG.md#1180---2023-09-27), dated 27 September 2023."},
    "MainClient.getCrossCollateralRepaymentHistory": {"deprecated": "Removed from Binance’s official Swagger specification in [release 1.18.0](https://github.com/binance/binance-api-swagger/blob/master/CHANGELOG.md#1180---2023-09-27), dated 27 September 2023."},
    "MainClient.getCrossCollateralWalletV2": {"deprecated": "Removed from Binance’s official Swagger specification in [release 1.18.0](https://github.com/binance/binance-api-swagger/blob/master/CHANGELOG.md#1180---2023-09-27), dated 27 September 2023."},
    "CoinMClient.getQuarterlyContractSettlementPrices": {"summary": "Query quarterly-contract settlement prices through GET /futures/data/delivery-price, introduced in Binance’s [19 October 2023 changelog](https://developers.binance.com/en/docs/products/derivatives-trading-coin-futures/change-log#2023-10-19).", "deprecated": "The SDK marks this method deprecated. The route is absent from the current COIN-M OpenAPI specification."},
    "MainClient.enableMarginApiKeyBrokerSubAccount": "Send POST /sapi/v1/broker/subAccount/margin. This route is absent from the current Exchange Link specification. To change an API key’s marginTrade permission, use changePermissionApiKeyBrokerSubAccount(); the subaccount must already have Margin enabled. See [Exchange Link account permissions](https://developers.binance.com/en/docs/catalog/vip-and-institutional-exchange-link/api/rest-api/account).",
    "MainClient.getBrokerIfNewSpotUser": "Query Spot referral status. See the [OMS contract](https://developers.binance.com/en/docs/catalog/vip-and-institutional-oms/api/rest-api/spot#query-client-if-the-new-user) for API-agent requirements.",
    "MainClient.getBrokerUserCustomisedId": "Query the user’s referral identifier for Spot or Futures. See the OMS contracts for [Spot](https://developers.binance.com/en/docs/catalog/vip-and-institutional-oms/api/rest-api/spot#get-user-scustomize-id) and [Futures](https://developers.binance.com/en/docs/catalog/vip-and-institutional-oms/api/rest-api/futures#get-users-customize-id).",
    "MainClient.getBlvtInfo": "Query the legacy BLVT information route, GET /sapi/v1/blvt/tokenInfo. Binance [ended support for leveraged tokens](https://www.binance.com/en/square/post/4324157651465) by 3 April 2024; do not use this helper to discover currently supported leveraged-token products.",
    "MainClient.getCrossMarginCollateralRatio": {"summary": "Get cross-margin collateral ratios through GET /sapi/v1/margin/crossMarginCollateralRatio. The SDK declares additional ratio fields in the response type; these declarations do not establish which fields the exchange currently returns."},
    "MainClient.getFutureAccountTransferHistory": "Send GET /sapi/v1/futures/transfer with the supplied parameters. getUniversalTransferHistory() uses the separate universal-transfer route.",
    "MainClient.submitNewFutureAccountTransfer": "Send POST /sapi/v1/futures/transfer with the supplied parameters. submitUniversalTransfer() uses the separate universal-transfer route.",
    "MainClient.getPayTransactions": {"summary": "Retrieve Binance Pay trade history through GET /sapi/v1/pay/transactions.", "deprecated": "The SDK marks this method deprecated, but Binance’s current [Pay reference](https://developers.binance.com/en/docs/catalog/investment-and-services-pay/api/rest-api/~#get-pay-trade-history) still documents the matching route."},
    "MainClient.convertDustAssets": "Legacy wrapper for `POST /sapi/v1/asset/dust-convert/convert`. Binance removed this endpoint on 30 October 2026; requests now return an error. Use `convertDustToBnb()` for the replacement `POST /sapi/v1/asset/dust` endpoint and follow its request parameters. See the [Binance changelog](https://developers.binance.com/en/docs/products/margin-trading/change-log#2026-10-26).",
    "FuturesMarketSymbolType": "Market discriminator for merged Futures streams: `1` is USD-M (UM), and `2` is COIN-M (CM). See the [public stream reference](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/ws-streams/public).",
    "FuturesAlgoOrderStatus": "Algo-order status values declared by the SDK. Binance sends algo-order changes through `ALGO_UPDATE`; see the [Futures change log](https://developers.binance.com/en/docs/products/derivatives-trading-usds-futures/change-log#2025-11-06).",

    "WebsocketClientV1.subscribeCoinIndexPrice": "Subscribe to the COIN-M index-price stream using the legacy client. `_updateSpeedMs` is ignored; this helper sends `<pair>@indexPrice`.",
    "WebsocketClientV1.requestListSubscriptions": "Send `LIST_SUBSCRIPTIONS` to query the topics subscribed on the selected connection.",
    "WebsocketClientV1": {"deprecated": "Legacy WebSocket client retained for compatibility. Its helpers open raw-stream sockets indexed by legacy connection keys. Use `WebsocketClient` for multiplexed subscriptions and current USD-M endpoint routing; use separate instances when you need separate connection groups."},
    "WebsocketClientV1.subscribeDiffBookDepth": "Legacy diff-depth subscription helper. For new integrations, use `WebsocketClient.subscribeDiffBookDepth()`.",
    "WebsocketClientV1.subscribeSpotDiffBookDepth": "Legacy Spot diff-depth subscription helper. For new integrations, use `WebsocketClient.subscribeSpotDiffBookDepth()`.",
    "WebsocketClient.subscribeDiffBookDepth": "Subscribe to incremental order-book depth updates. The SDK sends `<symbol>@depth@<updateMs>ms`. Use an update interval supported by the selected market. See the [Spot stream reference](https://github.com/binance/binance-spot-api-docs/blob/master/web-socket-streams.md#diff-depth-stream) and [USD-M stream reference](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/ws-streams/public#diff-book-depth-streams).",
    "WebsocketClient.subscribeSpotUserDataStreamWithListenKey": "Legacy helper for a supplied listen key. It uses the removed Spot user-data lifecycle and Spot listen-key keepalive endpoint, even if the supplied key belongs to Margin. Use `WebsocketAPIClient.subscribeUserDataStream()` for Spot. For Margin, follow the [Margin migration guidance](https://developers.binance.com/en/docs/products/margin-trading/change-log); the dedicated legacy Margin helpers also use retired endpoints.",
    "WebsocketClientV1.subscribeSpotUserDataStreamWithListenKey": "Legacy helper for a supplied listen key. It uses the removed Spot user-data lifecycle and Spot listen-key keepalive endpoint, even if the supplied key belongs to Margin. Use `WebsocketAPIClient.subscribeUserDataStream()` for Spot. For Margin, follow the [Margin migration guidance](https://developers.binance.com/en/docs/products/margin-trading/change-log); the dedicated legacy Margin helpers also use retired endpoints.",
    "NewOCOParams.isIsolated": "Select the Margin account mode: `TRUE` for isolated margin or `FALSE` for cross margin. Applies to Margin OCO requests, not Spot OCO requests.",
    "RestClientOptions.demoTrading": "Select Binance demo trading endpoints where the SDK provides them. Demo trading is simulated. Spot Demo Mode uses realistic prices and order books, not identical live-market data. Do not assume a strategy tested in demo will behave the same in production.",
    "WSClientConfigurableOptions.demoTrading": "Select Binance demo trading endpoints where the SDK provides them. Demo trading is simulated. Spot Demo Mode uses realistic prices and order books, not identical live-market data. Do not assume a strategy tested in demo will behave the same in production. Keep `testnet` false when selecting demo endpoints.",
    "WebsocketClientOptions.demoTrading": "Select Binance demo trading endpoints where the SDK provides them. Demo trading is simulated. Spot Demo Mode uses realistic prices and order books, not identical live-market data. Do not assume a strategy tested in demo will behave the same in production. Keep `testnet` false when selecting demo endpoints.",
    "WSClientConfigurableOptions.testnet": "Select supported testnet WebSocket endpoints. Testnet availability varies by product. Spot Testnet prices and order books are independent of the live exchange; use the environment appropriate for the behavior you need to test.",
    "WebsocketClientOptions.testnet": "Select supported testnet WebSocket endpoints. Testnet availability varies by product. Spot Testnet prices and order books are independent of the live exchange; use the environment appropriate for the behavior you need to test.",
    "WSAPIClientConfigurableOptions.muteLatencyWarning": "Suppress the SDK warning shown for HMAC or RSA WebSocket API keys. Disabled by default. These keys use per-request signing; Ed25519 keys can use session authentication. This option changes logging, not authentication behavior.",
    "WsAPIOperationResponseMap.account.status": "Account responses. See the [official reference](https://github.com/binance/binance-spot-api-docs/blob/master/web-socket-api.md#account-requests).",
    "WsAPIOperationResponseMap.depth": "Market data responses. See the [official reference](https://github.com/binance/binance-spot-api-docs/blob/master/web-socket-api.md#market-data-requests). For Futures, see the [USD-M market-data reference](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/ws-api/market-data).",
    "WsAPIOperationResponseMap.order.place": "Order-placement responses. See the [official reference](https://github.com/binance/binance-spot-api-docs/blob/master/web-socket-api.md#trading-requests). For Futures, see the [USD-M trade reference](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/ws-api/trade).",
    "WsAPIOperationResponseMap.ping": "General responses. See the [official reference](https://github.com/binance/binance-spot-api-docs/blob/master/web-socket-api.md#general-requests).",
    "WsAPIOperationResponseMap.session.login": "Session authentication responses. See the [official reference](https://github.com/binance/binance-spot-api-docs/blob/master/web-socket-api.md#authentication-requests). The SDK map retains the key `session.login`; Binance names the operation `session.logon`.",
    "WsAPITopicRequestParamMap.account.status": "Account request parameters. See the [official reference](https://github.com/binance/binance-spot-api-docs/blob/master/web-socket-api.md#account-requests).",
    "WsAPITopicRequestParamMap.depth": "Market data request parameters. See the [official reference](https://github.com/binance/binance-spot-api-docs/blob/master/web-socket-api.md#market-data-requests). For Futures, see the [USD-M market-data reference](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/ws-api/market-data).",
    "WsAPITopicRequestParamMap.order.place": "Order-placement request parameters. See the [official reference](https://github.com/binance/binance-spot-api-docs/blob/master/web-socket-api.md#trading-requests). For Futures, see the [USD-M trade reference](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/ws-api/trade).",
    "WsAPITopicRequestParamMap.ping": "General request parameters. See the [official reference](https://github.com/binance/binance-spot-api-docs/blob/master/web-socket-api.md#general-requests).",
    "WsAPITopicRequestParamMap.session.logon": "Authentication request parameters. See the [official reference](https://github.com/binance/binance-spot-api-docs/blob/master/web-socket-api.md#authentication-requests).",
    "WsAPITopicRequestParamMap.userDataStream.start": "Legacy listen-key request parameters. See the [official reference](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/ws-api/account). For Spot, use the current `WebsocketAPIClient.subscribeUserDataStream()` subscription workflow.",
    "isWsDiffBookDepthEventFormatted": "Type guard for a formatted depth-update event. See the [USD-M diff-depth stream reference](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/ws-streams/public#diff-book-depth-streams).",
    "ChangeAutoCompoundStatusParams": {"deprecated": "Legacy Dual Investment auto-compound parameters. Binance\u2019s current connector no longer exposes this API operation; configure auto-compound in the Binance web UI."},
    "SubscribeDualInvestmentProductParams.autoCompoundPlan": {"deprecated": "Legacy field removed from Binance\u2019s current Dual Investment subscription API. Configure auto-compound in the Binance web UI."},
    "Collateral.maxUsdValue": "Upper USD-value bound for a collateral tier. This property is optional in the SDK type.",
    "FuturesSymbolPositionRiskControlFilter": "SDK representation of a `POSITION_RISK_CONTROL` filter. Its presence and field meanings are not established by the published USD-M exchangeInfo schema.",
    "FuturesSymbolPositionRiskControlFilter.positionControlSide": "Position-control side field, typed as a string by the SDK.",
    "QueryCrossMarginPairResponse": "Cross-margin pair information returned by `GET /sapi/v1/margin/allPairs`.",
    "QueryMarginAssetResponse.delistTime": "Delisting timestamp. The current official allAssets example uses Unix milliseconds; this property is optional in the SDK type.",
    "RestClientOptions.useMMSubdomain": "Use the configured market-maker endpoints when available. Disabled by default. Binance limits these low-latency services to eligible high-frequency users enrolled and qualified in a Futures Liquidity Provider Program. See [Binance\u2019s eligibility requirements](https://www.binance.com/en/support/faq/detail/7df7f3838c3b49e692d175374c3a3283).",
    "WSClientConfigurableOptions.useMMSubdomain": "Use the configured market-maker endpoints when available. Disabled by default. Binance limits these low-latency services to eligible high-frequency users enrolled and qualified in a Futures Liquidity Provider Program. See [Binance\u2019s eligibility requirements](https://www.binance.com/en/support/faq/detail/7df7f3838c3b49e692d175374c3a3283).",
    "WebsocketClientOptions.useMMSubdomain": "Use the configured market-maker endpoints when available. Disabled by default. Binance limits these low-latency services to eligible high-frequency users enrolled and qualified in a Futures Liquidity Provider Program. See [Binance\u2019s eligibility requirements](https://www.binance.com/en/support/faq/detail/7df7f3838c3b49e692d175374c3a3283).",
    "WebsocketAPIClient.unsubscribeUserDataStream": "Remove the tracked user data subscription for the selected connection, then send userDataStream.unsubscribe. This prevents the wrapper from restoring that tracked subscription after reconnecting.",
    "MainClient.getMarginListenToken": "Request a legacy Margin user-data listen token. Binance now returns -3086 from this endpoint for new or migrated accounts; those accounts must use getMarginUserDataListenKeyV2(). See the [Margin API changelog](https://developers.binance.com/en/docs/products/margin-trading/change-log).",
    "MainClient.keepAliveMarginUserDataListenKeyV2": "Refresh a Margin v2 listen key. The SDK sends listenKey in the URL query. Binance documents this USER_STREAM operation with IP weight 1.",

    "WebsocketAPIClient": "Method wrapper around WebsocketClient.sendWSAPIRequest() for Binance Spot and Futures APIs. Spot methods accept an optional wsKey; Futures trading methods use a market argument, while some helpers select USD-M directly. Set testnet: true in the constructor to map supported keys to testnet. Use getWSClient() to access the underlying client.",
    "WebsocketAPIClient.getFuturesPosition": "Query current position information for USD-M or COIN-M Futures. Unlike the USD-M v2 method, this method is not documented as filtering the response to symbols with positions or open orders.",
    "WebsocketAPIClient.getFuturesAccountBalance": "Read asset balances for the selected USD-M or COIN-M Futures account.",
    "WebsocketAPIClient.getFuturesAccountBalanceV2": "Read USD-M Futures asset balances through v2/account.balance.",
    "WebsocketAPIClient.placeSpotOrderList": "Place a Spot OCO order list through the deprecated orderList.place operation. Use placeSpotOCOOrderList() instead.",
    "WebsocketAPIClient.startUserDataStreamForKey": "Start a listen-key user stream on the supplied WebSocket API connection. Binance removed this operation from Spot on 20 February 2026, so the default Spot key no longer supports it. Pass a supported USD-M or COIN-M Futures key, or use subscribeUserDataStream() for Spot.",
    "WebsocketAPIClient.pingUserDataStreamForKey": "Keep a listen-key user stream alive on the supplied WebSocket API connection. Binance removed this operation from Spot on 20 February 2026, so the default Spot key no longer supports it. Use a supported Futures key for this helper.",
    "WebsocketAPIClient.stopUserDataStreamForKey": "Stop a listen-key user stream on the supplied WebSocket API connection. Binance removed this operation from Spot on 20 February 2026, so the default Spot key no longer supports it. For a Spot WebSocket API subscription, use unsubscribeUserDataStream() instead.",
    "MainClient.enableFuturesBrokerSubAccount": "Enable Futures trading for a broker subaccount.",
    "MainClient.getBrokerSubAccountDepositHistory": "Retrieve deposit history for a broker subaccount.",

    "FuturesAlgoOrderType": "Conditional order types for the USD-M Futures Algo Service. Binance documents the migration as effective December 9, 2025.",
    "OrderTimeInForce": "Time-in-force values represented by the SDK. Supported values depend on the product and order endpoint. Binance discusses `GTE_GTC` in its Futures Algo Service migration notes; do not assume that every endpoint accepts it.",
    "MainClient.amendOrderKeepPriority": "Reduce a Spot order’s quantity while retaining its queue priority. The new quantity must be positive and smaller than the current quantity. The WebSocket API equivalent is `WebsocketAPIClient.amendSpotOrderKeepPriority()`.",
    "MainClient.getAllOpenOCO": "Query all open Spot order lists.",
    "MainClient.createSubAccountApiKey": "Create a sub-account API key from the master account. Spot/Margin trading, Margin borrowing and repayment, Futures trading, universal transfers and Vanilla Options permissions default to false. FIX trading and reading permissions require an Ed25519 key.",
    "MainClient.getMarginCapitalFlow": {"summary": "Query cross-margin or isolated-margin capital flows.", "deprecated": "The SDK marks this method deprecated, but Binance's current Margin reference documents GET /sapi/v1/margin/capital-flow."},
    "USDMClient.getBasis": "Query futures basis data through GET /futures/data/basis, which is documented in Binance's current USD-M market-data reference.",
    "USDMClient.getNotionalAndLeverageBrackets": "Get notional and leverage brackets. Handle either an array or a single bracket object in the API response.",
    "USDMClient.submitNewAlgoOrder": "Place a USD-M conditional order through the Algo Service. Binance's migration took effect on 9 December 2025.",
    "MainClient.convertBUSD": {"deprecated": "Binance retired this BUSD conversion operation on 21 November 2024. Its documented compatibility response reports status F and no transfer ID; it does not convert funds."},
    "MainClient.getAutoConvertStablecoins": {"deprecated": "Binance retired BUSD auto-conversion on 21 November 2024. The documented compatibility response has convertEnabled false and empty coins and exchangeRates."},
    "MainClient.setConvertibleCoins": {"deprecated": "Binance retired BUSD auto-conversion editing on 21 November 2024. Compatible calls make no backend changes."},
    "MainClient.isolatedMarginAccountTransfer": {"deprecated": "Binance announced this endpoint's removal on 9 January 2024, with removal scheduled for 31 March 2024. Use submitUniversalTransfer() instead."},
    "MainClient.queryLoanRecord": {"deprecated": "Binance announced this endpoint's removal on 9 January 2024, with removal scheduled for 31 March 2024. Use getMarginAccountBorrowRepayRecords() instead."},
    "MainClient.queryRepayRecord": {"deprecated": "Binance announced this endpoint's removal on 9 January 2024, with removal scheduled for 31 March 2024. Use getMarginAccountBorrowRepayRecords() instead."},
    "CoinMClient.getOrderIdPrefix": {"returns": "The product-specific custom order ID prefix. Its length depends on the configured baseUrlKey; it is ten characters for the standard Spot and Futures keys."},
    "MainClient.getOrderIdPrefix": {"returns": "The product-specific custom order ID prefix. Its length depends on the configured baseUrlKey; it is ten characters for the standard Spot and Futures keys."},
    "PortfolioClient.getOrderIdPrefix": {"returns": "The product-specific custom order ID prefix. Its length depends on the configured baseUrlKey; it is ten characters for the standard Spot and Futures keys."},
    "USDMClient.getOrderIdPrefix": {"returns": "The product-specific custom order ID prefix. Its length depends on the configured baseUrlKey; it is ten characters for the standard Spot and Futures keys."},
    "WebsocketAPIClient.subscribeUserDataStream": "Subscribe to the user data stream for the selected connection. Spot uses session authentication or a signed subscription; Margin uses a listen token. Futures keys delegate to the underlying client's listen-key stream helpers. With its default event listeners attached, the wrapper restores tracked subscriptions after reconnecting when resubscribeUserDataStreamAfterReconnect is enabled, which is the default. Unsubscribe to remove a tracked subscription.",

    "WsStoredState.deferredPromiseStore": "Pending connection, authentication and WebSocket API request promises, indexed by their internal reference. The SDK removes entries when the corresponding operation resolves or is rejected.",
    "WsStoredState.WSAPIAuthChannel": "Optional legacy state field. The current Binance client does not read or set this property.",
    "OrderResponseType": "Spot order response format. `ACK` contains order identifiers and the transaction timestamp. `RESULT` adds order status, quantities and other order fields. `FULL` also includes individual fills when returned.",
    "WebsocketClient.subscribeSpotUserDataStream": "Legacy Spot listen-key helper. It calls REST endpoints that Binance removed on 20 February 2026. Use `WebsocketAPIClient.subscribeUserDataStream()` for current Spot user data.",
    "WebsocketClient.subscribeCrossMarginUserDataStream": "Legacy cross-margin stream helper. It requests a listen key through `POST /sapi/v1/userDataStream`, which Binance removed on 20 February 2026. This helper does not implement the current Margin stream lifecycle. Follow the [Margin migration guidance](https://developers.binance.com/en/docs/products/margin-trading/change-log).",
    "WebsocketClientV1.subscribeMarginUserDataStream": "Legacy cross-margin stream helper. It requests a listen key through `POST /sapi/v1/userDataStream`, which Binance removed on 20 February 2026. This helper does not implement the current Margin stream lifecycle. Follow the [Margin migration guidance](https://developers.binance.com/en/docs/products/margin-trading/change-log).",
    "WebsocketClient.subscribeIsolatedMarginUserDataStream": "Legacy isolated-margin stream helper. It requests a listen key through `POST /sapi/v1/userDataStream/isolated`, which Binance removed on 20 February 2026. This helper does not implement the current Margin stream lifecycle. Follow the [Margin migration guidance](https://developers.binance.com/en/docs/products/margin-trading/change-log).",
    "WebsocketClientV1.subscribeIsolatedMarginUserDataStream": "Legacy isolated-margin stream helper. It requests a listen key through `POST /sapi/v1/userDataStream/isolated`, which Binance removed on 20 February 2026. This helper does not implement the current Margin stream lifecycle. Follow the [Margin migration guidance](https://developers.binance.com/en/docs/products/margin-trading/change-log).",
    "WebsocketClient.subscribeMarginRiskUserDataStream": "Obtain a margin-risk listen key through the REST client and connect its user data stream. The SDK reuses connection state for the same market, listen key and connection key; calls with different keys can open separate connections.",
    "WebsocketClient.subscribeUsdFuturesUserDataStream": "Obtain a USD-M Futures listen key through the REST client and connect its user data stream. The SDK reuses connection state for the same market, listen key and connection key; calls with different keys can open separate connections.",
    "WebsocketClient.subscribeCoinFuturesUserDataStream": "Obtain a COIN-M Futures listen key through the REST client and connect its user data stream. The SDK reuses connection state for the same market, listen key and connection key; calls with different keys can open separate connections.",
    "WebsocketClient.subscribePortfolioMarginUserDataStream": "Obtain a Portfolio Margin listen key through the REST client and connect its user data stream. The SDK reuses connection state for the same market, listen key and connection key; calls with different keys can open separate connections.",
    "WebsocketClient.subscribeMarkPriceKlines": "Request COIN-M mark-price candles. This helper sends `<symbol>@markPriceKline_<interval>`.",
    "WebsocketClientV1.subscribeMarkPriceKlines": "Request COIN-M mark-price candles using the legacy client. This helper sends `<symbol>@markPrice_kline_<interval>`.",
    "roundToStepSize": "Round a quantity down to the precision of the supplied step size.",
    "roundToTickSize": "Round a price down to the precision of the supplied tick size.",
    "WebsocketClient.subscribeSymbolLiquidationOrders": "Subscribe to the liquidation-order stream for a symbol in USD-M or COIN-M Futures.",
    "WebsocketClient.subscribeAllLiquidationOrders": "Subscribe to the all-symbol liquidation-order stream for USD-M or COIN-M Futures.",
    "WebsocketClient.subscribeContractInfoStream": "Subscribe to contract information updates for USD-M or COIN-M Futures.",
    "WebsocketClient.subscribeSymbolBookTicker": "Subscribe to the best bid and ask for a symbol in the selected Spot, USD-M or COIN-M market.",
    "WebsocketClient.subscribeAll24hrTickers": "Request the all-symbol 24-hour ticker stream for the selected market. Binance retired the Spot `!ticker@arr` stream on March 26, 2026. For Spot, use `subscribeSymbol24hrTicker()` per symbol or `subscribeAllMini24hrTickers()`.",
    "WebsocketClient.subscribeSpotAll24hrTickers": "Legacy Spot all-symbol ticker subscription. Binance retired `!ticker@arr` on March 26, 2026. Use `subscribeSpotSymbol24hrTicker()` per symbol or `subscribeSpotAllMini24hrTickers()` instead.",
    "WebsocketClientV1.subscribeSymbolLiquidationOrders": "Subscribe to the liquidation-order stream for a symbol in USD-M or COIN-M Futures.",
    "WebsocketClientV1.subscribeAllLiquidationOrders": "Subscribe to the all-symbol liquidation-order stream for USD-M or COIN-M Futures.",
    "WebsocketClientV1.subscribeContractInfoStream": "Subscribe to contract information updates for USD-M or COIN-M Futures.",
    "WebsocketClientV1.subscribeSymbolBookTicker": "Subscribe to the best bid and ask for a symbol in the selected Spot, USD-M or COIN-M market.",
    "WebsocketClientV1.subscribeAll24hrTickers": "Request the all-symbol 24-hour ticker stream for the selected market. Binance retired the Spot `!ticker@arr` stream on March 26, 2026. For Spot, use `subscribeSymbol24hrTicker()` per symbol or `subscribeAllMini24hrTickers()`.",
    "WebsocketClientV1.subscribeSpotAll24hrTickers": "Legacy Spot all-symbol ticker subscription. Binance retired `!ticker@arr` on March 26, 2026. Use `subscribeSpotSymbol24hrTicker()` per symbol or `subscribeSpotAllMini24hrTickers()` instead.",
    "WebsocketClient.subscribeAllBookTickers": "Subscribe to the all-symbol best bid and ask stream for USD-M or COIN-M Futures.",
    "WebsocketClientV1.subscribeAllBookTickers": "Request the all-symbol best bid and ask stream for the selected market. Binance retired the Spot `!bookTicker` stream on December 7, 2022; use per-symbol book-ticker subscriptions for Spot.",
    "WebsocketClientV1.subscribeSpotAllBookTickers": "Legacy Spot all-symbol book-ticker subscription. Binance retired `!bookTicker` on December 7, 2022. Use `subscribeSpotSymbolBookTicker()` per symbol instead.",

    "MainClient.createMarginSpecialLowLatencyKey": "Create a Margin Special Key for low-latency trading. Binance lists VIP 7 or higher as eligible; users below VIP 7 must contact their VIP manager about eligibility. The master account must accept the Margin Special Key Supplemental Product Terms first.",
    "appendEventIfMissing": "Add the raw `e` event field when it is missing, using the supplied event type, multiplex stream context or legacy connection key. This helper does not add the formatted `eventType` property.",
    "WebsocketClientOptions.recvWindow": "Set `recvWindow` in individual request parameters for operations that support it. Values are in milliseconds.",
    "WSAPIRequestFlags.authIsOptional": "Skip waiting for session authentication and skip signing this request. Use only for operations that do not require authentication.",
    "WSAPIResponse.id": "The request ID echoed by the server. The SDK generates an ID when sending each request.",

    "WebsocketClient.connectPublic": "Open the configured public stream connections for Spot, USD-M Futures, COIN-M Futures, Options and Alpha. Connection URLs follow the client options. Subscribing to a topic opens its connection on demand, so most applications do not need this method.",
    "WebsocketClient.closeUserDataStream.wsMarket": "The product group of the user data connection to close. This argument is required. Pass `symbol` as well for an isolated-margin connection.",
    "WebsocketClient.sendWSAPIRequest": "Send a WebSocket API request and return a promise for its response. The SDK opens the selected connection before sending. When session authentication is enabled, it also waits for authentication unless `authIsOptional` is true. Requests are signed when `signRequest` or `authPrivateRequestsIndividually` is enabled. Pass the parameters for the selected operation as defined by `WsAPITopicRequestParamMap`, not a full request envelope. Omit them only when the operation allows it.\n\nThe promise rejects on a response error or disconnection. `authIsOptional` skips waiting for session authentication and skips request signing; use it only for operations that do not require authentication.",
    "CoinMClient.getIndexPriceConstituents": {"summary": "Get COIN-M index-price constituents through GET /dapi/v1/constituents.", "deprecated": "The SDK marks this method deprecated, but Binance\u2019s current COIN-M market-data reference documents GET /dapi/v1/constituents."},
    "WebsocketAPIClient.getSpotOrderStatus": "Query a Spot order. If both `orderId` and `origClientOrderId` are supplied, Binance first finds the order by `orderId`, then checks its client ID. The request is rejected if the IDs do not match.",
    "WebsocketAPIClient.cancelSpotOrder": "Cancel an active Spot order. If both `orderId` and `origClientOrderId` are supplied, Binance first finds the order by `orderId`, then checks its client ID. The request is rejected if the IDs do not match.",
    "WebsocketAPIClient.cancelReplaceSpotOrder": "Cancel an existing Spot order and place a replacement. When both `cancelOrderId` and `cancelOrigClientOrderId` are supplied, both must identify the same order; otherwise the request is rejected.",
    "WebsocketAPIClient.cancelSpotOrderList": "Cancel an active Spot order list. When both `orderListId` and `listClientOrderId` are supplied, both must identify the same list; otherwise the request is rejected.",
    "WebsocketClient.connectAll": "Open the public WebSocket connections selected by `connectPublic()`. This does not open WebSocket API connections. Usually unnecessary when only one product group is needed, because subscriptions connect on demand.",
    "CoinMClient.modifyMultipleOrders": "Modify up to five orders per request. Inspect every response entry for an order result or error. Request-level failures, including authentication, HTTP and transport errors, can reject the promise.",
    "CoinMClient.submitMultipleOrders": "Submit up to five orders per request. Inspect every response entry for an order result or error. Request-level failures, including authentication, HTTP and transport errors, can reject the promise. Pass `price` and `quantity` as strings; this method does not perform the USD-M numeric-to-string conversion.",
    "USDMClient.submitMultipleOrders": "Submit up to five orders per request. Inspect every response entry for an order result or error. Request-level failures, including authentication, HTTP and transport errors, can reject the promise. The SDK converts nonzero numeric `price` and `quantity` values to strings before sending.",
    "WsStore.createConnectionInProgressPromise": "Create a deferred promise tracking a connection attempt. If one exists, throw when `throwIfExists` is true; otherwise return the existing promise.",

    "safeTerminateWs": "Call `terminate()` when available. Otherwise call `close()` only when `fallbackToClose` is true. Returns true only when `terminate()` was called; returns false after fallback close, when fallback is disabled, or when no socket is provided.",
    "WebsocketClient.sendWSAPIRequest.wsKey": "The Binance WebSocket API connection to use. Choose a supported `WSAPIWsKey` for the product and environment.",
    "WebsocketClient.sendWSAPIRequest.operation": "The WebSocket API operation to send, such as `order.place` to place an order.",
    "WebsocketClient.subscribe": "Subscribe to one or more topics on the connection identified by `wsKey`. Pass topic strings or `WsTopicRequest` objects containing `topic` and optional `payload`.\n\nThe SDK opens the connection, handles authentication when required, and resubscribes after a reconnect. Call `unsubscribe(requests, wsKey)` to remove topics.",
    "WsTopicRequest": "Normalized internal request for a WebSocket topic. `topic` identifies the topic; optional `payload` contains its request parameters.",
    "isAlgoUpdateRaw": "Type guard for a raw `ALGO_UPDATE` event.",
    "parseRawWsMessage": "Extract a JSON event from a raw WebSocket message. Mapping and additional processing belong in separate functions.",
    "MainClient.withdrawTravelRule": "Submit a withdrawal request for local entities that require travel rule\n\nSee the documentation for the questionnaire format:\nhttps://developers.binance.com/docs/wallet/travel-rule/withdraw-questionnaire",
    "MainClient.submitTravelRuleDepositQuestionnaire": "Submit questionnaire for local entities that require travel rule\n\nSee the documentation for the questionnaire format:\nhttps://developers.binance.com/docs/wallet/travel-rule/deposit-questionnaire",
    "MainClient.fetchLatencySummary": "Estimate request latency and the clock offset between the client and server. This SDK diagnostic is intended for internal testing and is not an exchange API endpoint. Values are estimates and can vary with network conditions. Suggestions and improvements are welcome as GitHub issues or pull requests.",
    "RestClientOptions.customSignMessageFn": "Provide a custom `signMessage` function. See the examples for using Node.js `createHmac`.",
    "RestClientOptions.keepAliveMsecs": "Delay before the first TCP keep-alive probe on an idle socket, in milliseconds. Applies only when `keepAlive` is enabled. Default: `1000`.",
    "WSClientConfigurableOptions.customSignMessageFn": "Provide a custom `signMessage` function. See the examples for using Node.js `createHmac`.",
    "WsStoredState.didAuthWSAPI": "Optional legacy state field. The current Binance client does not read or set this property.",
    "WebsocketClientOptions.customSignMessageFn": "Provide a custom `signMessage` function. See the examples for using Node.js `createHmac`.",
    "isWSPingFrameAvailable": "Check whether the WebSocket implementation supports native ping/pong frames. Browsers do not expose these methods, so the SDK cannot send native heartbeat frames there.",
    "isWSPongFrameAvailable": "Check whether the WebSocket implementation supports native ping/pong frames. Browsers do not expose these methods, so the SDK cannot send native heartbeat frames there.",
    "WebsocketClient": "WebSocket client for Binance streams and WebSocket API requests. Connection keys select the product and environment.\n\nAfter an unexpected close, the SDK attempts to reconnect and resubscribe to cached topics. It emits `reconnecting` when recovery is scheduled and `reconnected` when the replacement socket opens. `reconnected` occurs before authentication and subscription recovery finish; it does not confirm that account state is current. Check subscription responses and reconcile any data missed during the disconnect.",
    "WebsocketClientV1.subscribeSpotUserDataStream": "Legacy Spot listen-key helper. It calls REST endpoints that Binance removed on 20 February 2026. Use `WebsocketAPIClient.subscribeUserDataStream()` for current Spot user data.",
    "isWsFormatted24hrTickerArray": {"deprecated": "The `!ticker@arr` stream is deprecated. Binance announced March 26, 2026 as its retirement date. Use `<symbol>@ticker` or `!miniTicker@arr` instead. See the [Binance announcement](https://www.binance.com/en/support/announcement/detail/38bde1c632bf41ac90c5f3361dc5cc7d)."},
    "WsMessage24hrTickerFormatted.eventType": {"deprecated": "The `!ticker@arr` stream is deprecated. Binance announced March 26, 2026 as its retirement date. Use `<symbol>@ticker` or `!miniTicker@arr` instead. See the [Binance announcement](https://www.binance.com/en/support/announcement/detail/38bde1c632bf41ac90c5f3361dc5cc7d)."},
    "MainClient.getOnboardedVASPList": "Get the onboarded VASP list for local entities that require the Travel Rule. Use the returned `identifier` field for `vasp` in deposit and withdrawal questionnaires.",
    "VASPInfo.identifier": "Identifier for the `vasp` field in deposit and withdrawal questionnaires. Use this field instead of `vaspCode`.",
    "RestClientOptions.keepAlive": "Reuse HTTPS connections for REST requests in Node.js. When enabled, the SDK creates an HTTPS agent, preserving options from an existing agent and applying `keepAlive` and `keepAliveMsecs`. Browser connection pooling is handled by the browser.",
    "FuturesKline": {"deprecated": "Use `Kline` instead."},
    "MainClient.mintPortfolioMarginBFUSD": {"deprecated": "Use the Simple Earn endpoints instead."},
    "MainClient.redeemPortfolioMarginBFUSD": {"deprecated": "Use the Simple Earn endpoints instead."},
    "WebsocketClient.subscribeCoinIndexPrice": "Subscribe to the coin index for a symbol in COIN-M Futures markets.\n\n`_updateSpeedMs` is ignored because the `<pair>@indexPrice@1s` stream was removed.",
  },
  "name": "Binance",
  "sourceDirectory": "binance",
  "packageName": "binance",
  "entryPoint": "src/index.ts",
  "tsconfig": "tsconfig.json",
  "clients": [
    "MainClient",
    "USDMClient",
    "CoinMClient",
    "PortfolioClient",
    "WebsocketClient",
    "WebsocketAPIClient"
  ],
  "website": "https://siebly.io/sdk/binance/javascript",
  "tutorial": "https://siebly.io/sdk/binance/javascript/tutorial",
  "repository": "https://github.com/sieblyio/binance",
  "referenceHelp": [
    {
      "client": "MainClient",
      "method": "getSymbolPriceTicker",
      "example": "first-call.ts",
      "guide": "/getting-started",
      "title": "Quickstart"
    },
    {
      "client": "MainClient",
      "method": "getOrderBook",
      "example": "order-book.ts",
      "guide": "/guides/market-data",
      "title": "Read an order book"
    },
    {
      "client": "WebsocketClient",
      "method": "subscribeSpotSymbol24hrTicker",
      "example": "stream.ts",
      "guide": "/guides/websockets",
      "title": "Subscribe to market data"
    },
    {
      "client": "WebsocketClient",
      "method": "closeAll",
      "guide": "/guides/production#shut-down-cleanly",
      "title": "Shut down cleanly"
    },
    {
      "client": "MainClient",
      "method": "getAccountInformation",
      "example": "account-state.ts",
      "guide": "/guides/authentication#verify-account-access",
      "title": "Verify account access"
    },
    {
      "client": "MainClient",
      "method": "submitNewOrder",
      "guide": "/guides/orders",
      "title": "Order management"
    },
    {
      "client": "MainClient",
      "method": "getOrder",
      "guide": "/guides/orders",
      "title": "Manage an order"
    },
    {
      "client": "MainClient",
      "method": "cancelOrder",
      "guide": "/guides/orders",
      "title": "Manage an order"
    },
    {
      "client": "WebsocketAPIClient",
      "method": "subscribeUserDataStream",
      "guide": "/guides/private-streams",
      "title": "Receive private order updates"
    },
    {
      "client": "USDMClient",
      "method": "getAccountInformationV3",
      "example": "usdm-account.ts",
      "guide": "/guides/usdm-orders#read-account-state",
      "title": "Read futures account state"
    },
    {
      "client": "USDMClient",
      "method": "getBalanceV3",
      "example": "usdm-account.ts",
      "guide": "/guides/usdm-orders#read-account-state",
      "title": "Read futures account state"
    },
    {
      "client": "USDMClient",
      "method": "getPositionsV3",
      "example": "usdm-account.ts",
      "guide": "/guides/usdm-orders#read-account-state",
      "title": "Read futures account state"
    },
    {
      "client": "USDMClient",
      "method": "submitNewOrder",
      "guide": "/guides/usdm-orders",
      "title": "USD-M futures order management"
    },
    {
      "client": "USDMClient",
      "method": "getOrder",
      "guide": "/guides/usdm-orders",
      "title": "USD-M futures order management"
    },
    {
      "client": "USDMClient",
      "method": "cancelOrder",
      "guide": "/guides/usdm-orders",
      "title": "USD-M futures order management"
    }
  ],
  "guides": [
    {
      "text": "Complete Binance API guide",
      "link": "/guides/binance-api-nodejs"
    },
    {
      "text": "Binance SDK migration",
      "link": "/guides/binance-sdk-migration"
    },
    {
      "text": "Crypto exchange npm migration",
      "link": "/guides/crypto-exchange-npm-migration"
    },
    {
      "text": "Binance Earn and Staking API",
      "link": "/guides/binance-earn-api"
    },
    {
      "text": "Binance Margin API",
      "link": "/guides/binance-margin-api"
    },
    {
      "text": "Binance Spot API",
      "link": "/guides/binance-spot-api"
    },
    { text: 'Binance Price API', link: '/guides/binance-price-api' },
    { text: 'Binance Trading Pairs API', link: '/guides/binance-trading-pairs-api' },
    { text: 'Binance Volume API', link: '/guides/binance-volume-api' },
    {
      "text": "Binance historical data API",
      "link": "/guides/binance-historical-data-api"
    },
    {
      "text": "Binance Convert API",
      "link": "/guides/binance-convert-api"
    },
    {
      "text": "Crypto long/short ratio API",
      "link": "/guides/crypto-long-short-ratio-api"
    },
    {
      "text": "Binance open interest API",
      "link": "/guides/binance-open-interest-api"
    },
    {
      "text": "Binance Order Book API",
      "link": "/guides/binance-order-book-api"
    },
    { text: 'Binance Technical Indicators API', link: '/guides/binance-technical-indicators-api' },
    { text: 'Binance Chart API', link: '/guides/binance-chart-api' },
    { text: 'Binance Next.js API', link: '/guides/binance-nextjs' },
    { text: 'Binance React API', link: '/guides/binance-react' },
    { text: 'Binance MCP server', link: '/guides/binance-mcp-server' },
    { text: 'Binance Candlestick Patterns API', link: '/guides/binance-candlestick-patterns-api' },
    {
      "text": "Binance Funding Rate API",
      "link": "/guides/binance-funding-rate-api"
    },
    {
      "text": "API key setup",
      "link": "/guides/api-key"
    },
    {
      "text": "Order management",
      "link": "/guides/orders"
    },
    {
      "text": "Futures API",
      "link": "/guides/futures-api"
    },
    { text: 'Binance Account Balance API', link: '/guides/binance-account-balance-api' },
    { text: 'Binance Positions API', link: '/guides/binance-positions-api' },
    { text: 'Binance Trade History API', link: '/guides/binance-trade-history-api' },
    { text: 'Binance Order History API', link: '/guides/binance-order-history-api' },
    { text: 'Binance Deposits and Withdrawals API', link: '/guides/binance-deposits-withdrawals-api' },
    {
      "text": "USD-M futures order management",
      "link": "/guides/usdm-orders"
    },
    {
      "text": "Private account updates (WebSocket)",
      "link": "/guides/private-streams"
    },
    {
      "text": "WebSocket API requests",
      "link": "/guides/websocket-api"
    },
    {
      "text": "Rate limits",
      "link": "/guides/rate-limits"
    },
    {
      "text": "Crypto exchange APIs in TypeScript",
      "link": "/guides/crypto-exchange-api-typescript"
    },
    {
      "text": "Binance trading bot",
      "link": "/guides/binance-trading-bot"
    },
    {
      "text": "Binance Futures trading bot",
      "link": "/guides/binance-futures-trading-bot"
    },
    {
      "text": "TradingView Binance API",
      "link": "/guides/binance-tradingview-webhook"
    },
    {
      "text": "Crypto trading bot in TypeScript",
      "link": "/guides/crypto-trading-bot-typescript"
    }
  ]
};
