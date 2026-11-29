import { Wallet } from '@api/models/wallet.model';
import { SweepBelowDialogComponent } from '../sweep-below/sweep-below-dialog.component';
import { WalletComponent } from './wallet.component';

describe('Wallet sweep menu', () => {
    it('opens the selected loaded wallet and refuses watch-only or unloaded wallets', () => {
        const wallet = { wallet_id: 7, address: 'own-address', is_watch_only: false } as Wallet;
        const component: WalletComponent = Object.create(WalletComponent.prototype);
        const dialog = jasmine.createSpyObj('MatDialog', ['open']);
        Object.defineProperty(component, '_matDialog', { value: dialog });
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
});
