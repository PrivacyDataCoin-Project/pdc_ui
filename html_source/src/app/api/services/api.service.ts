import { inject, Injectable } from '@angular/core';
import { HttpClient, HttpResponse } from '@angular/common/http';
import { Observable, of } from 'rxjs';
import { WrapInfo } from '@api/models/wrap-info';
import { PriceInfo } from '@api/models/assets.model';
import { catchError, map } from 'rxjs/operators';

/** Trade USD book — ticker → USD (PDC from book/env, wraps from CoinGecko / peg). */
export interface TradeUsdPricesResponse {
    updatedAt: number;
    prices: Record<string, number>;
}

/** Explorer proxy of Trade marks (CORS *) — used by the desktop wallet WebEngine. */
export interface PdcMarketPriceResponse {
    success: boolean;
    data?: {
        usd?: number;
        pdcUsd?: number;
        btcxUsd?: number;
        arqxUsd?: number | null;
        source?: string;
        timestamp?: number | null;
    };
    error?: string;
}

const TRADE_API_BASE = 'https://api.trade.privacydatacoin.com';
const EXPLORER_API_BASE = 'https://explorer.privacydatacoin.com';

@Injectable({
    providedIn: 'root',
})
export class ApiService {
    private _httpClient = inject(HttpClient);

    getWrapInfo(): Observable<WrapInfo> {
        return this._httpClient.get<WrapInfo>('https://wrapped.privacydatacoin.com/api2/get_wrap_info');
    }

    /** Raw whitelist body for Qt signature verification (signature lives in JSON for PDC). */
    getAssetInfoWhitelist(type: 'mainnet' | 'testnet'): Observable<HttpResponse<ArrayBuffer>> {
        let url: string;
        if (type === 'mainnet') {
            url = 'https://api.privacydatacoin.com/assets_whitelist.json';
        } else {
            url = 'https://api.privacydatacoin.com/assets_whitelist_testnet.json';
        }

        return this._httpClient.get(url, {
            headers: { 'Cache-Control': 'no-cache' },
            observe: 'response',
            responseType: 'arraybuffer',
        });
    }

    /**
     * Trade USD marks via explorer (Access-Control-Allow-Origin: *).
     * Direct Trade calls are blocked from the Qt WebEngine origin.
     */
    getPdcMarketUsdPrices(): Observable<TradeUsdPricesResponse> {
        return this._httpClient.get<PdcMarketPriceResponse>(`${EXPLORER_API_BASE}/api/pdc_market`).pipe(
            map((resp) => {
                const prices: Record<string, number> = {};
                const d = resp?.success ? resp.data : undefined;
                const pdc = Number(d?.pdcUsd ?? d?.usd);
                const btcx = Number(d?.btcxUsd);
                const arqx = Number(d?.arqxUsd);
                if (Number.isFinite(pdc) && pdc > 0) prices.PDC = pdc;
                if (Number.isFinite(btcx) && btcx > 0) prices.BTCX = btcx;
                if (Number.isFinite(arqx) && arqx > 0) prices.ARQX = arqx;
                return {
                    updatedAt: Number(d?.timestamp ?? 0) || Math.floor(Date.now() / 1000),
                    prices,
                };
            }),
            catchError(() => of({ updatedAt: 0, prices: {} }))
        );
    }

    /** Direct Trade book — works in browsers allow-listed by Trade CORS. */
    getTradeUsdPrices(): Observable<TradeUsdPricesResponse> {
        return this._httpClient.get<TradeUsdPricesResponse>(`${TRADE_API_BASE}/api/prices/usd`).pipe(
            catchError(() => of({ updatedAt: 0, prices: {} }))
        );
    }

    getCurrentPriceForAsset(asset_id: string): Observable<PriceInfo & { asset_id: string }> {
        return this._httpClient
            .get<
                PriceInfo & {
                    asset_id: string;
                }
            >(`${EXPLORER_API_BASE}/api/price?asset_id=${asset_id}`)
            .pipe(
                map((response) => ({ ...response, asset_id })),
                catchError(() =>
                    of({
                        success: false,
                        data: 'Asset not found',
                        asset_id,
                    })
                )
            );
    }
}
