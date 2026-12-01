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
import { WalletsService } from '@parts/services/wallets.service';
import { filter, takeUntil } from 'rxjs/operators';
import { BLOCK_EXPLORER_TN_TX_URL_PREFIX, BLOCK_EXPLORER_TX_URL_PREFIX } from '@parts/data/constants';
import { extractErrorCode } from '@parts/utils/extract-error-code';
import { Wallet } from '@api/models/wallet.model';
import { TransferParams } from '@api/models/transfer.model';
import { PDC_ASSET_INFO } from '@parts/data/pdc-assets-info';
import { moneyToInt } from '@parts/functions/money-to-int';
import { intToMoney } from '@parts/functions/int-to-money';
import { SweepFinishedEvent } from '../../../../sweep-below/sweep-below.component';
import BigNumber from 'bignumber.js';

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

const CONSOLIDATION_ERROR_CODES = new Set(['TX_IS_TOO_BIG', 'TX_HAS_TOO_MANY_INPUTS']);

@Component({
    selector: 'app-send-details-modal',
    templateUrl: './send-details-modal.component.html',
    styleUrls: ['./send-details-modal.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SendDetailsModalComponent implements OnInit, OnDestroy {
    @HostBinding('class.modal-overlay') modalOverlay = true;

    @Input() set job_id(value: number) {
        this.activeJobId = value;
    }

    @Input() wallet: Wallet;

    @Input() transfer_params: TransferParams;

    @Output() event_close = new EventEmitter<boolean>();

    @ViewChild('elDetailsList', { static: true }) elDetailsList: ElementRef;

    responseData$ = new BehaviorSubject<ResponseAsyncTransfer>(null);

    stateDetails$ = new BehaviorSubject<boolean>(false);

    currentActionState$ = new BehaviorSubject<CurrentActionState>(null);

    currentActionStates$ = new BehaviorSubject<CurrentActionState[]>([]);

    success = false;

    sweepOpen = false;
    sweepPending = false;
    sweepAutoStart = false;
    retryStatus = '';
    isRetrying = false;

    activeJobId: number;

    private wasFullBalanceSend = false;
    private destroy$: Subject<void> = new Subject<void>();

    constructor(
        private backendService: BackendService,
        public variablesService: VariablesService,
        private walletsService: WalletsService,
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
        if (!this.wallet || this.wallet.is_watch_only) {
            return false;
        }
        return CONSOLIDATION_ERROR_CODES.has(extractErrorCode(this.responseData$.value?.error_code) as string);
    }

    get closeDisabled(): boolean {
        return (!this.isSentSuccess && !this.isSentFailed) || this.sweepPending || this.isRetrying;
    }

    ngOnInit(): void {
        this.renderer.addClass(document.body, 'no-scroll');
        const { appUseTor } = this.variablesService.settings;
        const wallet = this.wallet;
        const wallet_id = wallet.wallet_id;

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
                filter(({ job_id, response }: AsyncCommandResults<ResponseAsyncTransfer>) => this.activeJobId === job_id && !!response),
                takeUntil(this.destroy$)
            )
            .subscribe({
                next: ({ response }: AsyncCommandResults<ResponseAsyncTransfer>) => {
                    const { response_data } = response;
                    const success = response_data?.success ?? false;
                    this.success = success;
                    this.isRetrying = false;
                    this.retryStatus = '';

                    const actionState: CurrentActionState = {
                        status: success ? StatusCurrentActionState.STATE_SENT_SUCCESS : StatusCurrentActionState.STATE_SEND_FAILED,
                        wallet_id,
                    };
                    this.currentActionState$.next(actionState);
                    this.currentActionStates$.next([...this.currentActionStates, actionState]);

                    this.responseData$.next(response);
                    this.openSweepIfNeeded(response);
                    this.changeDetector.markForCheck();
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

    onSweepPendingChange(pending: boolean): void {
        this.sweepPending = pending;
        this.changeDetector.markForCheck();
    }

    onSweepFinished(event: SweepFinishedEvent): void {
        if (!event?.success || event.cancelled) {
            this.sweepAutoStart = false;
            this.changeDetector.markForCheck();
            return;
        }
        this.retryOriginalSend();
    }

    private openSweepIfNeeded(response: ResponseAsyncTransfer): void {
        if (!this.wallet || this.wallet.is_watch_only) {
            return;
        }
        const code = extractErrorCode(response?.error_code) as string;
        if (!CONSOLIDATION_ERROR_CODES.has(code)) {
            return;
        }
        this.wasFullBalanceSend = this.detectFullBalanceSend();
        this.sweepOpen = true;
        this.sweepAutoStart = true;
    }

    private detectFullBalanceSend(): boolean {
        if (!this.transfer_params?.destinations?.length || this.transfer_params.destinations.length !== 1) {
            return false;
        }
        const [destination] = this.transfer_params.destinations;
        if (destination.asset_id !== PDC_ASSET_INFO.asset_id) {
            return false;
        }
        const unlocked = this.wallet.getBalanceByTicker('PDC')?.unlocked;
        if (unlocked == null) {
            return false;
        }
        const amountAtomic = moneyToInt(destination.amount, PDC_ASSET_INFO.decimal_point);
        const feeAtomic = new BigNumber(this.transfer_params.fee || 0);
        if (!amountAtomic) {
            return false;
        }
        return amountAtomic.plus(feeAtomic).gte(new BigNumber(unlocked));
    }

    private retryOriginalSend(): void {
        if (!this.transfer_params || this.isRetrying) {
            return;
        }
        this.retryStatus = 'SWEEP_BELOW.AUTO_RETRY_SEND';
        this.isRetrying = true;
        this.sweepPending = true;
        this.changeDetector.markForCheck();

        this.walletsService.updateWalletInfo(this.wallet);

        // Give wallet info a moment to refresh unlocked balance after consolidation.
        setTimeout(() => {
            const params = this.buildRetryParams();
            this.backendService.sendMoney(params, (job_id: number) => {
                this.activeJobId = job_id;
                this.responseData$.next(null);
                const actionState: CurrentActionState = {
                    status: StatusCurrentActionState.STATE_INITIALIZING,
                    wallet_id: this.wallet.wallet_id,
                };
                this.currentActionState$.next(actionState);
                this.currentActionStates$.next([...this.currentActionStates, actionState]);
                this.success = false;
                this.sweepOpen = false;
                this.sweepAutoStart = false;
                this.sweepPending = false;
                this.changeDetector.markForCheck();
            });
        }, 500);
    }

    private buildRetryParams(): TransferParams {
        const params: TransferParams = {
            wallet_id: this.transfer_params.wallet_id,
            destinations: this.transfer_params.destinations.map((destination) => ({ ...destination })),
            fee: this.transfer_params.fee,
            comment: this.transfer_params.comment,
        };

        if (this.wasFullBalanceSend && params.destinations.length === 1) {
            const unlocked = this.wallet.getBalanceByTicker('PDC')?.unlocked;
            const feeAtomic = new BigNumber(params.fee || 0);
            if (unlocked != null) {
                const amountAtomic = new BigNumber(unlocked).minus(feeAtomic);
                if (amountAtomic.gt(0)) {
                    params.destinations[0] = {
                        ...params.destinations[0],
                        amount: intToMoney(amountAtomic, PDC_ASSET_INFO.decimal_point),
                    };
                }
            }
        }

        return params;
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
