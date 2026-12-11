import { Wallet } from '@api/models/wallet.model';
import { SweepBelowDialogComponent } from '../sweep-below/sweep-below-dialog.component';
import { WalletComponent } from './wallet.component';

describe('Wallet sweep menu', () => {
    it('opens the selected loaded wallet and refuses watch-only or unloaded wallets', () => {
        const wallet = { wallet_id: 7, address: 'own-address', is_watch_only: false } as Wallet;
        const component: WalletComponent = Object.create(WalletComponent.prototype);
        const dialog = jasmine.createSpyObj('MatDialog', ['open']);
        const sweep = { status: { running: false, walletId: null } };
        const modal = jasmine.createSpyObj('ModalService', ['prepareModal']);
        Object.defineProperty(component, '_matDialog', { value: dialog });
        Object.defineProperty(component, '_sweepConsolidate', { value: sweep });
        Object.defineProperty(component, '_modalService', { value: modal });
        component.variablesService = { current_wallet: wallet } as WalletComponent['variablesService'];
        component.walletLoaded = true;

        component.openSweepBelow();
        expect(dialog.open).toHaveBeenCalledOnceWith(SweepBelowDialogComponent, { data: wallet });
        wallet.is_watch_only = true;
        component.openSweepBelow();
        wallet.is_watch_only = false;
        component.walletLoaded = false;
        component.openSweepBelow();
        expect(dialog.open).toHaveBeenCalledTimes(1);
    });

    it('does not open a second dialog while consolidation is already running', () => {
        const wallet = { wallet_id: 7, address: 'own-address', is_watch_only: false } as Wallet;
        const component: WalletComponent = Object.create(WalletComponent.prototype);
        const dialog = jasmine.createSpyObj('MatDialog', ['open']);
        const modal = jasmine.createSpyObj('ModalService', ['prepareModal']);
        Object.defineProperty(component, '_matDialog', { value: dialog });
        Object.defineProperty(component, '_sweepConsolidate', {
            value: { status: { running: true, walletId: 7 } },
        });
        Object.defineProperty(component, '_modalService', { value: modal });
        component.variablesService = { current_wallet: wallet } as WalletComponent['variablesService'];
        component.walletLoaded = true;

        component.openSweepBelow();
        expect(dialog.open).not.toHaveBeenCalled();
        expect(modal.prepareModal).toHaveBeenCalledWith('info', 'SWEEP_BELOW.BANNER_ALREADY_RUNNING');
    });
});
