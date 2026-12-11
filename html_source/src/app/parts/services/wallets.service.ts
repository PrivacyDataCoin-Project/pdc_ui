import { Injectable, NgZone } from '@angular/core';
import { BackendService } from '@api/services/backend.service';
import { VariablesService } from '@parts/services/variables.service';
import { DEFAULT_ASSETS_INFO_WHITELIST, Wallet } from '@api/models/wallet.model';
import { Router } from '@angular/router';
import { ResponseCallRpc } from '@api/models/call_rpc.model';
import { AssetInfo, AssetsInfoWhitelist, AssetsWhitelistGetResponseData, VerifiedAssetInfoWhitelist } from '@api/models/assets.model';
import { TranslateService } from '@ngx-translate/core';
import { ResultAliasByAddress } from '@api/models/rpc.models';
import { map, switchMap, take } from 'rxjs/operators';
import { forkJoin, Observable, of } from 'rxjs';
import { WalletInfo } from '@api/models/wallet-info.model';
import { SweepConsolidateService } from '@parts/services/sweep-consolidate.service';

@Injectable({
    providedIn: 'root',
})
export class WalletsService {
    get wallets(): Wallet[] {
        return this._variablesService.wallets;
    }

    set wallets(value) {
        this._variablesService.wallets = value ?? [];
    }

    get currentWallet(): Wallet | null | undefined {
        return this._variablesService.current_wallet;
    }

    set currentWallet(value) {
        this._variablesService.setCurrentWallet(value.wallet_id);
    }

    get opened_wallet_items(): string[] {
        const items = new Set([]);

        this.wallets.forEach(({ address, alias_info_list }: Wallet) => {
            if (alias_info_list.length > 0) {
                alias_info_list.forEach((alias_info) => {
                    if (alias_info.alias) {
                        items.add('@' + alias_info.alias);
                    } else if (alias_info.address) {
                        items.add(alias_info.address);
                    } else {
                        items.add(address);
                    }
                });
            } else {
                items.add(address);
            }
        });

        return [...items];
    }

    constructor(
        private _backendService: BackendService,
        private _variablesService: VariablesService,
        private _translateService: TranslateService,
        private _router: Router,
        private _ngZone: NgZone,
        private _sweepConsolidate: SweepConsolidateService
    ) {
        this._variablesService.currentPriceForAssets$.subscribe((value) => {
            this.wallets.forEach((wallet: Wallet) => {
                wallet.currentPriceForAssets$.next(value);
            });
        });

        // Companion JWT RPC targets one wallet at a time — keep it in sync with the sidebar selection.
        this._variablesService.currentWalletChanged$.subscribe((wallet) => {
            if (!wallet) {
                return;
            }
            if (!this._variablesService.settings.zanoCompanionForm?.zanoCompation) {
                return;
            }
            this._backendService.selectWalletRpc(wallet.wallet_id);
        });
    }

    addWallet(wallet: Wallet): void {
        const { staking, address, name } = wallet;
        const {
            verifiedAssetInfoWhitelist,
            settings: { localBlacklistsOfVerifiedAssetsByWallets },
        } = this._variablesService;

        if (staking) {
            const message = this._translateService.instant('STAKING.WALLET_STAKING_ON', { value: wallet.alias_info?.alias ?? wallet.name });
            this._backendService.show_notification('Wallet staking on', message);
        }

        if (localBlacklistsOfVerifiedAssetsByWallets[address]) {
            wallet.localBlacklistVerifiedAssets$.next(localBlacklistsOfVerifiedAssetsByWallets[address]);
        }

        const walletSetting = this._variablesService.settings.wallets.find((w) => w.name === name)?.settings;
        if (walletSetting) {
            wallet.settings = walletSetting;
            wallet.settingsChanged$.next(walletSetting);
        }

        this._variablesService.wallets.push(wallet);
        this.updateWalletInfo(wallet);
        this.loadAliasInfoList(wallet);
        this.setVerifiedAssetInfoWhitelist(verifiedAssetInfoWhitelist);
    }

    loadAssetsInfoWhitelist(wallet: Wallet): void {
        const { wallet_id } = wallet;
        this._backendService
            .getAssetsWhitelist(wallet_id)
            .pipe(
                switchMap((response_data: AssetsWhitelistGetResponseData) => {
                    const { result } = response_data;
                    const assetsInfoWhitelist = { ...DEFAULT_ASSETS_INFO_WHITELIST, ...result };

                    const updateAssetInfoList = (assetInfoList: AssetInfo[] | undefined): Observable<AssetInfo[]> => {
                        if (!assetInfoList || assetInfoList.length === 0) {
                            return of([]);
                        }
                        const requests = assetInfoList.map((assetInfo) =>
                            this._backendService.getAssetInfo(assetInfo.asset_id).pipe(
                                map((response) => {
                                    if (response.result && response.result.status === 'OK') {
                                        return { ...assetInfo, ...response.result.asset_descriptor };
                                    }
                                    return assetInfo;
                                }),
                                take(1)
                            )
                        );
                        return forkJoin(requests);
                    };

                    return forkJoin({
                        local_whitelist: updateAssetInfoList(assetsInfoWhitelist.local_whitelist),
                        global_whitelist: updateAssetInfoList(assetsInfoWhitelist.global_whitelist),
                        own_assets: updateAssetInfoList(assetsInfoWhitelist.own_assets),
                    });
                }),
                take(1)
            )
            .subscribe((updatedAssetsInfoWhitelist: AssetsInfoWhitelist) => {
                wallet.assetsInfoWhitelist = updatedAssetsInfoWhitelist;
                wallet.assetsInfoWhitelist$.next(updatedAssetsInfoWhitelist);
            });
    }

    loadAliasInfoList(wallet: Wallet): void {
        const params = {
            id: 0,
            jsonrpc: '2.0',
            method: 'get_alias_by_address',
            params: wallet.address,
        };
        this._backendService.call_rpc(params, (status: boolean, response_data: ResponseCallRpc<ResultAliasByAddress>) => {
            this._ngZone.run(() => {
                wallet.alias_info_list = response_data?.result?.alias_info_list?.filter(Boolean) ?? [];
            });
        });
    }

    loadAliasInfoListForWallets(): void {
        this.wallets.forEach((wallet: Wallet) => {
            this.loadAliasInfoList(wallet);
        });
    }

    setVerifiedAssetInfoWhitelist(assets: VerifiedAssetInfoWhitelist): void {
        for (const wallet of this.wallets) {
            wallet.verificationAssetsInfoWhitelist$.next(assets);
        }
    }

    getWalletById(wallet_id: number): Wallet | undefined {
        const { wallets } = this._variablesService;
        return wallets.find((w) => w.wallet_id === wallet_id);
    }

    getOpenedWalletByAddress(address: string): Wallet | undefined {
        const { wallets } = this._variablesService;
        return wallets.find((w) => w.address === address);
    }

    updateWalletInfo(wallet: Wallet): void {
        const { wallet_id } = wallet;

        const callback: (status: boolean, response_data: WalletInfo) => void = (status, response_data) => {
            this._ngZone.run(() => {
                if (status) {
                    const { balances, current_pos_attempts, est_iterations_per_pos_block } = response_data;
                    wallet.balances = balances;
                    wallet.current_pos_attempts = current_pos_attempts;
                    wallet.est_iterations_per_pos_block = est_iterations_per_pos_block;
                    this._variablesService.posStatusUpdated$.next(wallet.wallet_id);

                    this._variablesService.loadCurrentPriceForAssetIds(wallet.balances.map(({ asset_info: { asset_id } }) => asset_id));
                }
            });
        };

        this._backendService.getWalletInfo(wallet_id, callback);

        this.loadAssetsInfoWhitelist(wallet);
    }

    closeWallet(wallet_id: number): void {
        const doClose = (): void => {
            const callback = async (): Promise<void> => {
                this.wallets = this.wallets.filter((w) => w.wallet_id !== wallet_id);

                await this._ngZone.run(async () => {
                    let url = '/';
                    if (this.wallets.length > 0) {
                        this.currentWallet = this.wallets[0];
                        url = '/wallet/';
                    } else {
                        this._variablesService.setCurrentWallet(null);
                    }
                    if (this._variablesService.appPass) {
                        this._backendService.storeSecureAppData();
                    }
                    this.persistOpenWalletList();
                    await this._router.navigate([url]);
                });
            };

            this._backendService.closeWallet(wallet_id, callback);
        };

        // Finish / stop background consolidation before tearing down the wallet RPC.
        this._sweepConsolidate.cancelAndWait$(wallet_id).subscribe({
            next: () => doClose(),
            error: () => doClose(),
        });
    }

    /**
     * `storeAppData` rewrites `settings.wallets` only when at least one wallet is open.
     * Closing the last wallet must still persist an empty list, otherwise the next
     * launch offers wallets the user already closed.
     */
    private persistOpenWalletList(): void {
        const wallets = this.wallets;
        this._variablesService.settings.wallets = wallets.map((wallet) => ({
            name: wallet.name,
            path: wallet.path,
            settings: wallet.settings,
        }));
        this._variablesService.settings.localBlacklistsOfVerifiedAssetsByWallets = wallets.reduce(
            (acc, { address, localBlacklistVerifiedAssets$: { value: localBlacklistVerifiedAssets } }) => {
                return { ...acc, [address]: localBlacklistVerifiedAssets };
            },
            {}
        );
        this._backendService.storeAppData();
    }
}
