import { ChangeDetectorRef, Renderer2 } from '@angular/core';
import { BackendService, ResponseAsyncTransfer } from '@api/services/backend.service';
import { VariablesService } from '@parts/services/variables.service';
import { Wallet } from '@api/models/wallet.model';
import { AppSettings } from '@parts/interfaces/app-settings.interface';
import { BigNumber } from 'bignumber.js';
import { Subject } from 'rxjs';
import { SendDetailsModalComponent } from './send-details-modal.component';

describe('SendDetailsModalComponent sweep', () => {
    let component: SendDetailsModalComponent;
    let backend: jasmine.SpyObj<BackendService>;
    let response: Subject<any>;

    beforeEach(() => {
        response = new Subject();
        backend = jasmine.createSpyObj<BackendService>('BackendService', ['callWalletRpcAsync'], {
            dispatchAsyncCallResult$: new Subject(),
            handleCurrentActionState$: new Subject(),
        });
        backend.callWalletRpcAsync.and.returnValue(response);
        const variables = jasmine.createSpyObj<VariablesService>('VariablesService', [], {
            current_wallet: { wallet_id: 7, address: 'own-address', is_watch_only: false, is_auditable: false } as Wallet,
            settings: { appUseTor: false } as AppSettings,
            default_fee: '0.01',
            default_fee_big: new BigNumber('10000000000'),
            appPass: 'secret',
        });
        const renderer = jasmine.createSpyObj<Renderer2>('Renderer2', ['addClass', 'removeClass']);
        const changeDetector = jasmine.createSpyObj<ChangeDetectorRef>('ChangeDetectorRef', ['markForCheck']);
        component = new SendDetailsModalComponent(backend, variables, renderer, changeDetector);
        component.wallet = variables.current_wallet;
        component.ngOnInit();
        component.responseData$.next({ error_code: 'TX_IS_TOO_BIG' } as ResponseAsyncTransfer);
    });

    afterEach(() => component.ngOnDestroy());

    it('only offers a sweep after a too-big error', () => {
        expect(component.canSweep).toBeTrue();
        component.responseData$.next({ error_code: 'NOT_ENOUGH_MONEY' } as ResponseAsyncTransfer);
        expect(component.canSweep).toBeFalse();
    });

    it('does not offer a sweep for a watch-only wallet', () => {
        component.wallet.is_watch_only = true;
        component.ngOnInit();
        expect(component.canSweep).toBeFalse();
    });

    it('requires a valid threshold and application password', () => {
        for (const value of ['0', '-1', '1.0000000000001', '18446744.073709551616']) {
            component.sweepThreshold.setValue(value);
            expect(component.sweepThresholdValid).withContext(value).toBeFalse();
        }
        component.sweepThreshold.setValue('2.5');
        component.sweepBelow();
        expect(backend.callWalletRpcAsync).not.toHaveBeenCalled();
        component.sweepPassword.setValue('secret');
        expect(component.sweepThresholdValid).toBeTrue();
        component.sweepBelow();
        const [walletId, request] = backend.callWalletRpcAsync.calls.mostRecent().args;
        expect(walletId).toBe(7);
        expect(request.method).toBe('sweep_below');
        expect(request.params.address).toBe('own-address');
        expect(request.params.amount.toFixed()).toBe('2500000000000');
        expect(request.params.fee.toFixed()).toBe('10000000000');
        component.sweepBelow();
        expect(backend.callWalletRpcAsync).toHaveBeenCalledTimes(1);
        response.next({ result: { tx_hash: 'hash', outs_swept: 5, outs_total: 12 } });
        expect(component.sweepResult.tx_hash).toBe('hash');
        expect(component.sweepPending).toBeFalse();
    });

    it('shows RPC failures without reporting success', () => {
        component.sweepThreshold.setValue('1');
        component.sweepPassword.setValue('secret');
        component.sweepBelow();
        response.next({ error: { message: 'not enough funds' } });
        expect(component.sweepError).toBe('not enough funds');
        expect(component.sweepResult).toBeUndefined();
        expect(component.sweepPending).toBeFalse();
    });
});
