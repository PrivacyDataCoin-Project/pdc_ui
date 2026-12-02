import { ChangeDetectorRef, Renderer2 } from '@angular/core';
import { BackendService, ResponseAsyncTransfer } from '@api/services/backend.service';
import { VariablesService } from '@parts/services/variables.service';
import { WalletsService } from '@parts/services/wallets.service';
import { Wallet } from '@api/models/wallet.model';
import { AppSettings } from '@parts/interfaces/app-settings.interface';
import { BigNumber } from 'bignumber.js';
import { Subject } from 'rxjs';
import { SendDetailsModalComponent } from './send-details-modal.component';
import { TransferParams } from '@api/models/transfer.model';
import { PDC_ASSET_INFO } from '@parts/data/pdc-assets-info';

describe('SendDetailsModalComponent sweep', () => {
    let component: SendDetailsModalComponent;
    let backend: jasmine.SpyObj<BackendService>;
    let wallets: jasmine.SpyObj<WalletsService>;
    let wallet: Wallet;

    beforeEach(() => {
        backend = jasmine.createSpyObj<BackendService>('BackendService', ['callWalletRpcAsync', 'sendMoney'], {
            dispatchAsyncCallResult$: new Subject(),
            handleCurrentActionState$: new Subject(),
        });
        wallets = jasmine.createSpyObj<WalletsService>('WalletsService', ['updateWalletInfo']);
        const variables = jasmine.createSpyObj<VariablesService>('VariablesService', [], {
            current_wallet: { wallet_id: 7, address: 'own-address', is_watch_only: false, is_auditable: false } as Wallet,
            settings: { appUseTor: false } as AppSettings,
            default_fee: '0.01',
            default_fee_big: new BigNumber('10000000000'),
            appPass: 'secret',
        });
        const renderer = jasmine.createSpyObj<Renderer2>('Renderer2', ['addClass', 'removeClass']);
        const changeDetector = jasmine.createSpyObj<ChangeDetectorRef>('ChangeDetectorRef', ['markForCheck']);
        wallet = {
            wallet_id: 7,
            address: 'own-address',
            is_watch_only: false,
            is_auditable: false,
            getBalanceByTicker: () => ({ unlocked: '100000000000000' }),
        } as unknown as Wallet;
        component = new SendDetailsModalComponent(backend, variables, wallets, renderer, changeDetector);
        component.wallet = wallet;
        component.transfer_params = {
            wallet_id: 7,
            destinations: [{ address: 'dest', asset_id: PDC_ASSET_INFO.asset_id, amount: '99.99' }],
            fee: '10000000000',
            comment: '',
        } as TransferParams;
        component.ngOnInit();
        component.responseData$.next({ error_code: 'TX_IS_TOO_BIG' } as ResponseAsyncTransfer);
        (component as any).openSweepIfNeeded({ error_code: 'TX_IS_TOO_BIG' } as ResponseAsyncTransfer);
    });

    afterEach(() => component.ngOnDestroy());

    it('only offers a sweep after a too-big or too-many-inputs error', () => {
        expect(component.canSweep).toBeTrue();
        expect(component.sweepOpen).toBeTrue();
        expect(component.sweepAutoStart).toBeTrue();
        component.responseData$.next({ error_code: 'TX_HAS_TOO_MANY_INPUTS' } as ResponseAsyncTransfer);
        expect(component.canSweep).toBeTrue();
        component.responseData$.next({ error_code: 'NOT_ENOUGH_MONEY' } as ResponseAsyncTransfer);
        expect(component.canSweep).toBeFalse();
    });

    it('does not offer a sweep for a watch-only wallet', () => {
        component.wallet.is_watch_only = true;
        expect(component.canSweep).toBeFalse();
    });

    it('retries the original transfer after successful consolidation', () => {
        jasmine.clock().install();
        backend.sendMoney.and.callFake((_params, callback) => callback(42));
        component.onSweepFinished({ success: true, transactions: 2 });
        expect(component.retryStatus).toBe('SWEEP_BELOW.AUTO_RETRY_SEND');
        expect(component.isRetrying).toBeTrue();
        jasmine.clock().tick(500);
        expect(wallets.updateWalletInfo).toHaveBeenCalledWith(wallet);
        expect(backend.sendMoney).toHaveBeenCalled();
        expect(component.activeJobId).toBe(42);
        jasmine.clock().uninstall();
    });

    it('does not retry when consolidation is cancelled', () => {
        component.onSweepFinished({ success: false, transactions: 1, cancelled: true });
        expect(backend.sendMoney).not.toHaveBeenCalled();
        expect(component.isRetrying).toBeFalse();
    });

    it('keeps Ok disabled while consolidating or retrying', () => {
        component.sweepPending = true;
        expect(component.closeDisabled).toBeTrue();
        component.sweepPending = false;
        component.isRetrying = true;
        expect(component.closeDisabled).toBeTrue();
    });
});
