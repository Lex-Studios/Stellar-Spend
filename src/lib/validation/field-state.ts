/**
 * Derives the visual/ARIA state of a form field.
 *
 * - Errors are only surfaced once the field has been touched.
 * - Success is only shown for a touched, non-empty, error-free value.
 * - While validation is in flight neither state is shown.
 */
export interface FieldStateInput {
  value: string;
  error?: string;
  success?: string;
  touched?: boolean;
  validating?: boolean;
}

export interface FieldState {
  showError: boolean;
  showSuccess: boolean;
}

export function getFieldState({
  value,
  error,
  success,
  touched,
  validating,
}: FieldStateInput): FieldState {
  if (validating) {
    return { showError: false, showSuccess: false };
  }

  const showError = touched === true && Boolean(error);
  const showSuccess = touched === true && !showError && Boolean(success) && value.trim().length > 0;

  return { showError, showSuccess };
}
