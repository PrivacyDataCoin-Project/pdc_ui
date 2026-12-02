import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { Wallet } from '@api/models/wallet.model';
import { BackendService } from '@api/services/backend.service';
import { VariablesService } from '@parts/services/variables.service';
import { TranslateModule } from '@ngx-translate/core';
import BigNumber from 'bignumber.js';
import { Subject } from 'rxjs';
import { SweepBelowComponent } from './sweep-below.component';
import { SweepBelowDialogComponent } from './sweep-below-dialog.component';

describe('SweepBelowComponent', () => {
    let component: SweepBelowComponent;
    let backend: jasmine.SpyObj<BackendService>;
    let response: Subject<any>;
    let wallet: Wallet;

    beforeEach(() => {
        response = new Subject();
        backend = jasmine.createSpyObj<BackendService>('BackendService', ['callWalletRpcAsync']);
        backend.callWalletRpcAsync.and.returnValue(response);
        const variables = jasmine.createSpyObj<VariablesService>('VariablesService', [], {
            default_fee: '0.01',
            default_fee_big: new BigNumber('10000000000'),
            appPass: 'secret',
        });
        const changeDetector = jasmine.createSpyObj<ChangeDetectorRef>('ChangeDetectorRef', ['markForCheck']);
        wallet = { wallet_id: 7, address: 'own-address', is_watch_only: false, is_auditable: false } as Wallet;
        component = new SweepBelowComponent(backend, variables, changeDetector);
        component.wallet = wallet;
        component.ngOnInit();
    });

    afterEach(() => component.ngOnDestroy());

    it('requires a valid threshold and password and sends to the originally selected wallet', () => {
        for (const value of ['0', '-1', '1.0000000000001', '18446744.073709551616']) {
            component.sweepThreshold.setValue(value);
            expect(component.sweepThresholdValid).withContext(value).toBeFalse();
        }
        component.sweepThreshold.setValue('2.5');
        component.sweepBelow();
        expect(backend.callWalletRpcAsync).not.toHaveBeenCalled();
        component.sweepPassword.setValue('secret');
        wallet.wallet_id = 8;
        wallet.address = 'another-address';
        const pending: boolean[] = [];
        component.pendingChange.subscribe((value) => pending.push(value));
        component.sweepBelow();
        const [walletId, request] = backend.callWalletRpcAsync.calls.mostRecent().args;
        expect(walletId).toBe(7);
        expect(request.method).toBe('sweep_below');
        expect(request.params.address).toBe('own-address');
        expect(request.params.amount.toFixed()).toBe('2500000000000');
        expect(request.params.fee.toFixed()).toBe('10000000000');
        expect(request.params.max_inputs).toBe(80);
        component.sweepBelow();
        expect(backend.callWalletRpcAsync).toHaveBeenCalledTimes(1);
        response.next({ result: { tx_hash: 'hash', outs_swept: 5, outs_total: 12 } });
        expect(component.sweepResult.tx_hash).toBe('hash');
        expect(pending).toEqual([true, false]);
    });

    it('allows continuing only while eligible outputs remain', () => {
        const second = new Subject<any>();
        backend.callWalletRpcAsync.and.returnValues(response, second);
        component.sweepThreshold.setValue('2.5');
        component.sweepPassword.setValue('secret');
        component.sweepBelow();
        response.next({ result: { tx_hash: 'hash1', outs_swept: 5, outs_total: 12 } });
        expect(component.sweepRemaining).toBe(7);
        component.sweepBelow();
        expect(backend.callWalletRpcAsync).toHaveBeenCalledTimes(2);
        expect(component.sweepResult).toBeUndefined();
        second.next({ result: { tx_hash: 'hash2', outs_swept: 7, outs_total: 7 } });
        expect(component.sweepRemaining).toBe(0);
        expect(component.sweepTransactions).toBe(2);
        component.sweepBelow();
        expect(backend.callWalletRpcAsync).toHaveBeenCalledTimes(2);
    });

    it('does not send for watch-only wallets and shows RPC failures', () => {
        component.wallet = { ...wallet, is_watch_only: true } as Wallet;
        component.ngOnInit();
        component.sweepThreshold.setValue('1');
        component.sweepPassword.setValue('secret');
        component.sweepBelow();
        expect(backend.callWalletRpcAsync).not.toHaveBeenCalled();
        component.wallet = wallet;
        component.ngOnInit();
        component.sweepBelow();
        response.next({ error: { message: 'not enough funds' } });
        expect(component.sweepError).toBe('not enough funds');
        expect(component.sweepResult).toBeUndefined();
        expect(component.sweepPending).toBeFalse();
    });

    it('auto-consolidates until remaining outs are gone and emits finished', () => {
        const finished: any[] = [];
        component.finished.subscribe((event) => finished.push(event));
        component.sweepThreshold.setValue('2.5');
        component.sweepPassword.setValue('secret');
        component.startAutoConsolidate();
        expect(component.autoRunning).toBeTrue();
        expect(component.autoStatus).toBe('SWEEP_BELOW.AUTO_RUNNING');
        response.next({ result: { tx_hash: 'hash', outs_swept: 5, outs_total: 5 } });
        response.complete();
        expect(component.sweepRemaining).toBe(0);
        expect(component.autoRunning).toBeFalse();
        expect(finished).toEqual([{ success: true, transactions: 1 }]);
    });

    it('cancelAuto stops the loop and emits cancelled', () => {
        const finished: any[] = [];
        component.finished.subscribe((event) => finished.push(event));
        component.sweepThreshold.setValue('2.5');
        component.sweepPassword.setValue('secret');
        component.startAutoConsolidate();
        component.cancelAuto();
        expect(component.autoRunning).toBeFalse();
        expect(finished).toEqual([{ success: false, transactions: 0, cancelled: true }]);
    });
});

describe('SweepBelowDialogComponent', () => {
    it('prevents dismissing the dialog while a sweep is pending', () => {
        const dialogRef = { disableClose: false } as MatDialogRef<SweepBelowDialogComponent>;
        const dialog = new SweepBelowDialogComponent({} as Wallet, dialogRef);
        dialog.setPending(true);
        expect(dialog.pending).toBeTrue();
        expect(dialogRef.disableClose).toBeTrue();
        dialog.setPending(false);
        expect(dialogRef.disableClose).toBeFalse();
    });

    it('renders the manual form and keeps it open while the transaction is pending', async () => {
        const wallet = { wallet_id: 7, address: 'own-address', is_watch_only: false, is_auditable: false } as Wallet;
        const response = new Subject<any>();
        const backend = jasmine.createSpyObj<BackendService>('BackendService', ['callWalletRpcAsync']);
        backend.callWalletRpcAsync.and.returnValue(response);
        const dialogRef = { disableClose: false };
        await TestBed.configureTestingModule({
            imports: [SweepBelowDialogComponent, TranslateModule.forRoot()],
            providers: [
                { provide: MAT_DIALOG_DATA, useValue: wallet },
                { provide: MatDialogRef, useValue: dialogRef },
                { provide: BackendService, useValue: backend },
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
        expect(backend.callWalletRpcAsync).toHaveBeenCalledTimes(1);
        expect(dialogRef.disableClose).toBeTrue();
        expect(fixture.nativeElement.querySelector('mat-dialog-actions button').disabled).toBeTrue();
        response.next({ result: { tx_hash: 'hash', outs_swept: 2, outs_total: 3 } });
        fixture.detectChanges();
        expect(dialogRef.disableClose).toBeFalse();
        expect(fixture.nativeElement.textContent).toContain('hash');
        fixture.destroy();
    });
});
