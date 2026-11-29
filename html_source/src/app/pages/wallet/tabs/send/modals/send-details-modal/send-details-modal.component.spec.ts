import { Renderer2 } from '@angular/core';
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

    beforeEach(() => {
        backend = jasmine.createSpyObj<BackendService>('BackendService', ['callWalletRpcAsync'], {
            dispatchAsyncCallResult$: new Subject(),
            handleCurrentActionState$: new Subject(),
        });
        const variables = jasmine.createSpyObj<VariablesService>('VariablesService', [], {
            current_wallet: { wallet_id: 7, address: 'own-address', is_watch_only: false, is_auditable: false } as Wallet,
            settings: { appUseTor: false } as AppSettings,
            default_fee: '0.01',
            default_fee_big: new BigNumber('10000000000'),
            appPass: 'secret',
        });
        const renderer = jasmine.createSpyObj<Renderer2>('Renderer2', ['addClass', 'removeClass']);
        component = new SendDetailsModalComponent(backend, variables, renderer);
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
        expect(component.canSweep).toBeFalse();
    });
});
