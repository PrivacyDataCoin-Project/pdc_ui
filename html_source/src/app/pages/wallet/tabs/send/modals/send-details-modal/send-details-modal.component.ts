import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EventEmitter,
    HostBinding,
    Input,
    OnDestroy,
    OnInit,
    Output,
    Renderer2,
    ViewChild,
} from '@angular/core';
import {
    AsyncCommandResults,
    BackendService,
    CurrentActionState,
    ResponseAsyncTransfer,
    StatusCurrentActionState,
} from '@api/services/backend.service';
import { BehaviorSubject, Subject } from 'rxjs';
import { VariablesService } from '@parts/services/variables.service';
import { filter, takeUntil } from 'rxjs/operators';
import { BLOCK_EXPLORER_TN_TX_URL_PREFIX, BLOCK_EXPLORER_TX_URL_PREFIX, MIXIN } from '@parts/data/constants';
import { PDC_ASSET_INFO } from '@parts/data/pdc-assets-info';
import { extractErrorCode } from '@parts/utils/extract-error-code';
import { FormControl, Validators } from '@angular/forms';
import { BigNumber } from 'bignumber.js';
import { Wallet } from '@api/models/wallet.model';

interface SweepResponse {
    result?: { tx_hash: string; outs_swept: number; outs_total: number };
    error?: { message: string };
}

const successfulStatuses: string[] = [
    StatusCurrentActionState.STATE_SENDING,
    StatusCurrentActionState.STATE_SENT_SUCCESS,
    StatusCurrentActionState.STATE_INITIALIZING,
    StatusCurrentActionState.STATE_DOWNLOADING_CONSENSUS,
    StatusCurrentActionState.STATE_MAKING_TUNNEL_A,
    StatusCurrentActionState.STATE_MAKING_TUNNEL_B,
    StatusCurrentActionState.STATE_CREATING_STREAM,
    StatusCurrentActionState.STATE_SUCCESS,
];

const failedStatuses: string[] = [StatusCurrentActionState.STATE_SEND_FAILED, StatusCurrentActionState.STATE_FAILED];

@Component({
    selector: 'app-send-details-modal',
    templateUrl: './send-details-modal.component.html',
    styleUrls: ['./send-details-modal.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SendDetailsModalComponent implements OnInit, OnDestroy {
    @HostBinding('class.modal-overlay') modalOverlay = true;

    @Input() job_id: number;

    @Input() wallet: Wallet;

    @Output() event_close = new EventEmitter<boolean>();

    @ViewChild('elDetailsList', { static: true }) elDetailsList: ElementRef;

    responseData$ = new BehaviorSubject<ResponseAsyncTransfer>(null);

    stateDetails$ = new BehaviorSubject<boolean>(false);

    currentActionState$ = new BehaviorSubject<CurrentActionState>(null);

    currentActionStates$ = new BehaviorSubject<CurrentActionState[]>([]);

    success = false;

    readonly sweepThreshold = new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, Validators.pattern(/^\d+(?:\.\d{1,12})?$/)],
    });

    readonly sweepPassword = new FormControl('', { nonNullable: true });

    sweepOpen = false;
    sweepPending = false;
    sweepError = '';
    sweepResult: SweepResponse['result'];
    sweepAddress = '';
    sweepFee = '';
    private sweepFeeAtomic: BigNumber;
    private sweepWalletId: number;
    private sweepMixin: number;
    private sweepWatchOnly = false;

    private destroy$: Subject<void> = new Subject<void>();

    constructor(
        private backendService: BackendService,
        public variablesService: VariablesService,
        private renderer: Renderer2,
        private changeDetector: ChangeDetectorRef
    ) {}

    get currentActionState(): CurrentActionState {
        return this.currentActionState$.value;
    }

    get currentActionStates(): CurrentActionState[] {
        return this.currentActionStates$.value;
    }

    get isSentSuccess(): boolean {
        return this.currentActionState && this.currentActionState.status === StatusCurrentActionState.STATE_SENT_SUCCESS;
    }

    get isSentFailed(): boolean {
        return this.currentActionState && this.currentActionState.status === StatusCurrentActionState.STATE_SEND_FAILED;
    }

    get isDetailsNotEmpty(): boolean {
        return !!(this.responseData$.value || this.currentActionStates$.value.length > 0);
    }

    get canSweep(): boolean {
        return !this.sweepWatchOnly && extractErrorCode(this.responseData$.value?.error_code) === 'TX_IS_TOO_BIG';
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

    ngOnInit(): void {
        this.renderer.addClass(document.body, 'no-scroll');
        const { appUseTor } = this.variablesService.settings;
        const wallet = this.wallet;
        const wallet_id = wallet.wallet_id;
        this.sweepWalletId = wallet.wallet_id;
        this.sweepAddress = wallet.address;
        this.sweepWatchOnly = wallet.is_watch_only;
        this.sweepMixin = wallet.is_auditable ? 0 : MIXIN;
        this.sweepFee = this.variablesService.default_fee;
        this.sweepFeeAtomic = new BigNumber(this.variablesService.default_fee_big);

        if (appUseTor) {
            this.backendService.handleCurrentActionState$.pipe(filter(Boolean), takeUntil(this.destroy$)).subscribe({
                next: (currentActionState: CurrentActionState) => {
                    this.currentActionState$.next(currentActionState);
                    this.currentActionStates$.next([...this.currentActionStates, currentActionState]);
                },
            });
        } else {
            const actionState: CurrentActionState = {
                status: StatusCurrentActionState.STATE_INITIALIZING,
                wallet_id,
            };
            this.currentActionState$.next(actionState);
            this.currentActionStates$.next([...this.currentActionStates, actionState]);
        }

        this.backendService.dispatchAsyncCallResult$
            .pipe(
                filter(Boolean),
                filter(({ job_id, response }: AsyncCommandResults<ResponseAsyncTransfer>) => this.job_id === job_id && !!response),
                takeUntil(this.destroy$)
            )
            .subscribe({
                next: ({ response }: AsyncCommandResults<ResponseAsyncTransfer>) => {
                    const { response_data } = response;
                    const success = response_data?.success ?? false;
                    this.success = success;

                    const actionState: CurrentActionState = {
                        status: success ? StatusCurrentActionState.STATE_SENT_SUCCESS : StatusCurrentActionState.STATE_SEND_FAILED,
                        wallet_id,
                    };
                    this.currentActionState$.next(actionState);
                    this.currentActionStates$.next([...this.currentActionStates, actionState]);

                    this.responseData$.next(response);
                },
            });
    }

    ngOnDestroy(): void {
        this.renderer.removeClass(document.body, 'no-scroll');
        this.destroy$.next();
        this.destroy$.complete();
    }

    toggleDetails(): void {
        this.stateDetails$.next(!this.stateDetails$.value);
        setTimeout(() => this.scrollToBottomDetailsList(), 100);
    }

    trackBy(index: number): number {
        return index;
    }

    isSuccess(action: CurrentActionState): boolean {
        return successfulStatuses.includes(action && action.status);
    }

    isFailed(action: CurrentActionState): boolean {
        return failedStatuses.includes(action && action.status);
    }

    sweepBelow(): void {
        if (!this.canSweep || !this.sweepThresholdValid || !this.sweepPasswordValid || this.sweepPending || this.sweepResult || !this.sweepAddress) {
            return;
        }
        const amount = new BigNumber(this.sweepThreshold.value).shiftedBy(PDC_ASSET_INFO.decimal_point);
        this.sweepPending = true;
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
                    payment_id_hex: '',
                },
            })
            .pipe(takeUntil(this.destroy$))
            .subscribe({
                next: (response) => {
                    this.sweepPending = false;
                    if (response?.result?.tx_hash && response.result.outs_swept > 0) {
                        this.sweepResult = response.result;
                    } else {
                        this.sweepError = response?.error?.message || 'SWEEP_BELOW.ERROR';
                    }
                    this.changeDetector.markForCheck();
                },
                error: (error: Error) => {
                    this.sweepPending = false;
                    this.sweepError = error.message || 'SWEEP_BELOW.ERROR';
                    this.changeDetector.markForCheck();
                },
            });
    }

    private scrollToBottomDetailsList(): void {
        if (this.elDetailsList) {
            const { nativeElement } = this.elDetailsList;
            nativeElement.scrollTop = nativeElement.scrollHeight;
        }
    }

    openInBrowser(hash: string): void {
        this.backendService.openUrlInBrowser(
            (this.variablesService.testnet ? BLOCK_EXPLORER_TN_TX_URL_PREFIX : BLOCK_EXPLORER_TX_URL_PREFIX) + hash
        );
    }
}
