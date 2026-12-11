import { Injectable, NgZone } from '@angular/core';
import { BackendService } from '@api/services/backend.service';
import BigNumber from 'bignumber.js';
import { BehaviorSubject, EMPTY, Observable, Subject, defer, of, timer } from 'rxjs';
import { expand, finalize, take, takeUntil } from 'rxjs/operators';

export interface SweepConsolidateParams {
    walletId: number;
    address: string;
    /** Threshold amount in atomic units. */
    amount: BigNumber;
    fee: BigNumber;
    mixin: number;
}

export interface SweepJobStatus {
    running: boolean;
    walletId: number | null;
    address: string;
    transactions: number;
    remaining: number;
    outsTotal: number;
    lastTxHash: string;
    error: string;
    plannedBatches: number;
    cancelled: boolean;
}

export interface SweepJobFinished {
    success: boolean;
    walletId: number;
    transactions: number;
    cancelled?: boolean;
    error?: string;
}

interface SweepResponse {
    result?: { tx_hash: string; outs_swept: number; outs_total: number };
    error?: { message: string };
}

const AUTO_SWEEP_TX_CAP = 200;
const AUTO_SWEEP_TX_BUFFER = 5;

/** Pack as many inputs as the wallet/blob limit allows (saves fees vs hard cap of 80). */
export const SWEEP_MAX_INPUTS_AUTO = 0;

const idleStatus = (): SweepJobStatus => ({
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

/** Estimate batch count from the first response's packing density. */
export function planSweepBatches(outsTotal: number, outsSwept: number): number {
    const perTx = Math.max(1, Math.floor(outsSwept) || 1);
    const total = Math.max(0, Math.floor(outsTotal));
    return Math.min(AUTO_SWEEP_TX_CAP, Math.ceil(total / perTx) + AUTO_SWEEP_TX_BUFFER);
}

/**
 * Background consolidation queue. Each sweep_below marks spent outs immediately,
 * so the next batch can be built without waiting for the new outs to unlock.
 */
@Injectable({
    providedIn: 'root',
})
export class SweepConsolidateService {
    private readonly statusSubject = new BehaviorSubject<SweepJobStatus>(idleStatus());
    readonly status$: Observable<SweepJobStatus> = this.statusSubject.asObservable();

    private readonly finishedSubject = new Subject<SweepJobFinished>();
    readonly finished$: Observable<SweepJobFinished> = this.finishedSubject.asObservable();

    private stopJob$ = new Subject<void>();
    private userCancelled = false;

    constructor(private backendService: BackendService, private ngZone: NgZone) {}

    get status(): SweepJobStatus {
        return this.statusSubject.value;
    }

    get isRunning(): boolean {
        return this.statusSubject.value.running;
    }

    start(params: SweepConsolidateParams): boolean {
        if (this.isRunning || !params?.address || params.walletId == null) {
            return false;
        }
        this.userCancelled = false;
        this.stopJob$ = new Subject<void>();
        this.patchStatus({
            running: true,
            walletId: params.walletId,
            address: params.address,
            transactions: 0,
            remaining: 0,
            outsTotal: 0,
            lastTxHash: '',
            error: '',
            plannedBatches: AUTO_SWEEP_TX_CAP,
            cancelled: false,
        });

        let txLimit = AUTO_SWEEP_TX_CAP;
        const stop$ = this.stopJob$;

        this.ngZone.runOutsideAngular(() => {
            defer(() => this.runOneSweep$(params))
                .pipe(
                    expand((response) => {
                        if (response?.result?.tx_hash && response.result.outs_swept > 0) {
                            const { outs_swept, outs_total, tx_hash } = response.result;
                            const transactions = this.status.transactions + 1;
                            const remaining = Math.max(0, outs_total - outs_swept);
                            if (transactions === 1) {
                                txLimit = planSweepBatches(outs_total, outs_swept);
                            }
                            this.ngZone.run(() => {
                                this.patchStatus({
                                    transactions,
                                    remaining,
                                    outsTotal: outs_total,
                                    lastTxHash: tx_hash,
                                    plannedBatches: txLimit,
                                });
                            });
                            if (remaining <= 0 || transactions >= txLimit) {
                                return EMPTY;
                            }
                            // Spent outs are marked immediately — push the next batch without unlock delay.
                            return this.runOneSweep$(params);
                        }
                        const message = response?.error?.message || 'SWEEP_BELOW.ERROR';
                        this.ngZone.run(() => this.patchStatus({ error: message }));
                        return EMPTY;
                    }),
                    takeUntil(stop$),
                    finalize(() => {
                        this.ngZone.run(() => {
                            const { transactions, remaining, error, walletId } = this.status;
                            const wasRunning = this.status.running;
                            const cancelled = this.userCancelled;
                            this.patchStatus({ running: false, cancelled });
                            if (!wasRunning || walletId == null) {
                                return;
                            }
                            if (cancelled) {
                                this.finishedSubject.next({
                                    success: false,
                                    walletId,
                                    transactions,
                                    cancelled: true,
                                });
                                return;
                            }
                            const success = remaining <= 0 && transactions > 0 && !error;
                            const done: SweepJobFinished = {
                                success,
                                walletId,
                                transactions,
                            };
                            if (error) {
                                done.error = error;
                            }
                            this.finishedSubject.next(done);
                        });
                    })
                )
                .subscribe({
                    error: (err: Error) => {
                        this.ngZone.run(() => {
                            this.patchStatus({
                                error: err?.message || 'SWEEP_BELOW.ERROR',
                                running: false,
                            });
                            if (params.walletId != null) {
                                this.finishedSubject.next({
                                    success: false,
                                    walletId: params.walletId,
                                    transactions: this.status.transactions,
                                    error: err?.message || 'SWEEP_BELOW.ERROR',
                                });
                            }
                        });
                    },
                });
        });

        return true;
    }

    cancel(): void {
        if (!this.isRunning) {
            return;
        }
        this.userCancelled = true;
        this.stopJob$.next();
        this.stopJob$.complete();
    }

    isRunningFor(walletId: number): boolean {
        return this.isRunning && this.status.walletId === walletId;
    }

    /**
     * Stop the background queue and wait until it settles so the wallet/app
     * can close without interrupting an in-flight sweep_below.
     */
    cancelAndWait$(walletId?: number): Observable<void> {
        if (!this.isRunning) {
            return of(undefined);
        }
        if (walletId != null && !this.isRunningFor(walletId)) {
            return of(undefined);
        }
        // Subscribe to finished before cancel(), otherwise the event is missed.
        return new Observable<void>((observer) => {
            const finishSub = this.finished$.pipe(take(1)).subscribe({
                next: () => {
                    observer.next(undefined);
                    observer.complete();
                },
                error: (err) => observer.error(err),
            });
            this.cancel();
            const timeoutSub = timer(15_000).subscribe(() => {
                observer.next(undefined);
                observer.complete();
            });
            return () => {
                finishSub.unsubscribe();
                timeoutSub.unsubscribe();
            };
        });
    }

    /** Clears a finished / cancelled / error banner after the user acknowledges it. */
    dismiss(): void {
        if (this.isRunning) {
            return;
        }
        this.statusSubject.next(idleStatus());
    }

    private runOneSweep$(params: SweepConsolidateParams): Observable<SweepResponse> {
        return this.backendService.callWalletRpcAsync<SweepResponse>(params.walletId, {
            id: 0,
            jsonrpc: '2.0',
            method: 'sweep_below',
            params: {
                address: params.address,
                amount: params.amount,
                fee: params.fee,
                mixin: params.mixin,
                max_inputs: SWEEP_MAX_INPUTS_AUTO,
                payment_id_hex: '',
            },
        });
    }

    private patchStatus(partial: Partial<SweepJobStatus>): void {
        this.statusSubject.next({ ...this.statusSubject.value, ...partial });
    }
}
