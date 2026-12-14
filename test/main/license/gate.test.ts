import { expect, it } from 'vitest';
import { ProRequiredError, requirePro } from '../../../src/main/license/gate';

it('requirePro throws ProRequiredError unless entitled', () => {
  expect(() => requirePro(true)).not.toThrow();
  expect(() => requirePro(false)).toThrow(ProRequiredError);
  expect(() => requirePro(false)).toThrow('This requires the Chartwizard Pro Research add-on.');
});
