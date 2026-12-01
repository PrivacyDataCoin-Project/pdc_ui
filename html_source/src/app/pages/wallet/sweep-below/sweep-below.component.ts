import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnDestroy, OnInit, Output } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { Wallet } from '@api/models/wallet.model';
import { BackendService } from '@api/services/backend.service';
import { TranslateModule } from '@ngx-translate/core';
import { MIXIN, PRACTICAL_MAX_INPUTS } from '@parts/data/constants';
import { PDC_ASSET_INFO } from '@parts/data/pdc-assets-info';
import { VariablesService } from '@parts/services/variables.service';
import BigNumber from 'bignumber.js';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';

interface SweepResponse {
    result?: { tx_hash: string; outs_swept: number; outs_total: number };
    error?: { message: string };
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
    @Output() pendingChange = new EventEmitter<boolean>();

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
    private sweepFeeAtomic: BigNumber;
    private sweepWalletId: number;
    private sweepMixin: number;
    private sweepWatchOnly = false;
    private destroy$ = new Subject<void>();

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

    sweepBelow(): void {
        if (this.sweepWatchOnly || !this.sweepThresholdValid || !this.sweepPasswordValid || this.sweepPending || !this.sweepAddress) {
            return;
        }
        // a finished batch may only be followed by another one when eligible outputs are left
        if (this.sweepResult && this.sweepRemaining <= 0) {
            return;
        }
        this.sweepResult = undefined;
        const amount = new BigNumber(this.sweepThreshold.value).shiftedBy(PDC_ASSET_INFO.decimal_point);
        this.setPending(true);
        this.sweepError = '';
        this.backendService
            .callWalletRpcAsync<SweepResponse>(this.sweepWalletId, {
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
            })
            .pipe(takeUntil(this.destroy$))
            .subscribe({
                next: (response) => {
                    this.setPending(false);
                    if (response?.result?.tx_hash && response.result.outs_swept > 0) {
                        this.sweepResult = response.result;
                        this.sweepTransactions++;
                        this.sweepRemaining = Math.max(0, response.result.outs_total - response.result.outs_swept);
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

    private setPending(pending: boolean): void {
        this.sweepPending = pending;
        this.pendingChange.emit(pending);
    }
}
