import { FormControl } from '@angular/forms';
import { PdcValidators } from './pdc-validators';

describe('alias comment validation', () => {
    it('accepts empty comments and up to 512 ASCII bytes', () => {
        const comment = new FormControl('', PdcValidators.aliasComment);
        expect(comment.valid).toBeTrue();
        comment.setValue('a'.repeat(512));
        expect(comment.valid).toBeTrue();
        comment.setValue('a'.repeat(513));
        expect(comment.getError('maxBytes')).toEqual({ max: 512 });
    });

    it('counts UTF-8 bytes for multibyte characters and emoji', () => {
        const boundary = 'я'.repeat(252) + '😀😀';
        const comment = new FormControl(boundary + 'a', PdcValidators.aliasComment);
        expect(comment.invalid).toBeTrue();
        comment.setValue(boundary);
        expect(comment.valid).toBeTrue();
    });
});
