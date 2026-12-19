import { renderHook, act, waitFor, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useInsuranceClaimForm } from '../useInsuranceClaimForm';

const apiPatchMock = vi.hoisted(() => vi.fn());

vi.mock('../../lib/api/client', () => ({
  apiPatch: apiPatchMock,
}));

const fileChangeEvent = (file: File | null) =>
  ({ target: { files: file ? [file] : [] } }) as unknown as React.ChangeEvent<HTMLInputElement>;

describe('useInsuranceClaimForm', () => {
  beforeEach(() => {
    apiPatchMock.mockReset();
  });

  it('starts empty and ineligible when no insurance id is given', () => {
    const { result } = renderHook(() => useInsuranceClaimForm({ transactionId: 'tx-1' }));

    expect(result.current.isEligible).toBe(false);
    expect(result.current.isCheckingEligibility).toBe(false);
    expect(result.current.selectedFile).toBeNull();
    expect(result.current.submitError).toBeNull();
  });

  it('resolves eligibility once an insurance id is provided', async () => {
    const { result } = renderHook(() =>
      useInsuranceClaimForm({ transactionId: 'tx-1', insuranceId: 'ins-1' }),
    );

    await waitFor(() => expect(result.current.isCheckingEligibility).toBe(false));
    expect(result.current.isEligible).toBe(true);
  });

  it('submits to the transaction insurance endpoint and calls onSuccess', async () => {
    apiPatchMock.mockResolvedValueOnce({});
    const onSuccess = vi.fn();
    const { result } = renderHook(() =>
      useInsuranceClaimForm({ transactionId: 'tx-1', onSuccess }),
    );

    act(() => {
      result.current.form.setValue('reason', 'Payout never arrived');
      result.current.form.setValue('evidence', 'bank statement');
    });

    await act(async () => {
      await result.current.onSubmit({ reason: 'Payout never arrived', evidence: 'bank statement' });
    });

    expect(apiPatchMock).toHaveBeenCalledWith('/api/transactions/tx-1/insurance', {
      reason: 'Payout never arrived',
      evidence: 'bank statement',
      fileName: null,
    });
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(result.current.submitError).toBeNull();
  });

  it('uses the mock endpoint for the demo transaction', async () => {
    apiPatchMock.mockResolvedValueOnce({});
    const { result } = renderHook(() => useInsuranceClaimForm({ transactionId: 'demo' }));

    await act(async () => {
      await result.current.onSubmit({ reason: 'Demo claim' });
    });

    expect(apiPatchMock).toHaveBeenCalledWith(
      '/api/mock/transactions/demo/insurance',
      expect.objectContaining({ reason: 'Demo claim', evidence: '' }),
    );
  });

  it('surfaces the server error message and does not call onSuccess', async () => {
    apiPatchMock.mockRejectedValueOnce(new Error('Claim window closed'));
    const onSuccess = vi.fn();
    const { result } = renderHook(() =>
      useInsuranceClaimForm({ transactionId: 'tx-1', onSuccess }),
    );

    await act(async () => {
      await result.current.onSubmit({ reason: 'Late claim' });
    });

    expect(result.current.submitError).toBe('Claim window closed');
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('falls back to a generic message when the error has none', async () => {
    apiPatchMock.mockRejectedValueOnce('boom');
    const { result } = renderHook(() => useInsuranceClaimForm({ transactionId: 'tx-1' }));

    await act(async () => {
      await result.current.onSubmit({ reason: 'Late claim' });
    });

    expect(result.current.submitError).toBe('Failed to submit insurance claim');
  });

  it('rejects an empty reason through schema validation', async () => {
    const onSuccess = vi.fn();
    const { result } = renderHook(() =>
      useInsuranceClaimForm({ transactionId: 'tx-1', onSuccess }),
    );

    await act(async () => {
      await result.current.handleSubmit(result.current.onSubmit)();
    });

    expect(result.current.errors.reason?.message).toBe('Please provide a reason for the claim');
    expect(apiPatchMock).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('calls onCancel on Escape and ignores it when no handler is given', () => {
    const onCancel = vi.fn();
    renderHook(() => useInsuranceClaimForm({ transactionId: 'tx-1', onCancel }));

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('handleCancel is a no-op without onCancel', () => {
    const { result } = renderHook(() => useInsuranceClaimForm({ transactionId: 'tx-1' }));
    expect(() => result.current.handleCancel()).not.toThrow();
  });

  it('reads a selected file into a data URL preview and can remove it', async () => {
    const { result } = renderHook(() => useInsuranceClaimForm({ transactionId: 'tx-1' }));
    const file = new File(['hello'], 'proof.txt', { type: 'text/plain' });

    act(() => {
      result.current.handleFileChange(fileChangeEvent(file));
    });
    expect(result.current.selectedFile).toBe(file);

    await waitFor(() => expect(result.current.filePreview).toMatch(/^data:/));

    act(() => {
      result.current.handleRemoveFile();
    });
    expect(result.current.selectedFile).toBeNull();
    expect(result.current.filePreview).toBeNull();
  });

  it('clears the file when the input is emptied', () => {
    const { result } = renderHook(() => useInsuranceClaimForm({ transactionId: 'tx-1' }));

    act(() => {
      result.current.handleFileChange(fileChangeEvent(new File(['x'], 'a.txt')));
    });
    act(() => {
      result.current.handleFileChange(fileChangeEvent(null));
    });

    expect(result.current.selectedFile).toBeNull();
    expect(result.current.filePreview).toBeNull();
  });

  it('sends the selected file name with the claim', async () => {
    apiPatchMock.mockResolvedValueOnce({});
    const { result } = renderHook(() => useInsuranceClaimForm({ transactionId: 'tx-1' }));

    act(() => {
      result.current.handleFileChange(fileChangeEvent(new File(['x'], 'receipt.pdf')));
    });
    await act(async () => {
      await result.current.onSubmit({ reason: 'With receipt' });
    });

    expect(apiPatchMock).toHaveBeenCalledWith(
      '/api/transactions/tx-1/insurance',
      expect.objectContaining({ fileName: 'receipt.pdf' }),
    );
  });
});
