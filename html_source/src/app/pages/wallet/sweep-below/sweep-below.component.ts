import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnDestroy, OnInit, Output } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { Wallet } from '@api/models/wallet.model';
import { TranslateModule } from '@ngx-translate/core';
import { MIXIN } from '@parts/data/constants';
import { PDC_ASSET_INFO } from '@parts/data/pdc-assets-info';
import { VariablesService } from '@parts/services/variables.service';
import { intToMoney } from '@parts/functions/int-to-money';
import {
    planSweepBatches,
    SweepConsolidateService,
    SweepJobFinished,
    SweepJobStatus,
} from '@parts/services/sweep-consolidate.service';
import { ModalService } from '@parts/services/modal.service';
import BigNumber from 'bignumber.js';
import { Subject, timer } from 'rxjs';
import { filter, take, takeUntil } from 'rxjs/operators';

export interface SweepFinishedEvent {
    success: boolean;
    transactions: number;
    cancelled?: boolean;
}

/** Wait once after the full queue before retrying a failed send (new outs must unlock). */
export const SWEEP_UNLOCK_WAIT_MS = 90_000;

/** @deprecated use planSweepBatches — kept for existing imports in specs. */
export function maxAutoSweepTx(outsTotal: number): number {
    return planSweepBatches(outsTotal, 80);
}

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
    /** Emitted right after the background queue is accepted — dialog may close. */
    @Output() queued = new EventEmitter<void>();

    readonly sweepThreshold = new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, Validators.pattern(/^\d+(?:\.\d{1,12})?$/)],
    });
    readonly sweepPassword = new FormControl('', { nonNullable: true });

    sweepPending = false;
    sweepError = '';
    sweepResult: { tx_hash: string; outs_swept: number; outs_total: number };
    sweepRemaining = 0;
    sweepTransactions = 0;
    sweepAddress = '';
    sweepFee = '';
    autoStatus = '';
    autoRunning = false;
    plannedBatches = 0;
    waitingUnlockForRetry = false;
    private sweepFeeAtomic: BigNumber;
    private sweepWalletId: number;
    private sweepMixin: number;
    private sweepWatchOnly = false;
    private destroy$ = new Subject<void>();

    constructor(
        private sweepService: SweepConsolidateService,
        public variablesService: VariablesService,
        private modalService: ModalService,
        private changeDetector: ChangeDetectorRef
    ) {}

    ngOnInit(): void {
        this.sweepWalletId = this.wallet.wallet_id;
        this.sweepAddress = this.wallet.address;
        this.sweepWatchOnly = this.wallet.is_watch_only;
        this.sweepMixin = this.wallet.is_auditable ? 0 : MIXIN;
        this.sweepFee = this.variablesService.default_fee;
        this.sweepFeeAtomic = new BigNumber(this.variablesService.default_fee_big);

        this.sweepService.status$.pipe(takeUntil(this.destroy$)).subscribe((status) => this.applyStatus(status));

        this.sweepService.finished$
            .pipe(
                filter((event) => event.walletId === this.sweepWalletId),
                takeUntil(this.destroy$)
            )
            .subscribe((event) => this.onJobFinished(event));

        // Default: sweep every spendable native out below the full unlocked balance.
        if (!this.sweepWatchOnly) {
            this.prepareAutoThreshold();
        }

        if (this.afterFailedPayment && this.autoStart && !this.sweepWatchOnly) {
            if (this.variablesService.appPass) {
                this.sweepPassword.setValue(this.variablesService.appPass);
            }
            setTimeout(() => this.startAutoConsolidate(), 0);
        }
    }

    ngOnDestroy(): void {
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
        return !this.autoRunning && !this.waitingUnlockForRetry && (!this.sweepResult || this.sweepRemaining > 0);
    }

    cancelAuto(): void {
        if (!this.autoRunning && !this.sweepService.isRunning) {
            return;
        }
        this.sweepService.cancel();
        this.changeDetector.markForCheck();
    }

    startAutoConsolidate(): void {
        if (this.sweepWatchOnly || !this.sweepThresholdValid || !this.sweepPasswordValid || !this.sweepAddress) {
            return;
        }
        if (this.sweepService.isRunning) {
            this.sweepError = 'SWEEP_BELOW.ALREADY_RUNNING';
            this.changeDetector.markForCheck();
            return;
        }

        const amount = new BigNumber(this.sweepThreshold.value).shiftedBy(PDC_ASSET_INFO.decimal_point);
        const started = this.sweepService.start({
            walletId: this.sweepWalletId,
            address: this.sweepAddress,
            amount,
            fee: this.sweepFeeAtomic,
            mixin: this.sweepMixin,
        });
        if (!started) {
            this.sweepError = 'SWEEP_BELOW.ALREADY_RUNNING';
            this.changeDetector.markForCheck();
            return;
        }

        this.sweepError = '';
        this.queued.emit();
        if (!this.afterFailedPayment) {
            this.modalService.prepareModal('info', 'SWEEP_BELOW.QUEUED_INFO');
        }
        this.changeDetector.markForCheck();
    }

    private applyStatus(status: SweepJobStatus): void {
        if (status.walletId != null && status.walletId !== this.sweepWalletId && status.running) {
            return;
        }
        const forThisWallet = status.walletId === this.sweepWalletId || (status.walletId == null && !status.running);
        if (!forThisWallet && status.running) {
            return;
        }

        this.autoRunning = status.running && status.walletId === this.sweepWalletId;
        this.sweepTransactions = status.walletId === this.sweepWalletId ? status.transactions : this.sweepTransactions;
        this.sweepRemaining = status.walletId === this.sweepWalletId ? status.remaining : this.sweepRemaining;
        this.plannedBatches = status.walletId === this.sweepWalletId ? status.plannedBatches : this.plannedBatches;
        if (status.walletId === this.sweepWalletId && status.lastTxHash) {
            this.sweepResult = {
                tx_hash: status.lastTxHash,
                outs_swept: Math.max(0, status.outsTotal - status.remaining),
                outs_total: status.outsTotal,
            };
        }
        if (status.walletId === this.sweepWalletId && status.error) {
            this.sweepError = status.error;
        }
        if (this.autoRunning) {
            this.autoStatus = 'SWEEP_BELOW.AUTO_RUNNING';
            this.setPending(true);
        } else if (!this.waitingUnlockForRetry) {
            this.autoStatus = '';
            this.setPending(false);
        }
        this.changeDetector.markForCheck();
    }

    private onJobFinished(event: SweepJobFinished): void {
        if (event.cancelled) {
            this.waitingUnlockForRetry = false;
            this.setPending(false);
            this.finished.emit({ success: false, transactions: event.transactions, cancelled: true });
            this.changeDetector.markForCheck();
            return;
        }

        if (!event.success) {
            this.waitingUnlockForRetry = false;
            this.setPending(false);
            this.finished.emit({ success: false, transactions: event.transactions });
            this.changeDetector.markForCheck();
            return;
        }

        if (this.afterFailedPayment) {
            // Consolidated outs must unlock before the original payment can spend them.
            this.waitingUnlockForRetry = true;
            this.autoStatus = 'SWEEP_BELOW.AUTO_WAITING_UNLOCK';
            this.setPending(true);
            this.changeDetector.markForCheck();
            timer(SWEEP_UNLOCK_WAIT_MS)
                .pipe(take(1), takeUntil(this.destroy$))
                .subscribe(() => {
                    this.waitingUnlockForRetry = false;
                    this.autoStatus = '';
                    this.setPending(false);
                    this.finished.emit({ success: true, transactions: event.transactions });
                    this.changeDetector.markForCheck();
                });
            return;
        }

        this.setPending(false);
        this.modalService.prepareModal('success', 'SWEEP_BELOW.DONE_INFO');
        this.finished.emit({ success: true, transactions: event.transactions });
        this.changeDetector.markForCheck();
    }

    private prepareAutoThreshold(): void {
        const unlocked = this.wallet.getBalanceByTicker?.('PDC')?.unlocked;
        const threshold = unlocked != null ? intToMoney(unlocked, PDC_ASSET_INFO.decimal_point) : '1000000';
        this.sweepThreshold.setValue(threshold);
    }

    private setPending(pending: boolean): void {
        this.sweepPending = pending;
        this.pendingChange.emit(pending);
    }
}
