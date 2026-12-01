import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnDestroy, OnInit, Output } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { Wallet } from '@api/models/wallet.model';
import { BackendService } from '@api/services/backend.service';
import { TranslateModule } from '@ngx-translate/core';
import { MIXIN, PRACTICAL_MAX_INPUTS } from '@parts/data/constants';
import { PDC_ASSET_INFO } from '@parts/data/pdc-assets-info';
import { VariablesService } from '@parts/services/variables.service';
import { intToMoney } from '@parts/functions/int-to-money';
import BigNumber from 'bignumber.js';
import { EMPTY, Subject, defer, timer } from 'rxjs';
import { expand, finalize, switchMap, takeUntil } from 'rxjs/operators';

interface SweepResponse {
    result?: { tx_hash: string; outs_swept: number; outs_total: number };
    error?: { message: string };
}

export interface SweepFinishedEvent {
    success: boolean;
    transactions: number;
    cancelled?: boolean;
}

/** Wait for newly created consolidation outs to unlock before the next spend. */
const UNLOCK_WAIT_MS = 90_000;
const MAX_AUTO_SWEEP_TX = 40;

@Component({
    selector: 'pdc-sweep-below',
    standalone: true,
    imports: [CommonModule, ReactiveFormsModule, TranslateModule],
    templateUrl: './sweep-below.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SweepBelowComponent implements OnInit, OnDestroy {
    @Input() wallet: Wallet;
    @Input() afterFailedPayment = false;
    /** When true (with afterFailedPayment), run consolidation batches until done. */
    @Input() autoStart = false;
    @Output() pendingChange = new EventEmitter<boolean>();
    @Output() finished = new EventEmitter<SweepFinishedEvent>();

    readonly sweepThreshold = new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, Validators.pattern(/^\d+(?:\.\d{1,12})?$/)],
    });
    readonly sweepPassword = new FormControl('', { nonNullable: true });

    sweepPending = false;
    sweepError = '';
    sweepResult: SweepResponse['result'];
    sweepRemaining = 0;
    sweepTransactions = 0;
    sweepAddress = '';
    sweepFee = '';
    autoStatus = '';
    autoRunning = false;
    private sweepFeeAtomic: BigNumber;
    private sweepWalletId: number;
    private sweepMixin: number;
    private sweepWatchOnly = false;
    private userCancelled = false;
    private destroy$ = new Subject<void>();
    private cancelAuto$ = new Subject<void>();

    constructor(
        private backendService: BackendService,
        public variablesService: VariablesService,
        private changeDetector: ChangeDetectorRef
    ) {}

    ngOnInit(): void {
        this.sweepWalletId = this.wallet.wallet_id;
        this.sweepAddress = this.wallet.address;
        this.sweepWatchOnly = this.wallet.is_watch_only;
        this.sweepMixin = this.wallet.is_auditable ? 0 : MIXIN;
        this.sweepFee = this.variablesService.default_fee;
        this.sweepFeeAtomic = new BigNumber(this.variablesService.default_fee_big);

        if (this.afterFailedPayment && this.autoStart && !this.sweepWatchOnly) {
            this.prepareAutoThreshold();
            if (this.variablesService.appPass) {
                this.sweepPassword.setValue(this.variablesService.appPass);
            }
            setTimeout(() => this.startAutoConsolidate(), 0);
        }
    }

    ngOnDestroy(): void {
        this.cancelAuto$.next();
        this.cancelAuto$.complete();
        this.destroy$.next();
        this.destroy$.complete();
    }

    get sweepThresholdValid(): boolean {
        if (this.sweepThreshold.invalid) {
            return false;
        }
        const amount = new BigNumber(this.sweepThreshold.value).shiftedBy(PDC_ASSET_INFO.decimal_point);
        return amount.isInteger() && amount.gt(0) && amount.lte('18446744073709551615');
    }

    get sweepPasswordValid(): boolean {
        return !this.variablesService.appPass || this.sweepPassword.value === this.variablesService.appPass;
    }

    get canManualSweep(): boolean {
        return !this.autoRunning && (!this.sweepResult || this.sweepRemaining > 0);
    }

    cancelAuto(): void {
        if (!this.autoRunning) {
            return;
        }
        this.userCancelled = true;
        this.cancelAuto$.next();
        this.autoRunning = false;
        this.autoStatus = '';
        this.setPending(false);
        this.finished.emit({ success: false, transactions: this.sweepTransactions, cancelled: true });
        this.changeDetector.markForCheck();
    }

    startAutoConsolidate(): void {
        if (this.sweepWatchOnly || !this.sweepThresholdValid || !this.sweepPasswordValid || this.autoRunning || !this.sweepAddress) {
            return;
        }
        this.userCancelled = false;
        this.autoRunning = true;
        this.sweepError = '';
        this.autoStatus = 'SWEEP_BELOW.AUTO_RUNNING';
        this.setPending(true);
        this.changeDetector.markForCheck();

        defer(() => this.runOneSweep$())
            .pipe(
                expand((response) => {
                    if (response?.result?.tx_hash && response.result.outs_swept > 0) {
                        this.sweepResult = response.result;
                        this.sweepTransactions++;
                        this.sweepRemaining = Math.max(0, response.result.outs_total - response.result.outs_swept);
                        this.changeDetector.markForCheck();
                        if (this.sweepRemaining <= 0 || this.sweepTransactions >= MAX_AUTO_SWEEP_TX) {
                            return EMPTY;
                        }
                        this.autoStatus = 'SWEEP_BELOW.AUTO_WAITING_UNLOCK';
                        this.changeDetector.markForCheck();
                        return timer(UNLOCK_WAIT_MS).pipe(
                            switchMap(() => {
                                this.autoStatus = 'SWEEP_BELOW.AUTO_RUNNING';
                                this.changeDetector.markForCheck();
                                return this.runOneSweep$();
                            })
                        );
                    }
                    this.sweepError = response?.error?.message || 'SWEEP_BELOW.ERROR';
                    return EMPTY;
                }),
                takeUntil(this.cancelAuto$),
                takeUntil(this.destroy$),
                finalize(() => {
                    const wasRunning = this.autoRunning;
                    this.autoRunning = false;
                    this.autoStatus = '';
                    this.setPending(false);
                    if (wasRunning && !this.userCancelled) {
                        const success = this.sweepRemaining <= 0 && this.sweepTransactions > 0 && !this.sweepError;
                        this.finished.emit({ success, transactions: this.sweepTransactions });
                    }
                    this.changeDetector.markForCheck();
                })
            )
            .subscribe({
                error: (error: Error) => {
                    this.sweepError = error.message || 'SWEEP_BELOW.ERROR';
                    this.changeDetector.markForCheck();
                },
            });
    }

    sweepBelow(): void {
        if (this.sweepWatchOnly || !this.sweepThresholdValid || !this.sweepPasswordValid || this.sweepPending || !this.sweepAddress) {
            return;
        }
        if (this.sweepResult && this.sweepRemaining <= 0) {
            return;
        }
        this.sweepResult = undefined;
        this.setPending(true);
        this.sweepError = '';
        this.runOneSweep$()
            .pipe(takeUntil(this.destroy$))
            .subscribe({
                next: (response) => {
                    this.setPending(false);
                    if (response?.result?.tx_hash && response.result.outs_swept > 0) {
                        this.sweepResult = response.result;
                        this.sweepTransactions++;
                        this.sweepRemaining = Math.max(0, response.result.outs_total - response.result.outs_swept);
                        if (this.sweepRemaining <= 0) {
                            this.finished.emit({ success: true, transactions: this.sweepTransactions });
                        }
                    } else {
                        this.sweepError = response?.error?.message || 'SWEEP_BELOW.ERROR';
                    }
                    this.changeDetector.markForCheck();
                },
                error: (error: Error) => {
                    this.setPending(false);
                    this.sweepError = error.message || 'SWEEP_BELOW.ERROR';
                    this.changeDetector.markForCheck();
                },
            });
    }

    private prepareAutoThreshold(): void {
        const unlocked = this.wallet.getBalanceByTicker('PDC')?.unlocked;
        const threshold = unlocked != null ? intToMoney(unlocked, PDC_ASSET_INFO.decimal_point) : '1000000';
        this.sweepThreshold.setValue(threshold);
    }

    private runOneSweep$() {
        const amount = new BigNumber(this.sweepThreshold.value).shiftedBy(PDC_ASSET_INFO.decimal_point);
        return this.backendService.callWalletRpcAsync<SweepResponse>(this.sweepWalletId, {
            id: 0,
            jsonrpc: '2.0',
            method: 'sweep_below',
            params: {
                address: this.sweepAddress,
                amount,
                fee: this.sweepFeeAtomic,
                mixin: this.sweepMixin,
                max_inputs: PRACTICAL_MAX_INPUTS,
                payment_id_hex: '',
            },
        });
    }

    private setPending(pending: boolean): void {
        this.sweepPending = pending;
        this.pendingChange.emit(pending);
    }
}
