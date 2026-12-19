/**
 * Automated axe checks for form-card field components and bank account inputs.
 * Gate: zero serious/critical violations. Color contrast is excluded because
 * jsdom does not compute layout or colors; it is covered by Playwright a11y specs.
 */
import { render } from '@testing-library/react';
import axe from 'axe-core';
import { describe, it, expect } from 'vitest';
import { InputField } from '../InputField';
import { SelectField } from '../SelectField';
import { ResolvedField } from '../ResolvedField';
import { BankAccountInput, BankField } from '@/components/BankAccountInput';

async function seriousViolations(container: HTMLElement) {
  const result = await axe.run(container, {
    rules: { 'color-contrast': { enabled: false } },
  });
  return result.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length} node(s))`);
}

const noop = () => {};

describe('form-card and bank input accessibility (axe)', () => {
  it('InputField with error, help and validating states has no serious violations', async () => {
    const { container } = render(
      <div>
        <InputField
          label="Amount"
          id="amount"
          value="-5"
          onChange={noop}
          touched
          error="Amount must be positive"
          help="Enter the amount in NGN"
        />
        <InputField label="Email" id="email" value="a@b.co" onChange={noop} touched validating />
      </div>,
    );
    expect(await seriousViolations(container)).toEqual([]);
  });

  it('SelectField has no serious violations', async () => {
    const { container } = render(
      <SelectField
        label="Currency"
        id="currency"
        value="NGN"
        options={[
          { value: 'NGN', label: 'Nigerian Naira' },
          { value: 'KES', label: 'Kenyan Shilling' },
        ]}
        onChange={noop}
      />,
    );
    expect(await seriousViolations(container)).toEqual([]);
  });

  it('ResolvedField in loading, error and resolved states has no serious violations', async () => {
    const { container } = render(
      <div>
        <ResolvedField label="Account name" value="" loading />
        <ResolvedField label="Bank" value="" error="Account not found" />
        <ResolvedField label="Holder" value="Ada Lovelace" />
      </div>,
    );
    expect(await seriousViolations(container)).toEqual([]);
  });

  it('BankField with a validation error has no serious violations', async () => {
    const { container } = render(<BankField type="account" value="ab" onChange={noop} />);
    expect(await seriousViolations(container)).toEqual([]);
  });

  it('BankAccountInput in US mode has no serious violations', async () => {
    const { container } = render(
      <BankAccountInput
        mode="us"
        onModeChange={noop}
        accountNumber=""
        onAccountNumberChange={noop}
        routingNumber=""
        onRoutingNumberChange={noop}
      />,
    );
    expect(await seriousViolations(container)).toEqual([]);
  });

  it('the gate detects a real violation (unlabeled input)', async () => {
    const { container } = render(
      <form>
        <input type="text" />
      </form>,
    );
    const found = await seriousViolations(container);
    expect(found.some((msg) => msg.startsWith('label:'))).toBe(true);
  });
});
