import { BigNumber } from 'bignumber.js';
import { BackendService } from './backend.service';
import { TranslateService } from '@ngx-translate/core';
import { VariablesService } from '@parts/services/variables.service';
import { ModalService } from '@parts/services/modal.service';
import { MoneyToIntPipe } from '@parts/pipes/money-to-int-pipe/money-to-int.pipe';
import { NgZone } from '@angular/core';

describe('BackendService asynchronous wallet RPC', () => {
    it('sends exact integer amounts and receives an early result for the correct job', () => {
        const service = new BackendService(
            jasmine.createSpyObj<TranslateService>('TranslateService', ['instant']),
            jasmine.createSpyObj<VariablesService>('VariablesService', ['loadCurrentPriceForAssetIds']),
            jasmine.createSpyObj<ModalService>('ModalService', ['prepareModal']),
            jasmine.createSpyObj<MoneyToIntPipe>('MoneyToIntPipe', ['transform']),
            jasmine.createSpyObj<NgZone>('NgZone', ['run'])
        );
        service.backendObject = {
            call_wallet_rpc: () => {},
            async_call_2a: (method, walletId, params, callback) => {
                expect(method).toBe('call_wallet_rpc');
                expect(walletId).toBe('7');
                expect(params).toContain('"amount":18446744073709551615');
                service.dispatchAsyncCallResult$.next({ job_id: 8, response: { result: 'other' } });
                service.dispatchAsyncCallResult$.next({ job_id: 9, response: { result: 'swept' } });
                callback('{"job_id":9}');
            },
        };
        let result: any;
        service.callWalletRpcAsync(7, {
            id: 0,
            jsonrpc: '2.0',
            method: 'sweep_below',
            params: { amount: new BigNumber('18446744073709551615') },
        }).subscribe((value) => (result = value));
        expect(result).toEqual({ result: 'swept' });
    });
});
