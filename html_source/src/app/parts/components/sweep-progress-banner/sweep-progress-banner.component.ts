import { AsyncPipe, NgIf } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TranslateModule } from '@ngx-translate/core';
import { SweepConsolidateService, SweepJobStatus } from '@parts/services/sweep-consolidate.service';
import { VariablesService } from '@parts/services/variables.service';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

@Component({
    selector: 'pdc-sweep-progress-banner',
    standalone: true,
    imports: [NgIf, AsyncPipe, TranslateModule],
    templateUrl: './sweep-progress-banner.component.html',
    styleUrls: ['./sweep-progress-banner.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SweepProgressBannerComponent {
    private readonly sweepService = inject(SweepConsolidateService);
    private readonly variablesService = inject(VariablesService);

    readonly status$: Observable<SweepJobStatus | null> = this.sweepService.status$.pipe(
        map((status) => {
            const walletId = this.variablesService.current_wallet?.wallet_id;
            if (walletId == null || status.walletId !== walletId) {
                return null;
            }
            if (status.running || status.transactions > 0 || status.error || status.cancelled) {
                return status;
            }
            return null;
        })
    );

    cancel(): void {
        this.sweepService.cancel();
    }

    dismiss(): void {
        this.sweepService.dismiss();
    }
}
