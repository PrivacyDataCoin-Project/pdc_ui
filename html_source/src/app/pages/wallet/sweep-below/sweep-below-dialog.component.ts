import { Component, Inject } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { Wallet } from '@api/models/wallet.model';
import { TranslateModule } from '@ngx-translate/core';
import { SweepBelowComponent } from './sweep-below.component';

@Component({
    selector: 'pdc-sweep-below-dialog',
    standalone: true,
    imports: [MatDialogModule, TranslateModule, SweepBelowComponent],
    template: `
        <h4 mat-dialog-title>{{ 'SWEEP_BELOW.OPEN' | translate }}</h4>
        <mat-dialog-content>
            <pdc-sweep-below [wallet]="wallet" (pendingChange)="setPending($event)"></pdc-sweep-below>
        </mat-dialog-content>
        <mat-dialog-actions>
            <button type="button" class="outline big w-100" [disabled]="pending" mat-dialog-close>
                {{ 'SWEEP_BELOW.CLOSE' | translate }}
            </button>
        </mat-dialog-actions>
    `,
})
export class SweepBelowDialogComponent {
    pending = false;

    constructor(
        @Inject(MAT_DIALOG_DATA) public wallet: Wallet,
        private dialogRef: MatDialogRef<SweepBelowDialogComponent>
    ) {}

    setPending(pending: boolean): void {
        this.pending = pending;
        this.dialogRef.disableClose = pending;
    }
}
