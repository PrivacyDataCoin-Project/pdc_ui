import { ChangeDetectorRef } from '@angular/core';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { Wallet } from '@api/models/wallet.model';
import { VariablesService } from '@parts/services/variables.service';
import { ModalService } from '@parts/services/modal.service';
import {
    planSweepBatches,
    SweepConsolidateService,
    SweepJobFinished,
    SweepJobStatus,
} from '@parts/services/sweep-consolidate.service';
import { TranslateModule } from '@ngx-translate/core';
import BigNumber from 'bignumber.js';
import { BehaviorSubject, Subject } from 'rxjs';
import { maxAutoSweepTx, SweepBelowComponent, SWEEP_UNLOCK_WAIT_MS } from './sweep-below.component';
import { SweepBelowDialogComponent } from './sweep-below-dialog.component';

describe('maxAutoSweepTx', () => {
    it('delegates to planSweepBatches with an 80-input density', () => {
        expect(maxAutoSweepTx(4832)).toBe(planSweepBatches(4832, 80));
    });
});

describe('SweepBelowComponent', () => {
    let component: SweepBelowComponent;
    let sweepService: jasmine.SpyObj<SweepConsolidateService>;
    let status$: BehaviorSubject<SweepJobStatus>;
    let finished$: Subject<SweepJobFinished>;
    let modal: jasmine.SpyObj<ModalService>;
    let wallet: Wallet;

    const idle = (): SweepJobStatus => ({
        running: false,
        walletId: null,
        address: '',
        transactions: 0,
        remaining: 0,
        outsTotal: 0,
        lastTxHash: '',
        error: '',
        plannedBatches: 0,
        cancelled: false,
    });

    beforeEach(() => {
        status$ = new BehaviorSubject<SweepJobStatus>(idle());
        finished$ = new Subject<SweepJobFinished>();
        sweepService = jasmine.createSpyObj<SweepConsolidateService>('SweepConsolidateService', ['start', 'cancel'], {
            status$,
            finished$,
            isRunning: false,
        });
        Object.defineProperty(sweepService, 'isRunning', {
            get: () => status$.value.running,
        });
        sweepService.start.and.callFake(() => {
            status$.next({
                ...idle(),
                running: true,
                walletId: 7,
                address: 'own-address',
            });
            return true;
        });
        modal = jasmine.createSpyObj<ModalService>('ModalService', ['prepareModal']);
        const variables = jasmine.createSpyObj<VariablesService>('VariablesService', [], {
            default_fee: '0.01',
            default_fee_big: new BigNumber('10000000000'),
            appPass: 'secret',
        });
        const changeDetector = jasmine.createSpyObj<ChangeDetectorRef>('ChangeDetectorRef', ['markForCheck']);
        wallet = { wallet_id: 7, address: 'own-address', is_watch_only: false, is_auditable: false } as Wallet;
        component = new SweepBelowComponent(sweepService, variables, modal, changeDetector);
        component.wallet = wallet;
        component.ngOnInit();
    });

    afterEach(() => component.ngOnDestroy());

    it('prefills the threshold with the full unlocked PDC balance', () => {
        wallet.getBalanceByTicker = jasmine.createSpy('getBalanceByTicker').and.returnValue({
            unlocked: new BigNumber('2500000000000'),
        });
        component.ngOnInit();
        expect(component.sweepThreshold.value).toBe('2.5');
        expect(wallet.getBalanceByTicker).toHaveBeenCalledWith('PDC');
    });

    it('requires a valid threshold and password then queues the background job', () => {
        for (const value of ['0', '-1', '1.0000000000001', '18446744.073709551616']) {
            component.sweepThreshold.setValue(value);
            expect(component.sweepThresholdValid).withContext(value).toBeFalse();
        }
        component.sweepThreshold.setValue('2.5');
        component.startAutoConsolidate();
        expect(sweepService.start).not.toHaveBeenCalled();
        component.sweepPassword.setValue('secret');
        const queued: void[] = [];
        component.queued.subscribe(() => queued.push(undefined));
        component.startAutoConsolidate();
        expect(sweepService.start).toHaveBeenCalledTimes(1);
        const params = sweepService.start.calls.mostRecent().args[0];
        expect(params.walletId).toBe(7);
        expect(params.address).toBe('own-address');
        expect(params.amount.toFixed()).toBe('2500000000000');
        expect(params.fee.toFixed()).toBe('10000000000');
        expect(queued.length).toBe(1);
        expect(modal.prepareModal).toHaveBeenCalledWith('info', 'SWEEP_BELOW.QUEUED_INFO');
    });

    it('mirrors queue progress from the service and emits finished', () => {
        const finished: any[] = [];
        component.finished.subscribe((event) => finished.push(event));
        component.sweepThreshold.setValue('2.5');
        component.sweepPassword.setValue('secret');
        component.startAutoConsolidate();
        status$.next({
            running: true,
            walletId: 7,
            address: 'own-address',
            transactions: 1,
            remaining: 7,
            outsTotal: 12,
            lastTxHash: 'hash1',
            error: '',
            plannedBatches: 8,
            cancelled: false,
        });
        expect(component.autoRunning).toBeTrue();
        expect(component.sweepRemaining).toBe(7);
        expect(component.sweepResult.tx_hash).toBe('hash1');
        status$.next({
            running: false,
            walletId: 7,
            address: 'own-address',
            transactions: 2,
            remaining: 0,
            outsTotal: 12,
            lastTxHash: 'hash2',
            error: '',
            plannedBatches: 8,
            cancelled: false,
        });
        finished$.next({ success: true, walletId: 7, transactions: 2 });
        expect(finished).toEqual([{ success: true, transactions: 2 }]);
        expect(modal.prepareModal).toHaveBeenCalledWith('success', 'SWEEP_BELOW.DONE_INFO');
    });

    it('does not send for watch-only wallets', () => {
        component.wallet = { ...wallet, is_watch_only: true } as Wallet;
        component.ngOnInit();
        component.sweepThreshold.setValue('1');
        component.sweepPassword.setValue('secret');
        component.startAutoConsolidate();
        expect(sweepService.start).not.toHaveBeenCalled();
    });

    it('cancelAuto delegates to the service', () => {
        status$.next({ ...idle(), running: true, walletId: 7 });
        component.cancelAuto();
        expect(sweepService.cancel).toHaveBeenCalled();
    });

    it('waits for unlock before finishing when consolidating after a failed payment', fakeAsync(() => {
        component.afterFailedPayment = true;
        const finished: any[] = [];
        component.finished.subscribe((event) => finished.push(event));
        component.sweepThreshold.setValue('2.5');
        component.sweepPassword.setValue('secret');
        component.startAutoConsolidate();
        finished$.next({ success: true, walletId: 7, transactions: 3 });
        expect(component.waitingUnlockForRetry).toBeTrue();
        expect(finished.length).toBe(0);
        tick(SWEEP_UNLOCK_WAIT_MS);
        expect(finished).toEqual([{ success: true, transactions: 3 }]);
        expect(component.waitingUnlockForRetry).toBeFalse();
    }));
});

describe('SweepBelowDialogComponent', () => {
    it('keeps Close enabled and closes when the queue is accepted', () => {
        const dialogRef = { disableClose: true, close: jasmine.createSpy('close') } as unknown as MatDialogRef<SweepBelowDialogComponent>;
        const dialog = new SweepBelowDialogComponent({} as Wallet, dialogRef);
        expect(dialogRef.disableClose).toBeFalse();
        dialog.onPending(true);
        expect(dialogRef.disableClose).toBeFalse();
        dialog.onQueued();
        expect(dialogRef.close).toHaveBeenCalled();
    });

    it('starts the queue from the primary button', async () => {
        const wallet = { wallet_id: 7, address: 'own-address', is_watch_only: false, is_auditable: false } as Wallet;
        const status$ = new BehaviorSubject<SweepJobStatus>({
            running: false,
            walletId: null,
            address: '',
            transactions: 0,
            remaining: 0,
            outsTotal: 0,
            lastTxHash: '',
            error: '',
            plannedBatches: 0,
            cancelled: false,
        });
        const finished$ = new Subject<SweepJobFinished>();
        const sweepService = jasmine.createSpyObj<SweepConsolidateService>('SweepConsolidateService', ['start', 'cancel'], {
            status$,
            finished$,
        });
        Object.defineProperty(sweepService, 'isRunning', { get: () => false });
        sweepService.start.and.returnValue(true);
        const dialogRef = { disableClose: false, close: jasmine.createSpy('close') };
        await TestBed.configureTestingModule({
            imports: [SweepBelowDialogComponent, TranslateModule.forRoot()],
            providers: [
                { provide: MAT_DIALOG_DATA, useValue: wallet },
                { provide: MatDialogRef, useValue: dialogRef },
                { provide: SweepConsolidateService, useValue: sweepService },
                { provide: ModalService, useValue: jasmine.createSpyObj<ModalService>('ModalService', ['prepareModal']) },
                { provide: VariablesService, useValue: { default_fee: '0.01', default_fee_big: new BigNumber('10000000000'), appPass: '' } },
            ],
        }).compileComponents();
        const fixture = TestBed.createComponent(SweepBelowDialogComponent);
        fixture.detectChanges();
        const input: HTMLInputElement = fixture.nativeElement.querySelector('#sweep-threshold');
        input.value = '2.5';
        input.dispatchEvent(new Event('input'));
        fixture.detectChanges();
        const submit: HTMLButtonElement = fixture.nativeElement.querySelector('pdc-sweep-below button');
        expect(submit.disabled).toBeFalse();
        submit.click();
        fixture.detectChanges();
        expect(sweepService.start).toHaveBeenCalledTimes(1);
        expect(dialogRef.close).toHaveBeenCalled();
        fixture.destroy();
    });
});
