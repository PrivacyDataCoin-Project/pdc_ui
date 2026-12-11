import { NgZone } from '@angular/core';
import { BackendService } from '@api/services/backend.service';
import BigNumber from 'bignumber.js';
import { Subject } from 'rxjs';
import { fakeAsync, tick } from '@angular/core/testing';
import { planSweepBatches, SweepConsolidateService, SWEEP_MAX_INPUTS_AUTO } from './sweep-consolidate.service';

describe('planSweepBatches', () => {
    it('uses first-batch density and caps at 200', () => {
        expect(planSweepBatches(0, 80)).toBe(5);
        expect(planSweepBatches(80, 80)).toBe(6);
        expect(planSweepBatches(4832, 120)).toBe(46);
        expect(planSweepBatches(80 * 300, 80)).toBe(200);
    });
});

describe('SweepConsolidateService', () => {
    let service: SweepConsolidateService;
    let backend: jasmine.SpyObj<BackendService>;

    beforeEach(() => {
        backend = jasmine.createSpyObj<BackendService>('BackendService', ['callWalletRpcAsync']);
        const zone = {
            run: (fn: () => void) => fn(),
            runOutsideAngular: (fn: () => void) => fn(),
        } as NgZone;
        service = new SweepConsolidateService(backend, zone);
    });

    it('pushes consecutive batches without unlock delay and packs with max_inputs=0', fakeAsync(() => {
        const first = new Subject<any>();
        const second = new Subject<any>();
        backend.callWalletRpcAsync.and.returnValues(first, second);
        const finished: any[] = [];
        service.finished$.subscribe((event) => finished.push(event));

        expect(
            service.start({
                walletId: 7,
                address: 'own-address',
                amount: new BigNumber('2500000000000'),
                fee: new BigNumber('10000000000'),
                mixin: 15,
            })
        ).toBeTrue();

        const [, request] = backend.callWalletRpcAsync.calls.mostRecent().args;
        expect(request.params.max_inputs).toBe(SWEEP_MAX_INPUTS_AUTO);

        first.next({ result: { tx_hash: 'h1', outs_swept: 100, outs_total: 150 } });
        first.complete();
        tick(0);
        expect(backend.callWalletRpcAsync).toHaveBeenCalledTimes(2);
        expect(service.status.transactions).toBe(1);
        expect(service.status.remaining).toBe(50);

        second.next({ result: { tx_hash: 'h2', outs_swept: 50, outs_total: 50 } });
        second.complete();
        tick(0);
        expect(service.status.running).toBeFalse();
        expect(service.status.remaining).toBe(0);
        expect(finished).toEqual([{ success: true, walletId: 7, transactions: 2 }]);
    }));

    it('cancel stops the queue', () => {
        const response = new Subject<any>();
        backend.callWalletRpcAsync.and.returnValue(response);
        const finished: any[] = [];
        service.finished$.subscribe((event) => finished.push(event));
        service.start({
            walletId: 3,
            address: 'addr',
            amount: new BigNumber('1'),
            fee: new BigNumber('1'),
            mixin: 0,
        });
        service.cancel();
        expect(service.isRunning).toBeFalse();
        expect(finished).toEqual([{ success: false, walletId: 3, transactions: 0, cancelled: true }]);
    });

    it('cancelAndWait$ settles before callers close the wallet', fakeAsync(() => {
        const response = new Subject<any>();
        backend.callWalletRpcAsync.and.returnValue(response);
        service.start({
            walletId: 9,
            address: 'addr',
            amount: new BigNumber('1'),
            fee: new BigNumber('1'),
            mixin: 0,
        });
        let done = false;
        service.cancelAndWait$(9).subscribe(() => (done = true));
        expect(done).toBeTrue();
        expect(service.isRunning).toBeFalse();
        // Discard the unused 15s safety timeout from cancelAndWait$.
        tick(15_000);
    }));
});
